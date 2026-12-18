/**
 * Autopilot: drives a VehicleSim along a polyline. Pure pursuit with a speed-dependent look-ahead and an
 * understeer feed-forward for steering; a curvature speed profile (lateral 7 m/s², braking look-ahead) and a
 * PI controller for throttle and brake. Used for the title-screen drive, the benchmark, medal tuning,
 * debug scenarios and tests. Owner: Task 10.
 *
 * `drive()` is meant to be called once per physics step (240 Hz); the integral term assumes that rate.
 * Paths are resampled at 2 m when they change (allocation only then). A path whose ends meet (< 8 m apart)
 * is treated as a closed loop and `progress` keeps counting laps.
 */
import type { Autopilot, CarSpec, VehicleInput, VehicleState, World } from '../core/contracts';
import { PHYSICS_DT } from '../core/config';
import { RAVELLE_GT } from './spec';

const SPACING = 2;
const A_LAT = 7;        // m/s², curvature speed limit
const A_BRAKE = 5.5;    // m/s², planned deceleration
const KUS = 0.003;      // understeer feed-forward: δ = κ (L + KUS v²)

export interface AutopilotExt extends Autopilot {
  /** Total length of the current path (m) and whether it loops. */
  readonly length: number;
  readonly closed: boolean;
  /** Speed the profile asks for right now (m/s) and the signed distance from the path (m, + = right). */
  readonly targetSpeed: number;
  readonly crossTrack: number;
}

