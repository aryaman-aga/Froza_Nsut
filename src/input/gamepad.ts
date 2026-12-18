/**
 * Gamepad reading (W3C standard mapping): analog response curves and button edges. Owner: Task 13.
 * Pure functions plus a small reader that keeps the previous button states; no allocations per poll.
 */
import {
  LOOK_STICK_DEADZONE, LOOK_STICK_EXPONENT, PAD, PAD_AXIS, PAD_BUTTON, STICK_DEADZONE, STICK_EXPONENT,
  TRIGGER_DEADZONE,
} from './bindings';

export interface GamepadButtonLike { readonly value: number; readonly pressed: boolean }
/** The subset of the DOM Gamepad we read (tests pass plain objects). */
export interface GamepadLike {
  readonly connected: boolean;
  readonly mapping: string;
  readonly axes: ArrayLike<number>;
  readonly buttons: ArrayLike<GamepadButtonLike>;
  readonly timestamp: number;
}

/**
 * Stick response: zero inside the deadzone, then a power curve rescaled so it is continuous at the
 * deadzone edge and reaches exactly ±1 at full deflection. Odd-symmetric; non-finite input reads as 0.
 */
export function stickResponse(v: number, deadzone = STICK_DEADZONE, exponent = STICK_EXPONENT): number {
  if (!Number.isFinite(v)) return 0;
  const a = v < 0 ? -v : v;
  if (a <= deadzone) return 0;
  const n = Math.min(1, (a - deadzone) / (1 - deadzone));
  const y = Math.pow(n, exponent);
  return v < 0 ? -y : y;
}

/** Trigger response: small deadzone, then linear to 1. */
export function triggerResponse(v: number, deadzone = TRIGGER_DEADZONE): number {
  if (!Number.isFinite(v) || v <= deadzone) return 0;
  return Math.min(1, (v - deadzone) / (1 - deadzone));
}

const BUTTONS = 17;

function buttonValue(p: GamepadLike, i: number): number {
  const b = i < p.buttons.length ? p.buttons[i] : undefined;
  if (!b) return 0;
  const v = typeof b.value === 'number' && Number.isFinite(b.value) ? b.value : 0;
  return b.pressed && v < 0.5 ? 1 : v;
}

function axis(p: GamepadLike, i: number): number {
  const v = i < p.axes.length ? p.axes[i] : 0;
  return Number.isFinite(v) ? v : 0;
}

/** One gamepad's analog values and edges for the current poll. */
export class GamepadReader {
  steer = 0;
  throttle = 0;
  brake = 0;
  handbrake = 0;
  /** Right stick after its response curve (-1..1; +x right, +y up). */
  lookX = 0;
  lookY = 0;
  /** Left stick for the free camera (+x right, +z forward). */
  moveX = 0;
  moveZ = 0;
  lookBack = false;
  /** Anything beyond its deadzone this poll (device switching). */
  active = false;
  connected = false;
  private readonly prev = new Uint8Array(BUTTONS);
  private readonly cur = new Uint8Array(BUTTONS);

  /** Read `pad` (or nothing). Edges are relative to the previous read. */
  read(pad: GamepadLike | null): void {
    this.prev.set(this.cur);
    if (!pad || !pad.connected) {
      this.cur.fill(0);
      this.steer = this.throttle = this.brake = this.handbrake = this.lookX = this.lookY = this.moveX = this.moveZ = 0;
      this.lookBack = false;
      this.active = false;
      this.connected = false;
      return;
    }
    this.connected = true;
    let any = false;
    for (let i = 0; i < BUTTONS; i++) {
      const v = buttonValue(pad, i);
      const on = v > 0.5 ? 1 : 0;
      this.cur[i] = on;
      if (on) any = true;
    }
    const lx = axis(pad, PAD_AXIS.LX), ly = axis(pad, PAD_AXIS.LY);
    const rx = axis(pad, PAD_AXIS.RX), ry = axis(pad, PAD_AXIS.RY);
    this.steer = stickResponse(lx);
    this.moveX = this.steer;
    this.moveZ = 0 - stickResponse(ly);
    this.lookX = stickResponse(rx, LOOK_STICK_DEADZONE, LOOK_STICK_EXPONENT);
    this.lookY = 0 - stickResponse(ry, LOOK_STICK_DEADZONE, LOOK_STICK_EXPONENT);
    this.throttle = triggerResponse(buttonValue(pad, PAD.throttle));
    this.brake = triggerResponse(buttonValue(pad, PAD.brake));
    this.handbrake = buttonValue(pad, PAD.handbrake) > 0.5 ? 1 : 0;
    this.lookBack = this.cur[PAD.lookBack] === 1;
    this.active = any || this.steer !== 0 || this.moveZ !== 0 || this.lookX !== 0 || this.lookY !== 0 || this.throttle > 0 || this.brake > 0;
  }

  /** Button went down since the previous read. */
  pressed(i: number): boolean { return this.cur[i] === 1 && this.prev[i] === 0; }
  held(i: number): boolean { return this.cur[i] === 1; }
}

/** Pick the most recently used connected pad (standard mapping preferred). No allocations. */
export function pickGamepad(pads: ArrayLike<GamepadLike | null> | null | undefined): GamepadLike | null {
  if (!pads) return null;
  let best: GamepadLike | null = null;
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (!p || !p.connected) continue;
    if (!best) { best = p; continue; }
    const ps = p.mapping === 'standard', bs = best.mapping === 'standard';
    if ((ps && !bs) || (ps === bs && p.timestamp > best.timestamp)) best = p;
  }
  return best;
}

export { PAD_BUTTON };
