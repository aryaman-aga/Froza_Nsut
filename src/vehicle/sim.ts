/**
 * 240 Hz vehicle simulation: 6-DOF rigid body on four raycast suspensions over World.groundAt, combined-slip
 * tyres with implicitly integrated wheel spin, engine + launch clutch + gearbox + LSD, brakes with ABS,
 * traction and stability control, steering assist, aero, water, soft map boundary and static colliders.
 * Owner: Task 10. Pure TypeScript (three.js math types only); no allocations per step.
 *
 * Frames: world +X east, +Y up, +Z south; body = model space (+Z forward, +X = the car's left, +Y up).
 * `state.position` is the model origin (ground level between the axles at rest); the body integrates its
 * centre of mass internally.
 */
import { Quaternion, Vector3 } from 'three';
import type {
  AssistSettings, CarSpec, Collider, ColliderWorld, GroundSample, RoadHit, VehicleInput, VehicleSim, VehicleState,
  WheelState, World,
} from '../core/contracts';
import { Surface } from '../core/contracts';
import { PHYSICS_DT } from '../core/config';
import { RAVELLE_GT, RAVELLE_PARAMS, type VehicleParams } from './spec';
import { GRAVITY, RigidBody } from './body';
import { WheelSim, emptyGround, emptyRoadHit } from './suspension';
import { buildTyreTable, combinedForces, loadFactor, secantStiffness, tyreOut, type TyreSurface } from './tyre';
import { Clutch, Drivetrain } from './drivetrain';
import { countersteer, esc, escOut, steerLimit } from './assists';
import { boundaryAccel, boundaryOut, carBox, carRadius, collideFootprint, contact, setCarBox } from './collision';

export type InputOverride = (state: VehicleState, dt: number) => VehicleInput;

/** VehicleState plus fields this implementation adds (read by the autopilot; proposed for the contract). */
export interface VehicleStateExt extends VehicleState {
  /** Road-wheel angle (rad) that full steering input gives right now (speed-sensitive with the assist). */
  steerLimit: number;
  /** Engine stalled (deep water). */
  stalled: boolean;
  /** Clutch state 0 open, 1 slipping, 2 locked; true while a gear change is in progress. */
  clutch: number;
  shifting: boolean;
  /** Rev limiter cutting fuel this step (audio). */
  limiter: boolean;
}

/** The simulation plus test/debug helpers (beyond the VehicleSim contract). */
export interface VehicleSimExt extends VehicleSim {
  readonly state: VehicleStateExt;
  readonly params: VehicleParams;
  readonly assists: Readonly<AssistSettings>;
  readonly transmission: 'auto' | 'manual';
  /** Set the forward speed (m/s) instantly, wheels rolling and a suitable gear engaged (tests, debug). */
  setSpeed(v: number): void;
  /** Drive with this function's output instead of the step's input (autopilot scenarios). */
  setInputOverride(fn: InputOverride | null): void;
  /** Car footprint vs colliders at a pose (used by resetToRoad; exposed for tests). */
  blockedAt(x: number, y: number, z: number, heading: number): boolean;
}

const MAX_STEP = 0.1;        // a single step() call simulates at most this much time
const MAX_SPEED = 140;       // m/s safety caps
const MAX_SPIN = 30;         // rad/s
const RPM = 60 / (2 * Math.PI);

/**
 * Physical parameters for a spec: the Ravelle's own, or (other cars, until Task 18a tunes them) the Ravelle's
 * scaled by mass, with the drive layout from `spec.drivetrain` / `spec.frontTorqueShare`.
 */
export function paramsFor(spec: CarSpec): VehicleParams {
  const layout = spec.drivetrain ?? 'rwd';
  const ravelle = spec === RAVELLE_GT || (spec.name === RAVELLE_GT.name && spec.mass === RAVELLE_GT.mass);
  if (ravelle && layout === 'rwd') return RAVELLE_PARAMS;
  const p: VehicleParams = JSON.parse(JSON.stringify(RAVELLE_PARAMS));
  p.drivetrain.driveFront = layout === 'fwd' ? 1 : layout === 'awd' ? Math.min(1, Math.max(0, spec.frontTorqueShare ?? 0.5)) : 0;
  const k = spec.mass / RAVELLE_GT.mass;
  p.inertia = [p.inertia[0] * k, p.inertia[1] * k, p.inertia[2] * k];
  const s = p.suspension;
  s.spring = [s.spring[0] * k, s.spring[1] * k];
  s.bump = [s.bump[0] * k, s.bump[1] * k];
  s.rebound = [s.rebound[0] * k, s.rebound[1] * k];
  s.antiRoll = [s.antiRoll[0] * k, s.antiRoll[1] * k];
  p.brakes.front *= k; p.brakes.rear *= k; p.brakes.handbrake *= k; p.brakes.hold *= k;
  return p;
}

function wheelState(): WheelState {
  return {
    position: new Vector3(), steerAngle: 0, spinAngle: 0, spinRate: 0, compression: 0, suspensionTravel: 0,
    contact: false, surface: Surface.Asphalt, slipRatio: 0, slipAngle: 0, load: 0, skid: 0,
  };
}

function newState(): VehicleStateExt {
  return {
    position: new Vector3(), quaternion: new Quaternion(), velocity: new Vector3(), angularVelocity: new Vector3(),
    speed: 0, forwardSpeed: 0, rpm: 0, gear: 1, throttle: 0, brake: 0, steer: 0,
    wheels: [wheelState(), wheelState(), wheelState(), wheelState()], lateralG: 0, longitudinalG: 0,
    onGround: false, surface: Surface.Asphalt, inWater: false, impact: 0, absActive: false, tcsActive: false,
    escActive: false, odometer: 0, steerLimit: 0.6, stalled: false, clutch: 0, shifting: false, limiter: false,
  };
}

