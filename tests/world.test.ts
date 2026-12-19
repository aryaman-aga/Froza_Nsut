/**
 * Task 2: world runtime (CPU data and queries). Synthetic data built here; the real world (Task 3 output in
 * public/data/world/) is checked too when it exists.
 */
import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Vector3 } from 'three';
import type { GroundSample, RoadHit, WorldMeta } from '../src/core/contracts';
import { Surface } from '../src/core/contracts';
import { createWorldFromData, loadWorld } from '../src/world/worldData';
import { createRoadNetwork } from '../src/world/roadNetwork';
import { createAssetLoader } from '../src/core/assets';

/* ------------------------------------------------------------------ synthetic data */

const H_MIN = -100, H_MAX = 2400;
const enc = (h: number) => Math.round(((h - H_MIN) / (H_MAX - H_MIN)) * 65535);
const dec = (v: number) => H_MIN + (v / 65535) * (H_MAX - H_MIN);
const LAYERS = ['grass', 'forest', 'rock', 'scree', 'snow', 'dirt', 'beach', 'field'];

/** Core: 512 m square at 4 m spacing; far: 2048 m square at 32 m spacing; maps: 64² (8 m texels). */
function meta(over: Partial<WorldMeta> = {}): WorldMeta {
  return {
    version: 1, name: 'Test',
    core: { min: -256, size: 512, res: 128, file: 'height.png', hMin: H_MIN, hMax: H_MAX },
    far: { min: -1024, size: 2048, res: 64, file: 'height_far.png', hMin: H_MIN, hMax: H_MAX },
    boundary: 240, waterLevel: 0,
    lakes: [{ name: 'Lake', level: 0, bounds: [100, 100, 250, 250] }],
    rivers: [{ name: 'River', points: [[-200, 5, -230, 10], [-200, 5, -150, 10], [-200, 4.5, -60, 12]] }],
    maps: { res: 64, splat0: 'splat0.png', splat1: 'splat1.png', masks: 'masks.png' },
    layers: LAYERS.slice(),
    regions: [
      { id: 'outer', name: 'Outer', polygon: [[-100, -100], [100, -100], [100, 100], [-100, 100]] },
      { id: 'inner', name: 'Inner', polygon: [[0, 0], [50, 0], [0, 50]] },
      // L shape (concave): the notch at x > 150, z > 150 is outside
      { id: 'ell', name: 'Ell', polygon: [[120, -200], [200, -200], [200, -150], [160, -150], [160, -120], [120, -120]] },
    ],
    spawn: { x: 0, z: 0, heading: 0 },
    roads: 'roads.json', placements: 'placements.json', challenges: 'challenges.json', mapImage: 'map.webp',
    ...over,
  };
}

function grid(res: number, min: number, size: number, f: (x: number, z: number, i: number, j: number) => number): Uint16Array {
  const a = new Uint16Array(res * res);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = min + ((i + 0.5) * size) / res, z = min + ((j + 0.5) * size) / res;
      a[j * res + i] = enc(f(x, z, i, j));
    }
  }
  return a;
}

/** Road samples every `step` metres along a parametric curve. */
function samples(n: number, f: (k: number) => [number, number, number, number]): number[][] {
  const out: number[][] = [];
  for (let k = 0; k < n; k++) out.push(f(k));
  return out;
}

/** Roads: 0 straight south (+Z) at x = 0 with grade 2 % and bank 0.03; 1 east (+X) at z = -100 with a bridge;
 *  2 a quarter circle (radius 60) around (-150, 150). */
function roadsJson() {
  const r0 = samples(201, (k) => [0, 5 + 0.02 * (-200 + 2 * k), -200 + 2 * k, 0.03]);
  const r1 = samples(201, (k) => [-200 + 2 * k, 30, -100, 0]);
  const r2 = samples(48, (k) => {
    const a = (k / 47) * (Math.PI / 2);
    return [-150 + 60 * Math.cos(a), 3, 150 + 60 * Math.sin(a), 0];
  });
  return {
    version: 1, sampleSpacing: 2,
    roads: [
      { id: 0, name: 'South road', kind: 'asphalt', width: 7, shoulder: 0.8, markings: 'center_dashed+edges', samples: r0, bridges: [], barriers: { left: [], right: [] }, startNode: 0, endNode: 1 },
      { id: 1, name: 'Bridge road', kind: 'gravel', width: 6, shoulder: 0.5, markings: 'none', samples: r1, bridges: [[150, 250]], barriers: { left: [[150, 250, 'parapet']], right: [] }, startNode: 2, endNode: 3 },
      { id: 2, name: 'Curve', kind: 'cobble', width: 5, shoulder: 0.5, markings: 'edges', samples: r2, bridges: [], barriers: { left: [], right: [] }, startNode: 4, endNode: 5 },
    ],
    nodes: [
      { id: 0, x: 0, y: 1, z: -200, roads: [0] }, { id: 1, x: 0, y: 9, z: 200, roads: [0] },
      { id: 2, x: -200, y: 30, z: -100, roads: [1] }, { id: 3, x: 200, y: 30, z: -100, roads: [1] },
      { id: 4, x: -90, y: 3, z: 150, roads: [2] }, { id: 5, x: -150, y: 3, z: 210, roads: [2] },
    ],
  };
}

