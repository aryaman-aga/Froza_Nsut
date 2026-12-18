/**
 * Deterministic vegetation scatter (Task 9). Pure TypeScript, no three.js: runs in the scatter worker
 * (scatter.worker.ts), on the main thread as a fallback, and in Node tests.
 *
 * The world is cut into square cells (MAIN_CELL = 64 m for trees, shrubs, rocks, cliffs and deadwood;
 * GROUND_CELL = 32 m for ground cover). Each cell walks hash-jittered grids, one per layer, and keeps a
 * candidate when a per-candidate hash is below the rule probability (species.ts). The result depends only
 * on the cell coordinates, the seed, the density and the world data, never on evaluation order.
 *
 * Output per cell: Float32Array, STRIDE floats per instance:
 *   [species, x, y, z, scale, qx, qy, qz, qw, rand]
 * (model space -> world: rotate by q, scale uniformly, translate by (x, y, z); y already includes the
 * grounding: the lowest terrain under the footprint minus the species' sink, so nothing floats on slopes).
 */
import { hash01 } from '../core/math';
import {
  SPECIES, createEnv, canopyProbability, pickCanopy, understoryProbability, pickUnderstory, rockProbability, pickRock,
  cliffProbability, deadwoodProbability, pickDeadwood, groundProbability, pickGround, sizeFactor, regionCode,
  Region, type ScatterEnv,
} from './species';

export const MAIN_CELL = 64;
export const GROUND_CELL = 32;
export const STRIDE = 10;
export type ScatterSet = 'main' | 'ground';

/** Keep-out shapes (roads, rivers, buildings) in a uniform grid, CSR layout (transferable typed arrays). */
export interface KeepOutIndex {
  min: number;
  cell: number;
  res: number;
  /** Shapes: x0, z0, x1, z1, halfWidth (circles: x1 = x0, z1 = z0, halfWidth = radius). */
  shapes: Float32Array;
  /** Per shape: 0 = road, 1 = water, 2 = building/structure. */
  kinds: Uint8Array;
  /** cellStart[res*res+1] offsets into cellItems. */
  cellStart: Int32Array;
  cellItems: Int32Array;
}

/** Everything the scatter needs. Transferable: only numbers and typed arrays. */
export interface ScatterData {
  coreMin: number;
  coreSize: number;
  heightRes: number;
  /** Heights: Float32 metres (hScale = 1, hOffset = 0) or Uint16 codes (h = hOffset + v * hScale). */
  heights: Float32Array | Uint16Array;
  hOffset: number;
  hScale: number;
  mapRes: number;
  /** RGBA8 mapRes² each (may be tiny or empty: then forest = 0, allowed = 1, weights = grass). */
  masks: Uint8Array;
  splat0: Uint8Array;
  splat1: Uint8Array;
  /** Lakes: [xmin, zmin, xmax, zmax, level] * n. */
  lakes: Float32Array;
  keepOut: KeepOutIndex;
  /** Region code per cell of a regionRes² raster over the core square (0 = none). */
  regionRes: number;
  regions: Uint8Array;
}

export interface ScatterOptions {
  /** quality.vegetationDensity (0..1). */
  density: number;
  seed?: number;
}

/* ------------------------------------------------------------------ */
/* Building the data                                                    */
/* ------------------------------------------------------------------ */

export interface RoadLike { samples: Float32Array | number[]; width: number; shoulder: number }
export interface RiverLike { points: [number, number, number, number][] }
export interface CircleLike { x: number; z: number; r: number }

/** Road footprint half width (architecture §5.2): width/2 + shoulder + 0.5. */
export const roadHalfFootprint = (r: { width: number; shoulder: number }) => r.width / 2 + r.shoulder + 0.5;