export function createAutopilot(world: World, spec: CarSpec = RAVELLE_GT): AutopilotExt {
  let src: unknown = null;
  let srcLen = -1;
  let n = 0;
  let xs = new Float64Array(0), ys = new Float64Array(0), zs = new Float64Array(0), ks = new Float64Array(0);
  let total = 0;
  let closed = false;
  let idx = 0;
  let prog = 0;
  let fresh = true;
  let sCar = 0;
  let integral = 0;
  let targetSpeed = 0;
  let crossTrack = 0;
  const out: VehicleInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false };
  const tmp = { x: 0, y: 0, z: 0 };

  function setPath(path: Float32Array | [number, number, number][]): void {
    src = path;
    srcLen = path.length;
    // flatten
    const m = path instanceof Float32Array ? Math.floor(path.length / 3) : path.length;
    const px = new Float64Array(m), py = new Float64Array(m), pz = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      if (path instanceof Float32Array) { px[i] = path[3 * i]; py[i] = path[3 * i + 1]; pz[i] = path[3 * i + 2]; }
      else { const p = path[i]; px[i] = p[0]; py[i] = p[1]; pz[i] = p[2]; }
    }
    // cumulative length
    let len = 0;
    const cum = new Float64Array(m);
    for (let i = 1; i < m; i++) { len += Math.hypot(px[i] - px[i - 1], pz[i] - pz[i - 1]); cum[i] = len; }
    closed = m > 3 && len > 40 && Math.hypot(px[0] - px[m - 1], pz[0] - pz[m - 1]) < 8;
    if (closed) len += Math.hypot(px[0] - px[m - 1], pz[0] - pz[m - 1]);
    total = Math.max(len, 1e-3);
    n = Math.max(2, Math.round(total / SPACING) + (closed ? 0 : 1));
    xs = new Float64Array(n); ys = new Float64Array(n); zs = new Float64Array(n); ks = new Float64Array(n);
    // resample uniformly
    let seg = 0;
    const step = closed ? total / n : total / (n - 1);
    for (let i = 0; i < n; i++) {
      const s = i * step;
      while (seg < m - 1 && cum[seg + 1] < s) seg++;
      if (seg >= m - 1) {
        // closing segment (closed loop) or the very end
        if (closed) {
          const segLen = total - cum[m - 1];
          const t = segLen > 1e-9 ? (s - cum[m - 1]) / segLen : 0;
          xs[i] = px[m - 1] + (px[0] - px[m - 1]) * t; ys[i] = py[m - 1] + (py[0] - py[m - 1]) * t; zs[i] = pz[m - 1] + (pz[0] - pz[m - 1]) * t;
        } else { xs[i] = px[m - 1]; ys[i] = py[m - 1]; zs[i] = pz[m - 1]; }
        continue;
      }
      const sl = cum[seg + 1] - cum[seg];
      const t = sl > 1e-9 ? (s - cum[seg]) / sl : 0;
      xs[i] = px[seg] + (px[seg + 1] - px[seg]) * t;
      ys[i] = py[seg] + (py[seg + 1] - py[seg]) * t;
      zs[i] = pz[seg] + (pz[seg + 1] - pz[seg]) * t;
    }
    // curvature from points ±8 m apart (signed: + = turning right)
    const st = 4;
    for (let i = 0; i < n; i++) {
      let a = i - st, c = i + st;
      if (closed) { a = (a + n) % n; c = c % n; } else { a = Math.max(0, a); c = Math.min(n - 1, c); }
      const ax = xs[i] - xs[a], az = zs[i] - zs[a], bx = xs[c] - xs[i], bz = zs[c] - zs[i];
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz), lc = Math.hypot(xs[c] - xs[a], zs[c] - zs[a]);
      if (la < 1e-6 || lb < 1e-6 || lc < 1e-6) { ks[i] = 0; continue; }
      const cross = ax * bz - az * bx; // > 0: turning toward -X... sign only used via |k| and for feed-forward
      ks[i] = (2 * cross) / (la * lb * lc);
    }
    idx = 0;
    integral = 0;
    sCar = 0;
    prog = 0;
    fresh = true;
  }

  const wrapI = (i: number) => (closed ? ((i % n) + n) % n : i < 0 ? 0 : i > n - 1 ? n - 1 : i);
  const segCount = () => (closed ? n : n - 1);
  const step = () => (closed ? total / n : total / (n - 1));

  /** Nearest point search over segments [i0, i1] -> sets idx/sCar/crossTrack, returns the distance. */
  function project(x: number, z: number, i0: number, i1: number): number {
    let best = Infinity, bi = idx, bt = 0;
    for (let k = i0; k <= i1; k++) {
      const i = wrapI(k);
      if (!closed && i >= n - 1) continue;
      const j = closed ? (i + 1) % n : i + 1;
      const dx = xs[j] - xs[i], dz = zs[j] - zs[i];
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - xs[i]) * dx + (z - zs[i]) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = xs[i] + dx * t - x, qz = zs[i] + dz * t - z;
      const d2 = qx * qx + qz * qz;
      if (d2 < best) { best = d2; bi = i; bt = t; }
    }
    const prevS = sCar;
    idx = bi;
    sCar = (bi + bt) * step();
    if (!closed) prog = sCar;
    else if (fresh) prog = sCar > total * 0.5 ? sCar - total : sCar; // starting just before the seam counts as 0
    else {
      // closed loop: accumulate the wrapped change, so progress counts laps and never jumps at the seam
      let ds = sCar - prevS;
      if (ds > total * 0.5) ds -= total; else if (ds < -total * 0.5) ds += total;
      prog += ds;
    }
    fresh = false;
    // signed cross-track (+ = car right of the path)
    const j = closed ? (bi + 1) % n : Math.min(bi + 1, n - 1);
    const dx = xs[j] - xs[bi], dz = zs[j] - zs[bi];
    const l = Math.hypot(dx, dz) || 1;
    const rx = -dz / l, rz = dx / l; // right of travel (architecture: R = (-tz, 0, tx))
    crossTrack = (x - (xs[bi] + dx * bt)) * rx + (z - (zs[bi] + dz * bt)) * rz;
    return Math.sqrt(best);
  }

  function globalProject(x: number, z: number): void {
    project(x, z, 0, segCount() - 1);
  }

  function pointAt(s: number): void {
    if (closed) { s = ((s % total) + total) % total; } else { s = s < 0 ? 0 : s > total ? total : s; }
    const f = s / step();
    let i = Math.floor(f);
    const t = f - i;
    i = wrapI(i);
    const j = wrapI(i + 1);
    tmp.x = xs[i] + (xs[j] - xs[i]) * t;
    tmp.y = ys[i] + (ys[j] - ys[i]) * t;
    tmp.z = zs[i] + (zs[j] - zs[i]) * t;
  }

  const ap: AutopilotExt = {
    get progress() { return prog; },
    get length() { return total; },
    get closed() { return closed; },
    get targetSpeed() { return targetSpeed; },
    get crossTrack() { return crossTrack; },
    reset() { src = null; srcLen = -1; integral = 0; idx = 0; prog = 0; fresh = true; sCar = 0; },
    drive(state: VehicleState, path: Float32Array | [number, number, number][], maxSpeed = 40): VehicleInput {
      if (path !== src || path.length !== srcLen) setPath(path);
      const q = state.quaternion;
      // body forward (+Z) and right (-X) in world xz
      const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
      const fl = Math.hypot(fx, fz) || 1;
      const hx = fx / fl, hz = fz / fl;
      const rx = -hz, rz = hx;
      const x = state.position.x, z = state.position.z;
      const v = state.forwardSpeed;
      const av = Math.abs(v);

      // where are we on the path
      const win = 30;
      if (fresh) globalProject(x, z);
      else if (project(x, z, idx - win, idx + win) > 25) globalProject(x, z);

      // steering: pure pursuit
      const ld = Math.min(40, Math.max(6, 5 + 0.55 * av));
      pointAt(sCar + ld);
      const dx = tmp.x - x, dz = tmp.z - z;
      const xf = dx * hx + dz * hz, yr = dx * rx + dz * rz;
      const d2 = xf * xf + yr * yr || 1e-6;
      let curv = (2 * yr) / d2; // + = turn right
      if (xf < 0) curv = yr >= 0 ? 0.25 : -0.25; // target behind: turn hard toward it
      const L = spec.wheelbase;
      const delta = Math.atan(curv * (L + KUS * av * av));
      const lim = (state as VehicleState & { steerLimit?: number }).steerLimit ?? spec.maxSteer;
      let steer = delta / Math.max(lim, 1e-3);
      steer = steer > 1 ? 1 : steer < -1 ? -1 : steer;

      // speed profile: curvature limits ahead, reachable with planned braking
      let vt = maxSpeed;
      const horizon = (av * av) / (2 * A_BRAKE) + 30;
      const stp = step();
      const i0 = idx;
      const count = Math.min(Math.ceil(horizon / stp), closed ? n : n - 1 - i0);
      for (let k = 1; k <= count; k += 2) {
        const i = wrapI(i0 + k);
        const kk = Math.abs(ks[i]);
        const vc = kk > 1e-4 ? Math.sqrt(A_LAT / kk) : 1e3;
        const dist = Math.max(0, k * stp - (sCar - i0 * stp));
        const va = Math.sqrt(vc * vc + 2 * A_BRAKE * dist);
        if (va < vt) vt = va;
      }
      if (!closed) {
        const rem = total - sCar;
        const ve = Math.sqrt(2 * A_BRAKE * Math.max(0, rem - 3));
        if (ve < vt) vt = ve;
      }
      // slow down when far off the path
      if (Math.abs(crossTrack) > 4) vt = Math.min(vt, Math.max(5, 20 - Math.abs(crossTrack)));
      targetSpeed = vt;

      // PI speed control
      const e = vt - v;
      const ff = vt > 1 ? 0.05 : 0;
      // conditional integration (anti-windup): don't integrate while the output is saturated the same way
      const uP = 0.25 * e + 0.08 * integral + ff;
      if (!((uP >= 1 && e > 0) || (uP <= -1 && e < 0))) integral += e * PHYSICS_DT;
      if (integral > 8) integral = 8; else if (integral < -5) integral = -5;
      let u = 0.25 * e + 0.08 * integral + ff;
      if (!closed && sCar > total - 2 && av < 1) u = -1; // arrived: hold
      if (u >= 0) {
        out.throttle = u > 1 ? 1 : u;
        out.brake = 0;
      } else {
        out.throttle = 0;
        out.brake = e < -0.3 ? Math.min(1, -u * 0.8) : 0;
        if (out.brake > 0) integral *= 0.98;
      }
      out.steer = steer;
      out.handbrake = 0;
      out.shiftUp = out.shiftDown = false;
      return out;
    },
  };
  return ap;
}

