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
 * Debug hooks (window.__tarnwald): audio (this system), audioStats() -> { state, engine, peak, rms, ... },
 * audioRender(seconds?) -> renders the scripted drive of audioScenario.ts offline (full mix) and returns
 * { sampleRate, peak, rms, wav (base64 16-bit stereo) }.
 */
import { Quaternion, Vector3 } from 'three';
import type { AudioSystem, EventBus, GameContext, InputState, VehicleState } from '../core/contracts';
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

/** What a frame update reads from the game (a GameContext, or a stand-in for offline renders). */
export type FrameContext = Pick<GameContext, 'camera' | 'settings' | 'mode' | 'world'>;

/** The whole sound graph on one (realtime or offline) context, plus the per-frame listener logic. */
export class AudioGraph {
  readonly mixer: Mixer;
  readonly engine: EngineVoice;
  readonly tyres: TyreVoice;
  readonly wind: WindVoice;
  readonly impacts: ImpactVoice;
  readonly ambience: AmbienceVoice;
  readonly ui: UiSounds;
  /** Listener state (read by stats()). */
  inside = 0;
  distance = 0;
  private pan = 0;
  private pitch = 1;
  private profile: EngineProfile;
  private control: EngineControl;
  private readonly levels = createTyreLevels();
  private readonly mix = createMixGains();
  private readonly persp: EnginePerspective = { exhaust: 1, intake: 0.4, mech: 0.3 };
  private readonly rel = new Vector3();
  private readonly inv = new Quaternion();
  private readonly carCam = new Vector3();

  constructor(readonly ac: BaseAudioContext, worklet: boolean, profile: EngineProfile, events: EventBus | null, doc: Document | null, initial: FrameContext) {
    this.profile = profile;
    this.control = new EngineControl(profile.idleRpm, profile.redline);
    const bank = createNoiseBank(ac);
    this.mixer = new Mixer(ac);
    this.mixer.setMix(mixGains(initial.settings.value.volume, initial.mode, this.mix), 0.01);
    this.engine = new EngineVoice(ac, this.mixer.engineIn, worklet, profile, bank.white);
    this.tyres = new TyreVoice(ac, bank, this.mixer.effectsIn);
    this.wind = new WindVoice(ac, bank, this.mixer.effectsIn, this.mixer.interiorIn);
    this.impacts = new ImpactVoice(ac, this.mixer.effectsIn);
    this.ambience = new AmbienceVoice(ac, bank, this.mixer.ambienceIn);
    this.ui = new UiSounds(ac, this.mixer.uiIn, events, doc);
  }

  get profileId(): string { return this.profile.id; }

  setProfile(p: EngineProfile): void {
    if (p === this.profile) return;
    this.profile = p;
    this.control = new EngineControl(p.idleRpm, p.redline);
    this.engine.setProfile(p);
  }

  /** Teleport, fast travel, reset: forget motion history (no crash, no shift cut). */
  resetMotion(): void {
    this.impacts.reset();
    this.control.reset();
  }

  frame(c: FrameContext, state: VehicleState, dtIn: number): void {
    const dt = dtIn > 0 ? Math.min(dtIn, 0.1) : 0;
    // listener perspective: camera relative to the car (cabin box in model space: +Z front, +X left)
    const cam = c.camera.position;
    const rel = this.rel.copy(cam).sub(state.position);
    const distance = rel.length();
    this.distance = distance;
    rel.applyQuaternion(this.inv.copy(state.quaternion).invert());
    const inCabin = Math.abs(rel.x) < 0.78 && rel.z > -1.4 && rel.z < 0.38 && rel.y > 0.2 && rel.y < 1.32 ? 1 : 0;
    this.inside = dt > 0 ? damp(this.inside, inCabin, 14, dt) : inCabin;
    const inside = this.inside;
    const cc = this.carCam.copy(state.position).applyMatrix4(c.camera.matrixWorldInverse);
    const pn = distance > 0.5 ? clamp(cc.x / Math.max(1, Math.hypot(cc.x, cc.z)), -1, 1) : 0;
    this.pan = dt > 0 ? damp(this.pan, pn, 10, dt) : pn;
    const front = clamp(rel.z / 3, -1, 1), fr = front > 0 ? front : 0;
    const persp = this.persp;
    persp.exhaust = (1 - 0.4 * fr) * (1 - inside) + 0.5 * inside;
    persp.intake = (0.35 + 0.55 * fr) * (1 - inside) + 0.85 * inside;
    persp.mech = (0.25 + 0.45 * fr) * (1 - inside) + 0.8 * inside;
    // Doppler for detached cameras (cinematic, photo): radial speed of the car away from the camera
    let pTarget = 1;
    if (distance > 12) {
      const v = state.velocity, p = state.position;
      const vr = ((p.x - cam.x) * v.x + (p.y - cam.y) * v.y + (p.z - cam.z) * v.z) / distance;
      pTarget = clamp(343 / (343 + (Number.isFinite(vr) ? vr : 0)), 0.8, 1.25);
    }
    this.pitch = dt > 0 ? damp(this.pitch, pTarget, 6, dt) : pTarget;

    const ep = this.control.update(state, dt);
    ep.pitch = this.pitch;
    this.engine.update(ep, persp, this.profile.redline);
    this.tyres.update(tyreLevels(state, this.levels), dt);
    this.wind.update(Number.isFinite(state.speed) ? state.speed : 0, inside, dt);
    if (c.mode === 'drive') this.impacts.update(state, dt);
    this.ambience.update(c, dt);
    this.mixer.setMix(mixGains(c.settings.value.volume, c.mode, this.mix), c.mode === 'drive' ? 0.08 : 0.2);
    this.mixer.setPerspective(inside, distance, this.pan);
  }

