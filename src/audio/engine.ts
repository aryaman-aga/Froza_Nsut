/**
 * Engine sound control: pure mappings from the vehicle state to the synthesiser's parameters, and the
 * Web Audio voice (AudioWorklet running EngineDsp, or a native-node fallback). Owner: Task 13.
 */
import type { VehicleState } from '../core/contracts';
import { clamp, smoothstep } from '../core/math';
import { defaultEngineParams, type EngineDspParams } from './engineDsp';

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