/** Terrain: 0 m, a lake bowl at -5 m, 2 m around the river, a rock patch in the splat. */
function terrain(x: number, z: number) {
  if (x > 120 && x < 230 && z > 120 && z < 230) return -5;
  if (Math.abs(x + 200) < 20 && z < -40) return 2;
  return 0;
}

function maps(res: number, min: number, size: number) {
  const s0 = new Uint8Array(res * res * 4), s1 = new Uint8Array(res * res * 4), m = new Uint8Array(res * res * 4);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = min + ((i + 0.5) * size) / res, z = min + ((j + 0.5) * size) / res;
      const o = (j * res + i) * 4;
      if (x > 40 && x < 90 && z > -60 && z < -20) { s0[o + 2] = 200; s0[o] = 55; } // rock patch
      else if (x < -40 && z > 40) { s1[o + 3] = 255; } // field
      else { s0[o] = 255; } // grass
      m[o] = x < 0 ? 255 : 0; m[o + 1] = 128; m[o + 2] = 64; m[o + 3] = 255;
    }
  }
  return { s0, s1, m };
}

function makeWorld(over: { heights?: Uint16Array; farHeights?: Uint16Array; roads?: unknown } = {}) {
  const m = meta();
  const mp = maps(m.maps.res, m.core.min, m.core.size);
  return createWorldFromData({
    meta: m,
    heights: over.heights ?? grid(m.core.res, m.core.min, m.core.size, terrain),
    farHeights: over.farHeights ?? grid(m.far.res, m.far.min, m.far.size, () => 0),
    splat0: mp.s0, splat1: mp.s1, masks: mp.m,
    roads: over.roads ?? roadsJson(),
    placements: { version: 1, items: [{ asset: 'house_alpine_a', x: 1, y: 2, z: 3, rotY: 0, scale: 1 }], oriented: [] },
    challenges: { version: 1, routes: [], speedTraps: [], viewpoints: [], fastTravel: [] },
  });
}

const sample = (): GroundSample => ({ height: 0, nx: 0, ny: 1, nz: 0, surface: Surface.Grass, onRoad: false, onBridge: false, waterDepth: 0 });
const hit = (): RoadHit => ({ road: -1, index: 0, s: 0, u: 0, y: 0, bank: 0, tangentX: 0, tangentZ: 1, distance: Infinity, onRoad: false, onBridge: false, kind: null });

/* ------------------------------------------------------------------ heights */

describe('heights', () => {
  it('heightAt hits texel centres and interpolates bilinearly', () => {
    const m = meta();
    const heights = grid(m.core.res, m.core.min, m.core.size, (_x, _z, i, j) => ((i * 7 + j * 13) % 23) * 3.5 + 100);
    const w = makeWorld({ heights });
    const res = m.core.res, sp = m.core.size / res;
    const at = (i: number, j: number) => dec(heights[j * res + i]);
    const cx = (i: number) => m.core.min + (i + 0.5) * sp;
    expect(w.heights).toBeInstanceOf(Float32Array);
    expect(w.heights.length).toBe(res * res);
    for (const [i, j] of [[0, 0], [5, 9], [64, 64], [127, 127], [100, 3]]) {
      expect(w.heightAt(cx(i), cx(j))).toBeCloseTo(at(i, j), 3);
      expect(w.heights[j * res + i]).toBeCloseTo(at(i, j), 3);
    }
    // centre of four texels = their mean; a quarter of the way along x = 0.75 a + 0.25 b
    const i = 40, j = 77;
    const mean = (at(i, j) + at(i + 1, j) + at(i, j + 1) + at(i + 1, j + 1)) / 4;
    expect(w.heightAt(cx(i) + sp / 2, cx(j) + sp / 2)).toBeCloseTo(mean, 3);
    expect(w.heightAt(cx(i) + sp / 4, cx(j))).toBeCloseTo(0.75 * at(i, j) + 0.25 * at(i + 1, j), 3);
    // plane: bilinear is exact anywhere (up to 16-bit quantisation)
    const plane = makeWorld({ heights: grid(res, m.core.min, m.core.size, (x, z) => 500 + 0.1 * x - 0.05 * z) });
    for (const [x, z] of [[1.3, -7.7], [-200.2, 133.9], [37, 37], [250, -250]]) {
      expect(Math.abs(plane.heightAt(x, z) - (500 + 0.1 * x - 0.05 * z))).toBeLessThan(0.05);
    }
    // normal of the plane from central differences
    const n = plane.normalAt(10, 10, new Vector3());
    const e = new Vector3(-0.1, 1, 0.05).normalize();
    // (16-bit steps are 0.038 m: a central difference over 8 m is good to ~0.005)
    expect(n.x).toBeCloseTo(e.x, 2); expect(n.y).toBeCloseTo(e.y, 2); expect(n.z).toBeCloseTo(e.z, 2);
  });

  it('heightAt outside the core uses the far map', () => {
    const m = meta();
    const farHeights = grid(m.far.res, m.far.min, m.far.size, (x, z) => 1000 + 0.2 * x + 0.1 * z);
    const w = makeWorld({ farHeights });
    expect(w.farHeights.length).toBe(m.far.res * m.far.res);
    for (const [x, z] of [[-300, 0], [0, 400], [-900, -900], [700, 300]]) {
      expect(Math.abs(w.heightAt(x, z) - (1000 + 0.2 * x + 0.1 * z))).toBeLessThan(0.1);
    }
    // inside the core: the core map (terrain 0 there), not the far map
    expect(w.heightAt(0, 0)).toBeCloseTo(0, 1);
    // beyond the far map: clamped to its edge, finite
    expect(Number.isFinite(w.heightAt(1e6, -1e6))).toBe(true);
    // a far texel centre exactly
    const sp = m.far.size / m.far.res, i = 3, j = 60;
    expect(w.heightAt(m.far.min + (i + 0.5) * sp, m.far.min + (j + 0.5) * sp)).toBeCloseTo(dec(farHeights[j * m.far.res + i]), 3);
  });
});

