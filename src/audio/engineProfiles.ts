/**
 * Engine sound profiles, one per car (design addendum 2026-12-18: each car has its own engine sound).
 * Data only (imported inside the AudioWorklet). Owner: Task 13.
 *
 * Every engine is a four-stroke with evenly spaced firings (720°/cylinders of crank); what differs is how
 * the pulses are grouped into exhaust banks, the pulse shape (a turbine smooths pulses), the pipes and
 * muffler, the intake and the mechanical noise. Numbers are physical where they can be: pipe lengths in
 * metres, resonances in Hz, pulse widths as crank-angle constants (tau = k / rpm seconds).
 */

export interface EngineProfile {
  id: string;
  cylinders: number;
  /** Exhaust bank (0 left, 1 right) of each firing slot, in firing order. */
  banks: readonly number[];
  /** Per-cylinder pressure spread (firing order). */
  cylGain: readonly number[];
  idleRpm: number;
  redline: number;
  /** Header and main pipe lengths per side (m); reflections at their open ends; X-pipe crossover 0..0.5. */
  headerLen: readonly [number, number];
  pipeLen: readonly [number, number];
  headerReflect: number;
  pipeReflect: number;
  xpipe: number;
  /** Muffler low-pass per side (Hz) and Q; boom chamber (Hz, dB); tailpipe high-pass (Hz). */
  mufflerHz: readonly [number, number];
  mufflerQ: number;
  boomHz: number;
  boomDb: number;
  tailHz: number;
  /** Blowdown pulse attack/decay as crank constants (tau = k / rpm s). */
  pulseAttack: number;
  pulseDecay: number;
  /** Turbulent rasp amount, wave-steepening drive, cycle-to-cycle variation at idle. */
  rasp: number;
  drive: number;
  jitter: number;
  /** Intake: airbox and runner resonances (Hz), level, throttle hiss centre (Hz) and level. */
  airboxHz: number;
  runnerHz: number;
  intakeGain: number;
  hissHz: number;
  hissGain: number;
  /** Mechanical: valvetrain tick level, timing drive whine order and level. */
  tick: number;
  whineOrder: number;
  whine: number;
  /** Turbocharger (whistle band in Hz at full boost, level) or null. */
  turbo: { whistleHz: number; gain: number; blowOff: number } | null;
  /** Output gain (normalises full load at the redline to ~0.5 peak). */
  gain: number;
}

/** Ravelle GT: front-mid cross-plane V8, 500 hp, firing order 1-8-7-2-6-5-4-3 (odd cylinders left). */
export const RAVELLE_V8: EngineProfile = {
  id: 'ravelle_gt', cylinders: 8, banks: [0, 1, 0, 1, 1, 0, 1, 0],
  cylGain: [1.0, 0.94, 1.05, 0.97, 1.03, 0.95, 1.06, 0.98],
  idleRpm: 850, redline: 7400,
  headerLen: [0.82, 0.97], pipeLen: [2.35, 2.75], headerReflect: -0.32, pipeReflect: -0.46, xpipe: 0.28,
  mufflerHz: [1100, 1000], mufflerQ: 1.0, boomHz: 95, boomDb: 5, tailHz: 48,
  pulseAttack: 1.2, pulseDecay: 5.0, rasp: 1.15, drive: 2.2, jitter: 0.11,
  airboxHz: 165, runnerHz: 540, intakeGain: 1, hissHz: 1900, hissGain: 0.9,
  tick: 1, whineOrder: 26, whine: 1, turbo: null, gain: 0.14,
};

/** Pica Sprint: 2.0 l turbo inline-4 hot hatch; one manifold (4-2-1), smoothed by the turbine. */
export const PICA_I4T: EngineProfile = {
  id: 'pica_sprint', cylinders: 4, banks: [0, 0, 0, 0], cylGain: [1.0, 0.96, 1.03, 0.98],
  idleRpm: 800, redline: 6800,
  headerLen: [0.62, 0.62], pipeLen: [3.1, 3.1], headerReflect: -0.25, pipeReflect: -0.42, xpipe: 0.5,
  mufflerHz: [640, 640], mufflerQ: 0.95, boomHz: 112, boomDb: 4, tailHz: 60,
  pulseAttack: 2.2, pulseDecay: 7.0, rasp: 0.55, drive: 1.6, jitter: 0.07,
  airboxHz: 210, runnerHz: 620, intakeGain: 0.8, hissHz: 2600, hissGain: 1.1,
  tick: 0.8, whineOrder: 24, whine: 0.8, turbo: { whistleHz: 7200, gain: 0.010, blowOff: 0.6 }, gain: 0.2,
};

