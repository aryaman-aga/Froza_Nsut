/**
 * Engine, launch clutch, gearbox (automatic with kickdown, or manual) and the driven axle(s).
 * Owner: Task 10. Plain-number state, no allocations per step.
 *
 * The engine and the driven wheels are one rotating system while the clutch is locked: the caller adds
 * `addInertia` (engine inertia reflected through the gearing) to the driven wheels and solves them with
 * `axleTorque`. While the clutch slips (launch, very low speed) it transmits at most its capacity, which grows
 * with engine speed like a torque converter or centrifugal clutch. Shifts open the clutch for `shiftTime`
 * with an ignition cut and match the engine to the new gear's speed.
 */
import type { CarSpec } from '../core/contracts';
import { engineTorque, type VehicleParams } from './spec';

const RPM = 60 / (2 * Math.PI);

export const enum Clutch { Open = 0, Slip = 1, Locked = 2 }

export class Drivetrain {
  readonly spec: CarSpec;
  readonly p: VehicleParams;
  mode: 'auto' | 'manual' = 'auto';
  /** -1 reverse, 0 neutral, 1..n. */
  gear = 1;
  /** Engine speed (rad/s). */
  engineW: number;
  clutch: Clutch = Clutch.Open;
  shiftTimer = 0;
  pendingGear = 1;
  sinceShift = 10;
  stalled = false;
  limiterCut = false;
  /** Lagged throttle actually reaching the engine (after cuts and assists). */
  throttleLag = 0;
  /** Driver commands after the auto box's pedal mapping (reverse swaps the pedals). */
  driverThrottle = 0;
  driverBrake = 0;
  private revTimer = 0;
  private fwdTimer = 0;

  /** Outputs of prepare(): total torque at the driven wheels (N·m, sign of travel) and reflected engine inertia. */
  axleTorque = 0;
  addInertia = 0;
  /** Engine torque this step (N·m) for audio/telemetry. */
  engineTorque = 0;

  private readonly idleW: number;
  private readonly engageW0: number;

  constructor(spec: CarSpec, p: VehicleParams) {
    this.spec = spec;
    this.p = p;
    this.idleW = spec.idleRpm / RPM;
    this.engineW = this.idleW;
    this.engageW0 = p.drivetrain.clutchEngage[0] / RPM;
  }

  reset(): void {
    this.gear = 1;
    this.engineW = this.idleW;
    this.clutch = Clutch.Open;
    this.shiftTimer = 0;
    this.pendingGear = 1;
    this.sinceShift = 10;
    this.stalled = false;
    this.limiterCut = false;
    this.throttleLag = 0;
    this.revTimer = this.fwdTimer = 0;
    this.axleTorque = this.addInertia = this.engineTorque = 0;
  }

  get rpm(): number { return this.engineW * RPM; }
  get shifting(): boolean { return this.shiftTimer > 0; }

  /** Signed overall ratio (gearbox × final drive) of a gear; 0 in neutral. */
  ratioOf(gear: number): number {
    const s = this.spec;
    if (gear === 0) return 0;
    if (gear < 0) return -s.reverseRatio * s.finalDrive;
    return s.gears[Math.min(gear, s.gears.length) - 1] * s.finalDrive;
  }

  private startShift(to: number): void {
    if (this.shiftTimer > 0) {
      if (to === this.pendingGear) return;
    } else if (to === this.gear) return;
    if (to === this.gear) {
      // cancel a shift in progress
      this.shiftTimer = 0;
      this.pendingGear = to;
      this.clutch = Clutch.Slip;
      return;
    }
    this.pendingGear = to;
    this.shiftTimer = this.p.drivetrain.shiftTime * (to < 0 || this.gear < 0 ? 2 : 1);
    this.clutch = Clutch.Open;
    this.sinceShift = 0;
  }

