/**
 * Chase cameras (near "chase" and "far"): critically damped springs follow the car's interpolated pose
 * with a lagged yaw that partly follows the velocity (drifts show the car's flank), slope-following pitch,
 * acceleration lag on distance, speed-widened FOV, a tiny speed/surface shake, look-around with return to
 * centre, look-back, and terrain clearance (never below ground + 0.5 m; raised to keep the car in view
 * over crests). Owner: Task 11. Allocation-free per frame.
 */
import { Quaternion, Vector3 } from 'three';
import type { GroundSample } from '../core/contracts';
import { clamp, smoothstep, wrapAngle } from '../core/math';

/* ------------------------------------------------------------------ */
/* Springs                                                              */
/* ------------------------------------------------------------------ */

/** Critically damped second-order spring (exact step, stable for any dt). */
export class Spring {
  x = 0;
  v = 0;
  constructor(x = 0) { this.x = x; }
  reset(x: number) { this.x = x; this.v = 0; }
  /** Move towards `target` with natural frequency `omega` (rad/s; ~1/omega is the settle time constant). */
  step(target: number, omega: number, dt: number): number {
    if (dt <= 0) return this.x;
    const e = Math.exp(-omega * dt);
    const d = this.x - target;
    const t = (this.v + omega * d) * dt;
    this.v = (this.v - omega * t) * e;
    this.x = target + (d + t) * e;
    return this.x;
  }
}

/** Spring on an angle: follows the shortest way round; x stays unwrapped-continuous. */
export class AngleSpring extends Spring {
  step(target: number, omega: number, dt: number): number {
    return super.step(this.x + wrapAngle(target - this.x), omega, dt);
  }
}

/** Spring on a 3-vector. */
export class VecSpring {
  readonly x = new Spring();
  readonly y = new Spring();
  readonly z = new Spring();
  reset(v: Vector3) { this.x.reset(v.x); this.y.reset(v.y); this.z.reset(v.z); }
  step(target: Vector3, omega: number, dt: number, out: Vector3): Vector3 {
    return out.set(this.x.step(target.x, omega, dt), this.y.step(target.y, omega, dt), this.z.step(target.z, omega, dt));
  }
  value(out: Vector3): Vector3 { return out.set(this.x.x, this.y.x, this.z.x); }
}

/* ------------------------------------------------------------------ */
/* Shared camera types                                                  */
/* ------------------------------------------------------------------ */

/** A camera pose produced by a controller; the rig applies it to the three.js camera. */
export interface CamPose {
  p: Vector3;      // position
  t: Vector3;      // look-at target
  up: Vector3;     // up vector (roll)
  fov: number;     // vertical FOV, degrees
  near: number;
}

export function makePose(): CamPose {
  return { p: new Vector3(), t: new Vector3(0, 0, 1), up: new Vector3(0, 1, 0), fov: 60, near: 0.25 };
}

export function copyPose(dst: CamPose, src: CamPose): CamPose {
  dst.p.copy(src.p); dst.t.copy(src.t); dst.up.copy(src.up); dst.fov = src.fov; dst.near = src.near;
  return dst;
}

/** Per-frame car kinematics gathered once by the rig (interpolated visual pose + physics velocity). */
export interface CarFrame {
  pos: Vector3;        // model origin (ground level, between the axles)
  quat: Quaternion;
  fwd: Vector3;        // body +Z in world
  up: Vector3;         // body +Y in world
  right: Vector3;      // body -X in world (the car's right-hand side)
  vel: Vector3;        // world velocity, m/s
  speed: number;       // |vel|
  fwdSpeed: number;    // vel · fwd
  heading: number;     // atan2(fwd.x, fwd.z)
  pitch: number;       // nose-up angle of the body, radians
  accel: Vector3;      // smoothed world acceleration, m/s²
  yawRate: number;     // rad/s, + = turning left (heading increasing)
  roughness: number;   // 0..1 surface roughness (gravel/dirt/off-road) for shake
  onGround: boolean;
  teleported: boolean; // pose jumped this frame: controllers snap
}

