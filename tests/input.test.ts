import { describe, expect, it } from 'vitest';
import { createInput, type GamepadLike, type TarnwaldInput } from '../src/input/input';
import { stickResponse, triggerResponse } from '../src/input/gamepad';
import { KEY_PEDAL_RATE, KEY_STEER_RETURN, KEY_STEER_RISE, PAD_BUTTON, STICK_DEADZONE, STICK_EXPONENT } from '../src/input/bindings';

/* ---------- a tiny DOM stand-in (vitest runs in Node) ---------- */

type Fn = (e: any) => void;
class FakeTarget {
  private l = new Map<string, Set<Fn>>();
  addEventListener(t: string, fn: Fn) { if (!this.l.has(t)) this.l.set(t, new Set()); this.l.get(t)!.add(fn); }
  removeEventListener(t: string, fn: Fn) { this.l.get(t)?.delete(fn); }
  fire(t: string, e: any = {}) { for (const fn of [...(this.l.get(t) ?? [])]) fn(e); }
  count() { let n = 0; for (const s of this.l.values()) n += s.size; return n; }
}
class FakeWindow extends FakeTarget {
  document = Object.assign(new FakeTarget(), { hidden: false });
}

function rig(pads: (GamepadLike | null)[] = []) {
  const win = new FakeWindow();
  let t = 0;
  const input = createInput(win as unknown as Window, { now: () => t, getGamepads: () => pads });
  const key = (type: 'keydown' | 'keyup', code: string, extra: Record<string, unknown> = {}) =>
    win.fire(type, { code, key: code, repeat: false, target: null, preventDefault() {}, ...extra });
  return {
    win, input,
    down: (code: string, extra?: Record<string, unknown>) => key('keydown', code, extra),
    up: (code: string) => key('keyup', code),
    /** Advance the clock by ms and poll. */
    pollAt: (ms: number) => { t += ms; return input.poll(); },
  };
}

function pad(axes: number[] = [0, 0, 0, 0], pressed: Record<number, number> = {}): GamepadLike {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ value: pressed[i] ?? 0, pressed: (pressed[i] ?? 0) > 0.5 }));
  return { connected: true, mapping: 'standard', axes, buttons, timestamp: 0 };
}

/* ---------- tests ---------- */

describe('keyboard steer ramps and returns', () => {
  it('rises at the pinned rate, saturates, then returns to centre faster without overshoot', () => {
    const r = rig();
    r.pollAt(0);
    r.down('KeyD');
    expect(r.pollAt(100).steer).toBeCloseTo(KEY_STEER_RISE * 0.1, 5);
    expect(r.pollAt(100).steer).toBeCloseTo(KEY_STEER_RISE * 0.2, 5);
    expect(r.pollAt(200).steer).toBe(1);
    r.up('KeyD');
    expect(r.pollAt(50).steer).toBeCloseTo(1 - KEY_STEER_RETURN * 0.05, 5);
    expect(r.pollAt(500).steer).toBe(0);
    expect(KEY_STEER_RISE).toBeGreaterThan(3); expect(KEY_STEER_RISE).toBeLessThan(4);
    expect(KEY_STEER_RETURN).toBeGreaterThan(5); expect(KEY_STEER_RETURN).toBeLessThan(7);
  });

  it('left is negative (A and ArrowLeft), and reversing returns through zero at the return rate first', () => {
    const r = rig();
    r.pollAt(0);
    r.down('ArrowLeft');
    expect(r.pollAt(100).steer).toBeCloseTo(-KEY_STEER_RISE * 0.1, 5);
    r.pollAt(1000);
    r.up('ArrowLeft');
    r.down('KeyD');
    // from -1: 0.1 s at the return rate (-> -0.4), then rising again
    expect(r.pollAt(100).steer).toBeCloseTo(-1 + KEY_STEER_RETURN * 0.1, 5);
    // crossing zero within one poll splits the time: 0.4/6 s returning, the rest rising
    const s = r.pollAt(100).steer;
    const tReturn = (1 - KEY_STEER_RETURN * 0.1) / KEY_STEER_RETURN;
    expect(s).toBeCloseTo((0.1 - tReturn) * KEY_STEER_RISE, 5);
  });

  it('pedals ramp at ~8/s and both directions cancel to zero steer', () => {
    const r = rig();
    r.pollAt(0);
    r.down('KeyW');
    expect(r.pollAt(50).throttle).toBeCloseTo(KEY_PEDAL_RATE * 0.05, 5);
    expect(r.pollAt(200).throttle).toBe(1);
    r.up('KeyW');
    expect(r.pollAt(50).throttle).toBeCloseTo(1 - KEY_PEDAL_RATE * 0.05, 5);
    r.down('KeyS');
    expect(r.pollAt(500).brake).toBe(1);
    r.down('KeyA'); r.down('KeyD');
    expect(r.pollAt(300).steer).toBe(0);
  });

  it('a huge gap between polls (tab switch) does not overshoot, dt 0 changes nothing', () => {
    const r = rig();
    r.pollAt(0);
    r.down('KeyD');
    const a = r.pollAt(30000).steer;
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThanOrEqual(1);
    expect(r.pollAt(0).steer).toBe(a);
  });
});