/* ------------------------------------------------------------------ roads */

describe('roads', () => {
  it('nearest returns signed u (+ right of travel) and the tangent', () => {
    const w = makeWorld();
    const h = hit();
    // road 0 runs south (+Z): its right is west (-X)
    w.roads.nearest(-2, 50, h);
    expect(h.road).toBe(0);
    expect(h.u).toBeCloseTo(2, 4);
    expect(h.distance).toBeCloseTo(2, 4);
    expect(h.tangentX).toBeCloseTo(0, 4); expect(h.tangentZ).toBeCloseTo(1, 4);
    expect(h.s).toBeCloseTo(250, 3);
    expect(h.y).toBeCloseTo(5 + 0.02 * 50 + 0.03 * 2, 3);
    expect(h.bank).toBeCloseTo(0.03, 5);
    expect(h.onRoad).toBe(true); expect(h.onBridge).toBe(false); expect(h.kind).toBe('asphalt');
    w.roads.nearest(3, 50, h);
    expect(h.u).toBeCloseTo(-3, 4);
    w.roads.nearest(6, 50, h);
    expect(h.road).toBe(0); expect(h.onRoad).toBe(false); // beyond width/2 + shoulder = 4.3
    // road 1 runs east (+X): its right is south (+Z)
    w.roads.nearest(-120, -98, h);
    expect(h.road).toBe(1);
    expect(h.u).toBeCloseTo(2, 4);
    expect(h.tangentX).toBeCloseTo(1, 4); expect(h.tangentZ).toBeCloseTo(0, 4);
    // quarter circle (counter-clockwise from +X toward +Z around (-150, 150)): tangent follows the circle
    const a = 0.6;
    w.roads.nearest(-150 + 61 * Math.cos(a), 150 + 61 * Math.sin(a), h);
    expect(h.road).toBe(2);
    expect(h.tangentX).toBeCloseTo(-Math.sin(a), 2); expect(h.tangentZ).toBeCloseTo(Math.cos(a), 2);
    expect(Math.abs(h.u)).toBeCloseTo(1, 1);
    expect(h.u).toBeLessThan(0); // the outside of this right-hand curve is on the left
    // nothing within maxDistance
    w.roads.nearest(150, 50, h, 20);
    expect(h.road).toBe(-1); expect(h.onRoad).toBe(false);
    // with a stale hint on another road: still the true nearest
    const hint = hit();
    w.roads.nearest(-2, 50, hint);
    w.roads.nearest(-120, -98, h, 60, hint);
    expect(h.road).toBe(1); expect(h.u).toBeCloseTo(2, 4);
    // the hint may be the output object
    w.roads.nearest(-1, 60, hint, 60, hint);
    expect(hint.road).toBe(0); expect(hint.u).toBeCloseTo(1, 4); expect(hint.s).toBeCloseTo(260, 3);
    // far search
    w.roads.nearest(150, 50, h, 2000);
    expect(h.road).toBeGreaterThanOrEqual(0);
  });

  it('pointAt interpolates by arc length (binary search)', () => {
    const net = createRoadNetwork(roadsJson());
    const p = { x: 0, y: 0, z: 0, tx: 0, tz: 0, bank: 0 };
    net.pointAt(0, 101, p);
    expect(p.x).toBeCloseTo(0, 5); expect(p.z).toBeCloseTo(-99, 4); expect(p.y).toBeCloseTo(5 + 0.02 * -99, 4);
    expect(p.tz).toBeCloseTo(1, 5); expect(p.bank).toBeCloseTo(0.03, 5);
    net.pointAt(0, -50, p); expect(p.z).toBeCloseTo(-200, 4);
    net.pointAt(0, 1e9, p); expect(p.z).toBeCloseTo(200, 4);
    expect(net.roads[0].length).toBeCloseTo(400, 3);
    expect(net.roads[0].samples).toBeInstanceOf(Float32Array);
    expect(net.roads[0].s[net.roads[0].s.length - 1]).toBeCloseTo(400, 3);
    expect(net.nodes.length).toBe(6);
    expect(net.roads[1].bridges).toEqual([[150, 250]]);
  });

  it('groundAt is the road surface on the road and terrain beside it', () => {
    const w = makeWorld();
    const g = sample();
    w.groundAt(-2, 50, 100, g);
    expect(g.onRoad).toBe(true); expect(g.onBridge).toBe(false);
    expect(g.height).toBeCloseTo(5 + 0.02 * 50 + 0.03 * 2, 3);
    expect(g.surface).toBe(Surface.Asphalt);
    const n = new Vector3(0.03, 1, -0.02).normalize(); // from grade and bank
    expect(g.nx).toBeCloseTo(n.x, 3); expect(g.ny).toBeCloseTo(n.y, 3); expect(g.nz).toBeCloseTo(n.z, 3);
    expect(g.waterDepth).toBe(0);
    // beside the road: terrain with the layer-dominant surface
    w.groundAt(20, 50, 100, g);
    expect(g.onRoad).toBe(false); expect(g.height).toBeCloseTo(0, 1); expect(g.surface).toBe(Surface.Grass);
    expect(g.ny).toBeCloseTo(1, 4);
    w.groundAt(60, -40, 100, g);
    expect(g.surface).toBe(Surface.Rock);
    expect(w.surfaceAt(60, -40)).toBe(Surface.Rock);
    expect(w.surfaceAt(0, 50)).toBe(Surface.Asphalt);
    w.groundAt(-80, 80, 100, g);
    expect(g.surface).toBe(Surface.Field);
    // gravel and cobble roads
    w.groundAt(-120, -100, 100, g); expect(g.surface).toBe(Surface.Gravel);
    w.groundAt(-90, 150.5, 100, g); expect(g.surface).toBe(Surface.Cobble);
    // just past the shoulder: a short ramp down to the terrain, never below it
    w.groundAt(-4.5, 50, 100, g);
    expect(g.onRoad).toBe(false);
    expect(g.height).toBeLessThan(6.2); expect(g.height).toBeGreaterThan(0);
    // beyond the end of a road: terrain
    w.groundAt(0, 204, 100, g);
    expect(g.onRoad).toBe(false); expect(g.height).toBeCloseTo(0, 1);
    // with a hint the result is the same, and the hint follows the road
    const h = hit();
    for (let z = -150; z < 150; z += 0.7) { // (passes under road 1's bridge at z = -100)
      w.groundAt(-1.5, z, 5 + 0.02 * z + 0.4, g, h);
      expect(g.height).toBeCloseTo(5 + 0.02 * z + 0.03 * 1.5, 3);
      expect(h.road).toBe(0);
      expect(h.u).toBeCloseTo(1.5, 3);
    }
    // a hint from another road does not mislead it
    w.roads.nearest(-120, -98, h);
    w.groundAt(-2, 50, 100, g, h);
    expect(g.height).toBeCloseTo(5 + 0.02 * 50 + 0.03 * 2, 3);
  });

  it('bridge deck only when coming from above', () => {
    const w = makeWorld();
    const g = sample();
    // road 1 is at y = 30 with a bridge over s in [150, 250] (x in [-50, 50]); terrain is 0 below
    w.groundAt(30, -101, 30.2, g);
    expect(g.height).toBeCloseTo(30, 3); expect(g.onBridge).toBe(true); expect(g.onRoad).toBe(true);
    expect(g.surface).toBe(Surface.Gravel);
    w.groundAt(30, -101, 29.6, g); // within 0.5 m below the deck: still the deck
    expect(g.height).toBeCloseTo(30, 3); expect(g.onBridge).toBe(true);
    w.groundAt(30, -101, 10, g); // under the bridge
    expect(g.height).toBeCloseTo(0, 1); expect(g.onBridge).toBe(false); expect(g.onRoad).toBe(false);
    // the deck is a 9 m bridge piece (parapets at +-4.25 m) even where the road is narrower
    w.groundAt(30, -103.9, 30.2, g);
    expect(g.height).toBeCloseTo(30, 3); expect(g.onBridge).toBe(true);
    // beyond the deck: the valley floor (no ramp from a deck edge)
    w.groundAt(30, -104.6, 30.2, g);
    expect(g.height).toBeCloseTo(0, 1); expect(g.onBridge).toBe(false);
    // road 0 passes under the bridge at (0, -100): from below it is the ground, from above the deck
    w.groundAt(0, -101, 3.2, g);
    expect(g.height).toBeCloseTo(5 + 0.02 * -101, 3); expect(g.onRoad).toBe(true); expect(g.onBridge).toBe(false);
    expect(g.surface).toBe(Surface.Asphalt);
    w.groundAt(0, -101, 30.1, g);
    expect(g.height).toBeCloseTo(30, 3); expect(g.onBridge).toBe(true); expect(g.surface).toBe(Surface.Gravel);
    const hh = hit();
    for (const y of [3, 30.2, 3, 30.2]) { // the same hint object used from below and above
      w.groundAt(0.5, -100.5, y, g, hh);
      expect(g.height).toBeCloseTo(y > 20 ? 30 : 5 + 0.02 * -100.5 - 0.03 * 0.5, 3);
    }
    // outside the bridge range: a car that sank up to LIFT (1.5 m) under a road surface is lifted back onto it
    w.groundAt(-100, -101, 28.5, g);
    expect(g.height).toBeCloseTo(30, 3); expect(g.onRoad).toBe(true); expect(g.onBridge).toBe(false);
    // ... but surfaces far above are out of reach (synthetic: real terrain sits just under every road)
    w.groundAt(-100, -101, 10, g);
    expect(g.height).toBeCloseTo(0, 1); expect(g.onRoad).toBe(false);
    // ground level under a bridge: the terrain (or the road beneath), never the deck
    expect(w.surfaceAt(30, -101)).toBe(Surface.Grass);
    expect(w.surfaceAt(0, -101)).toBe(Surface.Asphalt);
    const h = hit();
    w.roads.nearest(20, -101, h);
    expect(h.onBridge).toBe(true);
    w.roads.nearest(-100, -101, h);
    expect(h.onBridge).toBe(false);
    w.roads.nearest(30, -101, h);
    expect(h.road).toBe(1); expect(h.onBridge).toBe(true);
  });

  it('hinted and unhinted groundAt agree', () => {
    const w = makeWorld();
    const g1 = sample(), g2 = sample(), h = hit();
    let x = -3, z = -195, n = 0;
    for (let k = 0; k < 20000; k++) {
      // a wandering path that crosses road 0, the bridge road and open ground
      x += Math.sin(k * 0.013) * 0.9; z += 0.4;
      if (z > 195) { z = -195; x = (k % 7) * 3 - 9; }
      const y = k % 3 === 0 ? 40 : 5 + 0.02 * z + 0.3;
      w.groundAt(x, z, y, g1);
      w.groundAt(x, z, y, g2, h);
      expect(g2.height).toBe(g1.height);
      expect(g2.surface).toBe(g1.surface);
      expect(g2.onBridge).toBe(g1.onBridge);
      n++;
    }
    expect(n).toBe(20000);
  });

  it('junction overlaps: the road the point is well inside of; surfaces out of reach are ignored', () => {
    // main road east at z = 0, y = 10; a branch leaving its centreline at x = 0 heading south-east at 15 degrees,
    // climbing 10 %; another branch from the same node climbing steeply (40 %, unrealistic) to check the reach rule
    const main = samples(101, (k) => [-100 + 2 * k, 10, 0, 0]);
    const a = 15 * Math.PI / 180;
    const branch = samples(40, (k) => [2 * k * Math.cos(a), 10 + 0.2 * k, 2 * k * Math.sin(a), 0]);
    const steep = samples(40, (k) => [-2 * k * Math.cos(a), 10 + 0.8 * k, 2 * k * Math.sin(a), 0]);
    const roads = {
      roads: [
        { id: 0, name: 'Main', kind: 'asphalt', width: 7, shoulder: 0.8, samples: main, bridges: [], startNode: 0, endNode: 1 },
        { id: 1, name: 'Branch', kind: 'gravel', width: 4.5, shoulder: 0.4, samples: branch, bridges: [], startNode: 2, endNode: 3 },
        { id: 2, name: 'Steep', kind: 'dirt', width: 3.5, shoulder: 0.3, samples: steep, bridges: [], startNode: 2, endNode: 4 },
      ],
      nodes: [],
    };
    const w = makeWorld({ roads });
    const g = sample();
    // on the main road near the junction, inside the branch's footprint too: the main road (the branch ends here)
    w.groundAt(3, 1.5, 10.3, g);
    expect(g.height).toBeCloseTo(10, 3); expect(g.surface).toBe(Surface.Asphalt);
    // 20 m down the branch, off the main road: the branch
    w.groundAt(20 * Math.cos(a), 20 * Math.sin(a), 12.3, g);
    expect(g.height).toBeCloseTo(12, 2); expect(g.surface).toBe(Surface.Gravel);
    // where the steep road overlaps the main road's edge it is out of reach from the main road...
    const px = -6 * Math.cos(a), pz = 6 * Math.sin(a);
    w.groundAt(px, pz, 10.3, g);
    expect(g.height).toBeCloseTo(10, 3); expect(g.surface).toBe(Surface.Asphalt);
    // ... but a car on the steep road stays on it
    w.groundAt(px, pz, 12.4 + 0.3, g);
    expect(g.height).toBeCloseTo(12.4, 2); expect(g.surface).toBe(Surface.Dirt);
  });

  it('accepts minimal or broken road data without throwing', () => {
    const empty = createRoadNetwork({});
    const h = hit();
    empty.nearest(0, 0, h, 5000);
    expect(h.road).toBe(-1);
    const odd = createRoadNetwork({ roads: [{ id: 7, name: 'x', kind: 'dirt', width: 3, shoulder: 0, samples: [[0, 0, 0, 0]] }, { id: 3, kind: 'dirt', width: 3.5, shoulder: 0.3, samples: [[0, 1, 0, 0], [0, 1, 2, 0], [0, 1, 4, 0]] }] });
    odd.nearest(0.5, 3, h);
    expect(h.road).toBe(3); expect(h.u).toBeCloseTo(-0.5, 4);
    const p = { x: 0, y: 0, z: 0, tx: 0, tz: 0, bank: 0 };
    odd.pointAt(3, 1, p); expect(p.z).toBeCloseTo(1, 5);
    odd.pointAt(99, 1, p); expect(Number.isFinite(p.x)).toBe(true);
  });
});

