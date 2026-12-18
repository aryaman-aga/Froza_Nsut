/**
 * Task 10: autopilot (pure pursuit + curvature speed profile + PI speed control) on the real vehicle sim.
 */
import { describe, expect, it } from 'vitest';
import type { RoadHit } from '../src/core/contracts';
import { Surface } from '../src/core/contracts';
import { createVehicleSim } from '../src/vehicle/sim';
import { createAutopilot } from '../src/vehicle/autopilot';
import { makeColliders, makeTestWorld, roundedRect } from './helpers/vehicleWorld';

const DT = 1 / 240;

function lap(points: [number, number][], width: number, maxSpeed: number, surface = Surface.Grass, assists = true) {
  const world = makeTestWorld({ surface, roads: [{ points, width, closed: true }], boundary: 1e6 });
  const sim = createVehicleSim(world, makeColliders());
  sim.setAssists({ abs: assists, tcs: assists, esc: assists, steering: assists });
  const road = world.roads.roads[0];
  // path along the centreline of the closed road
  const path: [number, number, number][] = [];
  for (let i = 0; i < road.samples.length / 4 - 1; i++) path.push([road.samples[4 * i], road.samples[4 * i + 1], road.samples[4 * i + 2]]);
  const ap = createAutopilot(world);
  const [x0, z0] = points[0], [x1, z1] = points[1];
  sim.teleport(x0, z0, Math.atan2(x1 - x0, z1 - z0));
  const hit: RoadHit = { road: -1, index: 0, s: 0, u: 0, y: 0, bank: 0, tangentX: 0, tangentZ: 1, distance: Infinity, onRoad: false, onBridge: false, kind: null };
  let maxU = 0, t = 0, maxV = 0;
  while (ap.progress < road.length + 20 && t < 400) {
    sim.step(DT, ap.drive(sim.state, path, maxSpeed));
    t += DT;
    world.roads.nearest(sim.state.position.x, sim.state.position.z, hit, 100);
    if (t > 1) maxU = Math.max(maxU, Math.abs(hit.u));
    maxV = Math.max(maxV, sim.state.forwardSpeed);
  }
  return { maxU, t, maxV, length: road.length, progress: ap.progress };
}

describe('autopilot', () => {
  it('completes a synthetic closed loop within the road width', () => {
    const pts = roundedRect(0, 0, 520, 300, 45, 4);
    const r = lap(pts, 7, 40);
    console.log(`loop ${r.length.toFixed(0)} m in ${r.t.toFixed(1)} s, max |u| ${r.maxU.toFixed(2)} m, max ${(r.maxV * 3.6).toFixed(0)} km/h`);
    expect(r.progress).toBeGreaterThan(r.length);
    expect(r.maxU).toBeLessThan(7 / 2 - 1);
    expect(r.t).toBeLessThan(120);
  });

  it('follows a winding loop with tight bends', () => {
    // a lobed closed curve: radius varies 120..200 m, tightest bends ~ 30 m
    const pts: [number, number][] = [];
    for (let i = 0; i < 360; i++) {
      const a = (i / 360) * Math.PI * 2;
      const r = 160 + 40 * Math.sin(3 * a);
      pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    const r = lap(pts, 6, 35);
    console.log(`winding ${r.length.toFixed(0)} m in ${r.t.toFixed(1)} s, max |u| ${r.maxU.toFixed(2)} m`);
    expect(r.progress).toBeGreaterThan(r.length);
    expect(r.maxU).toBeLessThan(3 - 0.8);
  });

  it('stops at the end of an open path', () => {
    const world = makeTestWorld({ surface: Surface.Asphalt, boundary: 1e6 });
    const sim = createVehicleSim(world, makeColliders());
    const ap = createAutopilot(world);
    const path = new Float32Array([0, 0, 0, 0, 0, 100, 30, 0, 200]);
    sim.teleport(0, 0, 0);
    for (let i = 0; i < 240 * 40; i++) sim.step(DT, ap.drive(sim.state, path, 30));
    const p = sim.state.position;
    expect(Math.hypot(p.x - 30, p.z - 200)).toBeLessThan(6);
    expect(sim.state.speed).toBeLessThan(0.3);
  });
});
