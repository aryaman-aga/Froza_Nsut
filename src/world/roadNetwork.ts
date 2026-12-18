/**
 * Road network: parses roads.json (architecture §5.4) and answers road queries without allocating.
 * Owner: Task 2. Pure TypeScript (no three.js), safe in Node tools and workers.
 *
 * - Arc length `s` is horizontal (xz) arc length from samples[0], the same measure the world builder uses for
 *   `bridges` and `barriers` ranges.
 * - `u` is the signed distance from the centreline polyline, positive to the right of travel
 *   (R = (-tz, 0, tx)). Where the closest point is a polyline vertex, |u| is the distance to that vertex,
 *   so `u` is continuous everywhere.
 * - Segments live in a uniform grid (ROAD_CELL m). Each segment is registered in every cell its bounding box,
 *   grown by the road's ground margin, touches, so one cell lists every road that can be under a point.
 * - `nearest` with a hint walks the hinted road from the hinted segment first, which gives a tight bound and
 *   lets the grid search skip almost every cell; the result is still the true nearest centreline point.
 * - `ground` (used by World.groundAt) is O(1) with a hint when the point's cell holds a single road.
 */
import type { RoadData, RoadHit, RoadKind, RoadNetwork, RoadNode } from '../core/contracts';
import { Surface } from '../core/contracts';

/** Grid cell size (m) for road segments. */
export const ROAD_CELL = 32;
/** Width (m) of the ramp beyond the shoulder that blends the road edge down to the terrain (the road mesh skirt). */
export const SKIRT = 0.4;
/** Bridge pieces are 9 m wide with parapets at ±4.25 m: a deck is at least this wide (half width, m). */
export const BRIDGE_HALF_WIDTH = 4.25;
/** Points further than this (m) past a road's first or last sample are beyond its end. */
const END_EPS = 0.01;
/** Overlapping road surfaces within this height (m) are a junction (prefer the road the point is well inside). */
const JUNCTION_TIE = 0.75;
/** A car up to this far (m) below a non-bridge road surface (beyond the usual 0.5 m reach) is lifted back onto it. */
const LIFT = 1.5;
/** Most roads considered under one point (per-query scratch capacity). */
const CANDIDATES = 16;

const KINDS: readonly RoadKind[] = ['asphalt', 'asphalt_old', 'cobble', 'gravel', 'dirt'];
const KIND_SURFACE: Record<RoadKind, Surface> = {
  asphalt: Surface.Asphalt, asphalt_old: Surface.AsphaltOld, cobble: Surface.Cobble, gravel: Surface.Gravel, dirt: Surface.Dirt,
};
const MARKINGS: readonly RoadData['markings'][] = ['none', 'edges', 'center_dashed+edges', 'center_solid+edges'];

/** Result of the road part of a ground query (see RoadNetworkImpl.ground). */
export class RoadGround {
  /** 0: no road here; 1: road or bridge-deck surface; 2: the skirt ramp beside a road (height already blended to the terrain). */
  kind = 0;
  height = 0;
  nx = 0;
  ny = 1;
  nz = 0;
  surface: Surface = Surface.Asphalt;
  onBridge = false;
}

/* ------------------------------------------------------------------ uniform segment grid */

export interface SegmentGrid {
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  /** Cell c holds items[start[c] .. start[c + 1]). */
  start: Int32Array;
  items: Int32Array;
}

/**
 * Build a uniform grid over `n` items given their bounding boxes (minX, minZ, maxX, maxZ per item, already grown
 * by any margin). Load-time only.
 */
