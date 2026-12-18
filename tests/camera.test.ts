import { describe, expect, it } from 'vitest';
import { Group, Object3D, PerspectiveCamera, Vector3 } from 'three';
import type { CameraMode, CarVisual, GameContext, GroundSample, InputState, VehicleState, WorldMeta } from '../src/core/contracts';
import { createEventBus } from '../src/core/events';
import { emptyVehicleState } from '../src/app/fallbacks';
import { createCameraRig, CYCLE, SWOOP_SECONDS, type CameraRigEx } from '../src/camera/cameraRig';
import { behindDistance, CHASE, CAMERA_CLEARANCE } from '../src/camera/chase';
import { smoothstep } from '../src/core/math';
import { buildFlyoverPath, samplePath, FLYOVER_MIN_CLEARANCE, FLYOVER_MAX_CLEARANCE, type FlyoverWorld } from '../src/camera/flyover';

type HeightFn = (x: number, z: number) => number;

function makeWorld(h: HeightFn, meta?: Partial<WorldMeta>) {
  return {
    meta: { regions: [], lakes: [], spawn: { x: 0, z: 0, heading: 0 }, boundary: 3950, ...meta } as unknown as WorldMeta,
    heightAt: h,
    groundAt(x: number, z: number, _y: number, out: GroundSample) { out.height = h(x, z); out.nx = 0; out.ny = 1; out.nz = 0; return out; },
    challenges: { version: 1, routes: [], speedTraps: [], viewpoints: [], fastTravel: [] },
  };
}

function makeInput(): InputState {
  return {
    throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, reset: false, camera: false, map: false,
    pause: false, photo: false, perf: false, lookBack: false, lookX: 0, lookY: 0, moveX: 0, moveY: 0, moveZ: 0, device: 'keyboard',
  };
}

function makeRig(h: HeightFn) {
  const camera = new PerspectiveCamera(62, 16 / 9, 0.1, 40000);
  const settingsValue = { fov: 62, invertLookY: false, camera: 'chase' as CameraMode };
  const ctx = {
    camera, world: makeWorld(h), events: createEventBus(), focus: new Vector3(), mode: 'drive',
    time: { now: 0, dt: 1 / 120, frame: 0, simTime: 0 },
    settings: { value: settingsValue, set(k: 'camera', v: CameraMode) { settingsValue[k] = v; }, save() {} },
  } as unknown as GameContext;
  const object = new Group();
  const car = { name: 'car', object, sockets: { cockpit: null, hood: null, bumper: null }, paints: [], setPaint() {}, sync() {} } as unknown as CarVisual;
  const rig = createCameraRig(ctx, car) as CameraRigEx;
  const state: VehicleState = emptyVehicleState();
  const input = makeInput();
  /** Drive the car along its heading at `speed` and update the rig for `seconds`. */
  const run = (seconds: number, speed: number, heading: number, each?: () => void) => {
    const dt = ctx.time.dt;
    for (let t = 0; t < seconds; t += dt) {
      ctx.time.simTime += dt;
      ctx.time.now += dt;
      object.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), heading);
      state.velocity.set(Math.sin(heading) * speed, 0, Math.cos(heading) * speed);
      object.position.addScaledVector(state.velocity, dt);
      object.position.y = h(object.position.x, object.position.z);
      state.position.copy(object.position);
      state.quaternion.copy(object.quaternion);
      state.speed = speed;
      object.updateMatrixWorld(true);
      rig.updateRig(ctx, state, input);
      each?.();
    }
  };
  return { ctx, rig, car, object, state, input, camera, run };
}

const forwardOf = (cam: PerspectiveCamera) => new Vector3(0, 0, -1).applyQuaternion(cam.quaternion);

