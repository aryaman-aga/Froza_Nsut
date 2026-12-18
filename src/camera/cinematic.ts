/**
 * Cinematic camera: a sequence of shots around the car when the player has been idle for a while (slow
 * orbit, low front three-quarter, high crane, trackside telephoto), and a short "camera moment" when a
 * viewpoint is discovered (a crane rising behind the car that pans to the view). Shots cut; every position
 * keeps clear of the terrain. Owner: Task 11. Allocation-free per frame.
 */
import { Vector3 } from 'three';
import { clamp, smoothstep } from '../core/math';
import { CAMERA_CLEARANCE, groundUnder, type CamPose, type CarFrame, type Ground } from './chase';

export const SHOT_SECONDS = 7.5;
export const VIEWPOINT_SECONDS = 6.5;

type ShotKind = 'orbit' | 'lowFront' | 'crane' | 'trackside' | 'wheel';
const ORDER: ShotKind[] = ['orbit', 'lowFront', 'crane', 'wheel', 'trackside'];

const vA = new Vector3();
const vB = new Vector3();
const vC = new Vector3();

export class CinematicCamera {
  kind: 'idle' | 'viewpoint' = 'idle';
  private t = 0;
  private shot = 0;
  private shotKind: ShotKind = 'orbit';
  private side = 1;
  private readonly anchor = new Vector3();     // static camera position for static shots
  private readonly viewTarget = new Vector3(); // viewpoint lookAt
  private readonly startP = new Vector3();
  private readonly startT = new Vector3();
  private fov = 40;

  get time() { return this.t; }
  /** Viewpoint moments end by themselves; idle shots run until input. */
  get finished() { return this.kind === 'viewpoint' && this.t >= VIEWPOINT_SECONDS; }

  startIdle(car: CarFrame, ground: Ground | null, seed = 0) {
    this.kind = 'idle';
    this.t = 0;
    this.shot = seed % ORDER.length;
    this.beginShot(car, ground);
  }

  /** `from` = the camera pose when the moment starts; `lookAt` = the viewpoint's view target. */
  startViewpoint(car: CarFrame, from: CamPose, lookAt: Vector3) {
    this.kind = 'viewpoint';
    this.t = 0;
    this.startP.copy(from.p);
    this.startT.copy(from.t);
    this.viewTarget.copy(lookAt);
  }

  private beginShot(car: CarFrame, ground: Ground | null) {
    this.shotKind = ORDER[this.shot % ORDER.length];
    this.side = this.shot % 2 === 0 ? 1 : -1;
    const f = car.fwd, s = this.side;
    // Static anchors relative to the car at the start of the shot (in the car's ground frame).
    const fx = f.x, fz = f.z, fl = Math.hypot(fx, fz) || 1;
    const ux = fx / fl, uz = fz / fl;          // flat forward
    const lx = uz, lz = -ux;                   // flat left (+X of the car in heading convention)
    let ahead = 0, left = 0, up = 1.2;
    switch (this.shotKind) {
      case 'lowFront': ahead = 5.2; left = 3.4 * s; up = 0.45; this.fov = 34; break;
      case 'crane': ahead = -7; left = 9 * s; up = 7; this.fov = 38; break;
      case 'trackside': ahead = 26 + Math.min(car.speed, 30) * 2.5; left = 6.5 * s; up = 1.1; this.fov = 24; break;
      case 'wheel': ahead = 2.8; left = 2.6 * s; up = 0.32; this.fov = 46; break;
      default: this.fov = 36; break;
    }
    this.anchor.set(car.pos.x + ux * ahead + lx * left, car.pos.y + up, car.pos.z + uz * ahead + lz * left);
    if (ground) {
      const g = groundUnder(ground, this.anchor.x, this.anchor.y + 2, this.anchor.z);
      // If the terrain swallows a low shot, lift it; a static shot never sits inside a slope.
      if (this.anchor.y < g + Math.max(CAMERA_CLEARANCE, up * 0.6)) this.anchor.y = g + Math.max(CAMERA_CLEARANCE, up * 0.6);
    }
  }

  update(dt: number, car: CarFrame, ground: Ground | null, out: CamPose): CamPose {
    this.t += dt;
    if (this.kind === 'viewpoint') return this.viewpoint(car, ground, out);
    if (this.t >= SHOT_SECONDS) {
      this.t = 0;
      this.shot++;
      this.beginShot(car, ground);
    }
    const u = this.t / SHOT_SECONDS;
    const fx = car.fwd.x, fz = car.fwd.z, fl = Math.hypot(fx, fz) || 1;
    const ux = fx / fl, uz = fz / fl, lx = uz, lz = -ux;
    switch (this.shotKind) {
      case 'orbit': {
        // Slow orbit at 8 m, starting at the rear three-quarter.
        const a = 2.4 * this.side + this.side * u * 1.1;
        const r = 8.2;
        out.p.set(car.pos.x + (Math.cos(a) * ux + Math.sin(a) * lx) * r, car.pos.y + 1.35 + 0.4 * u, car.pos.z + (Math.cos(a) * uz + Math.sin(a) * lz) * r);
        out.t.set(car.pos.x, car.pos.y + 0.75, car.pos.z);
        break;
      }
      case 'crane':
        out.p.copy(this.anchor);
        out.p.y += 3.5 * smoothstep(0, 1, u);
        out.t.set(car.pos.x, car.pos.y + 0.7, car.pos.z);
        break;
      default:
        out.p.copy(this.anchor);
        out.t.set(car.pos.x + ux * 0.3, car.pos.y + (this.shotKind === 'wheel' ? 0.45 : 0.7), car.pos.z + uz * 0.3);
        break;
    }
    out.fov = this.fov;
    out.near = 0.25;
    out.up.set(0, 1, 0);
    if (ground) {
      const g = groundUnder(ground, out.p.x, out.p.y, out.p.z) + CAMERA_CLEARANCE * 0.6;
      if (out.p.y < g) out.p.y = g;
    }
    return out;
  }

  /** Crane rising behind the car, panning from the car to the view, then holding. */
  private viewpoint(car: CarFrame, ground: Ground | null, out: CamPose): CamPose {
    const u = clamp(this.t / (VIEWPOINT_SECONDS * 0.75), 0, 1);
    const e = smoothstep(0, 1, u);
    // Direction from the car to the view (flat).
    vA.copy(this.viewTarget).sub(car.pos);
    vA.y = 0;
    if (vA.lengthSq() < 1) vA.copy(car.fwd).setY(0);
    vA.normalize();
    // End position: 9 m behind the car (away from the view), 7 m up.
    vB.set(car.pos.x - vA.x * 9, car.pos.y + 7, car.pos.z - vA.z * 9);
    out.p.copy(this.startP).lerp(vB, e);
    // Look: from the start target to the view target, through a point above the car.
    vC.set(car.pos.x, car.pos.y + 1, car.pos.z);
    if (e < 0.5) out.t.copy(this.startT).lerp(vC, e * 2);
    else out.t.copy(vC).lerp(this.viewTarget, (e - 0.5) * 2);
    out.fov = 50 - 8 * e;
    out.near = 0.25;
    out.up.set(0, 1, 0);
    if (ground) {
      const g = groundUnder(ground, out.p.x, out.p.y, out.p.z) + CAMERA_CLEARANCE;
      if (out.p.y < g) out.p.y = g;
    }
    return out;
  }
}
