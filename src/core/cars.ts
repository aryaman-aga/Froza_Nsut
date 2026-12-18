/**
 * The five cars (design addendum 2026-12-18): fixed facts shared by physics, visuals, traffic, audio and the garage.
 * Data lives in cars.json so the Blender builds read the same numbers. Owner: integrator.
 */
import data from './cars.json';
import type { CarId, CarInfo } from './contracts';

export const CAR_IDS: readonly CarId[] = ['ravelle_gt', 'pica_sprint', 'varne_touring', 'gams_4x4', 'alcina_1600'];

export const CARS: Readonly<Record<CarId, CarInfo>> = Object.fromEntries(
  CAR_IDS.map((id) => [id, { id, ...(data.cars as Record<string, Omit<CarInfo, 'id'>>)[id] }]),
) as Record<CarId, CarInfo>;

export const DEFAULT_CAR: CarId = 'ravelle_gt';

export function isCarId(v: unknown): v is CarId {
  return typeof v === 'string' && (CAR_IDS as readonly string[]).includes(v);
}

/** Wheel centre positions in model space at rest (FL, FR, RL, RR; left = +X). */
export function wheelPositions(c: CarInfo): [number, number, number][] {
  const zf = c.wheelbase / 2, r = c.wheelRadius;
  return [[c.trackFront / 2, r, zf], [-c.trackFront / 2, r, zf], [c.trackRear / 2, r, -zf], [-c.trackRear / 2, r, -zf]];
}

/** Traffic paint mix (sRGB hex, relative weights): mostly white, black, greys and silver, as on real roads. */
export const TRAFFIC_PAINTS: readonly { hex: number; weight: number }[] = [
  { hex: 0xf1f1ee, weight: 0.24 }, // white
  { hex: 0x15161a, weight: 0.2 },  // black
  { hex: 0x5c6066, weight: 0.17 }, // dark grey
  { hex: 0xa8acb1, weight: 0.13 }, // silver
  { hex: 0x203b6a, weight: 0.08 }, // dark blue
  { hex: 0x8d1c1c, weight: 0.06 }, // red
  { hex: 0x2e4a37, weight: 0.04 }, // green
  { hex: 0x6f5439, weight: 0.03 }, // brown
  { hex: 0xc8b27e, weight: 0.03 }, // beige
  { hex: 0x2c6e8e, weight: 0.02 }, // teal
];
/** Period colours for the 1960s Alcina in traffic. */
export const CLASSIC_PAINTS: readonly { hex: number; weight: number }[] = [
  { hex: 0xe9e0c8, weight: 0.3 },  // cream
  { hex: 0x9cc3d8, weight: 0.2 },  // pale blue
  { hex: 0x9b2420, weight: 0.2 },  // red
  { hex: 0x2f4d3a, weight: 0.15 }, // racing green
  { hex: 0xd9c27a, weight: 0.15 }, // ochre
];
