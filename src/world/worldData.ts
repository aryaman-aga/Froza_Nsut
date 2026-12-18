/**
 * World runtime: loads public/data/world/* (architecture §5) and answers CPU-side queries (heights, normals,
 * splat and masks, surfaces, water, regions, the combined ground under a wheel). Owner: Task 2.
 *
 * No three.js scene objects; every query is allocation-free (scratch objects are per world instance), total
 * (finite results for any input, NaN included) and cheap enough for physics (~1000 groundAt calls per second).
 *
 * Sampling conventions:
 * - Heightmaps and maps use texel centres: texel (i, j) sits at min + (i + 0.5)·size/res. Between centres the
 *   value is bilinear; past the outer centres it is clamped (same as a GPU texture with ClampToEdge).
 * - heightAt samples the core map inside the core square and the far map outside it.
 * - Splat-dominant surface uses the nearest map texel; layerWeightsAt and maskAt are bilinear.
 */
import type { Vector3 } from 'three';
import type {
  AssetLoader, ChallengeData, DataImage, GroundSample, OrientedPlacement, Placement, Region, RoadHit, World, WorldMeta,
} from '../core/contracts';
import { Surface } from '../core/contracts';
import { buildSegmentGrid, createRoadNetwork, RoadGround, type RoadNetworkImpl, type SegmentGrid } from './roadNetwork';

/** Input of createWorldFromData: raw 16-bit heights (as stored in the PNGs) and RGBA8 maps. */
export interface WorldDataInput {
  meta: WorldMeta;
  heights: Uint16Array;
  farHeights: Uint16Array;
  splat0: Uint8Array;
  splat1: Uint8Array;
  masks: Uint8Array;
  roads: unknown;
  placements: unknown;
  challenges: unknown;
}

const LAYER_SURFACE: Record<string, Surface> = {
  grass: Surface.Grass, forest: Surface.ForestFloor, rock: Surface.Rock, scree: Surface.Scree, snow: Surface.Snow,
  dirt: Surface.Dirt, beach: Surface.Beach, field: Surface.Field,
};
const DEFAULT_LAYERS = ['grass', 'forest', 'rock', 'scree', 'snow', 'dirt', 'beach', 'field'];
/** Grid cell (m) for river segments. */
const RIVER_CELL = 64;

/* ------------------------------------------------------------------ loading */

/** Load and parse public/data/world/* (architecture §5) into CPU-side query structures. */
export async function loadWorld(assets: AssetLoader): Promise<World> {
  const dir = 'world/';
  const meta = normaliseMeta(await assets.json<WorldMeta>(`${dir}world.json`));
  const warn = (what: string) => (e: unknown) => {
    console.warn(`[world] ${what} unavailable; using a neutral default`, e);
    return null;
  };
  const [core, far, s0, s1, mk, roads, placements, challenges] = await Promise.all([
    assets.dataImage(dir + meta.core.file),
    assets.dataImage(dir + meta.far.file).catch(warn(meta.far.file)),
    assets.dataImage(dir + meta.maps.splat0).catch(warn(meta.maps.splat0)),
    assets.dataImage(dir + meta.maps.splat1).catch(warn(meta.maps.splat1)),
    assets.dataImage(dir + meta.maps.masks).catch(warn(meta.maps.masks)),
    assets.json(dir + meta.roads).catch(warn(meta.roads)),
    assets.json(dir + meta.placements).catch(warn(meta.placements)),
    assets.json(dir + meta.challenges).catch(warn(meta.challenges)),
  ]);
  const heights = heightImage(core, meta.core.res, meta.core.file);
  let farHeights: Uint16Array;
  try {
    farHeights = far ? heightImage(far, meta.far.res, meta.far.file) : farFromCore(heights, meta);
  } catch (e) {
    warn(meta.far.file)(e);
    farHeights = farFromCore(heights, meta);
  }
  // The maps' resolution comes from the images (all three must agree); meta.maps.res is the fallback.
  const res = (s0 ?? s1 ?? mk)?.width ?? meta.maps.res;
  meta.maps = { ...meta.maps, res };
  const splat0 = rgbaImage(s0, res, meta.maps.splat0, [255, 0, 0, 0]);
  const splat1 = rgbaImage(s1, res, meta.maps.splat1, [0, 0, 0, 0]);
  const masks = rgbaImage(mk, res, meta.maps.masks, [0, 0, 128, 255]);
  return createWorldFromData({ meta, heights, farHeights, splat0, splat1, masks, roads, placements, challenges });
}

