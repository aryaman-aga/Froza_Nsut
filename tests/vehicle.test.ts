/**
 * Task 10: vehicle physics. Synthetic worlds from tests/helpers/vehicleWorld.ts (flat or sloped terrain,
 * polyline roads, lakes, a collider list).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import type { VehicleInput, VehicleState } from '../src/core/contracts';
import { Surface } from '../src/core/contracts';
import { createVehicleSim, type VehicleSimExt } from '../src/vehicle/sim';
import { RAVELLE_GT } from '../src/vehicle/spec';
import { makeColliders, makeTestWorld, type TestWorldOptions } from './helpers/vehicleWorld';

const DT = 1 / 240;
const KMH = 3.6;

const input = (o: Partial<VehicleInput> = {}): VehicleInput => ({ throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, ...o });

function setup(o: TestWorldOptions = {}, assists = { abs: true, tcs: true, esc: true, steering: true }) {
  const world = makeTestWorld({ surface: Surface.Asphalt, boundary: 1e6, ...o });
  const colliders = makeColliders();
  const sim = createVehicleSim(world, colliders) as VehicleSimExt;
  sim.setAssists(assists);
  return { world, colliders, sim };
}

const heading = (s: VehicleState) => {
  const q = s.quaternion;
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
};
const yawRate = (s: VehicleState) => {
  const up = new Vector3(0, 1, 0).applyQuaternion(s.quaternion);
  return s.angularVelocity.dot(up);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Run for `seconds` with input from fn(t, state); returns elapsed sim time. Stops early when fn returns null. */
function run(sim: VehicleSimExt, seconds: number, fn: (t: number, s: VehicleState) => VehicleInput | null): number {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    const inp = fn(t, sim.state);
    if (!inp) return t;
    sim.step(DT, inp);
  }
  return seconds;
}

function finiteState(s: VehicleState): boolean {
  const nums: number[] = [
    s.position.x, s.position.y, s.position.z, s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w,
    s.velocity.x, s.velocity.y, s.velocity.z, s.angularVelocity.x, s.angularVelocity.y, s.angularVelocity.z,
    s.speed, s.forwardSpeed, s.rpm, s.gear, s.throttle, s.brake, s.steer, s.lateralG, s.longitudinalG, s.impact, s.odometer,
  ];
  for (const w of s.wheels) {
    nums.push(w.position.x, w.position.y, w.position.z, w.steerAngle, w.spinAngle, w.spinRate, w.compression,
      w.suspensionTravel, w.slipRatio, w.slipAngle, w.load, w.skid);
  }
  return nums.every((v) => Number.isFinite(v));
}

/**
 * Constant-radius skidpad: steer to hold radius R around (0, R) while the target speed ramps up slowly.
 * Returns the highest lateral acceleration (g, 1 s average of v²/r) held within 1 m of the circle.
 */
