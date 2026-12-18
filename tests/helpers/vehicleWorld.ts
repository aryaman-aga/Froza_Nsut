/**
 * Test doubles for the vehicle tests (Task 10): a synthetic World (height function, one off-road surface,
 * polyline roads, rectangular lakes), a RoadNetwork with hint-accelerated nearest queries, and a brute-force
 * ColliderWorld. They follow the contracts in src/core/contracts.ts and architecture §5/§7 so the physics can be
 * tested without Task 2's real world runtime.
 */
import type {
  ChallengeData, Collider, ColliderWorld, GroundSample, RoadData, RoadHit, RoadKind, RoadNetwork, World, WorldMeta,
} from '../../src/core/contracts';
import { Surface } from '../../src/core/contracts';

export interface TestRoad {
  points: [number, number][];
  width?: number;
  shoulder?: number;
  kind?: RoadKind;
  /** Close the polyline back to its first point. */
  closed?: boolean;
}

export interface TestWorldOptions {
  /** Surface everywhere off the roads (default Grass). */
  surface?: Surface;
  /** Terrain height (default flat 0). Roads follow it. */
  height?: (x: number, z: number) => number;
  roads?: TestRoad[];
  /** Axis-aligned lakes: water surface at `level` where the terrain is below it. */
  lakes?: { bounds: [number, number, number, number]; level: number }[];
  boundary?: number;
}

const KIND_SURFACE: Record<RoadKind, Surface> = {
  asphalt: Surface.Asphalt, asphalt_old: Surface.AsphaltOld, cobble: Surface.Cobble, gravel: Surface.Gravel, dirt: Surface.Dirt,
};

/** Resample a polyline every `step` metres into RoadData (y from the height function, no bank). */
export function makeRoad(id: number, r: TestRoad, height: (x: number, z: number) => number, step = 2): RoadData {
  const pts = r.points.slice();
  if (r.closed) pts.push(pts[0]);
  const xs: number[] = [], zs: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.round(len / step));
    for (let k = 0; k < n; k++) { xs.push(x0 + ((x1 - x0) * k) / n); zs.push(z0 + ((z1 - z0) * k) / n); }
  }
  xs.push(pts[pts.length - 1][0]);
  zs.push(pts[pts.length - 1][1]);
  const m = xs.length;
  const samples = new Float32Array(m * 4), s = new Float32Array(m);
  let acc = 0;
  for (let i = 0; i < m; i++) {
    if (i > 0) acc += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    s[i] = acc;
    samples[4 * i] = xs[i]; samples[4 * i + 1] = height(xs[i], zs[i]); samples[4 * i + 2] = zs[i]; samples[4 * i + 3] = 0;
  }
  return {
    id, name: `road ${id}`, kind: r.kind ?? 'asphalt', width: r.width ?? 7, shoulder: r.shoulder ?? 0.8,
    markings: 'center_dashed+edges', samples, s, length: acc, bridges: [], barriers: { left: [], right: [] },
    startNode: -1, endNode: -1,
  };
}

/** Rounded rectangle centred on (cx, cz): w × d with corner radius r, as a closed point list (clockwise from the top). */
export function roundedRect(cx: number, cz: number, w: number, d: number, r: number, step = 4): [number, number][] {
  const out: [number, number][] = [];
  const hx = w / 2 - r, hz = d / 2 - r;
  const arc = (ox: number, oz: number, a0: number) => {
    const n = Math.max(4, Math.round((Math.PI / 2) * r / step));
    for (let k = 0; k <= n; k++) {
      const a = a0 + ((Math.PI / 2) * k) / n;
      out.push([cx + ox + r * Math.cos(a), cz + oz + r * Math.sin(a)]);
    }
  };
  arc(hx, hz, 0);
  arc(-hx, hz, Math.PI / 2);
  arc(-hx, -hz, Math.PI);
  arc(hx, -hz, (3 * Math.PI) / 2);
  return out;
}

