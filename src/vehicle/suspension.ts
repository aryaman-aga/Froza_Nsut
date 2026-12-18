/**
 * Raycast suspension: per-wheel state, ground sampling and spring/damper/bump-stop forces.
 * Owner: Task 10. No allocations per step.
 *
 * Each wheel hangs from a hardpoint `restLength` above its rest centre. The strut axis is the body's down axis.
 * The ground under the wheel is a plane (World.groundAt height + normal plus procedural roughness); the wheel
 * centre sits where a sphere of the wheel radius touches that plane along the strut:
 *   L = ((H - P0)·n - r) / (ay·n)
 * Suspension and tyre forces act at the contact point C = W - r·n; the suspension force along the ground normal.
 */
import type { GroundSample, RoadHit, World } from '../core/contracts';
import { Surface } from '../core/contracts';
import type { RigidBody } from './body';
import { bumpHeight } from './surfaces';

export function emptyRoadHit(): RoadHit {
  return { road: -1, index: 0, s: 0, u: 0, y: 0, bank: 0, tangentX: 0, tangentZ: 1, distance: Infinity, onRoad: false, onBridge: false, kind: null };
}

export function emptyGround(): GroundSample {
  return { height: 0, nx: 0, ny: 1, nz: 0, surface: Surface.Asphalt, onRoad: false, onBridge: false, waterDepth: 0 };
}

export class WheelSim {
  /** Hardpoint in body coordinates relative to the centre of mass. */
  readonly bx: number; readonly by: number; readonly bz: number;
  readonly front: boolean;
  readonly left: boolean;
  readonly radius: number;
  readonly inertia: number;
  readonly spring: number;
  readonly bumpDamp: number;
  readonly reboundDamp: number;
  /** Spring free length: spring force = k (freeLength - L), equal to the static corner load at L = restLength. */
  readonly freeLength: number;
  readonly lMin: number;
  readonly lMax: number;
  readonly restLength: number;
  driven = false;
  driveShare = 0;
  maxBrake = 0;

  /** Dynamic state. */
  length: number;
  contact = false;
  omega = 0;
  omegaNew = 0;
  spin = 0;
  steer = 0;
  rhoPrev = 0;
  tanAlpha = 0;      // relaxed lateral slip

  /** Per-step scratch (world space). */
  hx = 0; hy = 0; hz = 0;   // hardpoint
  wx = 0; wy = 0; wz = 0;   // wheel centre
  cx = 0; cy = 0; cz = 0;   // contact point
  nx = 0; ny = 1; nz = 0;   // ground normal
  fwx = 0; fwy = 0; fwz = 1; // tyre forward (in the ground plane)
  ltx = 1; lty = 0; ltz = 0; // tyre left (in the ground plane)
  denom = 1;                  // ay·n
  compVel = 0;                // compression velocity (+ = compressing)
  fz = 0;                     // tyre load (N)
  fx = 0; fy = 0;             // tyre forces (+ forward, + left)
  vLong = 0; vLat = 0;        // contact-patch velocity along forward / left
  grip = 1;                   // load factor (and wetness etc.)
  surface: Surface = Surface.Asphalt;
  slipRatio = 0;
  slipAngle = 0;
  skid = 0;
  stiffness = 0;              // secant G for the implicit spin solve
  brakeTorque = 0;
  serviceBrake = 0;
  handbrake = 0;
  driveTorque = 0;
  addInertia = 0;
  groundHeight = 0;
  waterSurface = -Infinity;

  readonly sample: GroundSample = emptyGround();
  readonly hint: RoadHit = emptyRoadHit();

  constructor(o: {
    bx: number; by: number; bz: number; front: boolean; left: boolean; radius: number; inertia: number;
    spring: number; bump: number; rebound: number; restLength: number; travel: number; staticLoad: number;
  }) {
    this.bx = o.bx; this.by = o.by; this.bz = o.bz;
    this.front = o.front; this.left = o.left;
    this.radius = o.radius; this.inertia = o.inertia;
    this.spring = o.spring; this.bumpDamp = o.bump; this.reboundDamp = o.rebound;
    this.restLength = o.restLength;
    this.lMin = o.restLength - o.travel;
    this.lMax = o.restLength + o.travel;
    this.freeLength = o.restLength + o.staticLoad / o.spring;
    this.length = o.restLength;
  }

  resetDynamics(): void {
    this.length = this.restLength;
    this.contact = false;
    this.omega = 0;
    this.rhoPrev = 0;
    this.tanAlpha = 0;
    this.fz = this.fx = this.fy = 0;
    this.compVel = 0;
    this.slipRatio = this.slipAngle = this.skid = 0;
    this.hint.road = -1;
  }

  /**
   * Sample the ground under the wheel and find the suspension length. Leaves contact, length, n, denom,
   * compVel, wheel centre and contact point set.
   */
  sampleGround(body: RigidBody, world: World): void {
    body.toWorld(this.bx, this.by, this.bz);
    const hx = body.ox, hy = body.oy, hz = body.oz;
    this.hx = hx; this.hy = hy; this.hz = hz;
    // predicted wheel-centre position (previous length) for the ground lookup
    const ex = this.length + this.radius;
    const px = hx - body.ayx * ex, pz = hz - body.ayz * ex;
    const g = world.groundAt(px, pz, hy + 0.3, this.sample, this.hint);
    let h = g.height;
    const surf = g.surface;
    if (surf !== Surface.Asphalt) h += bumpHeight(px, pz, surf);
    this.groundHeight = h;
    this.surface = surf;
    this.waterSurface = g.waterDepth > 0 ? g.height + g.waterDepth : -Infinity;
    let nx = g.nx, ny = g.ny, nz = g.nz;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    this.nx = nx; this.ny = ny; this.nz = nz;
    const denom = body.ayx * nx + body.ayy * ny + body.ayz * nz;
    this.denom = denom;
    let L = this.lMax;
    let contact = false;
    if (denom > 0.25) {
      const dn = (hx - px) * nx + (hy - h) * ny + (hz - pz) * nz;
      const l = (dn - this.radius) / denom;
      if (l < this.lMax) { L = l; contact = true; }
    }
    this.contact = contact;
    if (contact) {
      this.length = L;
      body.pointVelocity(hx, hy, hz);
      this.compVel = -(body.ox * nx + body.oy * ny + body.oz * nz) / denom;
    } else {
      this.compVel = 0;
      this.length = this.lMax;
    }
    const lv = this.length < this.lMin - 0.06 ? this.lMin - 0.06 : this.length;
    this.wx = hx - body.ayx * lv;
    this.wy = hy - body.ayy * lv;
    this.wz = hz - body.ayz * lv;
    this.cx = this.wx - nx * this.radius;
    this.cy = this.wy - ny * this.radius;
    this.cz = this.wz - nz * this.radius;
  }

  /** Spring + damper + bump stop along the normal (before anti-roll), N. 0 when airborne. */
  strutForce(stopRate: number, stopDamp: number): number {
    if (!this.contact) return 0;
    const L = this.length;
    let f = this.spring * (this.freeLength - L);
    const cv = this.compVel;
    f += cv > 0 ? this.bumpDamp * cv : this.reboundDamp * cv;
    if (L < this.lMin) {
      const pen = this.lMin - L;
      f += stopRate * pen + (cv > 0 ? stopDamp * cv : 0);
    }
    return f;
  }
}
