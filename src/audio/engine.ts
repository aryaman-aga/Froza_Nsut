/**
 * Engine sound control: pure mappings from the vehicle state to the synthesiser's parameters, and the
 * Web Audio voice (AudioWorklet running EngineDsp, or a native-node fallback). Owner: Task 13.
 */
import type { VehicleState } from '../core/contracts';
import { clamp, smoothstep } from '../core/math';
import { defaultEngineParams, type EngineDspParams } from './engineDsp';
import type { EngineProfile } from './engineProfiles';

/** Ravelle GT engine (plan Task 10 numbers): 4.0 l-class cross-plane V8. */
export const ENGINE = { cylinders: 8, idleRpm: 850, redline: 7400 } as const;

/** Firing frequency (Hz) of a four-stroke engine: cylinders/2 firings per revolution (V8: rpm/60 x 4). */
export function firingFrequency(rpm: number, cylinders: number = ENGINE.cylinders): number {
  return rpm > 0 && Number.isFinite(rpm) ? (rpm / 60) * (cylinders / 2) : 0;
}

export interface LoadMix {
  /** Effective load 0..1: throttle, or the combustion that holds idle. */
  load: number;
  /** Equal-power crossfade gains: on-load (combustion) and off-load layers. */
  on: number;
  off: number;
  /** Overrun 0..1: off-load above idle (fuel cut, engine braking, crackle territory). */
  overrun: number;
}

/** Load that holds idle with the throttle closed (fades out above idle). */
const IDLE_LOAD = 0.3;

/** On-load/off-load crossfade by throttle (equal power) and the overrun amount. */
export function engineLoadMix(throttle: number, rpm: number, out: LoadMix = { load: 0, on: 0, off: 1, overrun: 0 }, idleRpm: number = ENGINE.idleRpm): LoadMix {
  const t = Number.isFinite(throttle) ? clamp(throttle, 0, 1) : 0;
  const idleHold = IDLE_LOAD * (1 - smoothstep(idleRpm + 150, idleRpm + 900, rpm));
  const load = t > idleHold ? t : idleHold;
  const on = Math.sin(load * Math.PI * 0.5);
  const off = Math.sqrt(Math.max(0, 1 - on * on));
  out.load = load;
  out.on = on;
  out.off = off;
  out.overrun = off * smoothstep(idleRpm + 300, idleRpm + 1200, rpm);
  return out;
}

/**
 * Turns the vehicle state into synthesiser parameters, frame by frame: load mix, shift cuts (from gear
 * changes), downshift blips, rev-limiter stutter and lift-off crackle. Pure (no Web Audio), allocation-free.
 */
export class EngineControl {
  readonly params: EngineDspParams = defaultEngineParams();
  readonly mix: LoadMix = { load: 0, on: 0, off: 1, overrun: 0 };
  private lastGear = 0;
  private cutTimer = 0;
  private blipTimer = 0;
  private crackle = 0;
  private recentThrottle = 0; // max throttle over the last ~0.4 s
  private limiterHold = 0;
  private started = false;

  constructor(private readonly idleRpm: number = ENGINE.idleRpm, private readonly redline: number = ENGINE.redline) {}