export function buildSegmentGrid(n: number, boxes: Float64Array, cell: number): SegmentGrid {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let g = 0; g < n; g++) {
    if (boxes[g * 4] < minX) minX = boxes[g * 4];
    if (boxes[g * 4 + 1] < minZ) minZ = boxes[g * 4 + 1];
    if (boxes[g * 4 + 2] > maxX) maxX = boxes[g * 4 + 2];
    if (boxes[g * 4 + 3] > maxZ) maxZ = boxes[g * 4 + 3];
  }
  if (n === 0 || !Number.isFinite(minX + minZ + maxX + maxZ)) {
    return { x0: 0, z0: 0, cell, nx: 0, nz: 0, start: new Int32Array(1), items: new Int32Array(0) };
  }
  const x0 = Math.floor(minX / cell) * cell, z0 = Math.floor(minZ / cell) * cell;
  const nx = Math.floor((maxX - x0) / cell) + 1, nz = Math.floor((maxZ - z0) / cell) + 1;
  const counts = new Int32Array(nx * nz + 1);
  const range = (g: number, k: number, o: number, nmax: number) => {
    const v = Math.floor((boxes[g * 4 + k] - o) / cell);
    return v < 0 ? 0 : v >= nmax ? nmax - 1 : v;
  };
  for (let g = 0; g < n; g++) {
    const i0 = range(g, 0, x0, nx), i1 = range(g, 2, x0, nx), j0 = range(g, 1, z0, nz), j1 = range(g, 3, z0, nz);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) counts[j * nx + i]++;
  }
  const start = new Int32Array(nx * nz + 1);
  for (let c = 0; c < nx * nz; c++) start[c + 1] = start[c] + counts[c];
  const fill = start.slice(0, nx * nz);
  const items = new Int32Array(start[nx * nz]);
  for (let g = 0; g < n; g++) {
    const i0 = range(g, 0, x0, nx), i1 = range(g, 2, x0, nx), j0 = range(g, 1, z0, nz), j1 = range(g, 3, z0, nz);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) items[fill[j * nx + i]++] = g;
  }
  return { x0, z0, cell, nx, nz, start, items };
}

/* ------------------------------------------------------------------ parsing */

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function parseRanges(v: unknown): [number, number][] {
  const out: [number, number][] = [];
  if (!Array.isArray(v)) return out;
  for (const r of v) {
    if (!Array.isArray(r) || r.length < 2) continue;
    const a = num(r[0], NaN), b = num(r[1], NaN);
    if (Number.isFinite(a) && Number.isFinite(b)) out.push(a <= b ? [a, b] : [b, a]);
  }
  return out.sort((p, q) => p[0] - q[0]);
}

function parseBarriers(v: unknown): [number, number, string][] {
  const out: [number, number, string][] = [];
  if (!Array.isArray(v)) return out;
  for (const r of v) {
    if (!Array.isArray(r) || r.length < 2) continue;
    const a = num(r[0], NaN), b = num(r[1], NaN);
    if (Number.isFinite(a) && Number.isFinite(b)) out.push([Math.min(a, b), Math.max(a, b), typeof r[2] === 'string' ? r[2] : 'guardrail']);
  }
  return out;
}

/** Samples as [[x, y, z, bank], ...] or a flat array (stride 4); drops invalid and repeated points. */
function parseSamples(v: unknown): Float32Array {
  const flat: number[] = [];
  if (Array.isArray(v)) {
    const nested = v.length > 0 && Array.isArray(v[0]);
    const n = nested ? v.length : Math.floor(v.length / 4);
    for (let k = 0; k < n; k++) {
      const p = nested ? (v[k] as unknown[]) : v.slice(k * 4, k * 4 + 4);
      if (!Array.isArray(p) || p.length < 3) continue;
      const x = num(p[0], NaN), y = num(p[1], NaN), z = num(p[2], NaN), b = num(p[3], 0);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const m = flat.length;
      if (m >= 4 && Math.abs(flat[m - 4] - x) < 1e-4 && Math.abs(flat[m - 2] - z) < 1e-4) continue;
      flat.push(x, y, z, b);
    }
  }
  return Float32Array.from(flat);
}

function parseRoad(r: Record<string, unknown>, index: number): RoadData {
  const samples = parseSamples(r.samples);
  const n = samples.length / 4;
  const s = new Float32Array(n);
  let acc = 0;
  for (let k = 1; k < n; k++) {
    acc += Math.hypot(samples[k * 4] - samples[k * 4 - 4], samples[k * 4 + 2] - samples[k * 4 - 2]);
    s[k] = acc;
  }
  const kind = KINDS.includes(r.kind as RoadKind) ? (r.kind as RoadKind) : 'asphalt';
  const barriers = (r.barriers ?? {}) as { left?: unknown; right?: unknown };
  const id = num(r.id, index);
  return {
    id,
    name: typeof r.name === 'string' ? r.name : `Road ${id}`,
    kind,
    width: Math.max(0.5, num(r.width, 6)),
    shoulder: Math.max(0, num(r.shoulder, 0.5)),
    markings: MARKINGS.includes(r.markings as RoadData['markings']) ? (r.markings as RoadData['markings']) : 'none',
    samples,
    s,
    length: acc,
    bridges: parseRanges(r.bridges),
    barriers: { left: parseBarriers(barriers.left), right: parseBarriers(barriers.right) },
    startNode: num(r.startNode, -1),
    endNode: num(r.endNode, -1),
  };
}

