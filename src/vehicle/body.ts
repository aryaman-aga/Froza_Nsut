/**
 * 6-DOF rigid body for the car: plain-number state (no allocations), semi-implicit Euler integration,
 * forces and impulses at world points. Owner: Task 10.
 *
 * Body frame = model space: +X = the car's left, +Y up, +Z forward. `ax/ay/az` are those axes in world space
 * (the columns of the rotation matrix), refreshed by `computeAxes()`.
 */
export const GRAVITY = 9.81;

export class RigidBody {
  mass: number;
  invMass: number;
  /** Inverse principal inertia about the body x (pitch), y (yaw), z (roll) axes. */
  iix: number; iiy: number; iiz: number;

  /** Centre of mass (world). */
  px = 0; py = 0; pz = 0;
  /** Orientation (body -> world). */
  qx = 0; qy = 0; qz = 0; qw = 1;
  /** Linear velocity of the centre of mass and angular velocity (world frame). */
  vx = 0; vy = 0; vz = 0;
  wx = 0; wy = 0; wz = 0;

  /** Body axes in world space. */
  axx = 1; axy = 0; axz = 0;
  ayx = 0; ayy = 1; ayz = 0;
  azx = 0; azy = 0; azz = 1;

  /** Force and torque accumulators (world), cleared by integrateVelocity. */
  fx = 0; fy = 0; fz = 0;
  tx = 0; ty = 0; tz = 0;

  /** Scratch output of invInertiaWorld / pointVelocity. */
  ox = 0; oy = 0; oz = 0;

  constructor(mass: number, inertia: [number, number, number]) {
    this.mass = mass;
    this.invMass = 1 / mass;
    this.iix = 1 / inertia[0];
    this.iiy = 1 / inertia[1];
    this.iiz = 1 / inertia[2];
  }

  computeAxes(): void {
    const x = this.qx, y = this.qy, z = this.qz, w = this.qw;
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    this.axx = 1 - 2 * (yy + zz); this.axy = 2 * (xy + wz); this.axz = 2 * (xz - wy);
    this.ayx = 2 * (xy - wz); this.ayy = 1 - 2 * (xx + zz); this.ayz = 2 * (yz + wx);
    this.azx = 2 * (xz + wy); this.azy = 2 * (yz - wx); this.azz = 1 - 2 * (xx + yy);
  }

  /** World position of a body-frame point relative to the centre of mass -> (ox, oy, oz). */
  toWorld(bx: number, by: number, bz: number): void {
    this.ox = this.px + this.axx * bx + this.ayx * by + this.azx * bz;
    this.oy = this.py + this.axy * bx + this.ayy * by + this.azy * bz;
    this.oz = this.pz + this.axz * bx + this.ayz * by + this.azz * bz;
  }

  /** Velocity of the world point (x, y, z) -> (ox, oy, oz). */
  pointVelocity(x: number, y: number, z: number): void {
    const rx = x - this.px, ry = y - this.py, rz = z - this.pz;
    this.ox = this.vx + this.wy * rz - this.wz * ry;
    this.oy = this.vy + this.wz * rx - this.wx * rz;
    this.oz = this.vz + this.wx * ry - this.wy * rx;
  }

  /** World inverse inertia times a world vector -> (ox, oy, oz). */
  invInertiaWorld(x: number, y: number, z: number): void {
    const bx = (this.axx * x + this.axy * y + this.axz * z) * this.iix;
    const by = (this.ayx * x + this.ayy * y + this.ayz * z) * this.iiy;
    const bz = (this.azx * x + this.azy * y + this.azz * z) * this.iiz;
    this.ox = this.axx * bx + this.ayx * by + this.azx * bz;
    this.oy = this.axy * bx + this.ayy * by + this.azy * bz;
    this.oz = this.axz * bx + this.ayz * by + this.azz * bz;
  }

  addForce(fx: number, fy: number, fz: number): void {
    this.fx += fx; this.fy += fy; this.fz += fz;
  }

