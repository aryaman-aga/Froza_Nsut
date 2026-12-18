/**
 * Camera rig: chase, far chase, hood, cockpit, cinematic (idle > 20 s or a viewpoint discovery) and photo
 * modes, the title-screen flyover and the 2.5 s swoop down to the car when driving starts.
 *
 * Smoothness: the rig follows the car visual's object (src/car/carVisual.ts), whose pose is the physics
 * state extrapolated to the frame's real time (240 Hz physics vs any refresh rate: no stepping jitter).
 * All controllers use exact critically damped springs (stable for any dt) and allocate nothing per frame.
 *
 * Input conventions (InputState): lookX > 0 looks right, lookY > 0 looks down (mouse-like; settings
 * invertLookY flips it); photo mode moveX > 0 right, moveY > 0 up, moveZ > 0 forward.
 *
 * Owner: Task 11.
 */
import { Object3D, Vector3 } from 'three';
import type { CameraMode, CameraRig, CarVisual, GameContext, InputState, VehicleState } from '../core/contracts';
import { TEST_MODE } from '../core/config';
import { clamp, damp, smoothstep, wrapAngle } from '../core/math';
import {
  CHASE, CHASE_FAR, ChaseCamera, copyPose, groundUnder, makeCarFrame, makePose, type CamPose, type CarFrame, type Ground,
  type LookState,
} from './chase';
import { OnboardCamera } from './onboard';
import { CinematicCamera } from './cinematic';
import { PhotoCamera } from './photo';
import { buildFlyoverPath, Flyover } from './flyover';

/** Driving camera cycle order (C / Y button). */
export const CYCLE: CameraMode[] = ['chase', 'far', 'hood', 'cockpit'];
export const IDLE_CINEMATIC_SECONDS = 20;
export const SWOOP_SECONDS = 2.5;
const LOOK_RETURN_DELAY = 0.9;  // s without look input before the view drifts back to centre
const FAR = 40000;

export const isDriveMode = (m: CameraMode) => m === 'chase' || m === 'far' || m === 'hood' || m === 'cockpit';

/** Surface (contracts Surface enum order) -> roughness for camera shake. */
const ROUGHNESS = [0, 0.15, 0.5, 0.7, 0.6, 0.5, 0.6, 0.8, 0.8, 0.3, 0.4, 0.6, 0.2];

interface Transition { active: boolean; kind: 'swoop' | 'blend'; t: number; duration: number; from: CamPose }

/** Optional extra methods of our own car visual (src/car/carVisual.ts). */
interface CarViewHooks { setViewMode?(mode: CameraMode): void }

/** The rig plus read-only state for tests and debugging. */
export interface CameraRigEx extends CameraRig {
  readonly flying: boolean;
  readonly transitioning: boolean;
  readonly pose: CamPose;
  readonly carFrame: CarFrame;
  readonly flyover: Flyover | null;
}

const vA = new Vector3();
const vB = new Vector3();
const vD = new Vector3();