export function makeRoadNetwork(roads: RoadData[]): RoadNetwork {
  const fill = (out: RoadHit, r: RoadData, i: number, t: number, x: number, z: number) => {
    const a = r.samples;
    const x0 = a[4 * i], y0 = a[4 * i + 1], z0 = a[4 * i + 2];
    const x1 = a[4 * i + 4], y1 = a[4 * i + 5], z1 = a[4 * i + 6];
    const dx = x1 - x0, dz = z1 - z0;
    const l = Math.hypot(dx, dz) || 1;
    const tx = dx / l, tz = dz / l;
    const px = x0 + dx * t, pz = z0 + dz * t;
    const u = (x - px) * -tz + (z - pz) * tx;
    out.road = r.id; out.index = i; out.s = r.s[i] + l * t; out.u = u;
    out.bank = 0; out.y = y0 + (y1 - y0) * t; out.tangentX = tx; out.tangentZ = tz;
    out.distance = Math.abs(u); out.onRoad = Math.abs(u) <= r.width / 2 + r.shoulder;
    out.onBridge = false; out.kind = r.kind;
  };
  const best = { r: -1, i: 0, t: 0, d2: Infinity };
  const scan = (ri: number, i0: number, i1: number, x: number, z: number) => {
    const r = roads[ri];
    const a = r.samples;
    const m = a.length / 4;
    for (let i = Math.max(0, i0); i <= Math.min(m - 2, i1); i++) {
      const x0 = a[4 * i], z0 = a[4 * i + 2], dx = a[4 * i + 4] - x0, dz = a[4 * i + 6] - z0;
      const l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - x0) * dx + (z - z0) * dz) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = x0 + dx * t - x, qz = z0 + dz * t - z;
      const d2 = qx * qx + qz * qz;
      if (d2 < best.d2) { best.d2 = d2; best.r = ri; best.i = i; best.t = t; }
    }
  };
  const net: RoadNetwork = {
    roads,
    nodes: [],
    nearest(x, z, out, maxDistance = 60, hint) {
      best.r = -1; best.d2 = Infinity;
      if (hint && hint.road >= 0) {
        const ri = roads[hint.road] && roads[hint.road].id === hint.road ? hint.road : -1;
        if (ri >= 0) {
          scan(ri, hint.index - 12, hint.index + 12, x, z);
          const m = roads[ri].samples.length / 4;
          const edge = best.i <= Math.max(0, hint.index - 12) || best.i >= Math.min(m - 2, hint.index + 12);
          if (edge || best.d2 > 100) { best.r = -1; best.d2 = Infinity; }
        }
      }
      if (best.r < 0) for (let ri = 0; ri < roads.length; ri++) scan(ri, 0, 1e9, x, z);
      if (best.r < 0 || best.d2 > maxDistance * maxDistance) {
        out.road = -1; out.index = 0; out.s = 0; out.u = 0; out.y = 0; out.bank = 0; out.tangentX = 0; out.tangentZ = 1;
        out.distance = Infinity; out.onRoad = false; out.onBridge = false; out.kind = null;
        return out;
      }
      fill(out, roads[best.r], best.i, best.t, x, z);
      return out;
    },
    pointAt(road, s, out) {
      const r = roads.find((rd) => rd.id === road)!;
      const m = r.s.length;
      s = Math.min(Math.max(s, 0), r.length);
      let lo = 0, hi = m - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (r.s[mid] <= s) lo = mid; else hi = mid; }
      const a = r.samples;
      const t = (s - r.s[lo]) / Math.max(1e-9, r.s[hi] - r.s[lo]);
      const dx = a[4 * hi] - a[4 * lo], dz = a[4 * hi + 2] - a[4 * lo + 2];
      const l = Math.hypot(dx, dz) || 1;
      out.x = a[4 * lo] + dx * t; out.y = a[4 * lo + 1] + (a[4 * hi + 1] - a[4 * lo + 1]) * t; out.z = a[4 * lo + 2] + dz * t;
      out.tx = dx / l; out.tz = dz / l; out.bank = 0;
    },
  };
  return net;
}