function parseNodes(v: unknown): RoadNode[] {
  const out: RoadNode[] = [];
  if (!Array.isArray(v)) return out;
  v.forEach((n, k) => {
    if (!n || typeof n !== 'object') return;
    const o = n as Record<string, unknown>;
    out.push({
      id: num(o.id, k), x: num(o.x, 0), y: num(o.y, 0), z: num(o.z, 0),
      roads: Array.isArray(o.roads) ? o.roads.filter((r): r is number => typeof r === 'number') : [],
    });
  });
  return out;
}

/** Parse roads.json (architecture §5.4). Tolerates missing fields; never throws on bad data. */
export function createRoadNetwork(json: unknown): RoadNetworkImpl {
  const j = (json && typeof json === 'object' ? json : {}) as { roads?: unknown; nodes?: unknown };
  const roads: RoadData[] = [];
  if (Array.isArray(j.roads)) {
    j.roads.forEach((r, k) => { if (r && typeof r === 'object') roads.push(parseRoad(r as Record<string, unknown>, k)); });
  }
  return new RoadNetworkImpl(roads, parseNodes(j.nodes));
}

/* ------------------------------------------------------------------ network */

export class RoadNetworkImpl implements RoadNetwork {
  readonly roads: RoadData[];
  readonly nodes: RoadNode[];

  // vertices (all roads, concatenated)
  private vx: Float64Array; private vy: Float64Array; private vz: Float64Array; private vb: Float64Array;
  private vs: Float64Array; private vtx: Float64Array; private vtz: Float64Array;
  // per road
  private vertBase: Int32Array; private vertEnd: Int32Array; private segBase: Int32Array;
  private rHw: Float64Array; private rDeckHw: Float64Array; private rMargin2: Float64Array; private rLen: Float64Array;
  private rSurface: Uint8Array; private rBridges: Float64Array[];
  private idMap = new Map<number, number>();
  // segments
  private segV0: Int32Array; private segRoad: Int32Array;
  private sdx: Float64Array; private sdz: Float64Array; private sInvL2: Float64Array; private sLen: Float64Array;
  // grid
  private gx0: number; private gz0: number; private cs: number; private nx: number; private nz: number;
  private cellStart: Int32Array; private cellSegs: Int32Array;
  /** Road index if a cell lists segments of a single road, -1 if several, -2 if none. */
  private cellSingle: Int32Array;

  // probe scratch (written by probe())
  private pD2 = 0; private pD = 0; private pU = 0; private pT = 0; private pS = 0; private pBank = 0; private pYc = 0;
  private pH = 0; private pBridge = false;
  /** ground(): whether bridge decks count (false = ground level only). */
  private decks = true;
  // ground() candidate scratch, one slot per road
  private cRoad = new Int32Array(CANDIDATES); private cG = new Int32Array(CANDIDATES); private cType = new Int8Array(CANDIDATES);
  private cH = new Float64Array(CANDIDATES); private cD = new Float64Array(CANDIDATES); private cU = new Float64Array(CANDIDATES);
  private cBank = new Float64Array(CANDIDATES); private cS = new Float64Array(CANDIDATES); private cBridge = new Uint8Array(CANDIDATES);

