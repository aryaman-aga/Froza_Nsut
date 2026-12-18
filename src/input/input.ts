/**
 * Input: keyboard + mouse + gamepad -> InputState (contracts). Owner: Task 13.
 *
 * poll() is called once per rendered frame (main.ts) and returns the same object every time (no
 * allocations). Edge-triggered actions are true for exactly one poll after the press, even if the key was
 * pressed and released between two polls. Keyboard steering and pedals are ramped (bindings.ts); gamepad
 * axes go through deadzones and response curves (gamepad.ts). `device` is the device used last.
 *
 * Conventions for the camera rig (Task 11):
 * - lookX/lookY are radians for this poll: mouse drag on the canvas (right button, or left button) and the
 *   right stick (rate x dt). +lookX = look right, +lookY = look up (not inverted: apply settings.invertLookY
 *   in the camera).
 * - moveX/moveY/moveZ (photo camera): +x right, +y up, +z forward. Keyboard WASD/arrows + Q/E (down/up);
 *   gamepad left stick + RT/LT (up/down). They are reported in every mode; the driving axes are too, and
 *   main.ts only feeds the driving axes to the car while driving.
 * - zoom (extension, not yet in contracts): wheel notches this poll, + = zoom in (narrower FOV); gamepad
 *   d-pad up/down zooms at PAD_ZOOM_RATE notches/s.
 */
import type { Input, InputState } from '../core/contracts';
import {
  KEYS, KEY_PEDAL_RATE, KEY_STEER_RETURN, KEY_STEER_RISE, KEY_STEER_SPEED_DROP, KEY_STEER_SPEED_RANGE,
  LOOK_STICK_RATE, MAX_POLL_DT, MOUSE_LOOK_RAD_PER_PX, PAD, PAD_ZOOM_RATE,
} from './bindings';
import { Keyboard, type ListenerTarget } from './keyboard';
import { Mouse } from './mouse';
import { GamepadReader, pickGamepad, type GamepadLike } from './gamepad';

export type { GamepadLike } from './gamepad';

/** InputState plus extensions (proposed for contracts.ts). */
export interface TarnwaldInputState extends InputState {
  /** Wheel/d-pad zoom this poll in notches, + = zoom in. */
  zoom: number;
}

export interface TarnwaldInput extends Input {
  poll(): TarnwaldInputState;
  /** Optional: current vehicle speed (m/s) for the speed-sensitive keyboard steering rate. */
  setSpeed(mps: number): void;
  /** The object poll() fills. */
  readonly state: TarnwaldInputState;
}

export interface InputOptions {
  /** Clock in ms (default performance.now). */
  now?: () => number;
  /** Gamepad source (default navigator.getGamepads). */
  getGamepads?: () => ArrayLike<GamepadLike | null> | null | undefined;
}

/** Keyboard steering ramp: back toward centre at `ret`, away from it at `rise`; splits a poll that crosses zero. */
export function rampSteer(cur: number, target: number, dt: number, rise: number, ret: number): number {
  let t = dt;
  if (cur > 0 && target < cur) {
    const goal = target > 0 ? target : 0;
    const need = (cur - goal) / ret;
    if (need >= t) return cur - ret * t;
    t -= need; cur = goal;
    if (target >= 0) return cur;
  } else if (cur < 0 && target > cur) {
    const goal = target < 0 ? target : 0;
    const need = (goal - cur) / ret;
    if (need >= t) return cur + ret * t;
    t -= need; cur = goal;
    if (target <= 0) return cur;
  }
  if (target > cur) return Math.min(target, cur + rise * t);
  if (target < cur) return Math.max(target, cur - rise * t);
  return cur;
}

/** Move toward a target at a fixed rate. */
export function rampToward(cur: number, target: number, step: number): number {
  if (cur < target) return Math.min(target, cur + step);
  if (cur > target) return Math.max(target, cur - step);
  return cur;
}

const clamp1 = (v: number) => (v < -1 ? -1 : v > 1 ? 1 : v);

function defaultGamepads(): ArrayLike<GamepadLike | null> | null {
  try {
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    return nav && typeof nav.getGamepads === 'function' ? (nav.getGamepads() as unknown as ArrayLike<GamepadLike | null>) : null;
  } catch {
    return null; // e.g. blocked by a permissions policy
  }
}

