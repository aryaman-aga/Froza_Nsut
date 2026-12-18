/**
 * Driver assists: speed-sensitive steering lock and countersteer help, stability control (yaw-rate error ->
 * single-wheel braking), plus the slip targets used by ABS and traction control inside the wheel solver.
 * Owner: Task 10. Pure functions, no allocations.
 */
import { GRAVITY } from './body';

/**
 * Road-wheel angle (rad) at full steering input.
 * With the assist: the angle that just reaches the front tyres' peak at this speed (kinematic angle for the
 * grip-limited radius plus the peak slip angle), so full lock is the fastest way round, never a spin.
 * Without: a gentler speed-sensitive ratio (like a variable-ratio rack) that still lets the rear step out.
 */
export function steerLimit(maxSteer: number, wheelbase: number, speed: number, mu: number, alphaPeak: number, assist: boolean): number {
  const v = Math.abs(speed);
  if (assist) {
    const kin = (wheelbase * mu * GRAVITY * 1.05) / Math.max(v * v, 1e-3);
    const lim = kin + alphaPeak;
    return lim < maxSteer ? lim : maxSteer;
  }
  const r = v / 25;
  return maxSteer / (1 + r * r);
}

/**
 * Countersteer help (rad, + = right): steer the front wheels toward the direction the rear axle is sliding.
 * `betaRear` = rear-axle sideslip angle (rad, + = the rear axle moves to the car's right of its heading).
 */
export function countersteer(betaRear: number, fwdSpeed: number): number {
  if (fwdSpeed < 3) return 0;
  const dead = 0.035;
  const a = Math.abs(betaRear);
  if (a <= dead) return 0;
  const fade = Math.min(1, (fwdSpeed - 3) / 5);
  let c = (a - dead) * 0.75 * fade;
  if (c > 0.35) c = 0.35;
  return betaRear > 0 ? c : -c;
}

/** Output of esc(): extra brake torque per wheel (FL, FR, RL, RR) and a throttle multiplier. */
export const escOut = { t0: 0, t1: 0, t2: 0, t3: 0, throttle: 1, active: false };

/**
 * Stability control. `yawRate` = measured yaw rate about the body up axis (rad/s, + = turning left),
 * `steerAngle` = road-wheel angle (rad, + = right), `fwdSpeed` (m/s), `mu` = grip of the current surface.
 * Brakes the outer front wheel when oversteering, the inner rear when understeering.
 */
export function esc(yawRate: number, steerAngle: number, fwdSpeed: number, wheelbase: number, mu: number, sideslip: number): void {
  escOut.t0 = escOut.t1 = escOut.t2 = escOut.t3 = 0;
  escOut.throttle = 1;
  escOut.active = false;
  if (fwdSpeed < 6) return;
  const v = fwdSpeed;
  let ref = (-v * Math.tan(steerAngle)) / (wheelbase * (1 + 0.0018 * v * v));
  const cap = (0.95 * mu * GRAVITY) / v;
  if (ref > cap) ref = cap;
  else if (ref < -cap) ref = -cap;
  const e = yawRate - ref;
  const thr = 0.06 + 0.12 * Math.abs(ref);
  // sideslip beyond ~6 degrees counts as extra error in the direction of the spin
  const ss = Math.abs(sideslip) > 0.1 ? (Math.abs(sideslip) - 0.1) * 2 * Math.sign(yawRate || e) : 0;
  const err = e + ss;
  const mag = Math.abs(err) - thr;
  if (mag <= 0) return;
  const over = Math.abs(yawRate) > Math.abs(ref) || yawRate * ref < 0;
  let t = mag * 5000;
  if (t > 2200) t = 2200;
  if (err > 0) {
    if (over) escOut.t1 = t; else escOut.t3 = t;
  } else {
    if (over) escOut.t0 = t; else escOut.t2 = t;
  }
  if (over) escOut.throttle = Math.max(0.25, 1 - mag * 2.5);
  escOut.active = true;
}