/* ------------------------------------------------------------------ water, maps, regions */

describe('water, maps and regions', () => {
  it('waterDepthAt inside a lake and a river', () => {
    const w = makeWorld();
    expect(w.waterDepthAt(175, 175)).toBeCloseTo(5, 1);
    expect(w.waterDepthAt(0, 0)).toBe(0);
    expect(w.waterDepthAt(110, 110)).toBeLessThan(0.05); // inside the lake bounds but at the level (terrain 0 m)
    expect(w.waterDepthAt(300, 175)).toBe(0); // outside the lake bounds
    expect(w.waterDepthAt(-200, -190)).toBeCloseTo(3, 1); // river surface 5, terrain 2
    expect(w.waterDepthAt(-197, -100)).toBeCloseTo(2.72, 1); // interpolated surface 4.72, within width/2 (5.56)
    expect(w.waterDepthAt(-193, -190)).toBe(0); // outside width/2 = 5
    const g = sample();
    w.groundAt(175, 175, 100, g);
    expect(g.waterDepth).toBeCloseTo(5, 1);
    expect(g.height).toBeCloseTo(-5, 1);
  });

  it('layer weights, masks and surfaces', () => {
    const w = makeWorld();
    const lw = w.layerWeightsAt(60, -40, new Float32Array(8));
    expect(lw[2]).toBeGreaterThan(0.7);
    expect(lw.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 4);
    const mk = w.maskAt(-30, 30, new Float32Array(4));
    expect(mk[0]).toBeCloseTo(1, 3); expect(mk[1]).toBeCloseTo(128 / 255, 3); expect(mk[3]).toBeCloseTo(1, 3);
    expect(w.maskAt(30, 30, new Float32Array(4))[0]).toBeCloseTo(0, 3);
    expect(w.placements.items.length).toBe(1);
    expect(w.challenges.routes).toEqual([]);
    expect(w.inBounds(0, 0)).toBe(true);
    expect(w.inBounds(241, 0)).toBe(false);
    expect(w.inBounds(0, -241)).toBe(false);
  });

  it('regionAt point-in-polygon', () => {
    const w = makeWorld();
    expect(w.regionAt(10, 10)?.id).toBe('inner'); // the most specific (smallest) region wins
    expect(w.regionAt(-50, 50)?.id).toBe('outer');
    expect(w.regionAt(40, 40)?.id).toBe('outer'); // beyond the triangle's hypotenuse
    expect(w.regionAt(300, 300)).toBeNull();
    expect(w.regionAt(140, -140)?.id).toBe('ell');
    expect(w.regionAt(180, -170)?.id).toBe('ell');
    expect(w.regionAt(180, -130)).toBeNull(); // the L's notch
  });
});

