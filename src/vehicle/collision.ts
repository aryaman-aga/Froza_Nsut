/**
 * Car body vs static colliders (architecture §7 ColliderWorld): the body footprint is an oriented box in the
 * xz plane tested against circles, oriented boxes and thick segments whose vertical span overlaps the body.
 * Separating-axis tests give the minimum push-out; the contact point is the middle of the overlap along the
 * contact face, so face hits don't spin the car. Owner: Task 10. No allocations.
 *
 * Box colliders: `rot` turns the box's local +X axis about +Y (three.js yaw), i.e. local x = (cos rot, -sin rot)
 * and local z = (sin rot, cos rot) in (x, z).
 */
import type { Collider } from '../core/contracts';

/** Result of a test: push the car along (nx, nz) by `depth`; contact point (cx, cz). */
export const contact = { nx: 0, nz: 0, depth: 0, cx: 0, cz: 0 };

/** The car footprint for this step: centre, unit forward (fx, fz) and left (lx, lz) axes, half extents. */
export const carBox = { x: 0, z: 0, fx: 0, fz: 1, lx: 1, lz: 0, hl: 2.275, hw: 0.975 };

export function setCarBox(x: number, z: number, fx: number, fz: number, hl: number, hw: number): void {
  const len = Math.hypot(fx, fz) || 1;
  fx /= len; fz /= len;
  carBox.x = x; carBox.z = z; carBox.fx = fx; carBox.fz = fz;
  carBox.lx = fz; carBox.lz = -fx; // left = up x forward
  carBox.hl = hl; carBox.hw = hw;
}

function circleVsCar(cx: number, cz: number, r: number): boolean {
  const b = carBox;
  const dx = cx - b.x, dz = cz - b.z;
  const pl = dx * b.lx + dz * b.lz; // along left
  const pf = dx * b.fx + dz * b.fz; // along forward
  const al = Math.abs(pl), af = Math.abs(pf);
  if (al < b.hw && af < b.hl) {
    // centre inside the box: push out through the nearest face
    const dl = b.hw - al, df = b.hl - af;
    if (dl < df) {
      const s = pl > 0 ? -1 : 1; // push the car away from the circle
      contact.nx = b.lx * s; contact.nz = b.lz * s; contact.depth = dl + r;
    } else {
      const s = pf > 0 ? -1 : 1;
      contact.nx = b.fx * s; contact.nz = b.fz * s; contact.depth = df + r;
    }
    contact.cx = cx; contact.cz = cz;
    return true;
  }
  const ql = pl < -b.hw ? -b.hw : pl > b.hw ? b.hw : pl;
  const qf = pf < -b.hl ? -b.hl : pf > b.hl ? b.hl : pf;
  const el = pl - ql, ef = pf - qf;
  const d2 = el * el + ef * ef;
  if (d2 >= r * r) return false;
  const d = Math.sqrt(d2) || 1e-9;
  // direction box -> circle in world, the car moves the other way
  const wx = (b.lx * el + b.fx * ef) / d, wz = (b.lz * el + b.fz * ef) / d;
  contact.nx = -wx; contact.nz = -wz; contact.depth = r - d;
  contact.cx = b.x + b.lx * ql + b.fx * qf;
  contact.cz = b.z + b.lz * ql + b.fz * qf;
  return true;
}