function skidpad(sim: VehicleSimExt, R: number, v0: number): number {
  const cx = R, cz = 0; // car starts at the origin heading +Z, circle centre to its left (+X) -> left turn
  sim.teleport(0, 0, 0);
  sim.setSpeed(v0);
  let best = 0;
  const win: number[] = [];
  let lost = 0;
  let integ = 0;
  run(sim, 160, (t, s) => {
    const x = s.position.x, z = s.position.z;
    const dx = x - cx, dz = z - cz;
    const r = Math.hypot(dx, dz);
    const err = r - R;
    // look-ahead point on the circle, counter-clockwise seen from above with +X east, +Z south: going +Z at
    // (0, 0) around (R, 0) means angle decreasing from pi
    const a = Math.atan2(dz, dx);
    const ahead = a - 14 / R;
    const tx = cx + R * Math.cos(ahead), tz = cz + R * Math.sin(ahead);
    const h = heading(s);
    const fx = Math.sin(h), fz = Math.cos(h);
    const rx = -fz, rz = fx;
    const lx = tx - x, lz = tz - z;
    const xf = lx * fx + lz * fz, yr = lx * rx + lz * rz;
    const curv = (2 * yr) / (xf * xf + yr * yr);
    const lim = (s as VehicleState & { steerLimit: number }).steerLimit;
    const steer = Math.max(-1, Math.min(1, Math.atan(curv * (2.62 + 0.003 * s.speed * s.speed)) / lim));
    const vt = v0 + 0.08 * t;
    const e = vt - s.forwardSpeed;
    integ = Math.max(-5, Math.min(10, integ + e * DT));
    const u = 0.4 * e + 0.2 * integ + 0.05;
    const ay = (s.speed * s.speed) / Math.max(r, 1) / 9.81;
    if (Math.abs(err) < 1) {
      win.push(ay);
      if (win.length > 240) win.shift();
      if (win.length === 240) best = Math.max(best, win.reduce((p, c) => p + c, 0) / 240);
    } else {
      win.length = 0;
    }
    if (Math.abs(err) > 3) lost += DT;
    if (lost > 1) return null;
    return input({ throttle: Math.max(0, Math.min(1, u)), brake: u < -0.3 ? 0.2 : 0, steer });
  });
  return best;
}

