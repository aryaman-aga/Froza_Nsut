/**
 * Photo mode: a free camera that starts where the game camera was, flies with moveX/Y/Z (WASD + Q/E),
 * looks with lookX/lookY (mouse), zooms with the mouse wheel (FOV 15..100), stays within 60 m of the car and
 * above the ground. Owner: Task 11. Allocation-free per frame.
 */
import { Vector3 } from 'three';
import { clamp } from '../core/math';
import { groundUnder, Spring, type CamPose, type CarFrame, type Ground } from './chase';

export const PHOTO_RADIUS = 60;
export const PHOTO_SPEED = 7;     // m/s
export const PHOTO_FOV_MIN = 15;
export const PHOTO_FOV_MAX = 100;

const vF = new Vector3();
const vR = new Vector3();
const vD = new Vector3();

export class PhotoCamera {
  readonly pos = new Vector3();
  yaw = 0;    // heading convention: atan2(dir.x, dir.z)
  pitch = 0;  // + = up
  fovTarget = 55;
  readonly fov = new Spring(55);
  private readonly vel = new Vector3();

  /** Start from the current camera pose. */
  enter(from: CamPose) {
    this.pos.copy(from.p);
    vD.copy(from.t).sub(from.p);
    const len = vD.length() || 1;
    this.yaw = Math.atan2(vD.x, vD.z);
    this.pitch = Math.asin(clamp(vD.y / len, -1, 1));
    this.fovTarget = from.fov;
    this.fov.reset(from.fov);
    this.vel.set(0, 0, 0);
  }

  /** Mouse wheel: deltaY > 0 zooms out. */
  wheel(deltaY: number) {
    this.fovTarget = clamp(this.fovTarget * Math.exp(deltaY * 0.0012), PHOTO_FOV_MIN, PHOTO_FOV_MAX);
  }

  /**
   * lookX > 0 looks right, lookY > 0 looks down (mouse-like; `invertY` flips it).
   * moveX > 0 right, moveY > 0 up, moveZ > 0 forward.
   */
  update(dt: number, look: { x: number; y: number }, move: { x: number; y: number; z: number }, invertY: boolean, car: CarFrame, ground: Ground | null, out: CamPose): CamPose {
    // Look sensitivity scales with zoom so a telephoto view stays controllable.
    const zoom = this.fov.x / 55;
    this.yaw -= look.x * zoom;
    this.pitch = clamp(this.pitch - (invertY ? -look.y : look.y) * zoom, -1.45, 1.45);
    const cp = Math.cos(this.pitch);
    vF.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    // Right vector in the heading convention: yaw - 90°.
    vR.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
    // Smoothed velocity (no jerky starts and stops).
    vD.set(0, 0, 0).addScaledVector(vF, move.z).addScaledVector(vR, move.x);
    vD.y += move.y;
    if (vD.lengthSq() > 1) vD.normalize();
    vD.multiplyScalar(PHOTO_SPEED);
    const k = 1 - Math.exp(-10 * dt);
    this.vel.lerp(vD, k);
    this.pos.addScaledVector(this.vel, dt);
    // Stay within the radius around the car, then above the ground.
    vD.copy(this.pos).sub(car.pos);
    const d = vD.length();
    if (d > PHOTO_RADIUS) this.pos.copy(car.pos).addScaledVector(vD, PHOTO_RADIUS / d);
    if (ground) {
      const g = groundUnder(ground, this.pos.x, this.pos.y, this.pos.z) + 0.3;
      if (this.pos.y < g) {
        this.pos.y = g;
        // Lifting may push it past the radius: pull it in horizontally.
        vD.copy(this.pos).sub(car.pos);
        const dy = vD.y, h = Math.hypot(vD.x, vD.z);
        const hMax = Math.sqrt(Math.max(0, PHOTO_RADIUS * PHOTO_RADIUS - dy * dy));
        if (h > hMax && h > 1e-6) { this.pos.x = car.pos.x + vD.x * hMax / h; this.pos.z = car.pos.z + vD.z * hMax / h; }
      }
    }
    this.fov.step(this.fovTarget, 12, dt);
    out.p.copy(this.pos);
    out.t.copy(this.pos).add(vF);
    out.up.set(0, 1, 0);
    out.fov = this.fov.x;
    out.near = 0.1;
    return out;
  }
}