  /** Pedal mapping for the automatic (brake at standstill engages reverse, throttle engages drive). */
  pedals(thrIn: number, brkIn: number, fwdSpeed: number, h: number): void {
    if (this.mode !== 'auto') {
      this.driverThrottle = thrIn;
      this.driverBrake = brkIn;
      return;
    }
    const target = this.shiftTimer > 0 ? this.pendingGear : this.gear;
    if (target >= 0) {
      if (target === 0) this.startShift(1); // the automatic never rests in neutral
      this.revTimer = fwdSpeed < 0.6 && brkIn > 0.3 && thrIn < 0.05 ? this.revTimer + h : 0;
      this.fwdTimer = 0;
      if (this.revTimer > 0.35) { this.revTimer = 0; this.startShift(-1); }
      this.driverThrottle = thrIn;
      this.driverBrake = brkIn;
    } else {
      this.fwdTimer = fwdSpeed > -0.6 && thrIn > 0.3 && brkIn < 0.05 ? this.fwdTimer + h : 0;
      this.revTimer = 0;
      if (this.fwdTimer > 0.2) { this.fwdTimer = 0; this.startShift(1); }
      this.driverThrottle = brkIn;
      this.driverBrake = thrIn;
    }
  }

  /** Manual shift request (edge). `wheelW` = mean driven-wheel speed (rad/s) for over-rev protection. */
  manualShift(dir: 1 | -1, fwdSpeed: number, wheelW: number): void {
    if (this.mode !== 'manual') return;
    const n = this.spec.gears.length;
    const from = this.shiftTimer > 0 ? this.pendingGear : this.gear;
    let to = from + dir;
    if (to > n) return;
    if (to < -1) return;
    if (to === -1 && fwdSpeed > 1.5) return;
    if (from === -1 && to === 0 && fwdSpeed < -1.5) return;
    if (to >= 1 && dir < 0) {
      const rpmNew = Math.abs(this.ratioOf(to) * wheelW) * RPM;
      if (rpmNew > this.spec.redline + 200) return;
    }
    this.startShift(to);
  }

  /** Automatic gear selection (forward gears only). */
  autoShift(h: number, thr: number, brake: number, fwdSpeed: number, wheelW: number): void {
    this.sinceShift += h;
    if (this.mode !== 'auto' || this.shiftTimer > 0 || this.gear < 1 || this.stalled) return;
    const n = this.spec.gears.length;
    const g = this.gear;
    const rpmW = Math.abs(this.ratioOf(g) * wheelW) * RPM;
    const t = Math.min(1, thr / 0.85);
    const up = 2300 + 4850 * t;
    let down = brake > 0.2 ? 2800 : 1250 + 2600 * t;
    if (thr > 0.95) down = 4300;
    if (this.sinceShift > 0.5 && g < n && rpmW > up && fwdSpeed > 1.5) {
      const rpmNext = rpmW * this.ratioOf(g + 1) / this.ratioOf(g);
      if (rpmNext > Math.min(down + 200, 5200)) this.startShift(g + 1);
    } else if (g > 1 && this.sinceShift > (brake > 0.2 ? 0.3 : 0.6) && rpmW < down) {
      const rpmPrev = rpmW * this.ratioOf(g - 1) / this.ratioOf(g);
      if (rpmPrev < 6900) this.startShift(g - 1);
    }
  }

  /** Engine torque (N·m) at the current speed for throttle `thr` (0..1), including the idle governor. */
  private torqueAt(thr: number, governor: boolean): number {
    if (this.stalled) return -this.p.engine.frictionBase;
    const rpm = this.engineW * RPM;
    const e = this.p.engine;
    let t = thr * engineTorque(this.p, rpm) - (1 - thr) * (e.frictionBase + e.frictionPerRpm * rpm);
    if (governor && rpm < this.spec.idleRpm + 150) {
      const fr = e.frictionBase + e.frictionPerRpm * rpm;
      const gv = (this.idleW + 15 - this.engineW) * 6 + fr * (1 - thr);
      t += gv < 0 ? 0 : gv > 220 ? 220 : gv;
    }
    return t;
  }