export function makeCarFrame(): CarFrame {
  return {
    pos: new Vector3(), quat: new Quaternion(), fwd: new Vector3(0, 0, 1), up: new Vector3(0, 1, 0), right: new Vector3(-1, 0, 0),
    vel: new Vector3(), speed: 0, fwdSpeed: 0, heading: 0, pitch: 0, accel: new Vector3(), yawRate: 0, roughness: 0,
    onGround: true, teleported: true,
  };
}

/** Minimal ground query (World satisfies it; tests pass a synthetic one). */
export interface Ground {
  heightAt(x: number, z: number): number;
  groundAt(x: number, z: number, yRef: number, out: GroundSample): GroundSample;
}

const gs: GroundSample = { height: 0, nx: 0, ny: 1, nz: 0, surface: 0 as GroundSample['surface'], onRoad: false, onBridge: false, waterDepth: 0 };

/** Highest walkable surface (road deck or terrain) under a camera at (x, y, z). */
export function groundUnder(ground: Ground, x: number, y: number, z: number): number {
  let h = ground.heightAt(x, z);
  try {
    const g = ground.groundAt(x, z, y, gs).height;
    if (Number.isFinite(g) && g > h && g <= y + 0.5) h = g;
  } catch { /* terrain only */ }
  return Number.isFinite(h) ? h : 0;
}

/** Look-around state shared by the controllers (mouse drag / right stick, with return to centre). */
export interface LookState {
  yaw: number;    // radians, + = look left (heading convention)
  pitch: number;  // radians, + = look up
  back: boolean;  // look-back held
}

/* ------------------------------------------------------------------ */
/* Chase controller                                                     */
/* ------------------------------------------------------------------ */

export interface ChaseParams {
  distance: number;   // m behind the car origin
  height: number;     // m above the car origin
  lookHeight: number; // look-at height above the car origin
  lookAhead: number;  // look-at distance ahead of the car origin
  fovBoost: number;   // extra FOV at high speed (deg)
  yawOmega: number;   // yaw follow stiffness
}

/** Design values (plan Task 11): chase 6.3 m / 1.9 m, far chase 9.5 m / 3 m. */
export const CHASE: ChaseParams = { distance: 6.3, height: 1.9, lookHeight: 1.05, lookAhead: 3.2, fovBoost: 10, yawOmega: 6.5 };
export const CHASE_FAR: ChaseParams = { distance: 9.5, height: 3.0, lookHeight: 1.15, lookAhead: 4.5, fovBoost: 9, yawOmega: 5.5 };

/** Minimum clearance of the camera above the ground under it (m). */
export const CAMERA_CLEARANCE = 0.5;

const UP = new Vector3(0, 1, 0);
const X_AXIS = new Vector3(1, 0, 0);
const qYaw = new Quaternion();
const qPitch = new Quaternion();
const qFrame = new Quaternion();
const vOff = new Vector3();
const vTgt = new Vector3();
const vTmp = new Vector3();

export class ChaseCamera {
  readonly yaw = new AngleSpring();
  readonly pitch = new Spring();
  readonly distLag = new Spring();
  readonly fov = new Spring();
  readonly lift = new Spring();     // extra height to keep the car visible over crests (rises fast, falls slow)
  readonly lookYaw = new AngleSpring();
  readonly lookPitch = new Spring();
  private shakeT = 0;
  private ready = false;

  reset() { this.ready = false; }