export function makeTestWorld(o: TestWorldOptions = {}): World {
  const height = o.height ?? (() => 0);
  const surface = o.surface ?? Surface.Grass;
  const roads = (o.roads ?? []).map((r, i) => makeRoad(i, r, height));
  const net = makeRoadNetwork(roads);
  const lakes = o.lakes ?? [];
  const meta: WorldMeta = {
    version: 1, name: 'test',
    core: { min: -4096, size: 8192, res: 2, file: '', hMin: 0, hMax: 0 },
    far: { min: -16384, size: 32768, res: 2, file: '', hMin: 0, hMax: 0 },
    boundary: o.boundary ?? 3950, waterLevel: 0,
    lakes: lakes.map((l, i) => ({ name: `lake ${i}`, level: l.level, bounds: l.bounds })),
    rivers: [], maps: { res: 2, splat0: '', splat1: '', masks: '' },
    layers: ['grass', 'forest', 'rock', 'scree', 'snow', 'dirt', 'beach', 'field'],
    regions: [], spawn: { x: 0, z: 0, heading: 0 }, roads: '', placements: '', challenges: '', mapImage: '',
  };
  const challenges: ChallengeData = { version: 1, routes: [], speedTraps: [], viewpoints: [], fastTravel: [] };
  const water = (x: number, z: number, h: number) => {
    for (const l of lakes) {
      const [x0, z0, x1, z1] = l.bounds;
      if (x >= x0 && x <= x1 && z >= z0 && z <= z1 && l.level > h) return l.level - h;
    }
    return 0;
  };
  const scratchHit: RoadHit = { road: -1, index: 0, s: 0, u: 0, y: 0, bank: 0, tangentX: 0, tangentZ: 1, distance: Infinity, onRoad: false, onBridge: false, kind: null };
  const world: World = {
    meta, heights: new Float32Array(4), farHeights: new Float32Array(4),
    splat0: new Uint8Array(16), splat1: new Uint8Array(16), masks: new Uint8Array(16),
    roads: net, placements: { items: [], oriented: [] }, challenges,
    heightAt: (x, z) => height(x, z),
    normalAt(x, z, out) {
      const e = 0.5;
      const dx = (height(x + e, z) - height(x - e, z)) / (2 * e), dz = (height(x, z + e) - height(x, z - e)) / (2 * e);
      return out.set(-dx, 1, -dz).normalize();
    },
    layerWeightsAt: (_x, _z, out) => { out.fill(0); out[0] = 1; return out; },
    maskAt: (_x, _z, out) => { out.fill(0); out[3] = 1; return out; },
    surfaceAt: () => surface,
    waterDepthAt: (x, z) => water(x, z, height(x, z)),
    groundAt(x: number, z: number, yRef: number, out: GroundSample, hint?: RoadHit) {
      if (roads.length > 0) {
        const hh = hint ?? scratchHit;
        net.nearest(x, z, hh, 30, hh.road >= 0 ? hh : undefined);
        if (hh.road >= 0 && hh.onRoad && hh.y <= yRef + 0.5) {
          out.height = hh.y; out.nx = 0; out.ny = 1; out.nz = 0;
          // follow the terrain slope along the road
          const e = 0.5;
          const dx = (height(x + e, z) - height(x - e, z)) / (2 * e), dz = (height(x, z + e) - height(x, z - e)) / (2 * e);
          const l = Math.hypot(dx, 1, dz);
          out.nx = -dx / l; out.ny = 1 / l; out.nz = -dz / l;
          out.surface = KIND_SURFACE[hh.kind ?? 'asphalt'];
          out.onRoad = true; out.onBridge = false; out.waterDepth = 0;
          return out;
        }
      }
      const h = height(x, z);
      const e = 0.5;
      const dx = (height(x + e, z) - height(x - e, z)) / (2 * e), dz = (height(x, z + e) - height(x, z - e)) / (2 * e);
      const l = Math.hypot(dx, 1, dz);
      out.height = h; out.nx = -dx / l; out.ny = 1 / l; out.nz = -dz / l;
      out.surface = surface; out.onRoad = false; out.onBridge = false;
      out.waterDepth = water(x, z, h);
      if (out.waterDepth > 0) out.surface = Surface.Beach;
      return out;
    },
    regionAt: () => null,
    inBounds: (x, z) => Math.abs(x) < meta.boundary && Math.abs(z) < meta.boundary,
  };
  return world;
}

export function makeColliders(): ColliderWorld & { list: Map<number, Collider> } {
  const list = new Map<number, Collider>();
  let next = 1;
  return {
    list,
    add(c) { list.set(next, c); return next++; },
    remove(id) { list.delete(id); },
    query(x, z, radius, fn) {
      for (const [id, c] of list) {
        let cx: number, cz: number, ext: number;
        if (c.kind === 'circle') { cx = c.x; cz = c.z; ext = c.r; }
        else if (c.kind === 'box') { cx = c.x; cz = c.z; ext = Math.hypot(c.hx, c.hz); }
        else { cx = (c.x0 + c.x1) / 2; cz = (c.z0 + c.z1) / 2; ext = Math.hypot(c.x1 - c.x0, c.z1 - c.z0) / 2 + c.r; }
        if (Math.hypot(cx - x, cz - z) <= ext + radius) fn(c, id);
      }
    },
    get count() { return list.size; },
  };
}