  /**
   * Decide the clutch state and the drive torque for this step.
   * @param thrCmd throttle after assists (0..1)
   * @param wheelW mean driven-wheel speed (rad/s) at the start of the step
   * @param jWheels total effective inertia of the driven wheels including the tyres' implicit stiffness (kg·m²)
   */
  prepare(h: number, thrCmd: number, wheelW: number, jWheels: number): void {
    const p = this.p;
    // Shift in progress: ignition cut, engine matched to the target gear's speed.
    if (this.shiftTimer > 0) {
      this.shiftTimer -= h;
      const target = Math.max(this.idleW, Math.abs(this.ratioOf(this.pendingGear) * wheelW));
      this.engineW += (target - this.engineW) * (1 - Math.exp(-h / 0.03));
      if (this.shiftTimer <= 0) {
        this.shiftTimer = 0;
        this.gear = this.pendingGear;
        this.clutch = Clutch.Slip;
      }
      thrCmd = 0;
    }
    // Rev limiter (lower in reverse).
    const limit = this.gear < 0 ? p.drivetrain.reverseRpmLimit : this.spec.redline;
    const rpm = this.engineW * RPM;
    if (rpm >= limit) this.limiterCut = true;
    else if (rpm < limit - 180) this.limiterCut = false;
    if (this.limiterCut || this.stalled) thrCmd = 0;
    this.throttleLag += (thrCmd - this.throttleLag) * (1 - Math.exp(-h / p.engine.responseTime));
    const thr = this.throttleLag;

    const G = this.shiftTimer > 0 ? 0 : this.ratioOf(this.gear);
    const eta = p.drivetrain.efficiency;
    const ie = p.engine.inertia;
    const wIn = G * wheelW; // engine speed implied by the wheels
    this.axleTorque = 0;
    this.addInertia = 0;

    if (G === 0 || this.stalled) {
      this.clutch = Clutch.Open;
      const te = this.torqueAt(thr, true);
      this.engineTorque = te;
      this.engineW = Math.max(0, this.engineW + (h * te) / ie);
      return;
    }

    if (this.clutch === Clutch.Locked && wIn < this.engageW0) this.clutch = Clutch.Slip;
    if (this.clutch !== Clutch.Locked) {
      const e0 = p.drivetrain.clutchEngage[0], e1 = p.drivetrain.clutchEngage[1];
      let e = (this.engineW * RPM - e0) / (e1 - e0);
      e = e < 0 ? 0 : e > 1 ? 1 : e;
      const cap = p.drivetrain.clutchTorque * e * e;
      const teq = (this.engineW - wIn) / (h * (1 / ie + (G * G * eta) / Math.max(jWheels, 1e-3)));
      if (Math.abs(teq) <= cap && wIn >= this.engageW0 * 0.95) {
        this.clutch = Clutch.Locked;
      } else {
        this.clutch = Clutch.Slip;
        const tcl = teq > cap ? cap : teq < -cap ? -cap : teq;
        const te = this.torqueAt(thr, true);
        this.engineTorque = te;
        this.axleTorque = tcl * G * eta;
        this.engineW = Math.max(0, this.engineW + (h * (te - tcl)) / ie);
        return;
      }
    }
    // Locked: the engine turns with the wheels.
    this.engineW = Math.max(wIn, 0);
    const te = this.torqueAt(thr, false);
    this.engineTorque = te;
    this.axleTorque = te * G * eta;
    this.addInertia = ie * G * G;
  }

  /** After the wheels were solved: a locked engine follows them. */
  finish(wheelW: number): void {
    if (this.clutch === Clutch.Locked && this.shiftTimer <= 0) {
      const w = this.ratioOf(this.gear) * wheelW;
      this.engineW = w > 0 ? w : 0;
    }
    if (this.engineW > 1100) this.engineW = 1100;
  }
}
