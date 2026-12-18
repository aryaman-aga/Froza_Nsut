/**
 * Title-screen flyover: a slow, looping Catmull-Rom path over the valley (Lake Vellen -> Vellhaven ->
 * Kaltenjoch Pass -> Steinbogen -> back over the lake) flown 40-200 m above the ground, looking a little
 * ahead and down. The path is built once from world data (regions, lakes, spawn) with heights smoothed
 * along the path so it glides instead of following every bump: never below 40 m, at most 200 m above the
 * ground unless a cliff drop would force a steeper descent than FLYOVER_MAX_GRADE. Owner: Task 11.
 */
import { Vector3 } from 'three';
import type { WorldMeta } from '../core/contracts';
import { clamp } from '../core/math';
import type { CamPose } from './chase';

export const FLYOVER_SPACING = 10;          // m between path samples
export const FLYOVER_MIN_CLEARANCE = 40;    // m above the ground directly below
export const FLYOVER_MAX_CLEARANCE = 200;
export const FLYOVER_SPEED = 24;            // m/s
export const FLYOVER_MAX_GRADE = 0.4;       // steepest climb/descent of the path

export interface FlyoverPath {
  /** x, y, z per sample, closed loop (the last sample connects to the first). */
  points: Float32Array;
  count: number;
  length: number;
}

/** What the path builder needs from the world (World satisfies it). */
export interface FlyoverWorld {
  meta: Pick<WorldMeta, 'regions' | 'lakes' | 'spawn' | 'boundary'>;
  heightAt(x: number, z: number): number;
}

const centroid = (poly: [number, number][]): [number, number] => {
  let x = 0, z = 0;
  for (const p of poly) { x += p[0]; z += p[1]; }
  return [x / Math.max(1, poly.length), z / Math.max(1, poly.length)];
};

/** Anchor points (xz) of the loop, in flight order. */
export function flyoverAnchors(world: FlyoverWorld): [number, number][] {
  const meta = world.meta;
  const find = (...keys: string[]) => {
    for (const r of meta.regions ?? []) {
      const s = `${r.id} ${r.name}`.toLowerCase();
      if (keys.some((k) => s.includes(k)) && r.polygon?.length) return centroid(r.polygon);
    }
    return null;
  };
  const lake = meta.lakes?.[0]?.bounds;
  const village = find('vellhaven');
  const pass = find('kaltenjoch');
  const viaduct = find('steinbogen');
  const spawn: [number, number] = [meta.spawn?.x ?? 0, meta.spawn?.z ?? 0];
  if (lake && village && pass && viaduct) {
    // A round loop: west end of the lake -> north shore -> Vellhaven -> up to the pass -> across to the
    // viaduct -> down the gorge to the east end -> back west over the lake's south half.
    const [x0, z0, x1, z1] = lake;
    const w = x1 - x0, d = z1 - z0;
    const L = (fx: number, fz: number): [number, number] => [x0 + w * fx, z0 + d * fz];
    return [
      L(0.1, 0.5),                                                  // west end
      L(0.24, 0.22),                                                // north-west, along the shore
      village,
      [village[0] * 0.6 + pass[0] * 0.4, village[1] * 0.6 + pass[1] * 0.4], // Sonnhang, climbing
      pass,
      [pass[0] * 0.45 + viaduct[0] * 0.55, pass[1] * 0.45 + viaduct[1] * 0.55 - 120],
      viaduct,
      [Math.max(viaduct[0], x0 + w * 0.82), (viaduct[1] + z0) / 2],  // down the gorge
      L(0.86, 0.45),                                                // east end
      L(0.62, 0.74),                                                // south half, heading west
      L(0.3, 0.76),
    ];
  }
  // Fallback: a wide circle around the spawn (or the village).
  const c = village ?? spawn;
  const out: [number, number][] = [];
  const r = 420;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    out.push([c[0] + Math.sin(a) * r, c[1] + Math.cos(a) * r]);
  }
  return out;
}

/** Centripetal Catmull-Rom (alpha 0.5) between p1 and p2 at t in [0, 1]. Writes x, z into out. */
function catmull(p0: number[], p1: number[], p2: number[], p3: number[], t: number, out: number[]) {
  const d = (a: number[], b: number[]) => Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const tt = t1 + (t2 - t1) * t;
  for (let k = 0; k < 2; k++) {
    const a1 = ((t1 - tt) * p0[k] + (tt - t0) * p1[k]) / (t1 - t0);
    const a2 = ((t2 - tt) * p1[k] + (tt - t1) * p2[k]) / (t2 - t1);
    const a3 = ((t3 - tt) * p2[k] + (tt - t2) * p3[k]) / (t3 - t2);
    const b1 = ((t2 - tt) * a1 + (tt - t0) * a2) / (t2 - t0);
    const b2 = ((t3 - tt) * a2 + (tt - t1) * a3) / (t3 - t1);
    out[k] = ((t2 - tt) * b1 + (tt - t1) * b2) / (t2 - t1);
  }
}

