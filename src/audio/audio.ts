/**
 * Web Audio synthesis: engine, tyres, surfaces, wind, impacts, ambience, UI sounds. Owner: Task 13.
 *
 * Nothing is recorded: every sound is synthesised (engine pulses in an AudioWorklet, the rest from noise
 * buffers, filters and one-shot buffers made at start-up). The AudioContext is created in resume(), which
 * main.ts calls from the Drive click (browsers only start audio from a user gesture). suspend() is called
 * when the tab is hidden; we resume by ourselves when it becomes visible again.
 *
 * Per frame (updateAudio): vehicle state -> engine parameters, tyre/surface levels, wind, impacts and
 * thumps; camera -> perspective (inside the cabin: low-passed exterior and cabin boom; outside: distance,
 * pan and Doppler for detached cameras); settings volumes and game mode -> bus gains. Only AudioParam
 * automation happens per frame (no node creation, no allocations); one-shots allocate on events only.
 *
 * Debug hooks (window.__tarnwald): audio (this system), audioStats() -> { state, engine, peak, rms }.
 */
import { Quaternion, Vector3 } from 'three';
import type { AudioSystem, GameContext, InputState, VehicleState } from '../core/contracts';
import { clamp, damp } from '../core/math';
import workletUrl from './engineWorklet.ts?worker&url';
import { EngineControl, EngineVoice, type EnginePerspective } from './engine';
import { engineProfile, type EngineProfile } from './engineProfiles';
import { createMixGains, Mixer, mixGains } from './mixer';
import { createNoiseBank } from './noise';
import { createTyreLevels, TyreVoice, tyreLevels } from './tyres';
import { WindVoice } from './wind';
import { ImpactVoice, impactStrength } from './impacts';
import { AmbienceVoice } from './ambience';
import { UiSounds } from './uiSounds';

interface Graph {
  ac: AudioContext;
  mixer: Mixer;
  engine: EngineVoice;
  tyres: TyreVoice;
  wind: WindVoice;
  impacts: ImpactVoice;
  ambience: AmbienceVoice;
  ui: UiSounds;
}

export interface AudioStats { state: string; engine: string; peak: number; rms: number; inside: number; distance: number }

export interface TarnwaldAudio extends AudioSystem {
  readonly context: AudioContext | null;
  /** 'worklet' | 'fallback' | 'none' (not started). */
  readonly engineMode: string;
  stats(): AudioStats;
}

type AudioContextCtor = typeof AudioContext;