export function buildKeepOut(coreMin: number, coreSize: number, roads: RoadLike[], rivers: RiverLike[], circles: CircleLike[], cell = 32): KeepOutIndex {
  const res = Math.max(1, Math.ceil(coreSize / cell));
  const shapes: number[] = [];
  const kinds: number[] = [];
  for (const r of roads) {
    const s = r.samples;
    const hw = roadHalfFootprint(r);
    for (let i = 0; i + 7 < s.length; i += 4) {
      shapes.push(s[i], s[i + 2], s[i + 4], s[i + 6], hw);
      kinds.push(0);
    }
  }
  for (const rv of rivers) {
    const p = rv.points;
    for (let i = 0; i + 1 < p.length; i++) {
      shapes.push(p[i][0], p[i][2], p[i + 1][0], p[i + 1][2], Math.max(p[i][3], p[i + 1][3]) / 2);
      kinds.push(1);
    }
  }
  for (const c of circles) { shapes.push(c.x, c.z, c.x, c.z, c.r); kinds.push(2); }
  const n = kinds.length;
  const sh = new Float32Array(shapes);
  // Count per cell, then fill (CSR).
  const counts = new Int32Array(res * res + 1);
  const forCells = (k: number, fn: (c: number) => void) => {
    const x0 = sh[k * 5], z0 = sh[k * 5 + 1], x1 = sh[k * 5 + 2], z1 = sh[k * 5 + 3], hw = sh[k * 5 + 4];
    const i0 = Math.max(0, Math.floor((Math.min(x0, x1) - hw - coreMin) / cell));
    const i1 = Math.min(res - 1, Math.floor((Math.max(x0, x1) + hw - coreMin) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(z0, z1) - hw - coreMin) / cell));
    const j1 = Math.min(res - 1, Math.floor((Math.max(z0, z1) + hw - coreMin) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(j * res + i);
  };
  for (let k = 0; k < n; k++) forCells(k, (c) => counts[c + 1]++);
  for (let c = 0; c < res * res; c++) counts[c + 1] += counts[c];
  const items = new Int32Array(counts[res * res]);
  const fill = counts.slice(0, res * res);
  for (let k = 0; k < n; k++) forCells(k, (c) => { items[fill[c]++] = k; });
  return { min: coreMin, cell, res, shapes: sh, kinds: new Uint8Array(kinds), cellStart: counts, cellItems: items };
}

/**
 * Signed distance (m) from (x, z) to the nearest keep-out shape's edge (negative inside). Shapes farther
 * than one grid cell may be missed: the result is then capped at `cap` (callers only compare to small margins).
 * kindMask selects shape kinds (bit 0 roads, bit 1 water, bit 2 buildings).
 */
export function keepOutDistance(k: KeepOutIndex, x: number, z: number, cap = 16, kindMask = 7): number {
  const i = Math.floor((x - k.min) / k.cell), j = Math.floor((z - k.min) / k.cell);
  if (i < 0 || j < 0 || i >= k.res || j >= k.res) return cap;
  const c = j * k.res + i;
  let best = cap;
  const sh = k.shapes;
  for (let t = k.cellStart[c], e = k.cellStart[c + 1]; t < e; t++) {
    const s = k.cellItems[t];
    if (((1 << k.kinds[s]) & kindMask) === 0) continue;
    const o = s * 5;
    const ax = sh[o], az = sh[o + 1], bx = sh[o + 2], bz = sh[o + 3];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t01 = l2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t01 = t01 < 0 ? 0 : t01 > 1 ? 1 : t01;
    const px = ax + dx * t01 - x, pz = az + dz * t01 - z;
    const d = Math.sqrt(px * px + pz * pz) - sh[o + 4];
    if (d < best) best = d;
  }
  return best;
}

/** Rasterise region polygons (point in polygon at cell centres). */
export function buildRegionGrid(coreMin: number, coreSize: number, regions: { id: string; name: string; polygon: [number, number][] }[], res = 256): Uint8Array {
  const out = new Uint8Array(res * res);
  const step = coreSize / res;
  for (const r of regions) {
    const code = regionCode(r.id) || regionCode(r.name);
    if (!code || !r.polygon || r.polygon.length < 3) continue;
    const poly = r.polygon;
    let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
    for (const [px, pz] of poly) { minx = Math.min(minx, px); maxx = Math.max(maxx, px); minz = Math.min(minz, pz); maxz = Math.max(maxz, pz); }
    const i0 = Math.max(0, Math.floor((minx - coreMin) / step)), i1 = Math.min(res - 1, Math.ceil((maxx - coreMin) / step));
    const j0 = Math.max(0, Math.floor((minz - coreMin) / step)), j1 = Math.min(res - 1, Math.ceil((maxz - coreMin) / step));
    for (let j = j0; j <= j1; j++) {
      const z = coreMin + (j + 0.5) * step;
      for (let i = i0; i <= i1; i++) {
        const x = coreMin + (i + 0.5) * step;
        let inside = false;
        for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
          const xa = poly[a][0], za = poly[a][1], xb = poly[b][0], zb = poly[b][1];
          if ((za > z) !== (zb > z) && x < ((xb - xa) * (z - za)) / (zb - za) + xa) inside = !inside;
        }
        // Smaller, later regions (e.g. a village inside a valley region) win.
        if (inside) out[j * res + i] = code;
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Sampling (texel-centre convention, architecture §5.2/§5.3)            */
/* ------------------------------------------------------------------ */

export function heightAt(d: ScatterData, x: number, z: number): number {
  const res = d.heightRes;
  if (res < 2) return d.heights.length ? d.hOffset + d.heights[0] * d.hScale : 0;
  let fx = ((x - d.coreMin) / d.coreSize) * res - 0.5;
  let fz = ((z - d.coreMin) / d.coreSize) * res - 0.5;
  fx = fx < 0 ? 0 : fx > res - 1 ? res - 1 : fx;
  fz = fz < 0 ? 0 : fz > res - 1 ? res - 1 : fz;
  const i = Math.min(res - 2, Math.floor(fx)), j = Math.min(res - 2, Math.floor(fz));
  const tx = fx - i, tz = fz - j;
  const H = d.heights, o = j * res + i;
  const a = H[o] + (H[o + 1] - H[o]) * tx;
  const b = H[o + res] + (H[o + res + 1] - H[o + res]) * tx;
  return d.hOffset + (a + (b - a) * tz) * d.hScale;
}

/** Fill the map-derived parts of env (masks, layer weights, region) at (x, z). */
export function sampleMaps(d: ScatterData, x: number, z: number, e: ScatterEnv): void {
  const res = d.mapRes;
  const w = e.w;
  if (res < 2 || d.masks.length < res * res * 4) {
    e.forest = 0; e.wet = 0; e.variation = 0.5; e.allowed = 1;
    w.fill(0); w[0] = 1;
  } else {
    let fx = ((x - d.coreMin) / d.coreSize) * res - 0.5;
    let fz = ((z - d.coreMin) / d.coreSize) * res - 0.5;
    fx = fx < 0 ? 0 : fx > res - 1 ? res - 1 : fx;
    fz = fz < 0 ? 0 : fz > res - 1 ? res - 1 : fz;
    const i = Math.min(res - 2, Math.floor(fx)), j = Math.min(res - 2, Math.floor(fz));
    const tx = fx - i, tz = fz - j;
    const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
    const o00 = (j * res + i) * 4, o10 = o00 + 4, o01 = o00 + res * 4, o11 = o01 + 4;
    const M = d.masks;
    const k = 1 / 255;
    e.forest = (M[o00] * w00 + M[o10] * w10 + M[o01] * w01 + M[o11] * w11) * k;
    e.wet = (M[o00 + 1] * w00 + M[o10 + 1] * w10 + M[o01 + 1] * w01 + M[o11 + 1] * w11) * k;
    e.variation = (M[o00 + 2] * w00 + M[o10 + 2] * w10 + M[o01 + 2] * w01 + M[o11 + 2] * w11) * k;
    e.allowed = (M[o00 + 3] * w00 + M[o10 + 3] * w10 + M[o01 + 3] * w01 + M[o11 + 3] * w11) * k;
    const S0 = d.splat0, S1 = d.splat1;
    if (S0.length >= res * res * 4 && S1.length >= res * res * 4) {
      let sum = 0;
      for (let c = 0; c < 4; c++) {
        const a = S0[o00 + c] * w00 + S0[o10 + c] * w10 + S0[o01 + c] * w01 + S0[o11 + c] * w11;
        const b = S1[o00 + c] * w00 + S1[o10 + c] * w10 + S1[o01 + c] * w01 + S1[o11 + c] * w11;
        w[c] = a; w[c + 4] = b; sum += a + b;
      }
      const inv = sum > 1e-3 ? 1 / sum : 0;
      for (let c = 0; c < 8; c++) w[c] *= inv;
      if (sum <= 1e-3) w[0] = 1;
    } else { w.fill(0); w[0] = 1; }
  }
  if (d.regionRes > 0 && d.regions.length >= d.regionRes * d.regionRes) {
    const ri = Math.floor(((x - d.coreMin) / d.coreSize) * d.regionRes);
    const rj = Math.floor(((z - d.coreMin) / d.coreSize) * d.regionRes);
    e.region = ri >= 0 && rj >= 0 && ri < d.regionRes && rj < d.regionRes ? (d.regions[rj * d.regionRes + ri] as Region) : Region.None;
  } else e.region = Region.None;
}

/** Height, normal and slope at (x, z) into env (central differences at the heightmap spacing). */
export function sampleTerrain(d: ScatterData, x: number, z: number, e: ScatterEnv): void {
  const step = d.heightRes > 1 ? d.coreSize / d.heightRes : 2;
  e.x = x; e.z = z;
  e.h = heightAt(d, x, z);
  const dhdx = (heightAt(d, x + step, z) - heightAt(d, x - step, z)) / (2 * step);
  const dhdz = (heightAt(d, x, z + step) - heightAt(d, x, z - step)) / (2 * step);
  const inv = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
  e.nx = -dhdx * inv; e.ny = inv; e.nz = -dhdz * inv;
  e.slope = Math.acos(Math.min(1, e.ny));
}

export function inLake(d: ScatterData, x: number, z: number, h: number, margin = 0.3): boolean {
  const L = d.lakes;
  for (let i = 0; i + 5 <= L.length; i += 5) {
    if (x >= L[i] && x <= L[i + 2] && z >= L[i + 1] && z <= L[i + 3] && h < L[i + 4] + margin) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Scatter                                                               */
/* ------------------------------------------------------------------ */

interface LayerDef {
  /** Grid cells per axis within one scatter cell. */
  n: number;
  salt: number;
  jitter: number;
  /** Keep-out margin beyond the road footprint / water / building circles (m). */
  margin: number;
  prob: (e: ScatterEnv) => number;
  pick: (e: ScatterEnv, r: number, tmp: Float32Array) => number;
  /** Multiplier on probability from quality density. */
  densityGain: (density: number) => number;
}

const MAIN_LAYERS: LayerDef[] = [
  { n: 12, salt: 101, jitter: 0.42, margin: 1.5, prob: canopyProbability, pick: pickCanopy, densityGain: (d) => 0.5 + 0.5 * d },
  { n: 20, salt: 211, jitter: 0.45, margin: 0.8, prob: understoryProbability, pick: pickUnderstory, densityGain: (d) => d },
  { n: 7, salt: 307, jitter: 0.45, margin: 1.0, prob: rockProbability, pick: pickRock, densityGain: () => 1 },
  { n: 7, salt: 401, jitter: 0.45, margin: 1.5, prob: deadwoodProbability, pick: pickDeadwood, densityGain: (d) => 0.4 + 0.6 * d },
  { n: 3, salt: 503, jitter: 0.35, margin: 4.0, prob: cliffProbability, pick: (e, r) => (r < 0.5 ? CLIFF_A : CLIFF_B), densityGain: () => 1 },
];
const GROUND_LAYERS: LayerDef[] = [
  { n: 28, salt: 601, jitter: 0.48, margin: 0.3, prob: groundProbability, pick: pickGround, densityGain: (d) => d },
];
const CLIFF_A = SPECIES.findIndex((s) => s.id === 'cliff_a');
const CLIFF_B = SPECIES.findIndex((s) => s.id === 'cliff_b');

export const cellSize = (set: ScatterSet) => (set === 'main' ? MAIN_CELL : GROUND_CELL);

/** Scatter one cell. Deterministic for (data, set, cx, cz, density, seed). */
export function scatterCell(d: ScatterData, set: ScatterSet, cx: number, cz: number, opts: ScatterOptions): Float32Array {
  const size = cellSize(set);
  const layers = set === 'main' ? MAIN_LAYERS : GROUND_LAYERS;
  const seed = opts.seed ?? 1337;
  const density = Math.max(0, Math.min(1, opts.density));
  const e = createEnv();
  const tmp = new Float32Array(8);
  const out: number[] = [];
  const x0 = cx * size, z0 = cz * size;
  const coreMax = d.coreMin + d.coreSize;
  for (const L of layers) {
    const s = size / L.n;
    const gain = L.densityGain(density);
    if (gain <= 0) continue;
    for (let j = 0; j < L.n; j++) {
      for (let i = 0; i < L.n; i++) {
        const gi = cx * L.n + i, gj = cz * L.n + j;
        const rKeep = hash01(gi, gj, seed + L.salt);
        const x = x0 + (i + 0.5 + (hash01(gi, gj, seed + L.salt + 1) - 0.5) * 2 * L.jitter) * s;
        const z = z0 + (j + 0.5 + (hash01(gi, gj, seed + L.salt + 2) - 0.5) * 2 * L.jitter) * s;
        if (x < d.coreMin || z < d.coreMin || x >= coreMax || z >= coreMax) continue;
        // Cheap map tests first.
        sampleMaps(d, x, z, e);
        if (e.allowed < 0.35) continue;
        sampleTerrain(d, x, z, e);
        const p = L.prob(e) * gain;
        if (rKeep >= p) continue;
        if (inLake(d, x, z, e.h)) continue;
        if (keepOutDistance(d.keepOut, x, z, 16) < L.margin) continue;
        const sp = L.pick(e, hash01(gi, gj, seed + L.salt + 3), tmp);
        if (sp < 0) continue;
        const def = SPECIES[sp];
        const rs = hash01(gi, gj, seed + L.salt + 4);
        const scale = (def.scale[0] + (def.scale[1] - def.scale[0]) * rs) * sizeFactor(def.kind, e);
        // Grounding: lowest terrain under the footprint, minus the sink (nothing floats on slopes).
        const fr = def.footprint * scale;
        let y = e.h;
        if (fr > 0.05) {
          y = Math.min(y, heightAt(d, x + fr, z), heightAt(d, x - fr, z), heightAt(d, x, z + fr), heightAt(d, x, z - fr));
        }
        y -= def.sink * scale;
        // Orientation.
        const r5 = hash01(gi, gj, seed + L.salt + 5);
        let yaw = r5 * Math.PI * 2;
        let ux = 0, uy = 1, uz = 0;
        if (def.kind === 'cliff') {
          // Face downhill (the normal's horizontal part points downhill), lean back a little.
          yaw = Math.atan2(e.nx, e.nz) + (r5 - 0.5) * 0.5;
          const lean = 0.25 * e.slope;
          ux = -Math.sin(yaw) * Math.sin(lean); uz = -Math.cos(yaw) * Math.sin(lean); uy = Math.cos(lean);
        } else if (def.tilt > 0) {
          const t = def.tilt;
          const r6 = hash01(gi, gj, seed + L.salt + 6), r7 = hash01(gi, gj, seed + L.salt + 7);
          // Up = lerp(world up, terrain normal, tilt) plus a small random wobble.
          ux = e.nx * t + (r6 - 0.5) * 0.12 * t; uy = 1 - t + e.ny * t; uz = e.nz * t + (r7 - 0.5) * 0.12 * t;
          const l = Math.hypot(ux, uy, uz); ux /= l; uy /= l; uz /= l;
        }
        // q = align(+Y -> up) * yaw(Y).
        const hy = yaw * 0.5, cy = Math.cos(hy), sy = Math.sin(hy);
        let ax = 0, ay = 0, az = 0, aw = 1;
        if (uy < 0.99999) {
          // Rotation from (0,1,0) to u: axis = (uz, 0, -ux) normalised, angle = acos(uy).
          const ang = Math.acos(Math.max(-1, Math.min(1, uy)));
          const al = Math.hypot(uz, ux) || 1;
          const sa = Math.sin(ang / 2);
          ax = (uz / al) * sa; ay = 0; az = (-ux / al) * sa; aw = Math.cos(ang / 2);
        }
        // Hamilton product a * b with b = (0, sy, 0, cy).
        const qx = ax * cy - az * sy;
        const qy = aw * sy + ay * cy;
        const qz = az * cy + ax * sy;
        const qw = aw * cy - ay * sy;
        out.push(sp, x, y, z, scale, qx, qy, qz, qw, hash01(gi, gj, seed + L.salt + 8));
      }
    }
  }
  return new Float32Array(out);
}

/* ------------------------------------------------------------------ */
/* Convenience: ScatterData from world-like inputs                       */
/* ------------------------------------------------------------------ */

export interface WorldLike {
  meta: {
    core: { min: number; size: number; res: number; hMin: number; hMax: number };
    maps: { res: number };
    lakes: { level: number; bounds: [number, number, number, number] }[];
    rivers: RiverLike[];
    regions: { id: string; name: string; polygon: [number, number][] }[];
  };
  heights: Float32Array;
  masks: Uint8Array;
  splat0: Uint8Array;
  splat1: Uint8Array;
  roads: { roads: RoadLike[] };
}

/**
 * Build ScatterData from a World (copies only small things; the big arrays are referenced). For a worker,
 * pass `quantize: true` to get a Uint16 copy of the heights (half the memory of Float32, exact for data that
 * came from a 16-bit PNG).
 */
export function scatterDataFromWorld(w: WorldLike, circles: CircleLike[], opts: { quantize?: boolean; copy?: boolean } = {}): ScatterData {
  const m = w.meta;
  const res = m.core.res;
  let heights: Float32Array | Uint16Array = w.heights;
  let hOffset = 0, hScale = 1;
  const okHeights = w.heights.length >= res * res && res >= 2;
  if (!okHeights) heights = new Float32Array(4);
  else if (opts.quantize) {
    const lo = m.core.hMin, span = m.core.hMax - m.core.hMin || 1;
    const q = new Uint16Array(res * res);
    const k = 65535 / span;
    const H = w.heights;
    for (let i = 0; i < q.length; i++) {
      const v = Math.round((H[i] - lo) * k);
      q[i] = v < 0 ? 0 : v > 65535 ? 65535 : v;
    }
    heights = q; hOffset = lo; hScale = span / 65535;
  } else if (opts.copy) heights = new Float32Array(w.heights);
  const mapRes = m.maps.res;
  const mapsOk = w.masks.length >= mapRes * mapRes * 4;
  const cp = (a: Uint8Array) => (opts.copy || opts.quantize ? new Uint8Array(a) : a);
  const lakes = new Float32Array(m.lakes.length * 5);
  m.lakes.forEach((l, i) => { lakes.set([l.bounds[0], l.bounds[1], l.bounds[2], l.bounds[3], l.level], i * 5); });
  return {
    coreMin: m.core.min, coreSize: m.core.size, heightRes: okHeights ? res : 2, heights, hOffset, hScale,
    mapRes: mapsOk ? mapRes : 0, masks: mapsOk ? cp(w.masks) : new Uint8Array(0),
    splat0: mapsOk && w.splat0.length >= mapRes * mapRes * 4 ? cp(w.splat0) : new Uint8Array(0),
    splat1: mapsOk && w.splat1.length >= mapRes * mapRes * 4 ? cp(w.splat1) : new Uint8Array(0),
    lakes,
    keepOut: buildKeepOut(m.core.min, m.core.size, w.roads.roads, m.rivers ?? [], circles),
    regionRes: 256,
    regions: buildRegionGrid(m.core.min, m.core.size, m.regions ?? [], 256),
  };
}

/** Typed arrays inside ScatterData (for postMessage transfer lists). */
export function transferables(d: ScatterData): ArrayBuffer[] {
  const list = [d.heights, d.masks, d.splat0, d.splat1, d.lakes, d.regions, d.keepOut.shapes, d.keepOut.kinds, d.keepOut.cellStart, d.keepOut.cellItems];
  const seen = new Set<ArrayBuffer>();
  for (const a of list) if (a.buffer instanceof ArrayBuffer && a.buffer.byteLength) seen.add(a.buffer);
  return [...seen];
}