  addForceAtPoint(fx: number, fy: number, fz: number, x: number, y: number, z: number): void {
    this.fx += fx; this.fy += fy; this.fz += fz;
    const rx = x - this.px, ry = y - this.py, rz = z - this.pz;
    this.tx += ry * fz - rz * fy;
    this.ty += rz * fx - rx * fz;
    this.tz += rx * fy - ry * fx;
  }

  /** Effective inverse mass of the body at world point r along unit direction n (for impulses). */
  invMassAt(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const rx = x - this.px, ry = y - this.py, rz = z - this.pz;
    const cx = ry * nz - rz * ny, cy = rz * nx - rx * nz, cz = rx * ny - ry * nx;
    this.invInertiaWorld(cx, cy, cz);
    return this.invMass + cx * this.ox + cy * this.oy + cz * this.oz;
  }

  applyImpulseAtPoint(jx: number, jy: number, jz: number, x: number, y: number, z: number): void {
    this.vx += jx * this.invMass; this.vy += jy * this.invMass; this.vz += jz * this.invMass;
    const rx = x - this.px, ry = y - this.py, rz = z - this.pz;
    this.invInertiaWorld(ry * jz - rz * jy, rz * jx - rx * jz, rx * jy - ry * jx);
    this.wx += this.ox; this.wy += this.oy; this.wz += this.oz;
  }

  /** v += (F/m + g)·h, ω += I⁻¹τ·h; clears the accumulators. */
  integrateVelocity(h: number): void {
    this.vx += this.fx * this.invMass * h;
    this.vy += (this.fy * this.invMass - GRAVITY) * h;
    this.vz += this.fz * this.invMass * h;
    this.invInertiaWorld(this.tx, this.ty, this.tz);
    this.wx += this.ox * h; this.wy += this.oy * h; this.wz += this.oz * h;
    this.fx = this.fy = this.fz = 0;
    this.tx = this.ty = this.tz = 0;
  }

  /** p += v·h, q += ½ω⊗q·h (normalised), then refresh the axes. */
  integratePosition(h: number): void {
    this.px += this.vx * h; this.py += this.vy * h; this.pz += this.vz * h;
    const x = this.qx, y = this.qy, z = this.qz, w = this.qw;
    const hx = 0.5 * h * this.wx, hy = 0.5 * h * this.wy, hz = 0.5 * h * this.wz;
    let nx = x + hx * w + hy * z - hz * y;
    let ny = y + hy * w + hz * x - hx * z;
    let nz = z + hz * w + hx * y - hy * x;
    let nw = w - hx * x - hy * y - hz * z;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw) || 1;
    nx /= len; ny /= len; nz /= len; nw /= len;
    this.qx = nx; this.qy = ny; this.qz = nz; this.qw = nw;
    this.computeAxes();
  }

  /** Orientation from a heading (about +Y) tilted so body up = (nx, ny, nz). */
  setOrientation(heading: number, nx = 0, ny = 1, nz = 0): void {
    // yaw quaternion
    const yh = heading * 0.5;
    const yx = 0, yy = Math.sin(yh), yz = 0, yw = Math.cos(yh);
    // shortest-arc rotation from +Y to n
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    let ax = nz, ay = 0, az = -nx, aw = 1 + ny; // (0,1,0) x n = (nz, 0, -nx); w = 1 + dot
    if (aw < 1e-6) { ax = 1; ay = 0; az = 0; aw = 0; }
    const al = Math.hypot(ax, ay, az, aw);
    ax /= al; ay /= al; az /= al; aw /= al;
    // q = tilt * yaw
    this.qx = aw * yx + ax * yw + ay * yz - az * yy;
    this.qy = aw * yy - ax * yz + ay * yw + az * yx;
    this.qz = aw * yz + ax * yy - ay * yx + az * yw;
    this.qw = aw * yw - ax * yx - ay * yy - az * yz;
    this.computeAxes();
  }
}