  constructor(roads: RoadData[], nodes: RoadNode[]) {
    this.roads = roads;
    this.nodes = nodes;
    const nr = roads.length;
    let nv = 0, ns = 0;
    for (const r of roads) {
      const n = r.samples.length / 4;
      nv += n;
      ns += Math.max(0, n - 1);
    }
    this.vx = new Float64Array(nv); this.vy = new Float64Array(nv); this.vz = new Float64Array(nv); this.vb = new Float64Array(nv);
    this.vs = new Float64Array(nv); this.vtx = new Float64Array(nv); this.vtz = new Float64Array(nv);
    this.vertBase = new Int32Array(nr); this.vertEnd = new Int32Array(nr); this.segBase = new Int32Array(nr);
    this.rHw = new Float64Array(nr); this.rDeckHw = new Float64Array(nr); this.rMargin2 = new Float64Array(nr);
    this.rLen = new Float64Array(nr); this.rSurface = new Uint8Array(nr); this.rBridges = [];
    this.segV0 = new Int32Array(ns); this.segRoad = new Int32Array(ns);
    this.sdx = new Float64Array(ns); this.sdz = new Float64Array(ns); this.sInvL2 = new Float64Array(ns); this.sLen = new Float64Array(ns);
    const boxes = new Float64Array(ns * 4);

    let v = 0, g = 0;
    roads.forEach((r, ri) => {
      if (!this.idMap.has(r.id)) this.idMap.set(r.id, ri);
      const n = r.samples.length / 4;
      this.vertBase[ri] = v;
      this.vertEnd[ri] = v + n;
      this.segBase[ri] = g;
      const hw = r.width / 2 + r.shoulder;
      const deck = Math.max(hw, BRIDGE_HALF_WIDTH);
      const margin = Math.max(hw + SKIRT, r.bridges.length ? deck : 0) + 0.01;
      this.rHw[ri] = hw;
      this.rDeckHw[ri] = deck;
      this.rMargin2[ri] = margin * margin;
      this.rLen[ri] = r.length;
      this.rSurface[ri] = KIND_SURFACE[r.kind];
      const br = new Float64Array(r.bridges.length * 2);
      r.bridges.forEach((b, k) => { br[k * 2] = b[0]; br[k * 2 + 1] = b[1]; });
      this.rBridges.push(br);
      for (let k = 0; k < n; k++) {
        this.vx[v + k] = r.samples[k * 4];
        this.vy[v + k] = r.samples[k * 4 + 1];
        this.vz[v + k] = r.samples[k * 4 + 2];
        this.vb[v + k] = r.samples[k * 4 + 3];
        this.vs[v + k] = r.s[k];
      }
      // smooth vertex tangents (central differences)
      for (let k = 0; k < n; k++) {
        const a = v + Math.max(0, k - 1), b = v + Math.min(n - 1, k + 1);
        let tx = this.vx[b] - this.vx[a], tz = this.vz[b] - this.vz[a];
        const L = Math.hypot(tx, tz);
        if (L > 1e-9) { tx /= L; tz /= L; } else { tx = 0; tz = 1; }
        this.vtx[v + k] = tx;
        this.vtz[v + k] = tz;
      }
      for (let k = 0; k + 1 < n; k++, g++) {
        const a = v + k;
        const dx = this.vx[a + 1] - this.vx[a], dz = this.vz[a + 1] - this.vz[a];
        const L2 = dx * dx + dz * dz;
        this.segV0[g] = a;
        this.segRoad[g] = ri;
        this.sdx[g] = dx;
        this.sdz[g] = dz;
        this.sLen[g] = Math.sqrt(L2);
        this.sInvL2[g] = L2 > 0 ? 1 / L2 : 0;
        boxes[g * 4] = Math.min(this.vx[a], this.vx[a + 1]) - margin;
        boxes[g * 4 + 1] = Math.min(this.vz[a], this.vz[a + 1]) - margin;
        boxes[g * 4 + 2] = Math.max(this.vx[a], this.vx[a + 1]) + margin;
        boxes[g * 4 + 3] = Math.max(this.vz[a], this.vz[a + 1]) + margin;
      }
      v += n;
    });

    const grid = buildSegmentGrid(ns, boxes, ROAD_CELL);
    this.gx0 = grid.x0; this.gz0 = grid.z0; this.cs = grid.cell; this.nx = grid.nx; this.nz = grid.nz;
    this.cellStart = grid.start; this.cellSegs = grid.items;
    this.cellSingle = new Int32Array(grid.nx * grid.nz);
    for (let c = 0; c < grid.nx * grid.nz; c++) {
      let one = -2;
      for (let p = grid.start[c]; p < grid.start[c + 1]; p++) {
        const ri = this.segRoad[grid.items[p]];
        if (one === -2) one = ri;
        else if (one !== ri) { one = -1; break; }
      }
      this.cellSingle[c] = one;
    }
  }

  /** Array index of a road id (-1 if unknown). O(1). */
  indexOf(id: number): number {
    const r = this.roads[id];
    if (r !== undefined && r.id === id) return id;
    const k = this.idMap.get(id);
    return k === undefined ? -1 : k;
  }

  private segD2(g: number, x: number, z: number): number {
    const v0 = this.segV0[g];
    const ox = x - this.vx[v0], oz = z - this.vz[v0];
    const dx = this.sdx[g], dz = this.sdz[g];
    let t = (ox * dx + oz * dz) * this.sInvL2[g];
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ox - t * dx, ez = oz - t * dz;
    return ex * ex + ez * ez;
  }