/** Varne Touring: 2.5 l turbo inline-5 estate; the 144° firing gives its warble. */
export const VARNE_I5T: EngineProfile = {
  id: 'varne_touring', cylinders: 5, banks: [0, 0, 0, 0, 0], cylGain: [1.0, 0.95, 1.04, 0.97, 1.02],
  idleRpm: 780, redline: 6900,
  headerLen: [0.74, 0.74], pipeLen: [3.4, 3.4], headerReflect: -0.3, pipeReflect: -0.45, xpipe: 0.5,
  mufflerHz: [700, 700], mufflerQ: 1.0, boomHz: 88, boomDb: 4.5, tailHz: 50,
  pulseAttack: 1.8, pulseDecay: 6.0, rasp: 0.8, drive: 1.9, jitter: 0.08,
  airboxHz: 180, runnerHz: 560, intakeGain: 0.9, hissHz: 2300, hissGain: 1.0,
  tick: 0.9, whineOrder: 25, whine: 0.9, turbo: { whistleHz: 6400, gain: 0.008, blowOff: 0.5 }, gain: 0.2,
};

/** Gams 4x4: 3.5 l naturally aspirated 60° V6, alternating banks; long pipes and a deep boom. */
export const GAMS_V6: EngineProfile = {
  id: 'gams_4x4', cylinders: 6, banks: [0, 1, 0, 1, 0, 1], cylGain: [1.0, 0.96, 1.04, 0.97, 1.03, 0.98],
  idleRpm: 720, redline: 6200,
  headerLen: [0.9, 1.05], pipeLen: [3.0, 3.3], headerReflect: -0.3, pipeReflect: -0.5, xpipe: 0.35,
  mufflerHz: [560, 520], mufflerQ: 1.1, boomHz: 78, boomDb: 6, tailHz: 42,
  pulseAttack: 1.5, pulseDecay: 6.0, rasp: 0.7, drive: 1.8, jitter: 0.09,
  airboxHz: 140, runnerHz: 480, intakeGain: 0.9, hissHz: 1700, hissGain: 0.8,
  tick: 0.9, whineOrder: 22, whine: 0.9, turbo: null, gain: 0.19,
};

/** Alcina 1600: 1960s 1.6 l twin-cam inline-4 on twin carburettors; rorty intake, straight-through silencer. */
export const ALCINA_I4: EngineProfile = {
  id: 'alcina_1600', cylinders: 4, banks: [0, 0, 0, 0], cylGain: [1.0, 0.93, 1.06, 0.96],
  idleRpm: 950, redline: 7000,
  headerLen: [0.7, 0.7], pipeLen: [2.6, 2.6], headerReflect: -0.38, pipeReflect: -0.5, xpipe: 0.5,
  mufflerHz: [1350, 1350], mufflerQ: 1.25, boomHz: 120, boomDb: 3, tailHz: 70,
  pulseAttack: 1.0, pulseDecay: 4.2, rasp: 1.2, drive: 2.6, jitter: 0.14,
  airboxHz: 260, runnerHz: 780, intakeGain: 1.8, hissHz: 1500, hissGain: 1.3,
  tick: 1.8, whineOrder: 30, whine: 1.4, turbo: null, gain: 0.2,
};

export const ENGINE_PROFILES: Readonly<Record<string, EngineProfile>> = {
  ravelle_gt: RAVELLE_V8,
  pica_sprint: PICA_I4T,
  varne_touring: VARNE_I5T,
  gams_4x4: GAMS_V6,
  alcina_1600: ALCINA_I4,
};

export function engineProfile(id: string | null | undefined): EngineProfile {
  return (id && ENGINE_PROFILES[id]) || RAVELLE_V8;
}