describe('camera rig', () => {
  it('chase converges behind the car', () => {
    const { rig, object, camera, run } = makeRig(() => 0);
    rig.setMode('chase');
    object.position.set(120, 0, -40);
    run(1, 0, 0.3);
    // Turn the car (no teleport) and drive: the camera swings round behind it.
    run(4, 18, 1.4);
    const frame = rig.carFrame;
    const behind = behindDistance(frame, camera.position);
    expect(behind).toBeGreaterThan(CHASE.distance - 0.8);
    expect(behind).toBeLessThan(CHASE.distance + 1.0);
    // Lateral offset from the car's centreline is small.
    const rel = camera.position.clone().sub(object.position);
    const lateral = rel.x * Math.cos(1.4) - rel.z * Math.sin(1.4);
    expect(Math.abs(lateral)).toBeLessThan(0.4);
    expect(rel.y).toBeGreaterThan(CHASE.height - 0.4);
    expect(rel.y).toBeLessThan(CHASE.height + 0.4);
    // Looking at (over) the car.
    const toCar = object.position.clone().setY(object.position.y + 1).sub(camera.position).normalize();
    expect(forwardOf(camera).angleTo(toCar)).toBeLessThan(0.25);
    expect(camera.near).toBeCloseTo(0.25);
    expect(camera.far).toBe(40000);
    // FOV widens with speed but stays within +10°.
    expect(camera.fov).toBeGreaterThan(62);
    expect(camera.fov).toBeLessThanOrEqual(72);
  });

  it('camera stays above terrain', () => {
    // A 40 m hill the car drives over; behind the car the camera would be inside the slope.
    const hill: HeightFn = (x, z) => 40 * Math.exp(-((x - 0) ** 2 + (z - 60) ** 2) / (2 * 22 * 22)) + 3 * Math.sin(x * 0.05) * Math.cos(z * 0.04);
    for (const mode of ['chase', 'far'] as CameraMode[]) {
      const { rig, object, camera, run } = makeRig(hill);
      rig.setMode(mode);
      object.position.set(0, hill(0, 0), 0);
      let worst = Infinity;
      run(9, 14, 0, () => {
        const clearance = camera.position.y - hill(camera.position.x, camera.position.z);
        worst = Math.min(worst, clearance);
      });
      expect(worst).toBeGreaterThanOrEqual(CAMERA_CLEARANCE - 1e-6);
    }
    // Photo mode: flying down into the ground stops at the surface.
    const { rig, object, camera, run, input } = makeRig(hill);
    object.position.set(0, hill(0, 0), 0);
    run(0.5, 0, 0);
    rig.setMode('photo');
    input.moveY = -1;
    let worst = Infinity;
    run(4, 0, 0, () => { worst = Math.min(worst, camera.position.y - hill(camera.position.x, camera.position.z)); });
    expect(worst).toBeGreaterThanOrEqual(0.3 - 1e-6);
    // ...and within 60 m of the car.
    input.moveY = 0; input.moveZ = 1;
    run(15, 0, 0);
    expect(camera.position.distanceTo(object.position)).toBeLessThanOrEqual(60.001);
  });

  it('cycle order chase → far → hood → cockpit → chase', () => {
    const { rig, ctx } = makeRig(() => 0);
    rig.setMode('chase');
    const seen: CameraMode[] = [rig.mode];
    for (let i = 0; i < 4; i++) { rig.cycle(); seen.push(rig.mode); }
    expect(seen).toEqual(['chase', 'far', 'hood', 'cockpit', 'chase']);
    expect(CYCLE).toEqual(['chase', 'far', 'hood', 'cockpit']);
    // The choice is remembered in settings.
    rig.cycle();
    expect(ctx.settings.value.camera).toBe('far');
    // From photo (or cinematic) the cycle button returns to the driving camera.
    rig.setMode('photo');
    rig.cycle();
    expect(rig.mode).toBe('far');
  });

  it('onboard cameras use the sockets and a near plane of 0.1 m', () => {
    const { rig, object, camera, run, car } = makeRig(() => 0);
    const hood = new Object3D(); hood.position.set(0, 1.12, 0.55);
    const cockpit = new Object3D(); cockpit.position.set(0.37, 1.06, -0.3);
    object.add(hood, cockpit);
    (car as unknown as { sockets: object }).sockets = { hood, cockpit, bumper: null };
    rig.setMode('cockpit');
    object.position.set(10, 0, 10);
    run(1, 0, 0.5);
    const want = new Vector3();
    cockpit.getWorldPosition(want);
    expect(camera.position.distanceTo(want)).toBeLessThan(0.08);
    expect(camera.near).toBeCloseTo(0.1);
    expect(camera.fov).toBeCloseTo(68, 0);
    // Looking forward along the car.
    const fwd = new Vector3(Math.sin(0.5), 0, Math.cos(0.5));
    expect(forwardOf(camera).angleTo(fwd)).toBeLessThan(0.15);
    rig.setMode('hood');
    run(0.5, 0, 0.5);
    hood.getWorldPosition(want);
    expect(camera.position.distanceTo(want)).toBeLessThan(0.02);
  });

  it('stays finite on hitches, zero dt and a NaN car pose', () => {
    const { rig, object, camera, run, ctx, state } = makeRig(() => 0);
    rig.setMode('chase');
    run(1, 20, 0);
    for (const dt of [0, 1e-6, 0.1, 0.5, 30]) {
      ctx.time.dt = dt;
      rig.updateRig(ctx, state, makeInput());
      expect(Number.isFinite(camera.position.x + camera.position.y + camera.position.z)).toBe(true);
    }
    ctx.time.dt = 1 / 120;
    object.position.set(NaN, 0, 0);
    rig.updateRig(ctx, state, makeInput());
    expect(Number.isFinite(camera.position.x + camera.position.y + camera.position.z)).toBe(true);
    expect(Number.isFinite(camera.quaternion.x + camera.quaternion.w)).toBe(true);
  });

  it('swoops from the flyover down to the chase pose in 2.5 s', () => {
    const { rig, object, camera, run, ctx } = makeRig((x, z) => 20 * Math.sin(x * 0.002) * Math.cos(z * 0.002));
    object.position.set(30, 0, 30);
    ctx.mode = 'title';
    rig.startFlyover();
    run(5, 0, 0);
    expect(rig.flying).toBe(true);
    expect(camera.position.distanceTo(object.position)).toBeGreaterThan(30);
    ctx.mode = 'drive';
    rig.setMode('chase');
    expect(rig.transitioning).toBe(true);
    run(SWOOP_SECONDS * 0.5, 0, 0);
    expect(rig.transitioning).toBe(true);
    run(SWOOP_SECONDS * 0.5 + 0.1, 0, 0);
    expect(rig.transitioning).toBe(false);
    expect(behindDistance(rig.carFrame, camera.position)).toBeGreaterThan(CHASE.distance - 1);
    expect(behindDistance(rig.carFrame, camera.position)).toBeLessThan(CHASE.distance + 1);
  });
});

