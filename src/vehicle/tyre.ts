/**
 * Tyre model: Pacejka-style Magic Formula curves combined by normalised slip (friction ellipse), with load
 * sensitivity and per-surface curve shapes. Owner: Task 10.
 *
 * Normalised slips: κn = κ / κpeak, αn = tan α / tan αpeak, ρ = |(κn, αn)|. Each curve peaks at ρ = 1:
 *   S(ρ) = sin(C · atan(B ρ)),  B = tan(π / 2C)
 * Combined forces: Fx = μx Fz S_x(ρ) κn/ρ,  Fy = -μy Fz S_y(ρ) αn/ρ  (Fy opposes the lateral slip velocity).
 *
 * The wheel spin is integrated implicitly by the caller using the secant stiffness
 *   G = μx Fz S_x(ρ)/(ρ κpeak)   (N per unit slip ratio),
 * so the stiff wheel/tyre coupling is stable at 240 Hz at any speed.
 */
import type { VehicleParams } from './spec';
import { SURFACES } from './surfaces';

/** Per-surface tyre constants (precomputed once per vehicle). */
export interface TyreSurface {
  muX: number;          // peak longitudinal / lateral friction (surface μ × tyre factors)
  muY: number;
  kappaPeak: number;
  tanAlphaPeak: number;
  alphaPeak: number;
  bx: number; cx: number; slopeX: number;  // B, C and dS/dρ at 0
  by: number; cy: number; slopeY: number;
  crr: number;
  loose: number;
}

export function buildTyreTable(p: VehicleParams): TyreSurface[] {
  const t = p.tyre;
  return SURFACES.map((s) => {
    const l = s.loose;
    const cx = t.shapeLong + (t.shapeLongLoose - t.shapeLong) * l;
    const cy = t.shapeLat + (t.shapeLatLoose - t.shapeLat) * l;
    const bx = Math.tan(Math.PI / (2 * cx));
    const by = Math.tan(Math.PI / (2 * cy));
    const alphaPeak = t.alphaPeak + (t.alphaPeakLoose - t.alphaPeak) * l;
    return {
      muX: s.mu * t.muLong,
      muY: s.mu * t.muLat,
      kappaPeak: t.kappaPeak + (t.kappaPeakLoose - t.kappaPeak) * l,
      tanAlphaPeak: Math.tan(alphaPeak),
      alphaPeak,
      bx, cx, slopeX: bx * cx,
      by, cy, slopeY: by * cy,
      crr: s.crr,
      loose: l,
    };
  });
}

/** Magic Formula shape normalised to peak 1 at ρ = 1. */
export function magic(b: number, c: number, rho: number): number {
  return Math.sin(c * Math.atan(b * rho));
}

/** Grip multiplier for load Fz: lighter tyres grip a little better per newton (load sensitivity). */
export function loadFactor(p: VehicleParams, fz: number): number {
  const f = 1 - p.tyre.loadSensitivity * (fz / p.tyre.fz0 - 1);
  return f < 0.7 ? 0.7 : f > 1.15 ? 1.15 : f;
}

/** Output of combinedForces (reused, no allocations). */
export const tyreOut = { fx: 0, fy: 0, rho: 0, sx: 0 };

/**
 * Combined-slip forces for slip ratio `kappa` and lateral slip `tanAlpha` (tan of the slip angle, + = the contact
 * patch slides to the wheel's left) at load `fz` with grip multiplier `grip` (load factor × external factors).
 * Writes tyreOut.fx (+ forward), tyreOut.fy (+ left), tyreOut.rho and tyreOut.sx = S_x(ρ)/ρ (secant shape).
 */
export function combinedForces(ts: TyreSurface, fz: number, grip: number, kappa: number, tanAlpha: number): void {
  const kn = kappa / ts.kappaPeak;
  const an = tanAlpha / ts.tanAlphaPeak;
  const rho = Math.sqrt(kn * kn + an * an);
  let sx: number, sy: number;
  if (rho < 1e-6) {
    sx = ts.slopeX;
    sy = ts.slopeY;
  } else {
    sx = magic(ts.bx, ts.cx, rho) / rho;
    sy = magic(ts.by, ts.cy, rho) / rho;
  }
  const d = fz * grip;
  tyreOut.fx = ts.muX * d * sx * kn;
  tyreOut.fy = -ts.muY * d * sy * an;
  tyreOut.rho = rho;
  tyreOut.sx = sx;
}

/** Secant longitudinal stiffness G (N per unit slip ratio) at the previous normalised slip ρ. */
export function secantStiffness(ts: TyreSurface, fz: number, grip: number, rho: number): number {
  const sx = rho < 1e-6 ? ts.slopeX : magic(ts.bx, ts.cx, rho) / rho;
  return (ts.muX * fz * grip * sx) / ts.kappaPeak;
}
