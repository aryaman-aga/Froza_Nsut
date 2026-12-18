/**
 * Input bindings and response constants (plan Task 13, "Decisions pinned here"). Owner: Task 13.
 *
 * Keyboard codes are `KeyboardEvent.code` values (physical key positions), so WASD stays under the left
 * hand on AZERTY/QWERTZ layouts too. Gamepad indices follow the W3C "standard" mapping.
 */

/** Keyboard steering: rise toward full lock (1/s) and return to centre (1/s). */
export const KEY_STEER_RISE = 3.5;
export const KEY_STEER_RETURN = 6;
/** Keyboard throttle and brake ramp (1/s, both directions). */
export const KEY_PEDAL_RATE = 8;
/**
 * Optional speed sensitivity of the keyboard steering rise rate (via `input.setSpeed(mps)`): the rise rate
 * falls to (1 - KEY_STEER_SPEED_DROP) of its value between these speeds, so taps give finer corrections at
 * motorway speed. The steering lock itself is limited by the vehicle's steering assist, not here.
 */
export const KEY_STEER_SPEED_RANGE: readonly [number, number] = [15, 60];
export const KEY_STEER_SPEED_DROP = 0.4;

/** Left stick steering: radial-free per-axis deadzone and power curve. */
export const STICK_DEADZONE = 0.08;
export const STICK_EXPONENT = 1.6;
/** Analog triggers: a small deadzone against resting noise, then linear. */
export const TRIGGER_DEADZONE = 0.03;
/** Right stick look: deadzone, curve and full-deflection rate (rad/s). */
export const LOOK_STICK_DEADZONE = 0.12;
export const LOOK_STICK_EXPONENT = 1.5;
export const LOOK_STICK_RATE = 2.6;
/** D-pad zoom in photo mode (wheel notches per second). */
export const PAD_ZOOM_RATE = 6;

/** Mouse look sensitivity (rad per CSS px of drag) and wheel notch size (px in DOM_DELTA_PIXEL mode). */
export const MOUSE_LOOK_RAD_PER_PX = 0.0032;
export const WHEEL_NOTCH_PX = 100;
export const WHEEL_NOTCH_LINES = 3;

/** Longest gap between polls that ramps integrate over (s): a tab switch never jumps state. */
export const MAX_POLL_DT = 0.25;

export const KEYS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  shiftDown: ['KeyQ'],
  shiftUp: ['KeyE'],
  reset: ['KeyR'],
  camera: ['KeyC'],
  map: ['KeyM'],
  pause: ['Escape'],
  photo: ['KeyP'],
  perf: ['F3'],
  lookBack: ['KeyB'],
  /** Photo/free camera: WASD (or arrows) move, Q/E down/up. */
  moveForward: ['KeyW', 'ArrowUp'],
  moveBack: ['KeyS', 'ArrowDown'],
  moveLeft: ['KeyA', 'ArrowLeft'],
  moveRight: ['KeyD', 'ArrowRight'],
  moveUp: ['KeyE'],
  moveDown: ['KeyQ'],
} as const satisfies Record<string, readonly string[]>;

/** Keys whose browser default (page scroll, find-next) is suppressed while driving. */
export const PREVENT_DEFAULT_CODES: ReadonlySet<string> = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'F3',
]);

/** W3C standard gamepad mapping. */
export const PAD_BUTTON = {
  A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, L3: 10, R3: 11,
  UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, HOME: 16,
} as const;
export const PAD_AXIS = { LX: 0, LY: 1, RX: 2, RY: 3 } as const;

/**
 * Gamepad actions (plan): left stick steer, RT throttle, LT brake, A handbrake, X reset, Y camera,
 * B look back (held), LB/RB shift down/up, Start pause, View/Back map, right stick look, R3 photo.
 */
export const PAD = {
  handbrake: PAD_BUTTON.A,
  lookBack: PAD_BUTTON.B,
  reset: PAD_BUTTON.X,
  camera: PAD_BUTTON.Y,
  shiftDown: PAD_BUTTON.LB,
  shiftUp: PAD_BUTTON.RB,
  brake: PAD_BUTTON.LT,
  throttle: PAD_BUTTON.RT,
  map: PAD_BUTTON.BACK,
  pause: PAD_BUTTON.START,
  photo: PAD_BUTTON.R3,
  zoomIn: PAD_BUTTON.UP,
  zoomOut: PAD_BUTTON.DOWN,
} as const;