describe('vehicle physics', () => {
  it('rests still on flat ground (no jitter) and carries its weight', () => {
    const { sim } = setup();
    sim.teleport(0, 0, 0);
    run(sim, 2, () => input());
    let maxV = 0, maxW = 0;
    run(sim, 8, (_t, s) => {
      maxV = Math.max(maxV, s.speed);
      maxW = Math.max(maxW, s.angularVelocity.length());
      return input();
    });
    expect(maxV).toBeLessThan(0.01);
    expect(maxW).toBeLessThan(0.01);
    const load = sim.state.wheels.reduce((p, w) => p + w.load, 0);
    expect(load / (RAVELLE_GT.mass * 9.81)).toBeGreaterThan(0.97);
    expect(load / (RAVELLE_GT.mass * 9.81)).toBeLessThan(1.03);
    expect(Math.abs(sim.state.position.y)).toBeLessThan(0.03);
  });

  it('0-100 km/h in 3.6-4.8 s', () => {
    const { sim } = setup();
    sim.teleport(0, 0, 0);
    run(sim, 1, () => input());
    const t = run(sim, 10, (_t, s) => (s.forwardSpeed >= 100 / KMH ? null : input({ throttle: 1 })));
    console.log(`0-100 km/h: ${t.toFixed(2)} s`);
    expect(t).toBeGreaterThanOrEqual(3.6);
    expect(t).toBeLessThanOrEqual(4.8);
  });

  it('top speed 285-320 km/h', () => {
    const { sim } = setup();
    sim.teleport(0, 0, 0);
    let top = 0;
    let at80 = 0;
    run(sim, 100, (t, s) => {
      top = Math.max(top, s.forwardSpeed);
      if (t > 80 && !at80) at80 = s.forwardSpeed;
      return input({ throttle: 1 });
    });
    console.log(`top speed: ${(top * KMH).toFixed(1)} km/h (gear ${sim.state.gear}, ${sim.state.rpm.toFixed(0)} rpm)`);
    expect(top * KMH).toBeGreaterThanOrEqual(285);
    expect(top * KMH).toBeLessThanOrEqual(320);
    expect((top - at80) * KMH).toBeLessThan(3); // reached a plateau
  });

  it('100-0 km/h in 33-40 m', () => {
    const { sim } = setup();
    sim.teleport(0, 0, 0);
    sim.setSpeed(100 / KMH);
    const z0 = sim.state.position.z;
    run(sim, 8, (_t, s) => (s.speed < 0.05 ? null : input({ brake: 1 })));
    const d = sim.state.position.z - z0;
    console.log(`100-0 km/h: ${d.toFixed(1)} m`);
    expect(d).toBeGreaterThanOrEqual(33);
    expect(d).toBeLessThanOrEqual(40);
    expect(Math.abs(sim.state.position.x)).toBeLessThan(0.5); // straight
  });

  it('steady cornering 1.0-1.15 g on asphalt and 0.6-0.75 g on gravel', () => {
    const off = { abs: true, tcs: false, esc: false, steering: true };
    const a = skidpad(setup({ surface: Surface.Asphalt }, off).sim, 45, 14);
    const g = skidpad(setup({ surface: Surface.Gravel }, off).sim, 45, 11);
    console.log(`skidpad: asphalt ${a.toFixed(3)} g, gravel ${g.toFixed(3)} g`);
    expect(a).toBeGreaterThanOrEqual(1.0);
    expect(a).toBeLessThanOrEqual(1.15);
    expect(g).toBeGreaterThanOrEqual(0.6);
    expect(g).toBeLessThanOrEqual(0.75);
  });

  it('step steer at 120 km/h with assists settles', () => {
    const { sim } = setup();
    sim.teleport(0, 0, 0);
    sim.setSpeed(120 / KMH);
    const rates: number[] = [];
    let maxBeta = 0;
    run(sim, 6, (t, s) => {
      if (t >= 1) {
        rates.push(yawRate(s));
        const right = new Vector3(-1, 0, 0).applyQuaternion(s.quaternion);
        const fwd = new Vector3(0, 0, 1).applyQuaternion(s.quaternion);
        maxBeta = Math.max(maxBeta, Math.abs(Math.atan2(s.velocity.dot(right), s.velocity.dot(fwd))));
      }
      return input({ throttle: 0.35, steer: t >= 1 ? 0.5 : 0 });
    });
    const n = rates.length; // 5 s after the step at 240 Hz
    const tail = rates.slice(n - 240); // last second
    const mean = tail.reduce((p, c) => p + c, 0) / tail.length;
    const settle = rates.slice(Math.round(1.5 * 240)); // from 1.5 s after the step
    const dev = Math.max(...settle.map((r) => Math.abs(r - mean)));
    const peak = Math.min(...rates); // right turn: negative yaw rate
    console.log(`step steer: steady yaw ${mean.toFixed(3)} rad/s, peak ${peak.toFixed(3)}, max dev after 1.5 s ${dev.toFixed(3)}, max beta ${(maxBeta * 57.3).toFixed(1)} deg`);
    expect(mean).toBeLessThan(-0.05); // turning right
    expect(dev).toBeLessThan(0.15 * Math.abs(mean) + 0.01);
    expect(Math.abs(peak)).toBeLessThan(1.5 * Math.abs(mean));
    expect(maxBeta).toBeLessThan(0.12);
  });

  it('handbrake turn rotates > 60 deg at 50 km/h without assists', () => {
    const { sim } = setup({}, { abs: false, tcs: false, esc: false, steering: false });
    sim.teleport(0, 0, 0);
    sim.setSpeed(50 / KMH);
    const h0 = heading(sim.state);
    let turned = 0;
    let prev = h0;
    run(sim, 3, (t, s) => {
      const h = heading(s);
      turned += wrap(h - prev);
      prev = h;
      return input({ steer: t < 1.6 ? 1 : 0, handbrake: t > 0.15 && t < 1.1 ? 1 : 0 });
    });
    console.log(`handbrake turn: ${((Math.abs(turned) * 180) / Math.PI).toFixed(0)} deg`);
    expect(Math.abs(turned)).toBeGreaterThan(Math.PI / 3);
  });

  it('step with huge dt stays finite', () => {
    const { sim, colliders } = setup({ roads: [{ points: [[-200, 50], [200, 50]] }], boundary: 3950 });
    colliders.add({ kind: 'box', x: 10, z: 30, hx: 3, hz: 2, rot: 0.4, y0: -1, y1: 5 });
    colliders.add({ kind: 'circle', x: -12, z: 25, r: 0.4, y0: -1, y1: 9 });
    colliders.add({ kind: 'segment', x0: -30, z0: 70, x1: 30, z1: 72, r: 0.2, y0: -1, y1: 1.2 });
    sim.teleport(0, 0, 0);
    for (const dt of [0, 1e-6, 0.1, 0, 1e-6, 0.1, 30, -1, Number.NaN]) {
      sim.step(dt, input({ throttle: 1, steer: 0.3 }));
      expect(finiteState(sim.state)).toBe(true);
    }
    // 60 s of random inputs with mixed step sizes
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    let inp = input();
    let t = 0;
    let maxSpeed = 0;
    while (t < 60) {
      if (rnd() < 0.02) {
        inp = input({ throttle: rnd(), brake: rnd() < 0.3 ? rnd() : 0, steer: rnd() * 2 - 1, handbrake: rnd() < 0.15 ? 1 : 0, shiftUp: rnd() < 0.05, shiftDown: rnd() < 0.05 });
        if (rnd() < 0.05) sim.setTransmission(rnd() < 0.5 ? 'manual' : 'auto');
        if (rnd() < 0.03) sim.setAssists({ abs: rnd() < 0.5, tcs: rnd() < 0.5, esc: rnd() < 0.5, steering: rnd() < 0.5 });
        if (rnd() < 0.01) sim.resetToRoad();
      }
      const r = rnd();
      const dt = r < 0.9 ? DT : r < 0.93 ? 0 : r < 0.96 ? 1e-6 : r < 0.98 ? 0.1 : 0.03;
      sim.step(dt, inp);
      t += dt;
      if (!finiteState(sim.state)) throw new Error(`non-finite state at t=${t}`);
      maxSpeed = Math.max(maxSpeed, sim.state.speed);
    }
    expect(maxSpeed).toBeLessThan(100);
  });

  it('no tunnelling through a wall at 250 km/h', () => {
    const { sim, colliders } = setup();
    colliders.add({ kind: 'segment', x0: -20, z0: 40, x1: 20, z1: 40, r: 0.15, y0: -1, y1: 3 });
    sim.teleport(0, 0, 0);
    sim.setSpeed(250 / KMH);
    let maxFront = -Infinity;
    let impact = 0;
    run(sim, 3, (_t, s) => {
      maxFront = Math.max(maxFront, s.position.z);
      impact = Math.max(impact, s.impact);
      return input({ throttle: 1 });
    });
    console.log(`wall at 250 km/h: max origin z ${maxFront.toFixed(2)}, impact ${impact.toFixed(0)} N·s`);
    expect(maxFront).toBeLessThan(40 - 2.1); // the car's nose never passes the wall
    expect(sim.state.position.z).toBeLessThan(40);
    expect(impact).toBeGreaterThan(1000);
  });

  it('stops at circles and boxes too', () => {
    const { sim, colliders } = setup();
    colliders.add({ kind: 'circle', x: 0.3, z: 30, r: 0.12, y0: -1, y1: 3 });
    colliders.add({ kind: 'box', x: 0, z: -30, hx: 2, hz: 1, rot: 0.3, y0: -1, y1: 3 });
    sim.teleport(0, 0, 0);
    sim.setSpeed(25);
    run(sim, 3, () => input({ throttle: 0.5 }));
    expect(sim.state.position.z).toBeLessThan(30);
    sim.teleport(0, 0, Math.PI);
    sim.setSpeed(25);
    run(sim, 3, () => input({ throttle: 0.5 }));
    expect(sim.state.position.z).toBeGreaterThan(-30);
  });

  it('resetToRoad lands on the road facing along it', () => {
    const { sim, world, colliders } = setup({ roads: [{ points: [[-300, 50], [300, 50]], width: 7 }] });
    // car 30 m off the road, roughly facing west (-X)
    sim.teleport(30, 80, -Math.PI / 2 + 0.3);
    sim.resetToRoad();
    const s = sim.state;
    const h = heading(s);
    expect(Math.abs(wrap(h - -Math.PI / 2))).toBeLessThan(0.01); // facing -X, along the road
    // right-hand lane when driving west is the north side (z < 50): u = -1.75 relative to +X travel
    expect(s.position.z).toBeCloseTo(50 - 1.75, 1);
    expect(s.speed).toBe(0);
    const g = world.groundAt(s.position.x, s.position.z, s.position.y + 1, { height: 0, nx: 0, ny: 1, nz: 0, surface: 0, onRoad: false, onBridge: false, waterDepth: 0 });
    expect(g.onRoad).toBe(true);
    expect(Math.abs(s.position.y - g.height)).toBeLessThan(0.05);
    // stays put
    run(sim, 2, () => input());
    expect(sim.state.speed).toBeLessThan(0.05);
    expect(Math.abs(sim.state.position.z - (50 - 1.75))).toBeLessThan(0.05);

    // a collider on the reset spot: the car is placed further along the road, clear of it
    sim.teleport(30, 80, Math.PI / 2);
    colliders.add({ kind: 'box', x: 30, z: 52, hx: 4, hz: 3, rot: 0, y0: -1, y1: 4 });
    sim.resetToRoad();
    const p = sim.state.position;
    expect(Math.abs(p.z - (50 + 1.75))).toBeLessThan(0.05); // facing +X: right lane is south
    expect(Math.abs(p.x - 30)).toBeGreaterThan(4 + 2.2);
    expect(sim.blockedAt(p.x, p.y, p.z, heading(sim.state))).toBe(false);
  });

  it('boundary pushes back', () => {
    const { sim } = setup({ boundary: 3950 });
    sim.teleport(3900, 0, Math.PI / 2); // facing +X toward the edge
    sim.setSpeed(30);
    let maxX = -Infinity, maxVy = 0, maxY = -Infinity;
    run(sim, 20, (t, s) => {
      maxX = Math.max(maxX, s.position.x);
      maxVy = Math.max(maxVy, Math.abs(s.velocity.y));
      maxY = Math.max(maxY, s.position.y);
      return input({ throttle: t < 4 ? 0.5 : 0 });
    });
    console.log(`boundary: max x ${maxX.toFixed(1)}, final x ${sim.state.position.x.toFixed(1)}, max |vy| ${maxVy.toFixed(2)}`);
    expect(maxX).toBeGreaterThan(3950);
    expect(maxX).toBeLessThan(3950 + 60);
    expect(sim.state.position.x).toBeLessThan(maxX - 5);
    expect(maxVy).toBeLessThan(1.5);
    expect(maxY).toBeLessThan(0.3);
  });

  it('water stalls and sets inWater', () => {
    // lake north of the start: terrain ramps down to 1.4 m below the water level
    const height = (_x: number, z: number) => (z > 40 ? -Math.min(1.4, (z - 40) * 0.08) : 0);
    const { sim } = setup({ height, lakes: [{ bounds: [-200, 40, 200, 400], level: 0 }] });
    sim.teleport(0, 0, 0);
    let wet = -1;
    run(sim, 20, (t, s) => {
      if (s.inWater && wet < 0) wet = t;
      return input({ throttle: 1 });
    });
    console.log(`water: inWater at ${wet.toFixed(1)} s, rpm ${sim.state.rpm.toFixed(0)}, speed ${sim.state.speed.toFixed(2)}`);
    expect(wet).toBeGreaterThan(0);
    expect(sim.state.inWater).toBe(true);
    expect(sim.state.rpm).toBeLessThan(200);
    expect(sim.state.speed).toBeLessThan(1);
    // teleport out: engine restarts
    sim.teleport(0, -20, 0);
    run(sim, 0.5, () => input());
    expect(sim.state.inWater).toBe(false);
    expect(sim.state.rpm).toBeGreaterThan(700);
  });

  it('holds still on a 12 % slope with no input and with the brake', () => {
    const height = (_x: number, z: number) => 0.12 * z;
    const { sim } = setup({ height });
    sim.teleport(0, 0, 0);
    run(sim, 1, () => input());
    const p0 = sim.state.position.clone();
    run(sim, 10, () => input());
    expect(sim.state.position.distanceTo(p0)).toBeLessThan(0.02);
    sim.teleport(0, 0, Math.PI / 2); // across the slope
    run(sim, 1, () => input({ brake: 0.2 }));
    const p1 = sim.state.position.clone();
    run(sim, 10, () => input({ brake: 0.2 }));
    expect(sim.state.position.distanceTo(p1)).toBeLessThan(0.02);
  });

  it('crawls smoothly at walking pace (no low-speed jitter)', () => {
    const { sim } = setup();
    sim.teleport(0, 0, 0);
    const speeds: number[] = [], lats: number[] = [];
    run(sim, 8, (t, s) => {
      if (t > 4) { speeds.push(s.forwardSpeed); lats.push(yawRate(s)); }
      // gentle throttle pulses to stay at ~1-2 m/s
      return input({ throttle: s.forwardSpeed < 1.5 ? 0.12 : 0, steer: 0.6 });
    });
    // step-to-step changes stay small (no high-frequency chatter)
    let maxJump = 0, maxYawJump = 0;
    for (let i = 1; i < speeds.length; i++) {
      maxJump = Math.max(maxJump, Math.abs(speeds[i] - speeds[i - 1]));
      maxYawJump = Math.max(maxYawJump, Math.abs(lats[i] - lats[i - 1]));
    }
    expect(Math.max(...speeds)).toBeLessThan(4);
    expect(maxJump).toBeLessThan(0.02);
    expect(maxYawJump).toBeLessThan(0.01);
  });

  it('reverses when the brake is held at standstill (automatic)', () => {
    const { sim } = setup();
    sim.teleport(0, 0, 0);
    run(sim, 3, () => input({ brake: 1 }));
    expect(sim.state.gear).toBe(-1);
    expect(sim.state.forwardSpeed).toBeLessThan(-1);
    run(sim, 3, () => input({ throttle: 1 }));
    expect(sim.state.gear).toBeGreaterThanOrEqual(1);
    expect(sim.state.forwardSpeed).toBeGreaterThan(1);
  });

  it('manual gearbox shifts on request', () => {
    const { sim } = setup();
    sim.setTransmission('manual');
    sim.teleport(0, 0, 0);
    run(sim, 2, () => input({ throttle: 0.6 }));
    expect(sim.state.gear).toBe(1);
    sim.step(DT, input({ throttle: 0.6, shiftUp: true }));
    run(sim, 1, () => input({ throttle: 0.6 }));
    expect(sim.state.gear).toBe(2);
    sim.step(DT, input({ shiftDown: true }));
    run(sim, 0.5, () => input());
    expect(sim.state.gear).toBe(1);
  });

  it('step costs < 25 µs on average', () => {
    const { sim, colliders } = setup({ roads: [{ points: [[-400, 0], [400, 0]], width: 7 }] });
    for (let i = 0; i < 40; i++) colliders.add({ kind: 'circle', x: -300 + i * 15, z: 8, r: 0.3, y0: -1, y1: 9 });
    sim.teleport(-350, 0, Math.PI / 2);
    const inp = input({ throttle: 0.5 });
    let best = Infinity;
    for (let batch = 0; batch < 5; batch++) {
      const t0 = performance.now();
      for (let i = 0; i < 4000; i++) {
        inp.steer = Math.sin(i * 0.01) * 0.2;
        sim.step(DT, inp);
        if (sim.state.position.x > 350) sim.teleport(-350, 0, Math.PI / 2);
      }
      best = Math.min(best, ((performance.now() - t0) / 4000) * 1000);
    }
    console.log(`step cost: ${best.toFixed(2)} µs`);
    expect(best).toBeLessThan(25);
  });
});