describe('gamepad deadzone and response curve', () => {
  it('stick response: zero inside the deadzone, continuous at its edge, power curve, odd symmetry', () => {
    expect(STICK_DEADZONE).toBeCloseTo(0.08, 5);
    expect(STICK_EXPONENT).toBeCloseTo(1.6, 5);
    expect(stickResponse(0)).toBe(0);
    expect(stickResponse(0.05)).toBe(0);
    expect(stickResponse(0.08)).toBe(0);
    expect(stickResponse(0.0801)).toBeLessThan(1e-4);
    expect(stickResponse(1)).toBeCloseTo(1, 6);
    expect(stickResponse(-1)).toBeCloseTo(-1, 6);
    expect(stickResponse(0.5)).toBeCloseTo(Math.pow((0.5 - 0.08) / 0.92, 1.6), 6);
    expect(stickResponse(-0.5)).toBeCloseTo(-stickResponse(0.5), 9);
    expect(stickResponse(1.3)).toBeCloseTo(1, 6); // out-of-range hardware values clamp
    let prev = -Infinity;
    for (let v = -1; v <= 1; v += 0.01) { const y = stickResponse(v); expect(y).toBeGreaterThanOrEqual(prev - 1e-12); prev = y; }
    expect(triggerResponse(0.01)).toBe(0);
    expect(triggerResponse(1)).toBeCloseTo(1, 6);
  });

  it('maps the standard layout to driving axes and reports the device last used', () => {
    const pads: (GamepadLike | null)[] = [null];
    const r = rig(pads);
    r.pollAt(0);
    pads[0] = pad([0.5, 0, 0, 0], { [PAD_BUTTON.RT]: 0.6, [PAD_BUTTON.A]: 1 });
    r.win.fire('gamepadconnected', { gamepad: pads[0] });
    const s = r.pollAt(16);
    expect(r.input.gamepad).toBe(true);
    expect(s.device).toBe('gamepad');
    expect(s.steer).toBeCloseTo(stickResponse(0.5), 6);
    expect(s.throttle).toBeCloseTo(triggerResponse(0.6), 6);
    expect(s.handbrake).toBe(1);
    expect(s.brake).toBe(0);
    // stick resting slightly off-centre stays silent
    pads[0] = pad([0.06, -0.05, 0.07, 0.02]);
    const q = r.pollAt(16);
    expect(q.steer).toBe(0);
    expect(q.lookX).toBe(0);
    expect(q.lookY).toBe(0);
    // touching the keyboard switches the device back
    r.down('KeyW');
    expect(r.pollAt(16).device).toBe('keyboard');
  });
});

describe('blur releases all keys', () => {
  it('window blur drops held keys and ramped axes at once', () => {
    const r = rig();
    r.pollAt(0);
    for (const k of ['KeyW', 'KeyD', 'Space', 'KeyB']) r.down(k);
    r.pollAt(250);
    const s = r.pollAt(250);
    expect(s.throttle).toBe(1); expect(s.steer).toBe(1); expect(s.handbrake).toBe(1); expect(s.lookBack).toBe(true);
    r.win.fire('blur');
    const t = r.pollAt(16);
    expect(t.throttle).toBe(0); expect(t.steer).toBe(0); expect(t.handbrake).toBe(0); expect(t.lookBack).toBe(false);
    expect(r.pollAt(500).throttle).toBe(0); // no keyup ever arrived, still released
  });

  it('a hidden page releases keys too, and dispose removes every listener', () => {
    const r = rig();
    r.pollAt(0);
    r.down('KeyW');
    expect(r.pollAt(200).throttle).toBe(1);
    r.win.document.hidden = true;
    r.win.document.fire('visibilitychange');
    expect(r.pollAt(16).throttle).toBe(0);
    r.input.dispose();
    expect(r.win.count()).toBe(0);
    expect(r.win.document.count()).toBe(0);
  });
});

