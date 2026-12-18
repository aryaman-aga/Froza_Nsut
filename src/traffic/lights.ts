/**
 * Traffic car lamps: emissive levels from a car's flags (plan Task 17b: headlights 4, tail 0.6 when the
 * headlights are on, brake 3, indicators blinking at 1.5 Hz with 55 % duty, hazards on both sides).
 * Levels are display-referred: 1 ≈ a white surface in full light after exposure. The render core keeps the
 * scene pre-exposed (src/render/atmosphere.ts), so levels go into the shader as they are (LAMP_EXPOSURE_SCALE).
 * Owner: Task 17b.
 */
import type { TrafficCarView } from '../core/contracts';

export const LAMP_LEVELS = { head: 4, tail: 0.6, brake: 3, indicator: 2.5 } as const;
/** Blink frequency (Hz) and the fraction of each period the lamp is lit. */
export const BLINK_HZ = 1.5;
export const BLINK_DUTY = 0.55;
/** Multiplier from display-referred levels to scene radiance (1 while the scene is pre-exposed). */
export const LAMP_EXPOSURE_SCALE = 1;

/** Lamp channel per vertex (light node of the traffic model). */
export const enum LampChannel { None = 0, Head = 1, Tail = 2, Brake = 3, Left = 4, Right = 5 }

/** Light node name → channel (architecture §6 car node names, plan Tasks 16a-d). */
export const LAMP_NODES: Readonly<Record<string, LampChannel>> = {
  Headlights: LampChannel.Head,
  Taillights: LampChannel.Tail,
  BrakeLights: LampChannel.Brake,
  IndicatorsLeft: LampChannel.Left,
  IndicatorsRight: LampChannel.Right,
};

/** Lamp colours (linear-ish, max component 1) when a model leaves its emissive colour black. */
export const LAMP_COLORS: Readonly<Record<number, readonly [number, number, number]>> = {
  [LampChannel.Head]: [1, 0.93, 0.82],
  [LampChannel.Tail]: [1, 0.02, 0.01],
  [LampChannel.Brake]: [1, 0.015, 0.008],
  [LampChannel.Left]: [1, 0.36, 0.0],
  [LampChannel.Right]: [1, 0.36, 0.0],
};

export interface LightLevels { head: number; tail: number; brake: number; left: number; right: number }

/** Per-car phase offset so indicators of different cars don't blink in step (0 for id 0). */
export function blinkPhase(id: number): number {
  const v = (Math.abs(id) * 0.6180339887498949) % 1;
  return Number.isFinite(v) ? v : 0;
}

/** True while an indicator is lit at time t (s). */
export function blinkOn(timeSeconds: number, phase = 0): boolean {
  const t = Number.isFinite(timeSeconds) ? timeSeconds : 0;
  let f = (t * BLINK_HZ + phase) % 1;
  if (f < 0) f += 1;
  return f < BLINK_DUTY;
}

const shared: LightLevels = { head: 0, tail: 0, brake: 0, left: 0, right: 0 };

/**
 * Emissive levels for a car at time t. Writes into `out` (default: a shared scratch object, valid until the
 * next call) so the per-frame path doesn't allocate.
 */
export function lightState(view: Pick<TrafficCarView, 'id' | 'brake' | 'indicator' | 'hazard' | 'headlights'>, timeSeconds: number, out: LightLevels = shared): LightLevels {
  const lit = blinkOn(timeSeconds, blinkPhase(view.id));
  const left = view.hazard || view.indicator === -1;
  const right = view.hazard || view.indicator === 1;
  out.head = view.headlights ? LAMP_LEVELS.head : 0;
  out.tail = view.headlights ? LAMP_LEVELS.tail : 0;
  out.brake = view.brake ? LAMP_LEVELS.brake : 0;
  out.left = left && lit ? LAMP_LEVELS.indicator : 0;
  out.right = right && lit ? LAMP_LEVELS.indicator : 0;
  return out;
}