/** Smooth a closed series in place with a box filter of half-width w (n passes). */
function smoothClosed(a: Float64Array, w: number, passes: number) {
  const n = a.length;
  w = Math.min(w, Math.floor((n - 1) / 2));
  if (w < 1) return;
  const tmp = new Float64Array(n);
  for (let p = 0; p < passes; p++) {
    let sum = 0;
    for (let i = -w; i <= w; i++) sum += a[(i + n) % n];
    for (let i = 0; i < n; i++) {
      tmp[i] = sum / (2 * w + 1);
      sum += a[(i + w + 1) % n] - a[(i - w + n) % n];
    }
    a.set(tmp);
  }
}

/** Closed running max (dilate) or min (erode) over a half-width w. */
function rangeFilter(a: Float64Array, w: number, max: boolean): Float64Array {
  const n = a.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = a[i];
    for (let k = -w; k <= w; k++) {
      const v = a[(((i + k) % n) + n) % n];
      m = max ? Math.max(m, v) : Math.min(m, v);
    }
    out[i] = m;
  }
  return out;
}

/** Raise samples so consecutive samples differ by at most `step` (closed loop: max-plus cone filter). */
function limitSlope(a: Float64Array, step: number) {
  const n = a.length;
  let top = 0;
  for (let i = 1; i < n; i++) if (a[i] > a[top]) top = i;
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 1; k <= n; k++) { const i = (top + k) % n, j = (i - 1 + n) % n; if (a[i] < a[j] - step) a[i] = a[j] - step; }
    for (let k = 1; k <= n; k++) { const i = ((top - k) % n + n) % n, j = (i + 1) % n; if (a[i] < a[j] - step) a[i] = a[j] - step; }
  }
}