/**
 * A path (x, y, z triples) along the road nearest to (x, z), starting there and following the road in the
 * direction closest to `heading`, offset into the right-hand lane, up to `maxLength` metres. Null if no road
 * is within 300 m.
 */
export function roadPath(world: World, x: number, z: number, heading: number, maxLength = 3000): Float32Array | null {
  const hit = world.roads.nearest(x, z, {
    road: -1, index: 0, s: 0, u: 0, y: 0, bank: 0, tangentX: 0, tangentZ: 1, distance: Infinity, onRoad: false, onBridge: false, kind: null,
  }, 300);
  if (hit.road < 0) return null;
  const road = world.roads.roads.find((r) => r.id === hit.road);
  if (!road) return null;
  const along = Math.sin(heading) * hit.tangentX + Math.cos(heading) * hit.tangentZ >= 0;
  const lane = (along ? 1 : -1) * Math.min(road.width / 4, 2.2);
  const out: number[] = [];
  const pt = { x: 0, y: 0, z: 0, tx: 0, tz: 1, bank: 0 };
  const end = along ? Math.min(road.length, hit.s + maxLength) : Math.max(0, hit.s - maxLength);
  const ds = along ? 4 : -4;
  for (let s = hit.s; along ? s <= end : s >= end; s += ds) {
    world.roads.pointAt(road.id, s, pt);
    const tl = Math.hypot(pt.tx, pt.tz) || 1;
    const tx = pt.tx / tl, tz = pt.tz / tl;
    out.push(pt.x - tz * lane, pt.y + pt.bank * lane, pt.z + tx * lane);
  }
  return out.length >= 6 ? new Float32Array(out) : null;
}