function normaliseMeta(m: WorldMeta): WorldMeta {
  if (!m || typeof m !== 'object' || !m.core || !m.far) throw new Error('world.json: missing core/far heightmap description');
  return {
    ...m,
    lakes: Array.isArray(m.lakes) ? m.lakes : [],
    rivers: Array.isArray(m.rivers) ? m.rivers : [],
    regions: Array.isArray(m.regions) ? m.regions : [],
    layers: Array.isArray(m.layers) && m.layers.length === 8 ? m.layers : DEFAULT_LAYERS.slice(),
    maps: m.maps ?? { res: 2048, splat0: 'splat0.png', splat1: 'splat1.png', masks: 'masks.png' },
    spawn: m.spawn ?? { x: 0, z: 0, heading: 0 },
    roads: m.roads ?? 'roads.json',
    placements: m.placements ?? 'placements.json',
    challenges: m.challenges ?? 'challenges.json',
    boundary: typeof m.boundary === 'number' ? m.boundary : 3950,
    waterLevel: typeof m.waterLevel === 'number' ? m.waterLevel : 0,
  };
}

function heightImage(img: DataImage, res: number, name: string): Uint16Array {
  if (img.bitDepth !== 16 || img.width !== res || img.height !== res) {
    throw new Error(`${name}: expected a ${res}×${res} 16-bit heightmap, got ${img.width}×${img.height} ${img.bitDepth}-bit`);
  }
  const d = img.data as Uint16Array;
  if (img.channels === 1) return d;
  const out = new Uint16Array(res * res); // grey+alpha etc.: take the first channel
  for (let k = 0; k < out.length; k++) out[k] = d[k * img.channels];
  return out;
}

function rgbaImage(img: DataImage | null, res: number, name: string, fill: [number, number, number, number]): Uint8Array {
  if (img && img.width === res && img.height === res) {
    if (img.bitDepth === 8 && img.channels === 4) return img.data as Uint8Array;
    const out = new Uint8Array(res * res * 4);
    const c = img.channels, sh = img.bitDepth === 16 ? 8 : 0;
    for (let k = 0; k < res * res; k++) {
      for (let ch = 0; ch < 4; ch++) out[k * 4 + ch] = ch < c ? img.data[k * c + ch] >> sh : 255;
    }
    return out;
  }
  if (img) console.warn(`[world] ${name}: size ${img.width}×${img.height} does not match ${res}²; using a neutral default`);
  const out = new Uint8Array(res * res * 4);
  for (let k = 0; k < res * res; k++) { out[k * 4] = fill[0]; out[k * 4 + 1] = fill[1]; out[k * 4 + 2] = fill[2]; out[k * 4 + 3] = fill[3]; }
  return out;
}