/** Build the closed flyover path (runs once at load; a few ms). */
export function buildFlyoverPath(world: FlyoverWorld): FlyoverPath {
  const anchors = flyoverAnchors(world);
  const n = anchors.length;
  // 1. Dense xz samples along the Catmull-Rom loop, then resampled at even spacing.
  const dense: number[] = [];
  const tmp = [0, 0];
  for (let i = 0; i < n; i++) {
    const p0 = anchors[(i - 1 + n) % n], p1 = anchors[i], p2 = anchors[(i + 1) % n], p3 = anchors[(i + 2) % n];
    const seg = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(8, Math.ceil(seg / 2));
    for (let s = 0; s < steps; s++) {
      catmull(p0, p1, p2, p3, s / steps, tmp);
      dense.push(tmp[0], tmp[1]);
    }
  }
  const dn = dense.length / 2;
  const cum = new Float64Array(dn + 1);
  for (let i = 0; i < dn; i++) {
    const j = (i + 1) % dn;
    cum[i + 1] = cum[i] + Math.hypot(dense[j * 2] - dense[i * 2], dense[j * 2 + 1] - dense[i * 2 + 1]);
  }
  const total = cum[dn];
  const count = Math.max(16, Math.round(total / FLYOVER_SPACING));
  const xs = new Float64Array(count), zs = new Float64Array(count);
  let k = 0;
  for (let i = 0; i < count; i++) {
    const s = (i / count) * total;
    while (k < dn - 1 && cum[k + 1] < s) k++;
    const j = (k + 1) % dn;
    const f = (s - cum[k]) / Math.max(1e-6, cum[k + 1] - cum[k]);
    xs[i] = dense[k * 2] + (dense[j * 2] - dense[k * 2]) * f;
    zs[i] = dense[k * 2 + 1] + (dense[j * 2 + 1] - dense[k * 2 + 1]) * f;
  }
  // 2. Light horizontal smoothing (removes resampling kinks).
  // Larger window: rounds the corners at the anchors (turn radius of a few hundred metres).
  smoothClosed(xs, 8, 3);
  smoothClosed(zs, 8, 3);
  // 3. Heights: ground below and a ring around each sample; glide with a long smoothing window.
  const ground = new Float64Array(count), ring = new Float64Array(count), ys = new Float64Array(count);
  const R = 110;
  for (let i = 0; i < count; i++) {
    const g = world.heightAt(xs[i], zs[i]);
    ground[i] = Number.isFinite(g) ? g : 0;
    let m = ground[i];
    for (let a = 0; a < 8; a++) {
      const h = world.heightAt(xs[i] + Math.sin(a * Math.PI / 4) * R, zs[i] + Math.cos(a * Math.PI / 4) * R);
      if (Number.isFinite(h) && h > m) m = h;
    }
    ring[i] = Math.max(m, 0);
    ys[i] = Math.max(ring[i] + 45, ground[i] + 75);
  }
  // Preferred height: glide (long window).
  const win = Math.max(2, Math.round(260 / FLYOVER_SPACING));
  smoothClosed(ys, win, 3);
  // Smooth envelopes for the 40-200 m band: a dilated-then-smoothed lower bound (never below the band) and an
  // eroded-then-smoothed upper bound, so the clamps themselves don't put kinks into the path.
  const w1 = Math.max(2, Math.round(80 / FLYOVER_SPACING)), w2 = Math.max(1, Math.round(40 / FLYOVER_SPACING));
  const lo = new Float64Array(count), hi = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    lo[i] = ground[i] + FLYOVER_MIN_CLEARANCE + 10;
    hi[i] = ground[i] + FLYOVER_MAX_CLEARANCE - 12;
  }
  const envLo = rangeFilter(lo, w1 + w2, true), envHi = rangeFilter(hi, w1 + w2, false);
  smoothClosed(envLo, w1, 1); smoothClosed(envLo, w2, 1);
  smoothClosed(envHi, w1, 1); smoothClosed(envHi, w2, 1);
  for (let i = 0; i < count; i++) {
    const top = Math.max(envHi[i], envLo[i]);
    ys[i] = clamp(ys[i], envLo[i], top);
  }
  // Limit climbs and descents (raise, never lower: the ground clearance holds; over a cliff the camera stays high).
  limitSlope(ys, FLYOVER_MAX_GRADE * FLYOVER_SPACING);
  smoothClosed(ys, 3, 2);
  const points = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const y = Math.max(ys[i], ground[i] + FLYOVER_MIN_CLEARANCE + 1);
    points[i * 3] = xs[i];
    points[i * 3 + 1] = y;
    points[i * 3 + 2] = zs[i];
  }
  return { points, count, length: count * FLYOVER_SPACING };
}

/** Position on the closed path at arc length s (Catmull-Rom between samples, C1-smooth). */
export function samplePath(path: FlyoverPath, s: number, out: Vector3): Vector3 {
  const n = path.count, P = path.points;
  let u = (s / FLYOVER_SPACING) % n;
  if (u < 0) u += n;
  const i = Math.floor(u), t = u - i;
  const i0 = (i - 1 + n) % n, i1 = i % n, i2 = (i + 1) % n, i3 = (i + 2) % n;
  const t2 = t * t, t3 = t2 * t;
  const c0 = -0.5 * t3 + t2 - 0.5 * t, c1 = 1.5 * t3 - 2.5 * t2 + 1, c2 = -1.5 * t3 + 2 * t2 + 0.5 * t, c3 = 0.5 * t3 - 0.5 * t2;
  return out.set(
    c0 * P[i0 * 3] + c1 * P[i1 * 3] + c2 * P[i2 * 3] + c3 * P[i3 * 3],
    c0 * P[i0 * 3 + 1] + c1 * P[i1 * 3 + 1] + c2 * P[i2 * 3 + 1] + c3 * P[i3 * 3 + 1],
    c0 * P[i0 * 3 + 2] + c1 * P[i1 * 3 + 2] + c2 * P[i2 * 3 + 2] + c3 * P[i3 * 3 + 2],
  );
}

const vA = new Vector3();

/** Flies the path. The look target is a point ~170 m ahead, lowered so the camera looks gently down. */
export class Flyover {
  s = 0;
  constructor(readonly path: FlyoverPath) {}

  update(dt: number, out: CamPose): CamPose {
    this.s = (this.s + FLYOVER_SPEED * Math.min(dt, 0.1)) % this.path.length;
    samplePath(this.path, this.s, out.p);
    samplePath(this.path, this.s + 170, vA);
    out.t.copy(vA);
    out.t.y = Math.min(vA.y, out.p.y) - 55;
    out.up.set(0, 1, 0);
    out.fov = 52;
    out.near = 0.25;
    return out;
  }
}