describe('edge-triggered actions fire once', () => {
  it('a held key reports its action for exactly one poll; key repeat does not retrigger', () => {
    const r = rig();
    r.pollAt(0);
    r.down('KeyR');
    expect(r.pollAt(16).reset).toBe(true);
    expect(r.pollAt(16).reset).toBe(false);
    r.down('KeyR', { repeat: true });
    expect(r.pollAt(16).reset).toBe(false);
    r.up('KeyR');
    r.down('KeyR');
    expect(r.pollAt(16).reset).toBe(true);
  });

  it('a press and release between two polls still fires once', () => {
    const r = rig();
    r.pollAt(0);
    r.down('KeyC'); r.up('KeyC');
    expect(r.pollAt(16).camera).toBe(true);
    expect(r.pollAt(16).camera).toBe(false);
  });

  it('every action key is bound', () => {
    const r = rig();
    r.pollAt(0);
    const cases: [string, keyof ReturnType<TarnwaldInput['poll']>][] = [
      ['KeyE', 'shiftUp'], ['KeyQ', 'shiftDown'], ['KeyR', 'reset'], ['KeyC', 'camera'], ['KeyM', 'map'],
      ['Escape', 'pause'], ['KeyP', 'photo'], ['F3', 'perf'],
    ];
    for (const [code, field] of cases) {
      r.down(code);
      const s = r.pollAt(16);
      expect(s[field], code).toBe(true);
      r.up(code);
      expect(r.pollAt(16)[field], code).toBe(false);
    }
  });

  it('gamepad buttons are edge-detected across polls', () => {
    const pads: (GamepadLike | null)[] = [pad()];
    const r = rig(pads);
    r.win.fire('gamepadconnected', { gamepad: pads[0] });
    r.pollAt(0);
    pads[0] = pad([0, 0, 0, 0], { [PAD_BUTTON.X]: 1, [PAD_BUTTON.RB]: 1, [PAD_BUTTON.START]: 1 });
    const a = r.pollAt(16);
    expect(a.reset).toBe(true); expect(a.shiftUp).toBe(true); expect(a.pause).toBe(true);
    const b = r.pollAt(16);
    expect(b.reset).toBe(false); expect(b.shiftUp).toBe(false); expect(b.pause).toBe(false);
    pads[0] = pad();
    r.pollAt(16);
    pads[0] = pad([0, 0, 0, 0], { [PAD_BUTTON.X]: 1 });
    expect(r.pollAt(16).reset).toBe(true);
  });

  it('typing into a text field does not drive the car, but Escape still pauses', () => {
    const r = rig();
    r.pollAt(0);
    const field = { tagName: 'INPUT', type: 'text', isContentEditable: false };
    r.down('KeyW', { target: field });
    r.down('KeyR', { target: field });
    const s = r.pollAt(200);
    expect(s.throttle).toBe(0);
    expect(s.reset).toBe(false);
    r.down('Escape', { target: field });
    expect(r.pollAt(16).pause).toBe(true);
  });
});

describe('mouse look and photo movement', () => {
  it('right-drag reports look deltas once per poll; wheel reports zoom; WASD/QE also move the photo camera', () => {
    const r = rig();
    r.pollAt(0);
    const canvas = { tagName: 'CANVAS' };
    r.win.fire('pointerdown', { button: 2, buttons: 2, target: canvas, pointerType: 'mouse', preventDefault() {} });
    r.win.fire('pointermove', { buttons: 2, movementX: 10, movementY: -20, target: canvas, pointerType: 'mouse' });
    r.win.fire('pointermove', { buttons: 2, movementX: 10, movementY: 0, target: canvas, pointerType: 'mouse' });
    const s = r.pollAt(16);
    expect(s.lookX).toBeGreaterThan(0);   // mouse right -> look right
    expect(s.lookY).toBeGreaterThan(0);   // mouse up -> look up
    expect(r.pollAt(16).lookX).toBe(0);   // consumed
    r.win.fire('pointerup', { button: 2, buttons: 0, target: canvas, pointerType: 'mouse' });
    r.win.fire('pointermove', { buttons: 0, movementX: 50, movementY: 0, target: canvas, pointerType: 'mouse' });
    expect(r.pollAt(16).lookX).toBe(0);   // not dragging
    r.win.fire('wheel', { deltaY: -100, deltaMode: 0, target: canvas, preventDefault() {} });
    expect(r.pollAt(16).zoom).toBeGreaterThan(0); // wheel up -> zoom in
    r.down('KeyW'); r.down('KeyD'); r.down('KeyE');
    const m = r.pollAt(16);
    expect(m.moveZ).toBe(1); expect(m.moveX).toBe(1); expect(m.moveY).toBe(1);
  });
});