  /** Walk road `ri` from segment `index` toward decreasing distance; returns the global segment at the local minimum. */
  private walk(ri: number, index: number, x: number, z: number): number {
    const base = this.segBase[ri]; // global index of the road's first segment
    const nseg = this.vertEnd[ri] - this.vertBase[ri] - 1;
    let i = index | 0;
    i = i < 0 ? 0 : i >= nseg ? nseg - 1 : i;
    let d = this.segD2(base + i, x, z);
    let steps = 0;
    while (i + 1 < nseg && steps < 64) {
      const d2 = this.segD2(base + i + 1, x, z);
      if (d2 >= d) break;
      d = d2; i++; steps++;
    }
    if (steps === 0) {
      while (i > 0 && steps < 64) {
        const d2 = this.segD2(base + i - 1, x, z);
        if (d2 >= d) break;
        d = d2; i--; steps++;
      }
    }
    return base + i;
  }

  nearest(x: number, z: number, out: RoadHit, maxDistance = 60, hint?: RoadHit): RoadHit {
    let bestD2 = maxDistance > 0 ? maxDistance * maxDistance : 0;
    let best = -1;
    if (!(x - x === 0 && z - z === 0)) return this.fill(-1, x, z, out); // NaN or infinite input
    if (hint !== undefined && hint !== null && hint.road >= 0) {
      const ri = this.indexOf(hint.road);
      if (ri >= 0 && this.vertEnd[ri] - this.vertBase[ri] > 1) {
        const g = this.walk(ri, hint.index, x, z);
        const d2 = this.segD2(g, x, z);
        if (d2 <= bestD2) { bestD2 = d2; best = g; }
      }
    }
    const nx = this.nx, nz = this.nz;
    if (nx > 0) {
      const cs = this.cs, gx0 = this.gx0, gz0 = this.gz0;
      const ci = Math.floor((x - gx0) / cs), cj = Math.floor((z - gz0) / cs);
      const cover = Math.max(ci, nx - 1 - ci, cj, nz - 1 - cj, 0);
      const maxRing = Math.min(Math.ceil(Math.sqrt(bestD2) / cs) + 1, cover);
      const start = this.cellStart, segs = this.cellSegs;
      for (let k = 0; k <= maxRing; k++) {
        if (k > 0) {
          // every cell of ring k lies outside the block of rings < k around the point
          const lb = Math.min(x - (gx0 + (ci - k + 1) * cs), gx0 + (ci + k) * cs - x, z - (gz0 + (cj - k + 1) * cs), gz0 + (cj + k) * cs - z);
          if (lb * lb >= bestD2) break;
        }
        const j0 = cj - k, j1 = cj + k, i0 = ci - k, i1 = ci + k;
        const ja = j0 < 0 ? 0 : j0, jb = j1 >= nz ? nz - 1 : j1;
        for (let j = ja; j <= jb; j++) {
          const edge = j === j0 || j === j1;
          const ia = edge ? (i0 < 0 ? 0 : i0) : i0, ib = edge ? (i1 >= nx ? nx - 1 : i1) : i1;
          const step = edge || k === 0 ? 1 : i1 - i0;
          for (let i = ia; i <= ib; i += step) {
            if (i < 0 || i >= nx) continue;
            // prune cells farther than the best so far
            const rx = gx0 + i * cs, rz = gz0 + j * cs;
            const ddx = x < rx ? rx - x : x > rx + cs ? x - rx - cs : 0;
            const ddz = z < rz ? rz - z : z > rz + cs ? z - rz - cs : 0;
            if (ddx * ddx + ddz * ddz >= bestD2) continue;
            const c = j * nx + i;
            for (let p = start[c], e = start[c + 1]; p < e; p++) {
              const g = segs[p];
              const d2 = this.segD2(g, x, z);
              if (d2 < bestD2) { bestD2 = d2; best = g; }
            }
          }
        }
      }
    }
    return this.fill(best, x, z, out);
  }