/** Car box vs an oriented rectangle (centre ox, oz; unit axes u, v = perp(u); half extents hu, hv). */
function rectVsCar(ox: number, oz: number, ux: number, uz: number, hu: number, hv: number): boolean {
  const b = carBox;
  const vx = uz, vz = -ux;
  const dx = ox - b.x, dz = oz - b.z;
  let best = Infinity, bnx = 0, bnz = 0;
  // 4 candidate axes: car left, car forward, rect u, rect v
  for (let k = 0; k < 4; k++) {
    const ax = k === 0 ? b.lx : k === 1 ? b.fx : k === 2 ? ux : vx;
    const az = k === 0 ? b.lz : k === 1 ? b.fz : k === 2 ? uz : vz;
    const rc = b.hw * Math.abs(b.lx * ax + b.lz * az) + b.hl * Math.abs(b.fx * ax + b.fz * az);
    const ro = hu * Math.abs(ux * ax + uz * az) + hv * Math.abs(vx * ax + vz * az);
    const dist = dx * ax + dz * az;
    const ov = rc + ro - Math.abs(dist);
    if (ov <= 0) return false;
    if (ov < best) {
      best = ov;
      const s = dist > 0 ? -1 : 1; // push the car away from the rectangle
      bnx = ax * s; bnz = az * s;
    }
  }
  contact.nx = bnx; contact.nz = bnz; contact.depth = best;
  // Contact point: middle of the overlap of both shapes along the face tangent, between the two faces along n.
  const tx = -bnz, tz = bnx;
  const cT = b.x * tx + b.z * tz, oT = ox * tx + oz * tz;
  const rcT = b.hw * Math.abs(b.lx * tx + b.lz * tz) + b.hl * Math.abs(b.fx * tx + b.fz * tz);
  const roT = hu * Math.abs(ux * tx + uz * tz) + hv * Math.abs(vx * tx + vz * tz);
  const lo = Math.max(cT - rcT, oT - roT), hi = Math.min(cT + rcT, oT + roT);
  const mT = lo <= hi ? (lo + hi) * 0.5 : (cT + oT) * 0.5;
  const cN = b.x * bnx + b.z * bnz, oN = ox * bnx + oz * bnz;
  const rcN = b.hw * Math.abs(b.lx * bnx + b.lz * bnz) + b.hl * Math.abs(b.fx * bnx + b.fz * bnz);
  const roN = hu * Math.abs(ux * bnx + uz * bnz) + hv * Math.abs(vx * bnx + vz * bnz);
  // the car's face toward the obstacle is at cN - rcN, the obstacle's face toward the car at oN + roN
  const mN = ((cN - rcN) + (oN + roN)) * 0.5;
  contact.cx = tx * mT + bnx * mN;
  contact.cz = tz * mT + bnz * mN;
  return true;
}

/** Footprint test of the car box (set with setCarBox) against one collider; fills `contact`. */
export function collideFootprint(c: Collider): boolean {
  if (c.kind === 'circle') return circleVsCar(c.x, c.z, c.r);
  if (c.kind === 'box') {
    const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
    // local x = (cos, -sin) -> u, half extent hx; local z = (sin, cos) = -perp(u) -> |v| half extent hz
    return rectVsCar(c.x, c.z, cs, -sn, c.hx, c.hz);
  }
  const dx = c.x1 - c.x0, dz = c.z1 - c.z0;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return circleVsCar(c.x0, c.z0, c.r);
  return rectVsCar((c.x0 + c.x1) * 0.5, (c.z0 + c.z1) * 0.5, dx / len, dz / len, len * 0.5 + c.r, c.r);
}

/** Bounding radius of the car footprint (for collider queries). */
export function carRadius(): number {
  return Math.hypot(carBox.hl, carBox.hw);
}

/**
 * Soft map boundary: horizontal acceleration (m/s², written to boundaryOut) pushing back inside |x|,|z| <= b,
 * damping outward motion first so the car is caught, then eased back; capped so it never launches the car.
 */
export const boundaryOut = { ax: 0, az: 0, active: false };

export function boundaryAccel(x: number, z: number, vx: number, vz: number, b: number): void {
  boundaryOut.ax = axis(x, vx, b);
  boundaryOut.az = axis(z, vz, b);
  const m = Math.hypot(boundaryOut.ax, boundaryOut.az);
  const cap = 11;
  if (m > cap) { boundaryOut.ax *= cap / m; boundaryOut.az *= cap / m; }
  boundaryOut.active = m > 0;
}

function axis(p: number, v: number, b: number): number {
  const d = Math.abs(p) - b;
  if (d <= 0) return 0;
  const out = p > 0 ? 1 : -1;           // outward direction
  const vOut = v * out;                  // outward speed
  let a = Math.min(d * 0.8, 6);          // spring back
  if (vOut > 0) a += vOut * 2.5;         // catch outward motion
  else a += vOut * 0.6;                  // damp the return (vOut < 0 reduces the push)
  if (a < 0) a = 0;
  return -out * a;
}