export function createCameraRig(ctx: GameContext, car: CarVisual): CameraRig {
  const chase = new ChaseCamera();
  const onboard = new OnboardCamera();
  const cinematic = new CinematicCamera();
  const photo = new PhotoCamera();
  let flyover: Flyover | null = null;
  let flying = false;

  let mode: CameraMode = 'chase';
  let driveMode: CameraMode = 'chase';
  let autoCinematic = false;
  let idle = 0;
  let cinematicSeed = 0;

  const frame: CarFrame = makeCarFrame();
  const pose = makePose();         // controller output
  const blended = makePose();      // transition output
  const lastPose = makePose();     // last pose applied to the camera
  let havePose = false;
  const trans: Transition = { active: false, kind: 'blend', t: 0, duration: 1, from: makePose() };
  const look: LookState = { yaw: 0, pitch: 0, back: false };
  let lookIdle = 0;

  // Car kinematics history.
  const prevPos = new Vector3();
  const prevVel = new Vector3();
  let prevHeading = 0;
  let prevSimTime = -1;
  let havePrev = false;

  const ground: Ground | null = ctx.world && typeof ctx.world.heightAt === 'function' ? ctx.world : null;
  const viewHooks = car as CarVisual & CarViewHooks;
  const baseFov = () => ctx.settings?.value?.fov ?? 62;

  // Mouse wheel zoom in photo mode.
  const onWheel = (e: WheelEvent) => { if (mode === 'photo') photo.wheel(e.deltaY); };
  ctx.canvas?.addEventListener?.('wheel', onWheel, { passive: true });

  // Viewpoint discovery: a short camera moment towards the view.
  const offViewpoint = ctx.events?.on?.('viewpoint:discover', (e) => {
    if (mode === 'photo' || flying || ctx.mode !== 'drive' || !havePose) return;
    const vp = ctx.world?.challenges?.viewpoints?.find((v) => v.id === e.id);
    if (!vp) return;
    vA.set(vp.lookAt[0], vp.lookAt[1], vp.lookAt[2]);
    cinematic.startViewpoint(frame, lastPose, vA);
    setModeInternal('cinematic', false);
    autoCinematic = true;
  });

  function startTransition(kind: Transition['kind'], duration: number) {
    if (!havePose) return;
    copyPose(trans.from, lastPose);
    trans.active = true;
    trans.kind = kind;
    trans.t = 0;
    trans.duration = duration;
  }

  function resetLook() { look.yaw = 0; look.pitch = 0; lookIdle = 0; }

  function setModeInternal(m: CameraMode, user: boolean) {
    if (m === mode && !flying) return;
    const prev = mode;
    if (flying && m !== 'photo') {
      flying = false;
      startTransition('swoop', SWOOP_SECONDS);
    } else if (prev === 'cinematic' && cinematic.kind === 'viewpoint' && isDriveMode(m)) {
      startTransition('blend', 1.2);
    } else {
      trans.active = false;
    }
    if (m === 'photo' && havePose) photo.enter(lastPose);
    if (m === 'cinematic' && user) { autoCinematic = false; cinematic.startIdle(frame, ground, cinematicSeed++); }
    if (isDriveMode(m)) { driveMode = m; autoCinematic = false; }
    if (m !== prev) {
      chase.reset();
      onboard.reset();
      resetLook();
    }
    mode = m;
    idle = 0;
    viewHooks.setViewMode?.(m);
  }

  /** Gather the car's interpolated pose and kinematics for this frame. */
  function gather(state: VehicleState, dt: number, simT: number) {
    const o = car.object;
    frame.pos.copy(o.position);
    frame.quat.copy(o.quaternion);
    frame.fwd.set(0, 0, 1).applyQuaternion(frame.quat);
    frame.up.set(0, 1, 0).applyQuaternion(frame.quat);
    frame.right.set(-1, 0, 0).applyQuaternion(frame.quat);
    frame.heading = Math.atan2(frame.fwd.x, frame.fwd.z);
    frame.pitch = Math.asin(clamp(frame.fwd.y, -1, 1));
    const v = state.velocity;
    if (v && Number.isFinite(v.x + v.y + v.z)) frame.vel.copy(v); else frame.vel.set(0, 0, 0);
    frame.speed = frame.vel.length();
    frame.fwdSpeed = frame.vel.dot(frame.fwd);
    frame.onGround = state.onGround !== false;
    frame.roughness = ROUGHNESS[state.surface as number] ?? 0;

    // Teleport / reset: the pose jumped further than the car could travel.
    const jump = havePrev ? frame.pos.distanceTo(prevPos) : Infinity;
    frame.teleported = !havePrev || !(jump <= 20 + frame.speed * Math.max(dt, 0.016) * 3);

    if (frame.teleported) {
      frame.accel.set(0, 0, 0);
      frame.yawRate = 0;
    } else {
      // Acceleration from physics velocity over simulated time (exact average over the frame's steps).
      const dts = simT - prevSimTime;
      if (dts > 1e-5) {
        vA.copy(frame.vel).sub(prevVel).divideScalar(dts);
        if (vA.lengthSq() > 2500) vA.setLength(50); // collisions: clamp the spike
        frame.accel.lerp(vA, 1 - Math.exp(-12 * Math.max(dt, dts)));
      }
      if (dt > 0) frame.yawRate = damp(frame.yawRate, wrapAngle(frame.heading - prevHeading) / dt, 10, dt);
    }
    if (simT !== prevSimTime || frame.teleported) { prevVel.copy(frame.vel); prevSimTime = simT; }
    prevPos.copy(frame.pos);
    prevHeading = frame.heading;
    havePrev = true;
  }

  function handleLook(input: InputState, dt: number, onboardMode: boolean) {
    const lx = Number.isFinite(input.lookX) ? input.lookX : 0;
    const ly = Number.isFinite(input.lookY) ? input.lookY : 0;
    const invert = ctx.settings?.value?.invertLookY ? -1 : 1;
    if (lx !== 0 || ly !== 0) {
      look.yaw -= lx;                 // lookX > 0 looks right; yaw + = left
      look.pitch -= ly * invert;      // lookY > 0 looks down (mouse-like)
      lookIdle = 0;
    } else {
      lookIdle += dt;
      if (lookIdle > LOOK_RETURN_DELAY) {
        look.yaw = damp(look.yaw, 0, 3.5, dt);
        look.pitch = damp(look.pitch, 0, 3.5, dt);
      }
    }
    look.yaw = onboardMode ? clamp(look.yaw, -2.2, 2.2) : wrapAngle(look.yaw);
    look.pitch = onboardMode ? clamp(look.pitch, -0.6, 0.6) : clamp(look.pitch, -0.35, 0.7);
    look.back = !!input.lookBack;
  }

  function socketFor(kind: 'hood' | 'cockpit'): Object3D | null {
    const s = car.sockets;
    return (kind === 'hood' ? s?.hood : s?.cockpit) ?? null;
  }

  /** The pose of a driving camera mode this frame. */
  function drivePose(m: CameraMode, dt: number, input: InputState | null, driving: boolean) {
    if (m === 'hood' || m === 'cockpit') {
      if (driving && input) handleLook(input, dt, true); else resetLook();
      onboard.update(dt, m, frame, socketFor(m), look, baseFov(), pose);
    } else {
      if (driving && input) handleLook(input, dt, false); else resetLook();
      chase.update(dt, frame, m === 'far' ? CHASE_FAR : CHASE, look, baseFov(), ground, pose);
    }
  }

  /** Cubic Bezier swoop from the flyover pose down to the live chase pose. */
  function applySwoop(e: number, from: CamPose, to: CamPose, out: CamPose) {
    const P0 = from.p, P3 = to.p;
    const dx = P3.x - P0.x, dz = P3.z - P0.z;
    const D = Math.hypot(dx, dz);
    // P1: a third of the way, staying high; P2: behind and above the car, along its heading.
    vA.set(P0.x + dx * 0.35, Math.max(P0.y, P3.y + 30), P0.z + dz * 0.35);
    const back = Math.min(45, 0.2 * D + 12);
    vB.set(P3.x - frame.fwd.x * back, P3.y + Math.min(35, 0.08 * D + 10), P3.z - frame.fwd.z * back);
    const u = 1 - e;
    out.p.set(0, 0, 0)
      .addScaledVector(P0, u * u * u)
      .addScaledVector(vA, 3 * u * u * e)
      .addScaledVector(vB, 3 * u * e * e)
      .addScaledVector(P3, e * e * e);
    out.t.copy(from.t).lerp(to.t, smoothstep(0, 0.75, e));
    out.up.copy(from.up).lerp(to.up, e).normalize();
    out.fov = from.fov + (to.fov - from.fov) * e;
    out.near = e > 0.9 ? to.near : Math.max(from.near, to.near);
    if (ground) {
      const g = groundUnder(ground, out.p.x, out.p.y, out.p.z) + 1;
      if (out.p.y < g) out.p.y = g;
    }
  }

  function applyBlend(e: number, from: CamPose, to: CamPose, out: CamPose) {
    out.p.copy(from.p).lerp(to.p, e);
    out.t.copy(from.t).lerp(to.t, e);
    out.up.copy(from.up).lerp(to.up, e).normalize();
    out.fov = from.fov + (to.fov - from.fov) * e;
    out.near = Math.min(from.near, to.near);
  }

  function applyToCamera(c: GameContext, p: CamPose) {
    const cam = c.camera;
    cam.position.copy(p.p);
    cam.up.copy(p.up);
    // lookAt degenerates when the target equals the position: keep the previous orientation then.
    if (vD.copy(p.t).sub(p.p).lengthSq() > 1e-8) cam.lookAt(p.t);
    let dirty = false;
    if (Math.abs(cam.fov - p.fov) > 1e-4) { cam.fov = p.fov; dirty = true; }
    if (cam.near !== p.near) { cam.near = p.near; dirty = true; }
    if (cam.far !== FAR) { cam.far = FAR; dirty = true; }
    if (dirty) cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    c.focus.copy(cam.position);
  }

  const rig: CameraRigEx = {
    name: 'camera',
    get mode() { return mode; },
    set mode(m: CameraMode) { setModeInternal(m, true); },
    get flying() { return flying; },
    get transitioning() { return trans.active; },
    get pose() { return lastPose; },
    get carFrame() { return frame; },
    get flyover() { return flyover; },

    setMode(m: CameraMode) { setModeInternal(m, true); },

    cycle() {
      if (!isDriveMode(mode)) { setModeInternal(driveMode, true); return; }
      const next = CYCLE[(CYCLE.indexOf(mode) + 1) % CYCLE.length];
      setModeInternal(next, true);
      // Remember the choice (photo mode and the next session return to it).
      try { if (ctx.settings?.value?.camera !== next) ctx.settings?.set?.('camera', next); } catch { /* settings optional */ }
    },

    startFlyover() {
      if (!flyover) {
        try {
          flyover = new Flyover(buildFlyoverPath(ctx.world));
        } catch (e) {
          console.warn('[camera] flyover path failed; circling the spawn instead', e);
          const spawn = ctx.world?.meta?.spawn ?? { x: 0, z: 0, heading: 0 };
          flyover = new Flyover(buildFlyoverPath({
            meta: { regions: [], lakes: [], spawn, boundary: 3950 },
            heightAt: (x, z) => { const h = ctx.world?.heightAt?.(x, z); return Number.isFinite(h) ? (h as number) : 0; },
          }));
        }
      }
      flying = true;
      trans.active = false;
    },

    updateRig(c: GameContext, state: VehicleState, input: InputState) {
      const dt = Math.max(0, Math.min(c.time.dt, 0.1));
      gather(state, dt, c.time.simTime);

      // Menus and the map freeze the camera where it is (the car is frozen too).
      if ((c.mode === 'paused' || c.mode === 'map' || c.mode === 'loading') && havePose) { c.focus.copy(c.camera.position); return; }

      const driving = c.mode === 'drive';
      if (driving && !flying && mode !== 'photo') {
        const controls = Math.abs(input.throttle) + Math.abs(input.brake) + Math.abs(input.steer) + Math.abs(input.handbrake) > 0.02
          || input.lookX !== 0 || input.lookY !== 0 || !!input.lookBack;
        const moving = frame.speed > 1.5;
        if (mode === 'cinematic' && autoCinematic) {
          // Idle shots end on any input; a viewpoint moment ignores plain cruising and ends on steering/braking.
          const interrupt = cinematic.kind === 'idle'
            ? controls || moving
            : cinematic.time > 1.5 && (Math.abs(input.steer) > 0.3 || input.brake > 0.3 || input.handbrake > 0.3 || input.lookX !== 0 || input.lookY !== 0);
          if (interrupt) setModeInternal(driveMode, false);
        }
        if (controls || moving) idle = 0;
        else {
          idle += dt;
          // Idle cinematic (not in headless tests: their screenshots must be deterministic).
          if (!TEST_MODE && idle > IDLE_CINEMATIC_SECONDS && isDriveMode(mode)) {
            cinematic.startIdle(frame, ground, cinematicSeed++);
            setModeInternal('cinematic', false);
            autoCinematic = true;
          }
        }
      }

      if (flying && flyover) {
        flyover.update(dt, pose);
      } else if (isDriveMode(mode)) {
        drivePose(mode, dt, input, driving);
      } else if (mode === 'cinematic') {
        cinematic.update(dt, frame, ground, pose);
        if (cinematic.finished) {
          setModeInternal(driveMode, false);
          drivePose(driveMode, dt, input, driving);
        }
      } else if (mode === 'photo') {
        photo.update(dt, { x: input.lookX || 0, y: input.lookY || 0 }, { x: input.moveX || 0, y: input.moveY || 0, z: input.moveZ || 0 },
          !!c.settings?.value?.invertLookY, frame, ground, pose);
      }

      // Transitions (swoop from the flyover, blend back from a viewpoint moment).
      let out = pose;
      if (trans.active) {
        trans.t += dt;
        const u = clamp(trans.t / trans.duration, 0, 1);
        const e = u * u * u * (u * (u * 6 - 15) + 10); // smootherstep
        if (trans.kind === 'swoop') applySwoop(e, trans.from, pose, blended);
        else applyBlend(e, trans.from, pose, blended);
        out = blended;
        if (u >= 1) trans.active = false;
      }

      if (!Number.isFinite(out.p.x + out.p.y + out.p.z + out.t.x + out.t.y + out.t.z + out.fov + out.up.x + out.up.y + out.up.z)) {
        // Never let a bad state reach the camera: keep the last good pose and re-seed the controllers.
        chase.reset();
        onboard.reset();
        trans.active = false;
        if (havePose) { c.focus.copy(c.camera.position); return; }
        out.p.set(0, 50, 0);
        out.t.set(0, 0, 100);
        out.up.set(0, 1, 0);
        out.fov = 60;
        out.near = 0.25;
      }
      applyToCamera(c, out);
      copyPose(lastPose, out);
      havePose = true;
    },

    dispose() {
      ctx.canvas?.removeEventListener?.('wheel', onWheel);
      offViewpoint?.();
    },
  };
  return rig;
}