  /** Fill a RoadHit from global segment g (or "no road" when g < 0). */
  private fill(g: number, x: number, z: number, out: RoadHit): RoadHit {
    if (g < 0) {
      out.road = -1; out.index = 0; out.s = 0; out.u = 0; out.y = 0; out.bank = 0; out.tangentX = 0; out.tangentZ = 1;
      out.distance = Infinity; out.onRoad = false; out.onBridge = false; out.kind = null;
      return out;
    }
    const ri = this.segRoad[g], v0 = this.segV0[g];
    const r = this.roads[ri];
    const dx = this.sdx[g], dz = this.sdz[g], L = this.sLen[g];
    const ox = x - this.vx[v0], oz = z - this.vz[v0];
    const tu = (ox * dx + oz * dz) * this.sInvL2[g];
    const t = tu < 0 ? 0 : tu > 1 ? 1 : tu;
    const ex = ox - t * dx, ez = oz - t * dz;
    const d = Math.sqrt(ex * ex + ez * ez);
    const u = -ex * dz + ez * dx >= 0 ? d : -d;
    let tx = this.vtx[v0] + (this.vtx[v0 + 1] - this.vtx[v0]) * t;
    let tz = this.vtz[v0] + (this.vtz[v0 + 1] - this.vtz[v0]) * t;
    const tl = Math.sqrt(tx * tx + tz * tz);
    if (tl > 1e-9) { tx /= tl; tz /= tl; } else { tx = dx / (L || 1); tz = dz / (L || 1); }
    const s = this.vs[v0] + t * L;
    const yc = this.vy[v0] + (this.vy[v0 + 1] - this.vy[v0]) * t;
    const bank = this.vb[v0] + (this.vb[v0 + 1] - this.vb[v0]) * t;
    const hw = this.rHw[ri];
    const beyond = (tu < 0 && v0 === this.vertBase[ri] && -tu * L > END_EPS) || (tu > 1 && v0 + 2 === this.vertEnd[ri] && (tu - 1) * L > END_EPS);
    out.road = r.id;
    out.index = v0 - this.vertBase[ri];
    out.s = s;
    out.u = u;
    out.y = yc + bank * (u > hw ? hw : u < -hw ? -hw : u);
    out.bank = bank;
    out.tangentX = tx;
    out.tangentZ = tz;
    out.distance = d;
    out.onRoad = !beyond && d <= hw;
    out.onBridge = !beyond && d <= this.rDeckHw[ri] && this.inBridge(ri, s);
    out.kind = r.kind;
    return out;
  }

  private inBridge(ri: number, s: number): boolean {
    const b = this.rBridges[ri];
    for (let k = 0; k < b.length; k += 2) if (s >= b[k] && s <= b[k + 1]) return true;
    return false;
  }

  /**
   * Classify point (x, z) against segment g. Returns 0 (not on this road), 1 (on its surface or bridge deck, at or
   * below yRef + 0.5: usable), 2 (on its skirt ramp; pH = edge height), 3 (surface or deck above yRef + 0.5: not
   * usable), 4 (a non-bridge road surface less than LIFT above that: usable only to lift a sunken car back up).
   */
  private probe(g: number, x: number, z: number, yRef: number): number {
    const v0 = this.segV0[g];
    const ox = x - this.vx[v0], oz = z - this.vz[v0];
    const dx = this.sdx[g], dz = this.sdz[g];
    const tu = (ox * dx + oz * dz) * this.sInvL2[g];
    const t = tu < 0 ? 0 : tu > 1 ? 1 : tu;
    const ex = ox - t * dx, ez = oz - t * dz;
    const d2 = ex * ex + ez * ez;
    this.pD2 = d2;
    const ri = this.segRoad[g];
    if (!(d2 <= this.rMargin2[ri])) return 0;
    const L = this.sLen[g];
    if (tu < 0 && v0 === this.vertBase[ri] && -tu * L > END_EPS) return 0;
    if (tu > 1 && v0 + 2 === this.vertEnd[ri] && (tu - 1) * L > END_EPS) return 0;
    const d = Math.sqrt(d2);
    const u = -ex * dz + ez * dx >= 0 ? d : -d;
    const yc = this.vy[v0] + (this.vy[v0 + 1] - this.vy[v0]) * t;
    const bank = this.vb[v0] + (this.vb[v0 + 1] - this.vb[v0]) * t;
    const s = this.vs[v0] + t * L;
    this.pD = d; this.pU = u; this.pT = t; this.pS = s; this.pBank = bank; this.pYc = yc;
    const hw = this.rHw[ri];
    if (this.rBridges[ri].length > 0 && this.inBridge(ri, s)) {
      if (d > this.rDeckHw[ri] || !this.decks) return 0;
      this.pBridge = true;
      this.pH = yc + bank * u;
      return yRef + 0.5 >= this.pH ? 1 : 3;
    }
    this.pBridge = false;
    if (d <= hw) {
      this.pH = yc + bank * u;
      return yRef + 0.5 >= this.pH ? 1 : yRef + 0.5 + LIFT >= this.pH ? 4 : 3;
    }
    if (d <= hw + SKIRT) { this.pH = yc + bank * (u >= 0 ? hw : -hw); return 2; }
    return 0;
  }