/* ------------------------------------------------------------------ performance */

describe('performance', () => {
  it('100k groundAt calls with hints take < 150 ms', () => {
    const w = makeWorld();
    const g = sample();
    const hints = [hit(), hit(), hit(), hit()];
    const run = (n: number) => {
      let acc = 0;
      for (let k = 0; k < n; k++) {
        const wheel = k & 3;
        const t = (k >> 2) * 0.004; // ~1 m per 250 calls: a car at 60 m/s and 240 Hz
        const z = -190 + ((t * 10) % 380);
        const x = (wheel & 1 ? -0.8 : 0.8) - 1.75 + Math.sin(t) * 2.5;
        w.groundAt(x, z + (wheel & 2 ? 1.3 : -1.3), 12, g, hints[wheel]);
        acc += g.height;
      }
      return acc;
    };
    run(20000); // warm up the JIT
    // Best of three: other jobs and parallel test workers only make a run slower, and alone each run takes
    // well under the limit, so a real slowdown still fails while a busy machine doesn't.
    let ms = Infinity;
    let acc = 0;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      acc = run(100000);
      ms = Math.min(ms, performance.now() - t0);
    }
    expect(Number.isFinite(acc)).toBe(true);
    console.info(`[perf] 100k groundAt with hints: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(150);
    // nearest without hints stays cheap too
    const h = hit();
    let ms2 = Infinity;
    for (let i = 0; i < 3; i++) {
      const t1 = performance.now();
      for (let k = 0; k < 20000; k++) w.roads.nearest(((k * 37) % 480) - 240, ((k * 91) % 480) - 240, h);
      ms2 = Math.min(ms2, performance.now() - t1);
    }
    console.info(`[perf] 20k nearest without hints: ${ms2.toFixed(1)} ms`);
    expect(ms2).toBeLessThan(150);
  });
});

/* ------------------------------------------------------------------ loading and missing files */

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
/** Minimal PNG writer: 16-bit grey or 8-bit RGBA, filter None. */
function encodePng(w: number, h: number, data: Uint16Array | Uint8Array, bits: 8 | 16, channels: 1 | 4): Buffer {
  const bpp = (bits / 8) * channels, stride = w * bpp;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < w * channels; k++) {
      const o = y * (stride + 1) + 1 + k * (bits / 8);
      if (bits === 16) raw.writeUInt16BE(data[y * w * channels + k], o); else raw[o] = data[y * w * channels + k];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = bits; ihdr[9] = channels === 1 ? 0 : 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

async function loaderFor(files: Record<string, Buffer | string>) {
  const fetchImpl = (async (url: string) => {
    const f = files[String(url).replace(/^data\//, '')];
    return f === undefined ? new Response('missing', { status: 404 }) : new Response(typeof f === 'string' ? f : new Uint8Array(f));
  }) as unknown as typeof fetch;
  return createAssetLoader({ base: 'data/', renderer: null, getQuality: () => null, fetchImpl, retryDelays: [] });
}

describe('loadWorld', () => {
  const m = meta({
    core: { min: -256, size: 512, res: 64, file: 'height.png', hMin: H_MIN, hMax: H_MAX },
    far: { min: -1024, size: 2048, res: 16, file: 'height_far.png', hMin: H_MIN, hMax: H_MAX },
    maps: { res: 32, splat0: 'splat0.png', splat1: 'splat1.png', masks: 'masks.png' },
  });
  const core = grid(64, -256, 512, (x) => 100 + 0.1 * x);
  const mp = maps(32, -256, 512);
  const manifest = JSON.stringify({ version: 1, models: {}, terrainLayers: {}, roadSurfaces: {}, textures: {}, sky: {}, files: {} });

  it('loads every file and decodes them exactly', async () => {
    const assets = await loaderFor({
      'manifest.json': manifest, 'world/world.json': JSON.stringify(m),
      'world/height.png': encodePng(64, 64, core, 16, 1), 'world/height_far.png': encodePng(16, 16, grid(16, -1024, 2048, () => 300), 16, 1),
      'world/splat0.png': encodePng(32, 32, mp.s0, 8, 4), 'world/splat1.png': encodePng(32, 32, mp.s1, 8, 4), 'world/masks.png': encodePng(32, 32, mp.m, 8, 4),
      'world/roads.json': JSON.stringify(roadsJson()), 'world/placements.json': JSON.stringify({ items: [{ asset: 'bench', x: 1, y: 0, z: 2, rotY: 0, scale: 1 }], oriented: [] }),
      'world/challenges.json': JSON.stringify({ routes: [], speedTraps: [], viewpoints: [{ id: 'v1', name: 'V', x: 0, y: 0, z: 0, lookAt: [0, 0, 1], radius: 25 }], fastTravel: [] }),
    });
    const w = await loadWorld(assets);
    expect(w.heights[5]).toBeCloseTo(dec(core[5]), 3);
    expect(w.heightAt(-600, 0)).toBeCloseTo(300, 1); // far map outside the core
    expect(w.layerWeightsAt(60, -40, new Float32Array(8))[2]).toBeGreaterThan(0.7);
    expect(w.roads.roads.length).toBe(3);
    expect(w.placements.items[0].asset).toBe('bench');
    expect(w.challenges.viewpoints.length).toBe(1);
    expect(w.regionAt(10, 10)?.id).toBe('inner');
  });

  it('missing optional files: neutral defaults and one warning each; the game still gets a world', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const assets = await loaderFor({
        'manifest.json': manifest, 'world/world.json': JSON.stringify(m), 'world/height.png': encodePng(64, 64, core, 16, 1),
        'world/splat0.png': encodePng(32, 32, mp.s0, 8, 4), 'world/masks.png': encodePng(32, 32, mp.m, 8, 4),
        'world/roads.json': '{ not json',
      });
      const w = await loadWorld(assets);
      // far map missing: the core edge continues outward
      expect(w.heightAt(-1000, 0)).toBeCloseTo(w.heightAt(-255.9, 0), 0);
      expect(w.farHeights.length).toBe(16 * 16);
      expect(w.splat1.length).toBe(32 * 32 * 4);
      expect(w.surfaceAt(60, -40)).toBe(Surface.Rock); // splat0 still used
      expect(w.roads.roads.length).toBe(0);
      expect(w.placements).toEqual({ items: [], oriented: [] });
      expect(w.challenges.routes).toEqual([]);
      const g = sample();
      w.groundAt(0, 0, 500, g);
      expect(Number.isFinite(g.height)).toBe(true);
      // height_far.png, splat1.png, roads.json (bad JSON), placements.json, challenges.json
      expect(warn).toHaveBeenCalledTimes(5);
    } finally {
      warn.mockRestore();
    }
  });

  it('a missing or broken core heightmap rejects (main.ts then uses the flat fallback world)', async () => {
    await expect(loadWorld(await loaderFor({ 'manifest.json': manifest }))).rejects.toThrow();
    await expect(loadWorld(await loaderFor({ 'manifest.json': manifest, 'world/world.json': JSON.stringify(m) }))).rejects.toThrow(/404/);
    const wrong = await loaderFor({ 'manifest.json': manifest, 'world/world.json': JSON.stringify(m), 'world/height.png': encodePng(32, 32, new Uint16Array(32 * 32), 16, 1) });
    await expect(loadWorld(wrong)).rejects.toThrow(/64×64 16-bit/);
  });
});

/* ------------------------------------------------------------------ real world (Task 3 output) */

const DATA = fileURLToPath(new URL('../public/data/', import.meta.url));
const REAL = existsSync(`${DATA}world/world.json`) && existsSync(`${DATA}world/height.png`) && existsSync(`${DATA}world/roads.json`);

describe('real world', () => {
  it.skipIf(!REAL)('loads the real world if present', async () => {
    const fetchImpl = (async (url: string) => {
      try {
        return new Response(await readFile(DATA + String(url).replace(/^data\//, '')));
      } catch {
        return new Response('missing', { status: 404 });
      }
    }) as unknown as typeof fetch;
    const assets = await createAssetLoader({ base: 'data/', renderer: null, getQuality: () => null, fetchImpl, retryDelays: [] });
    const w = await loadWorld(assets);
    const m = w.meta;
    expect(w.heights.length).toBe(m.core.res * m.core.res);
    expect(w.farHeights.length).toBe(m.far.res * m.far.res);
    expect(w.splat0.length).toBe(m.maps.res * m.maps.res * 4);
    expect(w.roads.roads.length).toBeGreaterThan(0);
    // spawn is on a road, above the water
    const sp = m.spawn;
    const h = hit();
    w.roads.nearest(sp.x, sp.z, h);
    expect(h.road).toBeGreaterThanOrEqual(0);
    expect(h.onRoad).toBe(true);
    const g = sample();
    w.groundAt(sp.x, sp.z, 1e4, g);
    expect(g.onRoad).toBe(true);
    expect(g.height).toBeGreaterThan(m.waterLevel + 0.4);
    expect(g.waterDepth).toBe(0);
    // every road centreline sample is drivable at its own height (decks: where the terrain is below them)
    let checked = 0, decks = 0, buried = 0, worst = 0;
    for (const r of w.roads.roads) {
      for (let k = 0; k < r.s.length; k += 3) {
        const x = r.samples[k * 4], y = r.samples[k * 4 + 1], z = r.samples[k * 4 + 2];
        const bridge = r.bridges.some(([a, b]) => r.s[k] >= a && r.s[k] <= b);
        if (bridge && w.heightAt(x, z) > y - 0.02) { buried++; continue; } // world-builder issue: a deck inside terrain
        w.groundAt(x, z, y + 0.3, g);
        expect(g.onRoad).toBe(true);
        if (bridge) { decks++; expect(g.onBridge).toBe(true); }
        worst = Math.max(worst, Math.abs(g.height - y));
        checked++;
      }
    }
    console.info(`[real world] ${checked} centreline samples on the road (${decks} on decks), worst ${worst.toFixed(2)} m; ${buried} deck samples inside terrain`);
    expect(checked).toBeGreaterThan(100);
    expect(worst).toBeLessThan(0.9); // junction overlaps within reach may pick the other road's surface
    for (const [x, z] of [[0, 0], [-3000, 2500], [3900, -3900], [6000, 100]]) expect(Number.isFinite(w.heightAt(x, z))).toBe(true);
  }, 300000);
});