  update(state: VehicleState, dt: number): EngineDspParams {
    const p = this.params;
    const d = dt > 0 && Number.isFinite(dt) ? Math.min(dt, 0.1) : 0;
    const rpm = Number.isFinite(state.rpm) ? Math.max(0, state.rpm) : 0;
    const thr = Number.isFinite(state.throttle) ? clamp(state.throttle, 0, 1) : 0;
    if (!this.started) { this.started = true; this.lastGear = state.gear; }

    // Gear changes: an upshift under load cuts ignition briefly (and ends with a pop); a downshift blips.
    if (state.gear !== this.lastGear) {
      if (state.gear > this.lastGear && this.lastGear > 0 && thr > 0.25) { this.cutTimer = 0.09; this.crackle = Math.max(this.crackle, 0.35 * thr); }
      else if (state.gear < this.lastGear && state.gear > 0) this.blipTimer = 0.16;
      this.lastGear = state.gear;
    }
    this.cutTimer = Math.max(0, this.cutTimer - d);
    this.blipTimer = Math.max(0, this.blipTimer - d);

    // Lift-off at high rpm: crackle that decays over ~1.5 s.
    this.recentThrottle = Math.max(thr, this.recentThrottle - d * 2.5);
    if (thr < 0.08 && this.recentThrottle > 0.6 && rpm > 3200) this.crackle = Math.max(this.crackle, 0.4 + 0.6 * smoothstep(3200, 6500, rpm));
    this.crackle = Math.max(0, this.crackle - d * 0.7);
    if (thr > 0.3) this.crackle *= Math.exp(-d * 8); // back on the throttle: combustion resumes in the cylinders

    // Rev limiter: at the redline with the throttle open.
    const atLimiter = thr > 0.7 && rpm >= this.redline - 60;
    this.limiterHold = atLimiter ? 0.12 : Math.max(0, this.limiterHold - d);

    const blipThrottle = this.blipTimer > 0 ? 0.75 : 0;
    const effThrottle = Math.max(thr, blipThrottle);
    const cutting = this.cutTimer > 0;
    engineLoadMix(cutting ? 0 : effThrottle, rpm, this.mix, this.idleRpm);
    const stalled = rpm < 250 || state.inWater && rpm < this.idleRpm * 0.5;

    p.rpm = stalled ? 0 : rpm;
    p.load = this.mix.load;
    p.overrun = this.mix.overrun;
    p.throttle = cutting ? 0 : effThrottle;
    p.cut = cutting ? 1 : 0;
    p.limiter = this.limiterHold > 0 ? 1 : 0;
    p.crackle = this.crackle;
    return p;
  }

  reset(): void {
    this.started = false;
    this.cutTimer = this.blipTimer = this.crackle = this.recentThrottle = this.limiterHold = 0;
  }
}

/* ------------------------------------------------------------------ */
/* Web Audio voice                                                      */
/* ------------------------------------------------------------------ */

type P = { p: AudioParam; v: number };
const param = (p: AudioParam): P => ({ p, v: p.value });
function set(x: P, v: number, t: number, tc: number): void {
  if (Math.abs(v - x.v) < 1e-4) return;
  x.v = v;
  if (tc <= 0) x.p.setValueAtTime(v, t);
  else x.p.setTargetAtTime(v, t, tc);
}

/** How much of each engine source reaches the listener (camera position around/inside the car). */
export interface EnginePerspective { exhaust: number; intake: number; mech: number }

/**
 * The engine voice: the "tarnwald-engine" AudioWorklet when it loaded, otherwise a native-node fallback
 * (a PeriodicWave of the engine orders through a muffler filter, with noise rasp): poorer, but never silent.
 */
export class EngineVoice {
  readonly mode: 'worklet' | 'fallback';
  private readonly node: AudioWorkletNode | null = null;
  private readonly wp: P[] = [];
  private readonly exG: P;
  private readonly inG: P;
  private readonly meG: P;
  // fallback
  private fbOsc: OscillatorNode | null = null;
  private fbFreq: P | null = null;
  private fbGain: P | null = null;
  private fbRasp: P | null = null;
  private fbIntake: P | null = null;
  private fbCyl = 8;

  constructor(private readonly ac: BaseAudioContext, out: AudioNode, worklet: boolean, profile: EngineProfile, rasp: AudioBuffer) {
    const ex = ac.createGain(), inn = ac.createGain(), me = ac.createGain();
    ex.connect(out); inn.connect(out); me.connect(out);
    this.exG = param(ex.gain); this.inG = param(inn.gain); this.meG = param(me.gain);
    let mode: 'worklet' | 'fallback' = 'fallback';
    if (worklet) {
      try {
        const node = new AudioWorkletNode(ac, 'tarnwald-engine', { numberOfInputs: 0, numberOfOutputs: 3, outputChannelCount: [2, 1, 1] });
        node.connect(ex, 0); node.connect(inn, 1); node.connect(me, 2);
        node.port.postMessage({ profile: profile.id });
        for (const name of ENGINE_PARAM_NAMES) this.wp.push(param(node.parameters.get(name)!));
        this.node = node;
        mode = 'worklet';
      } catch (e) {
        console.warn('[audio] engine worklet node failed; using the fallback engine', e);
      }
    }
    if (mode === 'fallback') this.buildFallback(profile, ex, inn, rasp);
    this.mode = mode;
  }

