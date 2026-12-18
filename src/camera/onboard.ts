/**
 * Onboard cameras: hood and cockpit, mounted on the car's sockets (CAM_Hood, CAM_Cockpit) and moving with
 * the body (pitch and roll included). The cockpit adds a small head motion from G-forces (the head lags the
 * car: back under acceleration, forward under braking, outwards in corners) and looks a little into turns.
 * Owner: Task 11. Allocation-free per frame.
 */
import { Object3D, Quaternion, Vector3 } from 'three';
import { clamp, smoothstep } from '../core/math';
import { Spring, VecSpring, type CamPose, type CarFrame, type LookState } from './chase';

/** Socket positions in model space when the model has none (architecture §6 / plan Task 5). */
export const DEFAULT_SOCKETS = {
  cockpit: new Vector3(0.37, 1.06, -0.30),
  hood: new Vector3(0, 1.12, 0.55),
  bumper: new Vector3(0, 0.45, 2.30),
};

export const COCKPIT_FOV = 68;

const UP = new Vector3(0, 1, 0);
const X_AXIS = new Vector3(1, 0, 0);
const qLook = new Quaternion();
const qTmp = new Quaternion();
const vLocal = new Vector3();
const vDir = new Vector3();
const vHead = new Vector3();
const vTarget = new Vector3();
const vInv = new Quaternion();

export class OnboardCamera {
  readonly head = new VecSpring();        // head offset in car space (m)
  readonly headYaw = new Spring();        // look into turns (rad)
  readonly fov = new Spring();
  readonly lookYaw = new Spring();
  readonly lookPitch = new Spring();
  private ready = false;

  reset() { this.ready = false; }

  /**
   * kind 'hood' | 'cockpit' | 'bumper'. `socket` is the model's socket node (or null: DEFAULT_SOCKETS).
   * `baseFov` = settings.fov (hood); the cockpit uses COCKPIT_FOV.
   */
  update(dt: number, kind: 'hood' | 'cockpit' | 'bumper', car: CarFrame, socket: Object3D | null, look: LookState, baseFov: number, out: CamPose): CamPose {
    const cockpit = kind === 'cockpit';
    // Socket position in model space.
    if (socket) {
      // Position of the socket relative to the car (socket may be nested under the model root).
      socket.getWorldPosition(vLocal);
      vLocal.sub(car.pos);
      vInv.copy(car.quat).invert();
      vLocal.applyQuaternion(vInv);
    } else {
      vLocal.copy(cockpit ? DEFAULT_SOCKETS.cockpit : kind === 'hood' ? DEFAULT_SOCKETS.hood : DEFAULT_SOCKETS.bumper);
    }

    // G-force head motion (cockpit only), in car space: acceleration in the car frame, head moves against it.
    vInv.copy(car.quat).invert();
    vDir.copy(car.accel).applyQuaternion(vInv); // local acceleration (x = left, y = up, z = forward)
    const k = 0.0042; // m per m/s² (~4 cm at 1 g)
    vTarget.set(
      clamp(-vDir.x * k, -0.06, 0.06),
      clamp(-vDir.y * k * 0.5, -0.03, 0.03),
      clamp(-vDir.z * k, -0.06, 0.06),
    );
    if (!cockpit) vTarget.set(0, 0, 0);
    const fovTarget = cockpit ? COCKPIT_FOV + 2 * smoothstep(30, 80, car.speed) : baseFov + 4 + 6 * smoothstep(8, 75, car.speed);
    // Look into the turn: a fraction of the yaw rate (heading convention: + = left).
    const yawTarget = cockpit ? clamp(car.yawRate * 0.11, -0.12, 0.12) * smoothstep(1, 6, car.speed) : 0;
    if (!this.ready || car.teleported) {
      this.head.reset(vTarget);
      this.headYaw.reset(yawTarget);
      this.fov.reset(fovTarget);
      this.ready = true;
    }
    this.head.step(vTarget, 9, dt, vHead);
    this.headYaw.step(yawTarget, 4, dt);
    this.fov.step(fovTarget, 3, dt);
    this.lookYaw.step(clamp(look.yaw, -2.2, 2.2), 16, dt);
    this.lookPitch.step(clamp(look.pitch, -0.6, 0.6), 16, dt);

    // Position: socket + head offset, in the car frame.
    vLocal.add(vHead);
    out.p.copy(vLocal).applyQuaternion(car.quat).add(car.pos);

    // Direction: car forward, rotated by head yaw, look-around and look-back (about the car's up axis).
    const yaw = this.headYaw.x + this.lookYaw.x + (look.back ? Math.PI : 0);
    qLook.setFromAxisAngle(UP, yaw);
    qTmp.setFromAxisAngle(X_AXIS, -this.lookPitch.x);
    qLook.multiply(qTmp);
    vDir.set(0, 0, 10).applyQuaternion(qLook).applyQuaternion(car.quat);
    out.t.copy(out.p).add(vDir);
    out.up.copy(car.up);
    out.fov = this.fov.x;
    out.near = 0.1;
    return out;
  }
}
