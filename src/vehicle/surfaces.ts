/**
 * Surface physics table: grip, rolling resistance, bumpiness and tyre-curve shape per `Surface`.
 * Owner: Task 10. Pure TypeScript, no allocations in queries.
 *
 * Loose surfaces (gravel, dirt, grass, sand, snow ...) peak at larger slip and keep most of their grip past the
 * peak (the tyre ploughs instead of skating), which is what makes gravel slides controllable.
 */
import { Surface } from '../core/contracts';

export interface SurfacePhysics {
  /** Peak friction coefficient of the surface (design table). */
  mu: number;
  /** Rolling resistance coefficient (force = crr · load). */
  crr: number;
  /** Bump amplitude (m) and wavelength (m) of the procedural road/terrain roughness felt by the suspension. */
  bump: number;
  bumpWave: number;
  /** 0 = sealed (asphalt), 1 = fully loose (deep gravel, sand). Shapes the tyre curve. */
  loose: number;
}

const S = (mu: number, crr: number, bump: number, bumpWave: number, loose: number): SurfacePhysics => ({ mu, crr, bump, bumpWave, loose });

/** Indexed by `Surface` (0..12). Grip values from the plan (Task 10 "surface μ"). */
export const SURFACES: readonly SurfacePhysics[] = [
  /* Asphalt     */ S(1.05, 0.012, 0.000, 2.0, 0.0),
  /* AsphaltOld  */ S(0.95, 0.013, 0.004, 1.6, 0.0),
  /* Cobble      */ S(0.85, 0.016, 0.006, 0.45, 0.1),
  /* Gravel      */ S(0.70, 0.030, 0.012, 1.3, 0.8),
  /* Dirt        */ S(0.65, 0.035, 0.018, 2.2, 0.7),
  /* Grass       */ S(0.55, 0.050, 0.020, 1.8, 0.6),
  /* ForestFloor */ S(0.55, 0.060, 0.028, 1.5, 0.7),
  /* Rock        */ S(0.80, 0.020, 0.028, 1.1, 0.2),
  /* Scree       */ S(0.60, 0.050, 0.026, 0.9, 0.9),
  /* Snow        */ S(0.35, 0.040, 0.010, 2.5, 0.6),
  /* Beach       */ S(0.50, 0.100, 0.012, 2.0, 1.0),
  /* Field       */ S(0.60, 0.070, 0.024, 1.7, 0.7),
  /* Water       */ S(0.40, 0.150, 0.010, 3.0, 1.0),
];

export function surfacePhysics(s: Surface | number): SurfacePhysics {
  return SURFACES[s] ?? SURFACES[Surface.Grass];
}

/** True for surfaces where tyres crunch and spray (audio/visual hint). */
export function isLoose(s: Surface | number): boolean {
  return surfacePhysics(s).loose >= 0.5;
}

/* ---------------- smooth procedural roughness ---------------- */

function lattice(ix: number, iz: number): number {
  let h = (Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iz | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * 2 - 1;
}

/** Smooth value noise in [-1, 1] (C1 continuous: no steps for the suspension to hit). */
export function valueNoise(x: number, z: number): number {
  const fx = Math.floor(x), fz = Math.floor(z);
  const tx = x - fx, tz = z - fz;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const a = lattice(fx, fz), b = lattice(fx + 1, fz), c = lattice(fx, fz + 1), d = lattice(fx + 1, fz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** Roughness height (m) added to the ground under a wheel: two octaves of value noise scaled per surface. */
export function bumpHeight(x: number, z: number, s: Surface | number): number {
  const p = surfacePhysics(s);
  if (p.bump <= 0) return 0;
  const k = 1 / p.bumpWave;
  return p.bump * (0.7 * valueNoise(x * k, z * k) + 0.3 * valueNoise(x * k * 2.7 + 17.3, z * k * 2.7 - 5.1));
}