  /** Surface normal of segment g at bank `bank` (lateral slope dy/du). */
  private normal(g: number, bank: number, res: RoadGround) {
    const v0 = this.segV0[g];
    const L = this.sLen[g] || 1;
    const tx = this.sdx[g] / L, tz = this.sdz[g] / L;
    const grade = (this.vy[v0 + 1] - this.vy[v0]) / L;
    const nx = bank * tz - grade * tx, nz = -bank * tx - grade * tz;
    const il = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
    res.nx = nx * il; res.ny = il; res.nz = nz * il;
  }

  /**
   * The road part of World.groundAt: the highest road or bridge-deck surface under (x, z) at or below yRef + 0.5
   * (overlapping surfaces within JUNCTION_TIE of each other are a junction: the road the point is well inside of
   * wins, then the nearer centreline); else a non-bridge road surface less than LIFT above that (a car that sank
   * under a road is lifted back); else the skirt ramp beside a road, blended to terrain height `th`.
   * Updates `hint` (if given) with the road hit it used (or a nearby road, or road = -1 when none is near).
   * `decks = false` ignores bridge decks (what lies at ground level).
   */
  ground(x: number, z: number, yRef: number, th: number, res: RoadGround, hint?: RoadHit, decks = true): void {
    res.kind = 0;
    res.onBridge = false;
    this.decks = decks;
    const nx = this.nx;
    const ci = Math.floor((x - this.gx0) / this.cs), cj = Math.floor((z - this.gz0) / this.cs);
    if (!(ci >= 0 && cj >= 0 && ci < nx && cj < this.nz)) { // also NaN
      if (hint) this.fill(-1, x, z, hint);
      return;
    }
    const c = cj * nx + ci;
    // Fast path: the hinted road is the only road in this cell; its closest segment near the hint decides.
    if (hint !== undefined && hint !== null && hint.road >= 0) {
      const ri = this.indexOf(hint.road);
      if (ri >= 0 && this.cellSingle[c] === ri) {
        const g = this.walk(ri, hint.index, x, z);
        const type = this.probe(g, x, z, yRef);
        if (type !== 0) {
          if (type === 1 || type === 4) this.surfaceFromProbe(g, res);
          else if (type === 2) this.skirtFromProbe(g, th, res);
          this.fill(g, x, z, hint);
          return;
        }
      }
    }
    // Full scan of the cell: per road, the closest segment that holds the point; then choose between roads.
    const cRoad = this.cRoad, cG = this.cG, cType = this.cType, cH = this.cH, cD = this.cD, cU = this.cU;
    const cBank = this.cBank, cS = this.cS, cBridge = this.cBridge;
    let nc = 0, nearG = -1, nearD2 = Infinity;
    const segs = this.cellSegs;
    for (let p = this.cellStart[c], e = this.cellStart[c + 1]; p < e; p++) {
      const g = segs[p];
      const type = this.probe(g, x, z, yRef);
      if (this.pD2 < nearD2) { nearD2 = this.pD2; nearG = g; }
      if (type === 0) continue;
      const ri = this.segRoad[g];
      let k = 0;
      while (k < nc && cRoad[k] !== ri) k++;
      if (k === nc) {
        if (nc === CANDIDATES) continue;
        nc++;
        cRoad[k] = ri;
        cD[k] = Infinity;
      }
      if (this.pD < cD[k]) {
        cG[k] = g; cType[k] = type; cH[k] = this.pH; cD[k] = this.pD; cU[k] = this.pU; cBank[k] = this.pBank;
        cS[k] = this.pS; cBridge[k] = this.pBridge ? 1 : 0;
      }
    }
    let best = -1, bestEnd = 0;
    for (let k = 0; k < nc; k++) {
      if (cType[k] !== 1) continue;
      const end = Math.min(cS[k], this.rLen[cRoad[k]] - cS[k], 20);
      let take = best < 0;
      if (!take) {
        if (cH[k] > cH[best] + JUNCTION_TIE) take = true;
        else if (cH[k] >= cH[best] - JUNCTION_TIE) {
          // junction: prefer the road the point is well inside of (not near its end), then the nearer centreline
          take = end > bestEnd + 0.5 || (end >= bestEnd - 0.5 && cD[k] < cD[best]);
        }
      }
      if (take) { best = k; bestEnd = end; }
    }
    if (best < 0) { // lift a sunken car back onto the lowest road just above it
      for (let k = 0; k < nc; k++) if (cType[k] === 4 && (best < 0 || cH[k] < cH[best])) best = k;
    }
    if (best >= 0) {
      this.normal(cG[best], cBank[best], res);
      res.kind = 1;
      res.height = cH[best];
      res.surface = this.rSurface[cRoad[best]] as Surface;
      res.onBridge = cBridge[best] === 1;
    } else {
      // skirt ramps: the highest, where the terrain is below the road edge
      let bh = -Infinity;
      for (let k = 0; k < nc; k++) {
        if (cType[k] !== 2 || !(th < cH[k])) continue;
        const h = cH[k] + (th - cH[k]) * ((cD[k] - this.rHw[cRoad[k]]) / SKIRT);
        if (h > bh) { bh = h; best = k; }
      }
      if (best >= 0) {
        const slope = ((th - cH[best]) / SKIRT) * (cU[best] >= 0 ? 1 : -1);
        this.normal(cG[best], slope, res);
        res.kind = 2;
        res.height = bh;
        res.surface = this.rSurface[cRoad[best]] as Surface;
      }
    }
    if (hint) this.fill(best >= 0 ? cG[best] : nc > 0 ? cG[0] : nearG, x, z, hint);
  }