describe('flyover', () => {
  // Mountains around a lake, like the Tarnwald valley: a flat lake, a valley floor and slopes up to ~35°,
  // with a few cliffs (south shore).
  const terrain: HeightFn = (x, z) => {
    const e = Math.hypot(x / 2300, (z - 1700) / 760);
    if (e < 1) return -8 * (1 - e);
    const d = (e - 1) * 760; // ~metres from the shore (north-south)
    const valley = Math.min(950, 0.24 * d) + 1100 * smoothstep(3000, 3900, Math.abs(x)); // pass ~820 m, high walls east/west
    const ridges = (90 * Math.sin(x * 0.0031) * Math.cos(z * 0.0027) + 40 * Math.sin(x * 0.011 + z * 0.007)) * Math.min(1, d / 400);
    const cliff = z > 2400 ? 140 * Math.min(1, (z - 2400) / 120) : 0;
    return valley + ridges + cliff;
  };
  const box = (x: number, z: number, r: number): [number, number][] => [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r]];
  const world: FlyoverWorld = {
    meta: {
      spawn: { x: -200, z: 900, heading: 0 }, boundary: 3950,
      lakes: [{ name: 'Lake Vellen', level: 0, bounds: [-2200, 1000, 2200, 2400] }],
      regions: [
        { id: 'vellhaven', name: 'Vellhaven', polygon: box(-300, 700, 300) },
        { id: 'kaltenjoch', name: 'Kaltenjoch Pass', polygon: box(-100, -2200, 500) },
        { id: 'steinbogen', name: 'Steinbogen', polygon: box(1900, -200, 300) },
      ],
    },
    heightAt: terrain,
  };

  it('flyover path is smooth and above ground', () => {
    const path = buildFlyoverPath(world);
    expect(path.count).toBeGreaterThan(200);
    const p = new Vector3(), q = new Vector3(), r = new Vector3();
    const step = 2.5;
    let maxTurn = 0, maxSlope = 0, minClear = Infinity, maxClear = -Infinity, over = 0, samples = 0;
    for (let s = 0; s < path.length; s += step) {
      samplePath(path, s, p);
      samplePath(path, s + step, q);
      samplePath(path, s + 2 * step, r);
      const clear = p.y - terrain(p.x, p.z);
      minClear = Math.min(minClear, clear);
      maxClear = Math.max(maxClear, clear);
      samples++;
      if (clear > FLYOVER_MAX_CLEARANCE) over++;
      const a = q.clone().sub(p), b = r.clone().sub(q);
      maxTurn = Math.max(maxTurn, a.angleTo(b));
      maxSlope = Math.max(maxSlope, Math.abs(a.y) / Math.hypot(a.x, a.z));
    }
    expect(minClear).toBeGreaterThanOrEqual(FLYOVER_MIN_CLEARANCE - 2);
    // At most 200 m above the ground, except briefly where a cliff drop would force a steep dive.
    expect(over / samples).toBeLessThan(0.05);
    expect(maxClear).toBeLessThan(FLYOVER_MAX_CLEARANCE + 120);
    // Smooth: under ~2.3° of direction change per 2.5 m, and gentle climbs.
    expect(maxTurn).toBeLessThan(0.04);
    expect(maxSlope).toBeLessThan(0.45);
    // Closed loop: the end meets the start.
    samplePath(path, path.length - 0.01, p);
    samplePath(path, 0, q);
    expect(p.distanceTo(q)).toBeLessThan(0.5);
  });

  it('falls back to a circle without regions', () => {
    const path = buildFlyoverPath({ meta: { regions: [], lakes: [], spawn: { x: 50, z: 50, heading: 0 }, boundary: 3950 }, heightAt: () => 0 });
    const p = new Vector3();
    for (let s = 0; s < path.length; s += 25) {
      samplePath(path, s, p);
      expect(p.y).toBeGreaterThanOrEqual(FLYOVER_MIN_CLEARANCE);
      expect(p.y).toBeLessThanOrEqual(FLYOVER_MAX_CLEARANCE);
    }
  });
});