  /**
   * Update and write the pose. `baseFov` is the player's chase FOV (settings.fov).
   * `ground` may be null (no terrain clamp).
   */
  update(dt: number, car: CarFrame, P: ChaseParams, look: LookState, baseFov: number, ground: Ground | null, out: CamPose): CamPose {
    const speed = car.speed;
    // Yaw target: the body heading, turned part of the way towards the direction of travel (drift, slides).
    let target = car.heading;
    if (car.fwdSpeed > 2 && car.onGround) {
      const velHeading = Math.atan2(car.vel.x, car.vel.z);
      const slip = clamp(wrapAngle(velHeading - car.heading), -0.9, 0.9);
      target += slip * 0.55 * smoothstep(2, 9, car.fwdSpeed);
    }
    // Slope pitch: follow the road's grade (not bumps), limited.
    const pitchTarget = car.onGround ? clamp(car.pitch, -0.35, 0.35) * 0.85 : this.pitch.x;
    // Acceleration lag: pull back under acceleration, push in under braking (sense of speed).
    const longAcc = car.accel.dot(car.fwd);
    const lagTarget = clamp(longAcc * 0.05, -0.35, 0.55);
    const fovTarget = baseFov + P.fovBoost * smoothstep(8, 75, speed);

    if (!this.ready || car.teleported) {
      this.yaw.reset(target);
      this.pitch.reset(pitchTarget);
      this.distLag.reset(0);
      this.fov.reset(fovTarget);
      this.lift.reset(0);
      this.ready = true;
    }
    // Yaw stiffness rises a little with speed (tighter at speed, relaxed when parking).
    const yawOmega = P.yawOmega * (0.75 + 0.35 * smoothstep(5, 40, speed));
    this.yaw.step(target, yawOmega, dt);
    this.pitch.step(pitchTarget, 3.0, dt);
    this.distLag.step(lagTarget, 3.5, dt);
    this.fov.step(fovTarget, 2.5, dt);
    this.lookYaw.step(look.yaw, 14, dt);
    this.lookPitch.step(look.pitch, 14, dt);

    // Camera frame: smoothed yaw (+ look-around, + look-back) and slope pitch.
    const back = look.back ? Math.PI : 0;
    const yaw = this.yaw.x + this.lookYaw.x + back;
    qYaw.setFromAxisAngle(UP, yaw);
    qPitch.setFromAxisAngle(X_AXIS, -this.pitch.x);
    qFrame.multiplyQuaternions(qYaw, qPitch);

    const dist = P.distance + this.distLag.x;
    // Look-around pitch orbits the camera up/down around the car (+ = look up => camera lower).
    const el = Math.atan2(P.height, dist) - this.lookPitch.x;
    const r = Math.hypot(P.height, dist);
    const elc = clamp(el, -0.05, 1.35);
    vOff.set(0, Math.sin(elc) * r, -Math.cos(elc) * r).applyQuaternion(qFrame);
    out.p.copy(car.pos).add(vOff);

    const ahead = look.back ? P.lookAhead * 0.6 : P.lookAhead;
    vTgt.set(0, P.lookHeight, ahead).applyQuaternion(qFrame);
    out.t.copy(car.pos).add(vTgt);

    // Tiny shake: smooth noise, from speed and rough surfaces. Moves the target only (no horizon roll).
    this.shakeT += dt;
    const amp = 0.012 * smoothstep(45, 85, speed) + 0.018 * car.roughness * smoothstep(3, 20, speed);
    if (amp > 0) {
      const t = this.shakeT;
      out.t.x += amp * (Math.sin(t * 23.1) * 0.6 + Math.sin(t * 37.7 + 1.3) * 0.4);
      out.t.y += amp * (Math.sin(t * 29.3 + 0.7) * 0.6 + Math.sin(t * 41.9 + 2.1) * 0.4);
    }

    // Terrain: keep the line from the look point to the camera above ground (crests), then hard clearance.
    if (ground) {
      let need = 0;
      const lx = car.pos.x, ly = car.pos.y + P.lookHeight, lz = car.pos.z;
      for (let i = 1; i <= 3; i++) {
        const f = 0.25 * i + 0.1;
        const x = lx + (out.p.x - lx) * f, z = lz + (out.p.z - lz) * f;
        const h = ground.heightAt(x, z) + 0.35;
        const yLine = ly + (out.p.y - ly) * f;
        if (h > yLine) need = Math.max(need, (h - ly) / f + ly - out.p.y);
      }
      this.lift.step(Math.min(need, 25), need > this.lift.x ? 9 : 1.6, dt);
      if (this.lift.x > 0) out.p.y += this.lift.x;
      const g = groundUnder(ground, out.p.x, out.p.y, out.p.z) + CAMERA_CLEARANCE;
      if (out.p.y < g) out.p.y = g;
    }
    out.up.copy(UP);
    out.fov = this.fov.x;
    out.near = 0.25;
    return out;
  }
}

/** Distance of the camera behind the car along its heading (for tests and debugging). */
export function behindDistance(car: CarFrame, camPos: Vector3): number {
  vTmp.copy(camPos).sub(car.pos);
  return -(vTmp.x * Math.sin(car.heading) + vTmp.z * Math.cos(car.heading));
}