  private buildFallback(profile: EngineProfile, ex: AudioNode, inn: AudioNode, rasp: AudioBuffer): void {
    const ac = this.ac;
    this.fbCyl = profile.cylinders;
    const N = 64, real = new Float32Array(N + 1), imag = new Float32Array(N + 1);
    let seed = 12345;
    for (let k = 1; k <= N; k++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const firing = k % profile.cylinders === 0;
      const a = firing ? 1 / Math.pow(k / profile.cylinders, 0.85) : 0.14 / (1 + k / 14);
      const ph = (seed / 4294967296) * 2 * Math.PI;
      real[k] = a * Math.cos(ph); imag[k] = a * Math.sin(ph);
    }
    const osc = ac.createOscillator();
    osc.setPeriodicWave(ac.createPeriodicWave(real, imag, { disableNormalization: false }));
    osc.frequency.value = profile.idleRpm / 120;
    const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = profile.mufflerHz[0]; lp.Q.value = profile.mufflerQ;
    const boom = ac.createBiquadFilter(); boom.type = 'peaking'; boom.frequency.value = profile.boomHz; boom.Q.value = 1.4; boom.gain.value = profile.boomDb;
    const g = ac.createGain(); g.gain.value = 0.1;
    osc.connect(lp); lp.connect(boom); boom.connect(g); g.connect(ex);
    const n = ac.createBufferSource(); n.buffer = rasp; n.loop = true;
    const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.7;
    const rg = ac.createGain(); rg.gain.value = 0;
    n.connect(bp); bp.connect(rg); rg.connect(ex);
    const ib = ac.createBiquadFilter(); ib.type = 'bandpass'; ib.frequency.value = profile.airboxHz; ib.Q.value = 1.6;
    const ig = ac.createGain(); ig.gain.value = 0;
    osc.connect(ib); ib.connect(ig); ig.connect(inn);
    osc.start(); n.start();
    this.fbOsc = osc;
    this.fbFreq = param(osc.frequency); this.fbGain = param(g.gain); this.fbRasp = param(rg.gain); this.fbIntake = param(ig.gain);
  }

  /** Swap the engine profile (garage car change). The fallback keeps its waveform. */
  setProfile(profile: EngineProfile): void {
    this.node?.port.postMessage({ profile: profile.id });
  }

  update(p: EngineDspParams, persp: EnginePerspective, redline: number): void {
    const t = this.ac.currentTime;
    set(this.exG, persp.exhaust, t, 0.05);
    set(this.inG, persp.intake, t, 0.05);
    set(this.meG, persp.mech, t, 0.05);
    if (this.node) {
      const w = this.wp;
      set(w[0], p.rpm, t, 0.012);
      set(w[1], p.load, t, 0.03);
      set(w[2], p.overrun, t, 0.05);
      set(w[3], p.cut, t, 0);
      set(w[4], p.limiter, t, 0);
      set(w[5], p.crackle, t, 0.05);
      set(w[6], p.throttle, t, 0.03);
      set(w[7], p.pitch, t, 0.05);
    } else if (this.fbFreq) {
      const rpmN = p.rpm / redline;
      set(this.fbFreq, Math.max(1, p.rpm * p.pitch / 120), t, 0.012);
      set(this.fbGain!, p.rpm > 250 ? (0.05 + 0.25 * p.load) * (0.4 + rpmN) * (1 - 0.9 * p.cut) : 0, t, 0.03);
      set(this.fbRasp!, p.rpm > 250 ? 0.05 * p.load * rpmN : 0, t, 0.03);
      set(this.fbIntake!, p.rpm > 250 ? 0.15 * p.throttle * (0.3 + rpmN) : 0, t, 0.03);
    }
  }

  dispose(): void {
    try { this.node?.port.postMessage('stop'); this.node?.disconnect(); } catch { /* closed */ }
    try { this.fbOsc?.stop(); } catch { /* not started */ }
  }
}

const ENGINE_PARAM_NAMES = ['rpm', 'load', 'overrun', 'cut', 'limiter', 'crackle', 'throttle', 'pitch'] as const;