/** Keyboard + gamepad with smoothing (keyboard steering rate-limited and speed-sensitive via setSpeed()). */
export function createInput(target: Window, opts: InputOptions = {}): TarnwaldInput {
  const win = target as unknown as ListenerTarget & { document?: ListenerTarget };
  const doc = win.document ?? null;
  const now = opts.now ?? (() => performance.now());
  const getPads = opts.getGamepads ?? defaultGamepads;

  const kb = new Keyboard(win, doc);
  const mouse = new Mouse(win);
  const pad = new GamepadReader();

  let knownPads = 0;
  const onPadConnected = () => { knownPads++; };
  const onPadDisconnected = () => { knownPads = Math.max(0, knownPads - 1); };
  win.addEventListener('gamepadconnected', onPadConnected);
  win.addEventListener('gamepaddisconnected', onPadDisconnected);

  const st: TarnwaldInputState = {
    throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false,
    reset: false, camera: false, map: false, pause: false, photo: false, perf: false, lookBack: false,
    lookX: 0, lookY: 0, moveX: 0, moveY: 0, moveZ: 0, device: 'keyboard', zoom: 0,
  };
  // Keyboard ramp states (kept separately from the combined output).
  let kSteer = 0, kThrottle = 0, kBrake = 0;
  let speed = 0;
  let last = now();
  let lastSlowPadPoll = -Infinity;

  const input: TarnwaldInput = {
    state: st,
    get gamepad() { return pad.connected; },
    setSpeed(mps: number) { speed = Number.isFinite(mps) ? Math.abs(mps) : 0; },
    poll() {
      const t = now();
      let dt = (t - last) / 1000;
      last = t;
      if (!(dt > 0)) dt = 0;
      else if (dt > MAX_POLL_DT) dt = MAX_POLL_DT;

      if (kb.released) {
        kb.released = false;
        kSteer = kThrottle = kBrake = 0;
      }

      // Gamepads: poll while one is known, and about once a second otherwise (some browsers skip the event).
      if (knownPads > 0 || pad.connected || t - lastSlowPadPoll > 1000) {
        lastSlowPadPoll = t;
        pad.read(pickGamepad(getPads()));
      }

      // Keyboard driving axes.
      const right = kb.isDown(KEYS.right) ? 1 : 0, left = kb.isDown(KEYS.left) ? 1 : 0;
      const v0 = KEY_STEER_SPEED_RANGE[0], v1 = KEY_STEER_SPEED_RANGE[1];
      const sp = speed <= v0 ? 0 : speed >= v1 ? 1 : (speed - v0) / (v1 - v0);
      const rise = KEY_STEER_RISE * (1 - KEY_STEER_SPEED_DROP * sp * sp * (3 - 2 * sp));
      kSteer = rampSteer(kSteer, right - left, dt, rise, KEY_STEER_RETURN);
      kThrottle = rampToward(kThrottle, kb.isDown(KEYS.throttle) ? 1 : 0, KEY_PEDAL_RATE * dt);
      kBrake = rampToward(kBrake, kb.isDown(KEYS.brake) ? 1 : 0, KEY_PEDAL_RATE * dt);

      st.steer = clamp1(kSteer + pad.steer);
      st.throttle = Math.max(kThrottle, pad.throttle);
      st.brake = Math.max(kBrake, pad.brake);
      st.handbrake = Math.max(kb.isDown(KEYS.handbrake) ? 1 : 0, pad.handbrake);

      // Edge-triggered actions.
      st.shiftUp = kb.wasPressed(KEYS.shiftUp) || pad.pressed(PAD.shiftUp);
      st.shiftDown = kb.wasPressed(KEYS.shiftDown) || pad.pressed(PAD.shiftDown);
      st.reset = kb.wasPressed(KEYS.reset) || pad.pressed(PAD.reset);
      st.camera = kb.wasPressed(KEYS.camera) || pad.pressed(PAD.camera);
      st.map = kb.wasPressed(KEYS.map) || pad.pressed(PAD.map);
      st.pause = kb.wasPressed(KEYS.pause) || pad.pressed(PAD.pause);
      st.photo = kb.wasPressed(KEYS.photo) || pad.pressed(PAD.photo);
      st.perf = kb.wasPressed(KEYS.perf);
      st.lookBack = kb.isDown(KEYS.lookBack) || pad.lookBack;

      // Camera look: mouse drag (already a delta) + right stick (a rate).
      // (written as subtractions from 0 so a resting stick reports +0, never -0)
      st.lookX = mouse.dx * MOUSE_LOOK_RAD_PER_PX + pad.lookX * LOOK_STICK_RATE * dt;
      st.lookY = pad.lookY * LOOK_STICK_RATE * dt - mouse.dy * MOUSE_LOOK_RAD_PER_PX + 0;
      st.zoom = ((pad.held(PAD.zoomIn) ? 1 : 0) - (pad.held(PAD.zoomOut) ? 1 : 0)) * PAD_ZOOM_RATE * dt - mouse.wheel + 0;

      // Free camera movement.
      st.moveX = clamp1((kb.isDown(KEYS.moveRight) ? 1 : 0) - (kb.isDown(KEYS.moveLeft) ? 1 : 0) + pad.moveX);
      st.moveZ = clamp1((kb.isDown(KEYS.moveForward) ? 1 : 0) - (kb.isDown(KEYS.moveBack) ? 1 : 0) + pad.moveZ);
      st.moveY = clamp1((kb.isDown(KEYS.moveUp) ? 1 : 0) - (kb.isDown(KEYS.moveDown) ? 1 : 0) + pad.throttle - pad.brake);

      if (kb.activity || mouse.activity) st.device = 'keyboard';
      else if (pad.active) st.device = 'gamepad';

      kb.endPoll();
      mouse.endPoll();
      return st;
    },
    dispose() {
      kb.dispose();
      mouse.dispose();
      win.removeEventListener('gamepadconnected', onPadConnected);
      win.removeEventListener('gamepaddisconnected', onPadDisconnected);
    },
  };
  return input;
}