/** Web Audio synthesis: engine, tyres, surfaces, wind, impacts, ambience, UI sounds. */
export async function createAudio(ctx: GameContext): Promise<TarnwaldAudio> {
  let ac: AudioContext | null = null;
  let graph: Graph | null = null;
  let building: Promise<void> | null = null;
  let hiddenSuspend = false;
  let warned = false;
  let profile: EngineProfile = engineProfile(carId(ctx));
  let control = new EngineControl(profile.idleRpm, profile.redline);
  const levels = createTyreLevels();
  const mix = createMixGains();
  const persp: EnginePerspective = { exhaust: 1, intake: 0.4, mech: 0.3 };
  const rel = new Vector3(), inv = new Quaternion(), carCam = new Vector3();
  let inside = 0, distance = 0, pan = 0, pitch = 1;
  const offs: (() => void)[] = [];

  const doc = typeof document !== 'undefined' ? document : null;
  const onVisible = () => {
    if (doc && !doc.hidden && ac && hiddenSuspend) {
      hiddenSuspend = false;
      ac.resume().catch(() => undefined);
      graph?.mixer.fade(1, 0.2);
    }
  };
  doc?.addEventListener('visibilitychange', onVisible);
  offs.push(() => doc?.removeEventListener('visibilitychange', onVisible));

  // Browsers that still hold the context suspended after the first gesture get another chance on the next one.
  const unlock = () => { if (ac && ac.state === 'suspended' && !(doc && doc.hidden)) ac.resume().catch(() => undefined); };
  if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    offs.push(() => { window.removeEventListener('pointerdown', unlock, true); window.removeEventListener('keydown', unlock, true); });
  }

  // Car changes (garage): swap the engine profile.
  const setCar = (id: string | undefined) => {
    const next = engineProfile(id);
    if (next === profile) return;
    profile = next;
    control = new EngineControl(profile.idleRpm, profile.redline);
    graph?.engine.setProfile(profile);
  };
  offs.push(ctx.events.on('car:changed' as never, ((e: { id: string }) => setCar(e.id)) as never));
  offs.push(ctx.events.on('fasttravel', () => { graph?.impacts.reset(); control.reset(); }));
  offs.push(ctx.events.on('traffic:contact' as never, ((e: { impulse: number }) => graph?.impacts.hit(impactStrength(e.impulse))) as never));

  async function build(context: AudioContext): Promise<void> {
    let worklet = false;
    try {
      if (context.audioWorklet) {
        await context.audioWorklet.addModule(workletUrl);
        worklet = true;
      }
    } catch (e) {
      console.warn('[audio] engine worklet failed to load; using the fallback engine', e);
    }
    const bank = createNoiseBank(context);
    const mixer = new Mixer(context);
    mixer.setMix(mixGains(ctx.settings.value.volume, ctx.mode, mix), 0.01);
    graph = {
      ac: context,
      mixer,
      engine: new EngineVoice(context, mixer.engineIn, worklet, profile, bank.white),
      tyres: new TyreVoice(context, bank, mixer.effectsIn),
      wind: new WindVoice(context, bank, mixer.effectsIn, mixer.interiorIn),
      impacts: new ImpactVoice(context, mixer.effectsIn),
      ambience: new AmbienceVoice(context, bank, mixer.ambienceIn),
      ui: new UiSounds(context, mixer.uiIn, ctx.events, doc),
    };
  }

  const system: TarnwaldAudio = {
    name: 'audio',
    get context() { return ac; },
    get engineMode() { return graph ? graph.engine.mode : 'none'; },

    async resume() {
      if (!ac) {
        const w = globalThis as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
        const Ctor = w.AudioContext ?? w.webkitAudioContext;
        if (!Ctor) {
          if (!warned) { warned = true; console.warn('[audio] Web Audio is not available: no sound'); }
          return;
        }
        // created synchronously inside the user gesture
        ac = new Ctor({ latencyHint: 'interactive' });
      }
      const resumed = ac.resume().catch(() => undefined);
      hiddenSuspend = false;
      if (!building) building = build(ac);
      await building;
      await resumed;
    },

    suspend() {
      if (!ac) return;
      hiddenSuspend = !!(doc && doc.hidden);
      graph?.mixer.fade(0, 0.01);
      ac.suspend().catch(() => undefined);
    },

    updateAudio(c: GameContext, state: VehicleState, _input: InputState) {
      const g = graph;
      if (!g || g.ac.state !== 'running') return;
      const dt = c.time.dt > 0 ? Math.min(c.time.dt, 0.1) : 0;

      // listener perspective: camera relative to the car (cabin box in model space: +Z front, +X left)
      const cam = c.camera.position;
      rel.copy(cam).sub(state.position);
      distance = rel.length();
      inv.copy(state.quaternion).invert();
      rel.applyQuaternion(inv);
      const inCabin = Math.abs(rel.x) < 0.78 && rel.z > -1.4 && rel.z < 0.38 && rel.y > 0.2 && rel.y < 1.32 ? 1 : 0;
      inside = dt > 0 ? damp(inside, inCabin, 14, dt) : inCabin;
      carCam.copy(state.position).applyMatrix4(c.camera.matrixWorldInverse);
      const pn = distance > 0.5 ? clamp(carCam.x / Math.max(1, Math.hypot(carCam.x, carCam.z)), -1, 1) : 0;
      pan = dt > 0 ? damp(pan, pn, 10, dt) : pn;
      const front = clamp(rel.z / 3, -1, 1), fr = front > 0 ? front : 0;
      persp.exhaust = (1 - 0.4 * fr) * (1 - inside) + 0.5 * inside;
      persp.intake = (0.35 + 0.55 * fr) * (1 - inside) + 0.85 * inside;
      persp.mech = (0.25 + 0.45 * fr) * (1 - inside) + 0.8 * inside;
      // Doppler for detached cameras (cinematic, photo): radial speed of the car away from the camera
      let pTarget = 1;
      if (distance > 12) {
        const v = state.velocity;
        const vr = ((state.position.x - cam.x) * v.x + (state.position.y - cam.y) * v.y + (state.position.z - cam.z) * v.z) / distance;
        pTarget = clamp(343 / (343 + (Number.isFinite(vr) ? vr : 0)), 0.8, 1.25);
      }
      pitch = dt > 0 ? damp(pitch, pTarget, 6, dt) : pTarget;

      // engine
      const p = control.update(state, dt);
      p.pitch = pitch;
      g.engine.update(p, persp, profile.redline);
      // tyres, surfaces, wind, impacts
      g.tyres.update(tyreLevels(state, levels), dt);
      g.wind.update(Number.isFinite(state.speed) ? state.speed : 0, inside, dt);
      if (c.mode === 'drive') g.impacts.update(state, dt);
      g.ambience.update(c, dt);
      // mix and perspective
      g.mixer.setMix(mixGains(c.settings.value.volume, c.mode, mix), c.mode === 'drive' ? 0.08 : 0.2);
      g.mixer.setPerspective(inside, distance, pan);
      // car changes made through settings (garage)
      const id = carId(c);
      if (id && id !== profile.id) setCar(id);
    },

    applySettings(c: GameContext) {
      graph?.mixer.setMix(mixGains(c.settings.value.volume, c.mode, mix), 0.03);
    },

    stats(): AudioStats {
      let peak = 0, rms = 0;
      if (graph) {
        const a = graph.mixer.analyser;
        const buf = new Float32Array(a.fftSize);
        a.getFloatTimeDomainData(buf);
        for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); peak = Math.max(peak, v); rms += v * v; }
        rms = Math.sqrt(rms / buf.length);
      }
      return { state: ac ? ac.state : 'none', engine: graph ? graph.engine.mode : 'none', peak, rms, inside, distance };
    },

    dispose() {
      for (const off of offs) off();
      offs.length = 0;
      graph?.ui.dispose();
      graph?.engine.dispose();
      graph = null;
      ac?.close().catch(() => undefined);
      ac = null;
    },
  };

  // debug hooks (headless checks)
  const dbg = (globalThis as { __tarnwald?: Record<string, unknown> }).__tarnwald;
  if (dbg) {
    dbg.audio = system;
    dbg.audioStats = () => system.stats();
  }
  return system;
}

function carId(c: GameContext): string | undefined {
  const v = (c.settings.value as { car?: unknown }).car;
  return typeof v === 'string' ? v : undefined;
}