  applyVolumes(c: FrameContext): void {
    this.mixer.setMix(mixGains(c.settings.value.volume, c.mode, this.mix), 0.03);
  }

  dispose(): void {
    this.ui.dispose();
    this.engine.dispose();
  }
}

/** Load the engine worklet into a context; false (fallback engine) if it can't. */
export async function loadEngineWorklet(ac: BaseAudioContext): Promise<boolean> {
  try {
    if (!ac.audioWorklet) return false;
    await ac.audioWorklet.addModule(workletUrl);
    return true;
  } catch (e) {
    console.warn('[audio] engine worklet failed to load; using the fallback engine', e);
    return false;
  }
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
  let graph: AudioGraph | null = null;
  let building: Promise<void> | null = null;
  let hiddenSuspend = false;
  let warned = false;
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

  // Car changes (garage) swap the engine profile; teleports must not sound like crashes.
  offs.push(ctx.events.on('car:changed' as never, ((e: { id: string }) => graph?.setProfile(engineProfile(e.id))) as never));
  offs.push(ctx.events.on('fasttravel', () => graph?.resetMotion()));
  offs.push(ctx.events.on('traffic:contact' as never, ((e: { impulse: number }) => graph?.impacts.hit(impactStrength(e.impulse))) as never));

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
        ac = new Ctor({ latencyHint: 'interactive' }); // created synchronously inside the user gesture
      }
      const context = ac;
      const resumed = context.resume().catch(() => undefined);
      hiddenSuspend = false;
      if (!building) {
        building = (async () => {
          const worklet = await loadEngineWorklet(context);
          graph = new AudioGraph(context, worklet, engineProfile(carId(ctx)), ctx.events, doc, ctx);
        })();
      }
      await building;
      await resumed;
      graph?.mixer.fade(1, 0.05);
    },

    suspend() {
      if (!ac) return;
      hiddenSuspend = !!(doc && doc.hidden);
      graph?.mixer.fade(0, 0.01);
      ac.suspend().catch(() => undefined);
    },

    updateAudio(c: GameContext, state: VehicleState, _input: InputState) {
      const g = graph;
      if (!g || !ac || ac.state !== 'running') return;
      const id = carId(c);
      if (id && id !== g.profileId) g.setProfile(engineProfile(id));
      g.frame(c, state, c.time.dt);
    },

    applySettings(c: GameContext) {
      graph?.applyVolumes(c);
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
      return { state: ac ? ac.state : 'none', engine: graph ? graph.engine.mode : 'none', peak, rms, inside: graph?.inside ?? 0, distance: graph?.distance ?? 0 };
    },

    dispose() {
      for (const off of offs) off();
      offs.length = 0;
      graph?.dispose();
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
    dbg.audioRender = async (seconds?: number) => (await import('./audioScenario')).renderScenario(ctx, seconds);
  }
  return system;
}

function carId(c: Pick<GameContext, 'settings'>): string | undefined {
  const v = (c.settings.value as { car?: unknown }).car;
  return typeof v === 'string' ? v : undefined;
}