/** Stand-in far map when height_far.png is missing: the core map, clamped at its edges (values in far.hMin/hMax). */
function farFromCore(core: Uint16Array, meta: WorldMeta): Uint16Array {
  const c = meta.core, f = meta.far;
  const out = new Uint16Array(f.res * f.res);
  for (let j = 0; j < f.res; j++) {
    const z = f.min + ((j + 0.5) * f.size) / f.res;
    const cj = Math.min(c.res - 1, Math.max(0, Math.floor(((z - c.min) / c.size) * c.res)));
    for (let i = 0; i < f.res; i++) {
      const x = f.min + ((i + 0.5) * f.size) / f.res;
      const ci = Math.min(c.res - 1, Math.max(0, Math.floor(((x - c.min) / c.size) * c.res)));
      const h = c.hMin + (core[cj * c.res + ci] / 65535) * (c.hMax - c.hMin);
      out[j * f.res + i] = Math.round(Math.min(1, Math.max(0, (h - f.hMin) / (f.hMax - f.hMin))) * 65535);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ pure construction */

/** Build a World from decoded data (pure: tests and Node tools use it directly). */
export function createWorldFromData(d: WorldDataInput): World {
  return new WorldImpl(d);
}

function toMetres(src: Uint16Array, hMin: number, hMax: number): Float32Array {
  const out = new Float32Array(src.length);
  const k = (hMax - hMin) / 65535;
  for (let i = 0; i < src.length; i++) out[i] = hMin + src[i] * k;
  return out;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parsePlacements(v: unknown): { items: Placement[]; oriented: OrientedPlacement[] } {
  const o = (v && typeof v === 'object' ? v : {}) as { items?: unknown; oriented?: unknown };
  const items: Placement[] = [];
  const oriented: OrientedPlacement[] = [];
  if (Array.isArray(o.items)) {
    for (const p of o.items as Placement[]) {
      if (!p || typeof p.asset !== 'string' || !isNum(p.x) || !isNum(p.z)) continue;
      items.push({ ...p, y: isNum(p.y) ? p.y : 0, rotY: isNum(p.rotY) ? p.rotY : 0, scale: isNum(p.scale) ? p.scale : 1 });
    }
  }
  if (Array.isArray(o.oriented)) {
    for (const p of o.oriented as OrientedPlacement[]) {
      if (!p || typeof p.asset !== 'string' || !Array.isArray(p.p) || p.p.length < 3 || !p.p.every(isNum)) continue;
      const q = Array.isArray(p.q) && p.q.length === 4 && p.q.every(isNum) ? p.q : [0, 0, 0, 1] as [number, number, number, number];
      oriented.push({ ...p, q, scale: isNum(p.scale) ? p.scale : 1 });
    }
  }
  return { items, oriented };
}

function parseChallenges(v: unknown): ChallengeData {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<ChallengeData>;
  return {
    version: isNum(o.version) ? o.version : 1,
    routes: Array.isArray(o.routes) ? o.routes : [],
    speedTraps: Array.isArray(o.speedTraps) ? o.speedTraps : [],
    viewpoints: Array.isArray(o.viewpoints) ? o.viewpoints : [],
    fastTravel: Array.isArray(o.fastTravel) ? o.fastTravel : [],
  };
}

/** Rivers as a segment grid: water surface height within each segment's interpolated half width. */
class RiverIndex {
  private x0: Float64Array; private z0: Float64Array; private dx: Float64Array; private dz: Float64Array;
  private il2: Float64Array; private y0: Float64Array; private y1: Float64Array; private h0: Float64Array; private h1: Float64Array;
  private grid: SegmentGrid;

  constructor(rivers: WorldMeta['rivers']) {
    const segs: number[][] = [];
    for (const r of rivers) {
      const pts = Array.isArray(r?.points) ? r.points.filter((p) => Array.isArray(p) && p.length >= 4 && p.every(isNum)) : [];
      for (let k = 0; k + 1 < pts.length; k++) segs.push([...pts[k], ...pts[k + 1]]);
    }
    const n = segs.length;
    this.x0 = new Float64Array(n); this.z0 = new Float64Array(n); this.dx = new Float64Array(n); this.dz = new Float64Array(n);
    this.il2 = new Float64Array(n); this.y0 = new Float64Array(n); this.y1 = new Float64Array(n);
    this.h0 = new Float64Array(n); this.h1 = new Float64Array(n);
    const boxes = new Float64Array(n * 4);
    segs.forEach(([ax, ay, az, aw, bx, by, bz, bw], g) => {
      this.x0[g] = ax; this.z0[g] = az; this.dx[g] = bx - ax; this.dz[g] = bz - az;
      const L2 = (bx - ax) ** 2 + (bz - az) ** 2;
      this.il2[g] = L2 > 0 ? 1 / L2 : 0;
      this.y0[g] = ay; this.y1[g] = by; this.h0[g] = Math.max(0, aw) / 2; this.h1[g] = Math.max(0, bw) / 2;
      const m = Math.max(this.h0[g], this.h1[g]) + 0.01;
      boxes[g * 4] = Math.min(ax, bx) - m; boxes[g * 4 + 1] = Math.min(az, bz) - m;
      boxes[g * 4 + 2] = Math.max(ax, bx) + m; boxes[g * 4 + 3] = Math.max(az, bz) + m;
    });
    this.grid = buildSegmentGrid(n, boxes, RIVER_CELL);
  }

  /** Highest river surface covering (x, z), or -Infinity. */
  surfaceAt(x: number, z: number): number {
    const gr = this.grid;
    if (gr.nx === 0) return -Infinity;
    const i = Math.floor((x - gr.x0) / gr.cell), j = Math.floor((z - gr.z0) / gr.cell);
    if (!(i >= 0 && j >= 0 && i < gr.nx && j < gr.nz)) return -Infinity;
    const c = j * gr.nx + i;
    let best = -Infinity;
    for (let p = gr.start[c], e = gr.start[c + 1]; p < e; p++) {
      const g = gr.items[p];
      const ox = x - this.x0[g], oz = z - this.z0[g];
      let t = (ox * this.dx[g] + oz * this.dz[g]) * this.il2[g];
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ox - t * this.dx[g], ez = oz - t * this.dz[g];
      const hw = this.h0[g] + (this.h1[g] - this.h0[g]) * t;
      if (ex * ex + ez * ez <= hw * hw) {
        const y = this.y0[g] + (this.y1[g] - this.y0[g]) * t;
        if (y > best) best = y;
      }
    }
    return best;
  }
}

interface RegionIndex { region: Region; poly: Float64Array; minX: number; minZ: number; maxX: number; maxZ: number; area: number }

class WorldImpl implements World {
  readonly meta: WorldMeta;
  readonly heights: Float32Array;
  readonly farHeights: Float32Array;
  readonly splat0: Uint8Array;
  readonly splat1: Uint8Array;
  readonly masks: Uint8Array;
  readonly roads: RoadNetworkImpl;
  readonly placements: { items: Placement[]; oriented: OrientedPlacement[] };
  readonly challenges: ChallengeData;

  // sampling constants
  private cMin: number; private cSize: number; private cRes: number; private cInv: number; private cSpacing: number;
  private fMin: number; private fRes: number; private fInv: number; private fSpacing: number;
  private mRes: number; private mInv: number;
  private layerSurface: Uint8Array;
  private lakes: Float64Array; // xmin, zmin, xmax, zmax, level per lake
  private rivers: RiverIndex;
  private regionIndex: RegionIndex[];
  private boundary: number;
  private rg = new RoadGround();

  constructor(d: WorldDataInput) {
    const m = d.meta;
    this.meta = m;
    const c = m.core, f = m.far;
    if (d.heights.length !== c.res * c.res) throw new Error(`core heights: ${d.heights.length} values for res ${c.res}`);
    if (d.farHeights.length !== f.res * f.res) throw new Error(`far heights: ${d.farHeights.length} values for res ${f.res}`);
    this.heights = toMetres(d.heights, c.hMin, c.hMax);
    this.farHeights = toMetres(d.farHeights, f.hMin, f.hMax);
    this.cMin = c.min; this.cSize = c.size; this.cRes = c.res; this.cInv = c.res / c.size; this.cSpacing = c.size / c.res;
    this.fMin = f.min; this.fRes = f.res; this.fInv = f.res / f.size; this.fSpacing = f.size / f.res;
    const mres = m.maps?.res ?? 0;
    const okMap = (a: Uint8Array) => mres > 0 && a.length === mres * mres * 4;
    if (!okMap(d.splat0) || !okMap(d.splat1) || !okMap(d.masks)) throw new Error(`maps: expected ${mres}² RGBA8 splat0/splat1/masks`);
    this.splat0 = d.splat0; this.splat1 = d.splat1; this.masks = d.masks;
    this.mRes = mres; this.mInv = mres / c.size;
    const layers = Array.isArray(m.layers) && m.layers.length === 8 ? m.layers : DEFAULT_LAYERS;
    this.layerSurface = Uint8Array.from(layers, (n) => LAYER_SURFACE[n] ?? Surface.Grass);
    this.roads = createRoadNetwork(d.roads);
    this.placements = parsePlacements(d.placements);
    this.challenges = parseChallenges(d.challenges);
    const lakes = (m.lakes ?? []).filter((l) => l && Array.isArray(l.bounds) && l.bounds.length === 4 && l.bounds.every(isNum));
    this.lakes = new Float64Array(lakes.length * 5);
    lakes.forEach((l, k) => {
      const [a, b, cc, dd] = l.bounds;
      this.lakes.set([Math.min(a, cc), Math.min(b, dd), Math.max(a, cc), Math.max(b, dd), isNum(l.level) ? l.level : m.waterLevel ?? 0], k * 5);
    });
    this.rivers = new RiverIndex(m.rivers ?? []);
    this.regionIndex = [];
    for (const r of m.regions ?? []) {
      if (!r || !Array.isArray(r.polygon) || r.polygon.length < 3) continue;
      const poly = Float64Array.from(r.polygon.flat());
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, area = 0;
      const n = poly.length / 2;
      for (let k = 0; k < n; k++) {
        const x = poly[k * 2], z = poly[k * 2 + 1];
        const x2 = poly[((k + 1) % n) * 2], z2 = poly[((k + 1) % n) * 2 + 1];
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
        area += x * z2 - x2 * z;
      }
      this.regionIndex.push({ region: r, poly, minX, minZ, maxX, maxZ, area: Math.abs(area) / 2 });
    }
    this.boundary = isNum(m.boundary) ? m.boundary : 3950;
  }

  /* ---------------- heights */

  heightAt(x: number, z: number): number {
    const c = this.cMin;
    if (x >= c && z >= c && x <= c + this.cSize && z <= c + this.cSize) {
      return bilinear(this.heights, this.cRes, (x - c) * this.cInv - 0.5, (z - c) * this.cInv - 0.5);
    }
    return bilinear(this.farHeights, this.fRes, (x - this.fMin) * this.fInv - 0.5, (z - this.fMin) * this.fInv - 0.5);
  }

  normalAt(x: number, z: number, out: Vector3): Vector3 {
    this.normalInto(x, z);
    return out.set(this.nx, this.ny, this.nz);
  }

  private nx = 0; private ny = 1; private nz = 0;
  /** Terrain normal from central differences at the texel spacing, into this.nx/ny/nz. */
  private normalInto(x: number, z: number) {
    const c = this.cMin;
    const e = x >= c && z >= c && x <= c + this.cSize && z <= c + this.cSize ? this.cSpacing : this.fSpacing;
    const gx = (this.heightAt(x - e, z) - this.heightAt(x + e, z)) / (2 * e);
    const gz = (this.heightAt(x, z - e) - this.heightAt(x, z + e)) / (2 * e);
    const il = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
    if (il === il) { this.nx = gx * il; this.ny = il; this.nz = gz * il; } else { this.nx = 0; this.ny = 1; this.nz = 0; }
  }

  /* ---------------- maps */

  layerWeightsAt(x: number, z: number, out: Float32Array): Float32Array {
    const res = this.mRes;
    let fx = (x - this.cMin) * this.mInv - 0.5, fz = (z - this.cMin) * this.mInv - 0.5;
    const m = res - 1;
    fx = fx > 0 ? (fx < m ? fx : m) : 0;
    fz = fz > 0 ? (fz < m ? fz : m) : 0;
    let i = Math.floor(fx), j = Math.floor(fz);
    if (i >= m) i = m - 1;
    if (j >= m) j = m - 1;
    if (i < 0) i = 0;
    if (j < 0) j = 0;
    const tx = res > 1 ? fx - i : 0, tz = res > 1 ? fz - j : 0;
    const i1 = res > 1 ? i + 1 : i, j1 = res > 1 ? j + 1 : j;
    const o00 = (j * res + i) * 4, o10 = (j * res + i1) * 4, o01 = (j1 * res + i) * 4, o11 = (j1 * res + i1) * 4;
    const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
    const s0 = this.splat0, s1 = this.splat1;
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const a = s0[o00 + k] * w00 + s0[o10 + k] * w10 + s0[o01 + k] * w01 + s0[o11 + k] * w11;
      const b = s1[o00 + k] * w00 + s1[o10 + k] * w10 + s1[o01 + k] * w01 + s1[o11 + k] * w11;
      out[k] = a; out[k + 4] = b;
      sum += a + b;
    }
    if (sum > 0) { const inv = 1 / sum; for (let k = 0; k < 8; k++) out[k] *= inv; } else { out.fill(0); out[0] = 1; }
    return out;
  }

  maskAt(x: number, z: number, out: Float32Array): Float32Array {
    const res = this.mRes;
    let fx = (x - this.cMin) * this.mInv - 0.5, fz = (z - this.cMin) * this.mInv - 0.5;
    const m = res - 1;
    fx = fx > 0 ? (fx < m ? fx : m) : 0;
    fz = fz > 0 ? (fz < m ? fz : m) : 0;
    let i = Math.floor(fx), j = Math.floor(fz);
    if (i >= m) i = m - 1;
    if (j >= m) j = m - 1;
    if (i < 0) i = 0;
    if (j < 0) j = 0;
    const tx = res > 1 ? fx - i : 0, tz = res > 1 ? fz - j : 0;
    const i1 = res > 1 ? i + 1 : i, j1 = res > 1 ? j + 1 : j;
    const o00 = (j * res + i) * 4, o10 = (j * res + i1) * 4, o01 = (j1 * res + i) * 4, o11 = (j1 * res + i1) * 4;
    const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
    const a = this.masks;
    for (let k = 0; k < 4; k++) out[k] = (a[o00 + k] * w00 + a[o10 + k] * w10 + a[o01 + k] * w01 + a[o11 + k] * w11) / 255;
    return out;
  }

  /** Dominant splat layer at the nearest map texel, as a Surface. */
  private terrainSurface(x: number, z: number): Surface {
    const res = this.mRes;
    let i = Math.floor((x - this.cMin) * this.mInv), j = Math.floor((z - this.cMin) * this.mInv);
    i = i > 0 ? (i < res ? i : res - 1) : 0;
    j = j > 0 ? (j < res ? j : res - 1) : 0;
    const o = (j * res + i) * 4;
    const s0 = this.splat0, s1 = this.splat1;
    let best = 0, w = s0[o];
    if (s0[o + 1] > w) { w = s0[o + 1]; best = 1; }
    if (s0[o + 2] > w) { w = s0[o + 2]; best = 2; }
    if (s0[o + 3] > w) { w = s0[o + 3]; best = 3; }
    if (s1[o] > w) { w = s1[o]; best = 4; }
    if (s1[o + 1] > w) { w = s1[o + 1]; best = 5; }
    if (s1[o + 2] > w) { w = s1[o + 2]; best = 6; }
    if (s1[o + 3] > w) { best = 7; }
    return this.layerSurface[best] as Surface;
  }

  surfaceAt(x: number, z: number): Surface {
    const th = this.heightAt(x, z);
    this.roads.ground(x, z, Infinity, th, this.rg, undefined, false); // ground level: any road footprint, no decks
    return this.rg.kind === 1 && this.rg.height >= th - 0.02 ? this.rg.surface : this.terrainSurface(x, z);
  }

  /* ---------------- water */

  /** Highest water surface (lakes within their bounds, rivers within their width) at (x, z), or -Infinity. */
  private waterSurface(x: number, z: number): number {
    let ws = -Infinity;
    const L = this.lakes;
    for (let k = 0; k < L.length; k += 5) {
      if (x >= L[k] && z >= L[k + 1] && x <= L[k + 2] && z <= L[k + 3] && L[k + 4] > ws) ws = L[k + 4];
    }
    const r = this.rivers.surfaceAt(x, z);
    return r > ws ? r : ws;
  }

  waterDepthAt(x: number, z: number): number {
    const ws = this.waterSurface(x, z);
    if (ws === -Infinity) return 0;
    const d = ws - this.heightAt(x, z);
    return d > 0 ? d : 0;
  }

  /* ---------------- ground */

  groundAt(x: number, z: number, yRef: number, out: GroundSample, hint?: RoadHit): GroundSample {
    const th = this.heightAt(x, z);
    const rg = this.rg;
    this.roads.ground(x, z, yRef, th, rg, hint);
    if (rg.kind === 1 && rg.height >= th - 0.02) {
      out.height = rg.height; out.nx = rg.nx; out.ny = rg.ny; out.nz = rg.nz;
      out.surface = rg.surface; out.onRoad = true; out.onBridge = rg.onBridge;
    } else if (rg.kind === 2 && rg.height > th) {
      out.height = rg.height; out.nx = rg.nx; out.ny = rg.ny; out.nz = rg.nz;
      out.surface = this.terrainSurface(x, z); out.onRoad = false; out.onBridge = false;
    } else {
      this.normalInto(x, z);
      out.height = th; out.nx = this.nx; out.ny = this.ny; out.nz = this.nz;
      out.surface = this.terrainSurface(x, z); out.onRoad = false; out.onBridge = false;
    }
    const ws = this.waterSurface(x, z);
    const wd = ws - out.height;
    out.waterDepth = wd > 0 ? wd : 0;
    return out;
  }

  /* ---------------- regions, bounds */

  regionAt(x: number, z: number): Region | null {
    let best: Region | null = null, bestArea = Infinity;
    const list = this.regionIndex;
    for (let k = 0; k < list.length; k++) {
      const r = list[k];
      if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ || r.area >= bestArea) continue;
      if (pointInPolygon(x, z, r.poly)) { best = r.region; bestArea = r.area; }
    }
    return best;
  }

  inBounds(x: number, z: number): boolean {
    return Math.abs(x) <= this.boundary && Math.abs(z) <= this.boundary;
  }
}

/** Bilinear sample of a res×res grid at continuous texel coordinates (fx, fz) (texel centres at integers), clamped. */
function bilinear(a: Float32Array, res: number, fx: number, fz: number): number {
  const m = res - 1;
  if (m < 1) return res === 1 ? a[0] : 0;
  fx = fx > 0 ? (fx < m ? fx : m) : 0; // also maps NaN to 0
  fz = fz > 0 ? (fz < m ? fz : m) : 0;
  let i = fx | 0, j = fz | 0;
  if (i >= m) i = m - 1;
  if (j >= m) j = m - 1;
  const tx = fx - i, tz = fz - j;
  const o = j * res + i;
  const h00 = a[o], h10 = a[o + 1], h01 = a[o + res], h11 = a[o + res + 1];
  return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
}

function pointInPolygon(x: number, z: number, p: Float64Array): boolean {
  let inside = false;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[i * 2], zi = p[i * 2 + 1], xj = p[j * 2], zj = p[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