  /** res = the usable surface found by the last probe() of segment g. */
  private surfaceFromProbe(g: number, res: RoadGround) {
    this.normal(g, this.pBank, res);
    res.kind = 1;
    res.height = this.pH;
    res.surface = this.rSurface[this.segRoad[g]] as Surface;
    res.onBridge = this.pBridge;
  }

  /** res = the skirt ramp found by the last probe() of segment g, blended to terrain height th. */
  private skirtFromProbe(g: number, th: number, res: RoadGround) {
    const edge = this.pH;
    if (!(th < edge)) return; // terrain at or above the road edge: plain terrain
    const k = (th - edge) / SKIRT;
    this.normal(g, this.pU >= 0 ? k : -k, res);
    res.kind = 2;
    res.height = edge + (th - edge) * ((this.pD - this.rHw[this.segRoad[g]]) / SKIRT);
    res.surface = this.rSurface[this.segRoad[g]] as Surface;
  }

  pointAt(road: number, s: number, out: { x: number; y: number; z: number; tx: number; tz: number; bank: number }): void {
    const ri = this.indexOf(road);
    const n = ri >= 0 ? this.vertEnd[ri] - this.vertBase[ri] : 0;
    if (n === 0) { out.x = 0; out.y = 0; out.z = 0; out.tx = 0; out.tz = 1; out.bank = 0; return; }
    const b = this.vertBase[ri];
    if (n === 1 || !(s > 0)) {
      out.x = this.vx[b]; out.y = this.vy[b]; out.z = this.vz[b]; out.tx = this.vtx[b]; out.tz = this.vtz[b]; out.bank = this.vb[b];
      return;
    }
    // binary search: last vertex with vs <= s
    let lo = 0, hi = n - 1;
    if (s >= this.vs[b + hi]) lo = hi - 1, s = this.vs[b + hi];
    else {
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (this.vs[b + mid] <= s) lo = mid; else hi = mid;
      }
    }
    const a = b + lo;
    const L = this.vs[a + 1] - this.vs[a];
    const t = L > 0 ? (s - this.vs[a]) / L : 0;
    out.x = this.vx[a] + (this.vx[a + 1] - this.vx[a]) * t;
    out.y = this.vy[a] + (this.vy[a + 1] - this.vy[a]) * t;
    out.z = this.vz[a] + (this.vz[a + 1] - this.vz[a]) * t;
    out.bank = this.vb[a] + (this.vb[a + 1] - this.vb[a]) * t;
    let tx = this.vtx[a] + (this.vtx[a + 1] - this.vtx[a]) * t, tz = this.vtz[a] + (this.vtz[a + 1] - this.vtz[a]) * t;
    const tl = Math.sqrt(tx * tx + tz * tz);
    if (tl > 1e-9) { tx /= tl; tz /= tl; } else { tx = 0; tz = 1; }
    out.tx = tx;
    out.tz = tz;
  }
}