const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0); // NaN -> 0
const clamp11 = (v: number) => (v > -1 ? (v < 1 ? v : 1) : v <= -1 ? -1 : 0);

export function createVehicleSim(world: World, colliders: ColliderWorld, spec: CarSpec = RAVELLE_GT, params?: VehicleParams): VehicleSimExt {
  const P = params ?? paramsFor(spec);
  const state = newState();
  const body = new RigidBody(spec.mass, P.inertia);
  const tyres: TyreSurface[] = buildTyreTable(P);
  const drive = new Drivetrain(spec, P);
  const assists: AssistSettings = { abs: true, tcs: true, esc: true, steering: true };
  let transmission: 'auto' | 'manual' = 'auto';
  let override: InputOverride | null = null;

  // Geometry: centre of mass from the weight distribution, wheels from the spec (FL, FR, RL, RR).
  const wp = spec.wheelPositions;
  const zF = (wp[0][2] + wp[1][2]) / 2, zR = (wp[2][2] + wp[3][2]) / 2;
  const cgY = spec.cgHeight;
  const cgZ = zF - (zF - zR) * (1 - P.frontWeight);
  const staticF = (spec.mass * GRAVITY * P.frontWeight) / 2;
  const staticR = (spec.mass * GRAVITY * (1 - P.frontWeight)) / 2;
  const sus = P.suspension;
  const wheels: WheelSim[] = wp.map((w, i) => {
    const front = i < 2;
    const a = front ? 0 : 1;
    const ws = new WheelSim({
      bx: w[0], by: w[1] + sus.restLength - cgY, bz: w[2] - cgZ, front, left: w[0] > 0,
      radius: spec.wheelRadius, inertia: P.wheelInertia[a], spring: sus.spring[a], bump: sus.bump[a],
      rebound: sus.rebound[a], restLength: sus.restLength, travel: sus.travel, staticLoad: front ? staticF : staticR,
    });
    const share = front ? P.drivetrain.driveFront / 2 : (1 - P.drivetrain.driveFront) / 2;
    ws.driveShare = share;
    ws.driven = share > 0;
    ws.maxBrake = front ? P.brakes.front : P.brakes.rear;
    return ws;
  });
  const driven = wheels.filter((w) => w.driven);
  const hb = P.body;
  // Body hull points (relative to the centre of mass) for ground contact when the body itself touches down.
  const hull: number[] = [];
  for (const sx of [1, -1]) for (const sz of [1, -1]) {
    hull.push(sx * hb.halfWidth * 0.95, 0.15 - cgY, sz * hb.halfLength * 0.95 - cgZ);
    hull.push(sx * hb.halfWidth * 0.75, hb.top - 0.05 - cgY, sz * hb.halfLength * 0.55 - cgZ);
  }
  hull.push(0, 0.3 - cgY, hb.halfLength - cgZ, 0, 0.3 - cgY, -hb.halfLength - cgZ, 0, hb.top - cgY, -cgZ);
  const hullN = hull.length / 3;
  const hullSample: GroundSample = emptyGround();
  const hullHint: RoadHit = emptyRoadHit();

  // Dynamic state beyond the body and wheels.
  let steerAngle = 0;
  let brakeApplied = 0;
  let sinceHandbrake = 10;
  let latG = 0, lonG = 0;
  let submersion = 0;
  let outOfWater = 0;
  let impactAcc = 0;
  let absAcc = false, tcsAcc = false, escAcc = false;
  let lastSurface: Surface = Surface.Asphalt;
  let sfx = 0, sfy = 0, sfz = 0; // specific force accumulator (N) for the G readouts

  // Backup for the NaN guard.
  const backup = new Float64Array(13);
  const save = () => {
    backup[0] = body.px; backup[1] = body.py; backup[2] = body.pz;
    backup[3] = body.qx; backup[4] = body.qy; backup[5] = body.qz; backup[6] = body.qw;
    backup[7] = body.vx; backup[8] = body.vy; backup[9] = body.vz;
    backup[10] = body.wx; backup[11] = body.wy; backup[12] = body.wz;
  };
  const restore = () => {
    body.px = backup[0]; body.py = backup[1]; body.pz = backup[2];
    body.qx = backup[3]; body.qy = backup[4]; body.qz = backup[5]; body.qw = backup[6];
    body.vx = body.vy = body.vz = 0;
    body.wx = body.wy = body.wz = 0;
    body.fx = body.fy = body.fz = body.tx = body.ty = body.tz = 0;
    body.computeAxes();
    for (const w of wheels) { w.omega = 0; w.tanAlpha = 0; w.rhoPrev = 0; }
    drive.engineW = (spec.idleRpm / RPM);
  };

  /* ---------------- collider callback (created once) ---------------- */
  let colY0 = 0, colY1 = 0;
  const onCollider = (c: Collider) => {
    if (c.y1 < colY0 || c.y0 > colY1) return;
    if (!collideFootprint(c)) return;
    resolveContact();
  };
  let blockedFlag = false;
  const onBlockTest = (c: Collider) => {
    if (blockedFlag || c.y1 < colY0 || c.y0 > colY1) return;
    if (collideFootprint(c) && contact.depth > 0.02) blockedFlag = true;
  };

  function resolveContact(): void {
    const nx = contact.nx, nz = contact.nz;
    const depth = contact.depth;
    // push out (and keep the footprint in sync for further contacts this step)
    body.px += nx * depth; body.pz += nz * depth;
    carBox.x += nx * depth; carBox.z += nz * depth;
    const cx = contact.cx + nx * depth, cz = contact.cz + nz * depth, cy = body.py;
    body.pointVelocity(cx, cy, cz);
    const vn = body.ox * nx + body.oz * nz;
    if (vn >= 0) return;
    const e = vn < -1.5 ? 0.2 : 0;
    const kn = body.invMassAt(cx, cy, cz, nx, 0, nz);
    const j = (-(1 + e) * vn) / kn;
    // friction along the wall
    const tx = -nz, tz = nx;
    const vt = body.ox * tx + body.oz * tz;
    const kt = body.invMassAt(cx, cy, cz, tx, 0, tz);
    let jt = -vt / kt;
    const jmax = 0.35 * j;
    if (jt > jmax) jt = jmax; else if (jt < -jmax) jt = -jmax;
    body.applyImpulseAtPoint(nx * j + tx * jt, 0, nz * j + tz * jt, cx, cy, cz);
    impactAcc += Math.sqrt(j * j + jt * jt);
  }

  /* ---------------- helpers ---------------- */
  /** Model origin from the centre of mass. */
  const originX = () => body.px - body.ayx * cgY - body.azx * cgZ;
  const originY = () => body.py - body.ayy * cgY - body.azy * cgZ;
  const originZ = () => body.pz - body.ayz * cgY - body.azz * cgZ;

  function hullContacts(): void {
    let maxDepth = 0, mnx = 0, mny = 1, mnz = 0;
    for (let k = 0; k < hullN; k++) {
      body.toWorld(hull[3 * k], hull[3 * k + 1], hull[3 * k + 2]);
      const x = body.ox, y = body.oy, z = body.oz;
      const g = world.groundAt(x, z, y + 0.6, hullSample, hullHint);
      let nx = g.nx, ny = g.ny, nz = g.nz;
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const depth = (g.height - y) * ny;
      if (depth <= 0) continue;
      if (depth > maxDepth) { maxDepth = depth; mnx = nx; mny = ny; mnz = nz; }
      body.pointVelocity(x, y, z);
      const vx = body.ox, vy = body.oy, vz = body.oz;
      const vn = vx * nx + vy * ny + vz * nz;
      if (vn >= 0) continue;
      const j = (-(1 + 0.1) * vn) / body.invMassAt(x, y, z, nx, ny, nz);
      body.applyImpulseAtPoint(nx * j, ny * j, nz * j, x, y, z);
      impactAcc += j;
      // sliding friction on the body (μ ≈ 0.5)
      body.pointVelocity(x, y, z);
      const ux = body.ox, uy = body.oy, uz = body.oz;
      const un = ux * nx + uy * ny + uz * nz;
      let tx = ux - un * nx, ty = uy - un * ny, tz = uz - un * nz;
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tl > 1e-4) {
        tx /= tl; ty /= tl; tz /= tl;
        let jt = tl / body.invMassAt(x, y, z, tx, ty, tz);
        if (jt > 0.5 * j) jt = 0.5 * j;
        body.applyImpulseAtPoint(-tx * jt, -ty * jt, -tz * jt, x, y, z);
      }
    }
    if (maxDepth > 0) {
      const c = Math.min(maxDepth, 0.5) * 0.8;
      body.px += mnx * c; body.py += mny * c; body.pz += mnz * c;
    }
  }

  /* ---------------- one fixed substep ---------------- */
  function substep(h: number, inp: VehicleInput, first: boolean): void {
    const b = body;
    save();
    const thrIn = clamp01(inp.throttle), brkIn = clamp01(inp.brake), hbIn = clamp01(inp.handbrake);
    const stIn = clamp11(inp.steer);
    let fwd = b.vx * b.azx + b.vy * b.azy + b.vz * b.azz;

    if (first && transmission === 'manual' && (inp.shiftUp || inp.shiftDown)) {
      let ww = 0;
      for (const w of driven) ww += w.omega;
      ww /= driven.length;
      if (inp.shiftUp) drive.manualShift(1, fwd, ww);
      if (inp.shiftDown) drive.manualShift(-1, fwd, ww);
    }
    drive.pedals(thrIn, brkIn, fwd, h);
    const drvThr = drive.driverThrottle, drvBrk = drive.driverBrake;
    const rise = P.brakes.riseTime;
    if (drvBrk > brakeApplied) brakeApplied = Math.min(drvBrk, brakeApplied + h / rise);
    else brakeApplied = Math.max(drvBrk, brakeApplied - (3 * h) / rise);
    const handbrake = hbIn;
    sinceHandbrake = handbrake > 0.05 ? 0 : sinceHandbrake + h;

    /* ground under each wheel */
    let contacts = 0;
    let muFront = 0, nFront = 0, alphaFront = 0;
    let anyStop = false;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      w.sampleGround(b, world);
      if (w.contact) {
        contacts++;
        if (w.length < w.lMin) anyStop = true;
        if (w.front) {
          const ts = tyres[w.surface] ?? tyres[0];
          muFront += ts.muY; alphaFront += ts.alphaPeak; nFront++;
        }
      }
    }
    if (nFront > 0) { muFront /= nFront; alphaFront /= nFront; } else { muFront = tyres[0].muY; alphaFront = tyres[0].alphaPeak; }

    /* steering */
    const lim = steerLimit(spec.maxSteer, spec.wheelbase, fwd, muFront, alphaFront, assists.steering);
    state.steerLimit = lim;
    let target = stIn * lim;
    if (assists.steering) {
      // rear-axle sideslip (+ = the rear axle moves to the car's right)
      b.toWorld(0, 0.35 - cgY, zR - cgZ);
      b.pointVelocity(b.ox, b.oy, b.oz);
      const vr = -(b.ox * b.axx + b.oy * b.axy + b.oz * b.axz);
      const vf = b.ox * b.azx + b.oy * b.azy + b.oz * b.azz;
      if (vf > 1) target += countersteer(Math.atan2(vr, vf), fwd);
    }
    if (target > spec.maxSteer) target = spec.maxSteer; else if (target < -spec.maxSteer) target = -spec.maxSteer;
    const rate = P.steering.rate * h;
    steerAngle += target - steerAngle > rate ? rate : target - steerAngle < -rate ? -rate : target - steerAngle;
    // Ackermann: the inner front wheel turns more
    if (Math.abs(steerAngle) > 1e-4) {
      const L = spec.wheelbase, t = spec.trackFront;
      const R = L / Math.tan(Math.abs(steerAngle));
      const inner = Math.atan(L / Math.max(R - t / 2, 0.5)), outer = Math.atan(L / (R + t / 2));
      const a = P.steering.ackermann;
      const sgn = steerAngle > 0 ? 1 : -1;
      const base = Math.abs(steerAngle);
      const inA = base + (inner - base) * a, outA = base + (outer - base) * a;
      // right turn (sgn > 0): inner = right wheel (FR, index 1)
      wheels[0].steer = sgn * (sgn > 0 ? outA : inA);
      wheels[1].steer = sgn * (sgn > 0 ? inA : outA);
    } else {
      wheels[0].steer = wheels[1].steer = steerAngle;
    }

    /* suspension loads */
    for (let a = 0; a < 2; a++) {
      const l = wheels[2 * a], r = wheels[2 * a + 1];
      const fl = l.strutForce(sus.stopRate, sus.stopDamp);
      const fr = r.strutForce(sus.stopRate, sus.stopDamp);
      const arb = sus.antiRoll[a] * ((l.restLength - l.length) - (r.restLength - r.length));
      l.fz = l.contact ? Math.max(0, fl + arb) : 0;
      r.fz = r.contact ? Math.max(0, fr - arb) : 0;
    }

    /* tyre kinematics, secant stiffness, relaxed lateral slip */
    const tp = P.tyre;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      if (!w.contact) { w.stiffness = 0; w.vLong = 0; w.vLat = 0; continue; }
      const cs = Math.cos(w.steer), sn = Math.sin(w.steer);
      let fx = cs * b.azx - sn * b.axx, fy = cs * b.azy - sn * b.axy, fz = cs * b.azz - sn * b.axz;
      const nx = w.nx, ny = w.ny, nz = w.nz;
      const d = fx * nx + fy * ny + fz * nz;
      fx -= d * nx; fy -= d * ny; fz -= d * nz;
      const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
      fx /= fl; fy /= fl; fz /= fl;
      w.fwx = fx; w.fwy = fy; w.fwz = fz;
      w.ltx = ny * fz - nz * fy; w.lty = nz * fx - nx * fz; w.ltz = nx * fy - ny * fx;
      b.pointVelocity(w.cx, w.cy, w.cz);
      w.vLong = b.ox * fx + b.oy * fy + b.oz * fz;
      w.vLat = b.ox * w.ltx + b.oy * w.lty + b.oz * w.ltz;
      const ts = tyres[w.surface] ?? tyres[0];
      w.grip = loadFactor(P, w.fz);
      w.stiffness = secantStiffness(ts, w.fz, w.grip, w.rhoPrev);
      const av = Math.abs(w.vLong);
      const tanA = w.vLat / (av > tp.vFloorLat ? av : tp.vFloorLat);
      let tau = tp.relaxation / (av > 1 ? av : 1);
      if (tau > 0.008) tau = 0.008;
      w.tanAlpha += (tanA - w.tanAlpha) * (1 - Math.exp(-h / tau));
    }

    /* stability control */
    escOut.t0 = escOut.t1 = escOut.t2 = escOut.t3 = 0;
    escOut.throttle = 1;
    escOut.active = false;
    if (assists.esc && sinceHandbrake > 0.6 && contacts >= 3) {
      const yaw = b.wx * b.ayx + b.wy * b.ayy + b.wz * b.ayz;
      const vRight = -(b.vx * b.axx + b.vy * b.axy + b.vz * b.axz);
      const beta = fwd > 1 ? Math.atan2(vRight, fwd) : 0;
      esc(yaw, steerAngle, fwd, spec.wheelbase, muFront, beta);
      if (escOut.active) escAcc = true;
    }

    /* drivetrain */
    let wheelW = 0, jWheels = 0;
    for (const w of driven) {
      wheelW += w.omega;
      const av = Math.abs(w.vLong);
      const vd = av > tp.vFloorLong ? av : tp.vFloorLong;
      jWheels += w.inertia + (w.contact ? (h * w.radius * w.radius * w.stiffness) / vd : 0);
    }
    wheelW /= driven.length;
    if (transmission === 'auto') drive.autoShift(h, drvThr, brakeApplied, fwd, wheelW);
    const thrCmd = drvThr * escOut.throttle;
    drive.prepare(h, thrCmd, wheelW, jWheels);
    // shares sum to 1 over the driven wheels
    for (const w of wheels) {
      w.driveTorque = w.driven ? drive.axleTorque * w.driveShare : 0;
      w.addInertia = w.driven ? drive.addInertia * w.driveShare : 0;
    }

    /* soft map boundary (decided before the brakes: the standstill hold must not fight it) */
    boundaryAccel(originX(), originZ(), b.vx, b.vz, world.meta.boundary);
    const outside = boundaryOut.active;

    /* brakes, hold, rolling resistance */
    const hold = drvThr < 0.02 && Math.abs(fwd) < 0.4 && contacts >= 3 && !drive.stalled && !outside;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const service = brakeApplied * w.maxBrake + (i === 0 ? escOut.t0 : i === 1 ? escOut.t1 : i === 2 ? escOut.t2 : escOut.t3);
      const hand = w.front ? 0 : handbrake * P.brakes.handbrake;
      let rr = 0;
      if (w.contact) {
        const ts = tyres[w.surface] ?? tyres[0];
        const v = w.vLong / 60;
        rr = ts.crr * (1 + 0.5 * v * v) * w.fz * w.radius;
      }
      w.serviceBrake = service;
      w.handbrake = hand;
      w.brakeTorque = service + hand + rr + (hold ? P.brakes.hold : 0);
    }

    /* wheel spin: implicit in the tyre's longitudinal stiffness */
    let absAny = false, tcsAny = false;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const r = w.radius;
      const I = w.inertia + w.addInertia;
      const av = Math.abs(w.vLong);
      const vd = av > tp.vFloorLong ? av : tp.vFloorLong;
      const G = w.contact ? w.stiffness : 0;
      const D = I / h + (r * r * G) / vd;
      const wFree = ((I / h) * w.omega + w.driveTorque + (r * G * w.vLong) / vd) / D;
      const db = w.brakeTorque / D;
      let wn = wFree > db ? wFree - db : wFree < -db ? wFree + db : 0;
      if (assists.abs && w.contact && w.serviceBrake > 0 && w.handbrake === 0 && av > 2) {
        const ts = tyres[w.surface] ?? tyres[0];
        const kt = ts.kappaPeak * 1.05;
        if (w.vLong > 0) {
          const lo = (w.vLong - kt * vd) / r;
          if (wn < lo && wFree > lo) { wn = lo; absAny = true; }
        } else {
          const hi = (w.vLong + kt * vd) / r;
          if (wn > hi && wFree < hi) { wn = hi; absAny = true; }
        }
      }
      w.omegaNew = wn;
    }
    // limited-slip differential(s) on driven axles
    for (let a = 0; a < 2; a++) {
      const l = wheels[2 * a], rw = wheels[2 * a + 1];
      if (!l.driven || !rw.driven) continue;
      const jl = l.inertia + l.addInertia + (l.contact ? (h * l.radius * l.radius * l.stiffness) / Math.max(Math.abs(l.vLong), tp.vFloorLong) : 0);
      const jr = rw.inertia + rw.addInertia + (rw.contact ? (h * rw.radius * rw.radius * rw.stiffness) / Math.max(Math.abs(rw.vLong), tp.vFloorLong) : 0);
      const dw = l.omegaNew - rw.omegaNew;
      const teq = dw / (h * (1 / jl + 1 / jr));
      const axleT = Math.abs(drive.axleTorque) * (l.driveShare + rw.driveShare);
      const cap = P.drivetrain.lsdPreload + (drive.axleTorque * Math.sign(fwd || 1) >= 0 ? P.drivetrain.lsdPower : P.drivetrain.lsdCoast) * axleT;
      const t = teq > cap ? cap : teq < -cap ? -cap : teq;
      l.omegaNew -= (t * h) / jl;
      rw.omegaNew += (t * h) / jr;
    }
    // traction control: cap driven-wheel slip at the tyre's peak
    let wSum = 0;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      let wn = w.omegaNew;
      if (assists.tcs && w.driven && w.contact && drive.gear !== 0) {
        const ts = tyres[w.surface] ?? tyres[0];
        const av = Math.abs(w.vLong);
        const vd = av > tp.vFloorLong ? av : tp.vFloorLong;
        const kt = ts.kappaPeak;
        if (drive.gear > 0 && w.driveTorque > 0) {
          const hi = (w.vLong + kt * vd) / w.radius;
          if (wn > hi) { wn = hi; tcsAny = true; }
        } else if (drive.gear < 0 && w.driveTorque < 0) {
          const lo = (w.vLong - kt * vd) / w.radius;
          if (wn < lo) { wn = lo; tcsAny = true; }
        }
      }
      if (wn > 400) wn = 400; else if (wn < -400) wn = -400;
      w.omega = wn;
      w.spin += wn * h;
      if (w.spin > 1e4 || w.spin < -1e4) w.spin %= 2 * Math.PI;
      if (w.driven) wSum += wn;
    }
    if (absAny) absAcc = true;
    if (tcsAny) tcsAcc = true;
    drive.finish(wSum / driven.length);

    /* tyre forces -> body */
    sfx = sfy = sfz = 0;
    let bestLoad = -1;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      if (!w.contact) { w.fx = w.fy = 0; w.slipRatio = 0; w.slipAngle = 0; w.skid = 0; w.rhoPrev = 0; continue; }
      const ts = tyres[w.surface] ?? tyres[0];
      const av = Math.abs(w.vLong);
      const vd = av > tp.vFloorLong ? av : tp.vFloorLong;
      const kappa = (w.radius * w.omega - w.vLong) / vd;
      combinedForces(ts, w.fz, w.grip, kappa, w.tanAlpha);
      w.fx = tyreOut.fx;
      w.fy = tyreOut.fy;
      w.rhoPrev = tyreOut.rho;
      w.slipRatio = kappa > 10 ? 10 : kappa < -10 ? -10 : kappa;
      w.slipAngle = Math.atan(w.tanAlpha);
      const sk = (tyreOut.rho - 0.75) / 1.25;
      const lf = w.fz / 1500;
      w.skid = (sk < 0 ? 0 : sk > 1 ? 1 : sk) * (lf > 1 ? 1 : lf);
      const Fx = w.nx * w.fz + w.fwx * w.fx + w.ltx * w.fy;
      const Fy = w.ny * w.fz + w.fwy * w.fx + w.lty * w.fy;
      const Fz = w.nz * w.fz + w.fwz * w.fx + w.ltz * w.fy;
      b.addForceAtPoint(Fx, Fy, Fz, w.cx, w.cy, w.cz);
      sfx += Fx; sfy += Fy; sfz += Fz;
      if (w.fz > bestLoad) { bestLoad = w.fz; lastSurface = w.surface; }
    }

    /* aero */
    const ae = P.aero;
    const v2 = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
    const vm = Math.sqrt(v2);
    const kd = 0.5 * ae.rho * ae.cdA * vm;
    b.addForce(-kd * b.vx, -kd * b.vy, -kd * b.vz);
    sfx -= kd * b.vx; sfy -= kd * b.vy; sfz -= kd * b.vz;
    if (fwd > 1) {
      const down = 0.5 * ae.rho * ae.clA * fwd * fwd;
      const df = down * ae.frontShare, dr = down - df;
      b.toWorld(0, 0.35 - cgY, zF - cgZ);
      b.addForceAtPoint(-b.ayx * df, -b.ayy * df, -b.ayz * df, b.ox, b.oy, b.oz);
      b.toWorld(0, 0.35 - cgY, zR - cgZ);
      b.addForceAtPoint(-b.ayx * dr, -b.ayy * dr, -b.ayz * dr, b.ox, b.oy, b.oz);
    }

    /* water: drag, stall */
    let ws = -Infinity;
    for (const w of wheels) if (w.waterSurface > ws) ws = w.waterSurface;
    submersion = ws > -1e9 ? ws - originY() : 0;
    if (submersion > 0) {
      const s = submersion > 1.2 ? 1.2 : submersion;
      const k = spec.mass * (0.4 + 2.5 * s);
      b.addForce(-k * b.vx, -k * 0.5 * b.vy, -k * b.vz);
      if (submersion > 0.6 && !drive.stalled) drive.stalled = true;
    }
    if (drive.stalled) {
      outOfWater = submersion < 0.3 ? outOfWater + h : 0;
      if (outOfWater > 1) { drive.stalled = false; drive.engineW = spec.idleRpm / RPM; outOfWater = 0; }
    }

    /* soft map boundary */
    if (outside) {
      b.addForce(spec.mass * boundaryOut.ax, 0, spec.mass * boundaryOut.az);
      sfx += spec.mass * boundaryOut.ax; sfz += spec.mass * boundaryOut.az;
    }

    /* integrate */
    b.integrateVelocity(h);
    // standstill hold: braked and practically stopped -> static friction (no creep on slopes)
    const holding = (hold || brakeApplied > 0.3 || handbrake > 0.3) && contacts >= 3 && drive.throttleLag < 0.05 && !outside;
    if (holding) {
      let nx = 0, ny = 0, nz = 0, mu = 0;
      for (const w of wheels) if (w.contact) { nx += w.nx; ny += w.ny; nz += w.nz; mu += (tyres[w.surface] ?? tyres[0]).muX; }
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      mu /= contacts;
      const vn = b.vx * nx + b.vy * ny + b.vz * nz;
      const tx = b.vx - vn * nx, ty = b.vy - vn * ny, tz = b.vz - vn * nz;
      const wn = b.wx * nx + b.wy * ny + b.wz * nz;
      const slope = Math.sqrt(Math.max(0, 1 - ny * ny)) / Math.max(ny, 1e-3);
      if (tx * tx + ty * ty + tz * tz < 0.01 && Math.abs(wn) < 0.15 && slope < 0.85 * mu) {
        b.vx = vn * nx; b.vy = vn * ny; b.vz = vn * nz;
        b.wx -= wn * nx; b.wy -= wn * ny; b.wz -= wn * nz;
      }
    }
    b.integratePosition(h);

    /* body against the ground (only when it can touch: airborne, tilted or bottoming out) */
    if (contacts < 4 || b.ayy < 0.8 || anyStop) hullContacts();

    /* static colliders */
    const ox = originX(), oy = originY(), oz = originZ();
    setCarBox(ox, oz, b.azx, b.azz, hb.halfLength, hb.halfWidth);
    colY0 = oy + hb.bottom;
    colY1 = oy + hb.top;
    colliders.query(ox, oz, carRadius() + 0.5, onCollider);

    /* safety: caps and NaN guard */
    const sp2 = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
    if (sp2 > MAX_SPEED * MAX_SPEED) { const k = MAX_SPEED / Math.sqrt(sp2); b.vx *= k; b.vy *= k; b.vz *= k; }
    const w2 = b.wx * b.wx + b.wy * b.wy + b.wz * b.wz;
    if (w2 > MAX_SPIN * MAX_SPIN) { const k = MAX_SPIN / Math.sqrt(w2); b.wx *= k; b.wy *= k; b.wz *= k; }
    if (!(Number.isFinite(b.px + b.py + b.pz + b.vx + b.vy + b.vz + b.wx + b.wy + b.wz + b.qx + b.qy + b.qz + b.qw))) restore();

    /* G readouts: specific force along the body axes, smoothed */
    const im = 1 / (spec.mass * GRAVITY);
    const lon = (sfx * b.azx + sfy * b.azy + sfz * b.azz) * im;
    const lat = -(sfx * b.axx + sfy * b.axy + sfz * b.axz) * im;
    const kf = 1 - Math.exp(-h / 0.06);
    lonG += ((Number.isFinite(lon) ? lon : 0) - lonG) * kf;
    latG += ((Number.isFinite(lat) ? lat : 0) - latG) * kf;
    fwd = b.vx * b.azx + b.vy * b.azy + b.vz * b.azz;
    state.odometer += Math.sqrt(b.vx * b.vx + b.vz * b.vz) * h;
  }

  /* ---------------- public state ---------------- */
  function publish(): void {
    const b = body;
    state.position.set(originX(), originY(), originZ());
    state.quaternion.set(b.qx, b.qy, b.qz, b.qw);
    state.velocity.set(b.vx, b.vy, b.vz);
    state.angularVelocity.set(b.wx, b.wy, b.wz);
    state.speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
    state.forwardSpeed = b.vx * b.azx + b.vy * b.azy + b.vz * b.azz;
    state.rpm = drive.rpm;
    state.gear = drive.shifting ? drive.pendingGear : drive.gear;
    state.throttle = drive.throttleLag;
    state.brake = brakeApplied;
    state.steer = steerAngle / spec.maxSteer;
    let contacts = 0;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i], o = state.wheels[i];
      o.position.set(w.wx, w.wy, w.wz);
      o.steerAngle = w.steer;
      o.spinAngle = w.spin;
      o.spinRate = w.omega;
      o.compression = w.lMax - w.length;
      o.suspensionTravel = w.restLength - w.length;
      o.contact = w.contact;
      o.surface = w.surface;
      o.slipRatio = w.slipRatio;
      o.slipAngle = w.slipAngle;
      o.load = w.fz;
      o.skid = w.skid;
      if (w.contact) contacts++;
    }
    state.lateralG = latG;
    state.longitudinalG = lonG;
    state.onGround = contacts > 0;
    state.surface = lastSurface;
    state.inWater = submersion > 0.5;
    state.impact = impactAcc;
    state.absActive = absAcc;
    state.tcsActive = tcsAcc;
    state.escActive = escAcc;
    state.stalled = drive.stalled;
    state.clutch = drive.clutch;
    state.shifting = drive.shifting;
    state.limiter = drive.limiterCut;
  }

  function place(x: number, y: number, z: number, heading: number, nx: number, ny: number, nz: number): void {
    const b = body;
    b.setOrientation(heading, nx, ny, nz);
    b.px = x + b.ayx * cgY + b.azx * cgZ;
    b.py = y + b.ayy * cgY + b.azy * cgZ;
    b.pz = z + b.ayz * cgY + b.azz * cgZ;
    b.vx = b.vy = b.vz = 0;
    b.wx = b.wy = b.wz = 0;
    b.fx = b.fy = b.fz = b.tx = b.ty = b.tz = 0;
    for (const w of wheels) w.resetDynamics();
    drive.reset();
    steerAngle = 0;
    brakeApplied = 0;
    sinceHandbrake = 10;
    latG = lonG = 0;
    submersion = 0;
    outOfWater = 0;
    hullHint.road = -1;
    // settle the wheels on the ground at this pose (no drop, no bounce)
    for (const w of wheels) w.sampleGround(b, world);
    publishFlagsReset();
    publish();
  }

  function publishFlagsReset(): void {
    impactAcc = 0;
    absAcc = tcsAcc = escAcc = false;
  }

  const tmpSample: GroundSample = emptyGround();
  const tmpHint: RoadHit = emptyRoadHit();

  function teleport(x: number, z: number, heading: number): void {
    tmpHint.road = -1;
    const g = world.groundAt(x, z, 1e5, tmpSample, tmpHint);
    place(x, g.height, z, heading, g.nx, g.ny, g.nz);
  }

  function blockedAt(x: number, y: number, z: number, heading: number): boolean {
    setCarBox(x, z, Math.sin(heading), Math.cos(heading), hb.halfLength + 0.3, hb.halfWidth + 0.3);
    colY0 = y + hb.bottom;
    colY1 = y + hb.top;
    blockedFlag = false;
    colliders.query(x, z, carRadius() + 0.5, onBlockTest);
    return blockedFlag;
  }

  const hit: RoadHit = emptyRoadHit();
  const pt = { x: 0, y: 0, z: 0, tx: 0, tz: 1, bank: 0 };

  function resetToRoad(): void {
    const x = originX(), z = originZ();
    const roads = world.roads;
    let found = false;
    for (const r of [80, 300, 800, 2000]) {
      roads.nearest(x, z, hit, r);
      if (hit.road >= 0) { found = true; break; }
    }
    if (!found) {
      const hd = Math.atan2(body.azx, body.azz);
      tmpHint.road = -1;
      const g = world.groundAt(x, z, originY() + 2, tmpSample, tmpHint);
      place(x, g.height, z, hd, g.nx, g.ny, g.nz);
      return;
    }
    const road = roads.roads.find((rd) => rd.id === hit.road);
    const length = road ? road.length : hit.s;
    const width = road ? road.width : 6;
    // face along the tangent closest to the current heading; drive in the right-hand lane
    const fx = body.azx, fz = body.azz;
    const along = fx * hit.tangentX + fz * hit.tangentZ >= 0;
    const lane = (along ? 1 : -1) * Math.min(width / 4, 2.2);
    const s0 = hit.s;
    let placed = false;
    for (let k = 0; k < 41 && !placed; k++) {
      // try s0, s0+6, s0-6, s0+12, ... (ahead first)
      const step = Math.ceil(k / 2) * 6 * (k % 2 === 1 ? 1 : -1) * (along ? 1 : -1);
      let s = s0 + step;
      if (s < 0 || s > length) continue;
      s = Math.min(Math.max(s, 0), length);
      roads.pointAt(hit.road, s, pt);
      const tl = Math.hypot(pt.tx, pt.tz) || 1;
      const tx = pt.tx / tl, tz = pt.tz / tl;
      const px = pt.x - tz * lane, pz = pt.z + tx * lane;
      const heading = along ? Math.atan2(tx, tz) : Math.atan2(-tx, -tz);
      const yRoad = pt.y + pt.bank * lane;
      tmpHint.road = -1;
      const g = world.groundAt(px, pz, yRoad + 0.3, tmpSample, tmpHint);
      const y = Math.abs(g.height - yRoad) < 1.5 ? g.height : yRoad;
      if (k < 40 && blockedAt(px, y, pz, heading)) continue;
      place(px, y, pz, heading, g.nx, g.ny, g.nz);
      placed = true;
    }
  }

  function setSpeed(v: number): void {
    const b = body;
    b.vx = b.azx * v; b.vy = b.azy * v; b.vz = b.azz * v;
    b.wx = b.wy = b.wz = 0;
    for (const w of wheels) { w.omega = v / w.radius; w.rhoPrev = 0; w.tanAlpha = 0; }
    drive.reset();
    const wheelW = v / spec.wheelRadius;
    if (v < -0.5) drive.gear = -1;
    else {
      let g = 1;
      for (let i = spec.gears.length; i >= 1; i--) {
        if (Math.abs(drive.ratioOf(i) * wheelW) * RPM >= 2200) { g = i; break; }
      }
      drive.gear = g;
    }
    drive.pendingGear = drive.gear;
    const we = Math.abs(drive.ratioOf(drive.gear) * wheelW);
    drive.engineW = Math.max(we, spec.idleRpm / RPM);
    drive.clutch = we * RPM > P.drivetrain.clutchEngage[0] ? Clutch.Locked : Clutch.Slip;
    publish();
  }

  const sim: VehicleSimExt = {
    state,
    spec,
    params: P,
    get assists() { return assists; },
    get transmission() { return transmission; },
    step(dt: number, input: VehicleInput) {
      publishFlagsReset();
      if (!(dt > 0)) { publish(); return; }
      if (dt > MAX_STEP) dt = MAX_STEP;
      const inp = override ? override(state, dt) : input;
      const n = Math.max(1, Math.ceil(dt / PHYSICS_DT - 1e-9));
      const h = dt / n;
      for (let i = 0; i < n; i++) substep(h, inp, i === 0);
      publish();
    },
    teleport,
    resetToRoad,
    setAssists(a: AssistSettings) {
      assists.abs = !!a.abs; assists.tcs = !!a.tcs; assists.esc = !!a.esc; assists.steering = !!a.steering;
    },
    setTransmission(mode: 'auto' | 'manual') {
      transmission = mode === 'manual' ? 'manual' : 'auto';
      drive.mode = transmission;
    },
    setSpeed,
    setInputOverride(fn) { override = fn; },
    blockedAt,
  };

  // start on the ground at the world's spawn
  const sp = world.meta?.spawn ?? { x: 0, z: 0, heading: 0 };
  teleport(sp.x, sp.z, sp.heading);
  registerScenarios(sim, world);
  return sim;
}

/* ---------------- browser debug scenarios ---------------- */

function registerScenarios(sim: VehicleSimExt, world: World): void {
  if (typeof window === 'undefined') return;
  const dbg = (window as unknown as { __tarnwald?: { scenarios?: Record<string, (ctx: unknown) => unknown> } }).__tarnwald;
  if (!dbg || !dbg.scenarios) return;
  const straight: VehicleInput = { throttle: 0.6, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false };
  dbg.scenarios['drive-straight'] = () => { sim.setInputOverride(() => straight); };
  dbg.scenarios['drive-stop'] = () => { sim.setInputOverride(null); };
  dbg.scenarios['drive-route'] = async () => {
    const { createAutopilot, roadPath } = await import('./autopilot');
    const ap = createAutopilot(world);
    const params = new URLSearchParams(location.search);
    const routeId = params.get('route');
    const maxSpeed = Number(params.get('apspeed')) || 25;
    let path: Float32Array | [number, number, number][] | null = null;
    const route = routeId ? world.challenges.routes.find((r) => r.id === routeId) : undefined;
    if (route) {
      sim.teleport(route.start.x, route.start.z, route.start.heading);
      path = route.path;
    } else {
      path = roadPath(world, sim.state.position.x, sim.state.position.z, Math.atan2(2 * (sim.state.quaternion.x * sim.state.quaternion.z + sim.state.quaternion.w * sim.state.quaternion.y), 1 - 2 * (sim.state.quaternion.x * sim.state.quaternion.x + sim.state.quaternion.y * sim.state.quaternion.y)), 4000);
    }
    if (!path) return;
    const p = path;
    sim.setInputOverride((s) => ap.drive(s, p, maxSpeed));
  };
}
