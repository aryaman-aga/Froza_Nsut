import { describe, expect, it } from 'vitest';
import {
  LodSelector, NODE_STRIDE, buildGridMesh, buildHeightBounds, buildNormalRG, lodDistance, makeLodConfig, morphFactor,
  morphGrid, sampleHeight, type LodConfig,
} from '../src/world/terrainLod';

/** Synthetic mountains: steep ridges up to ~1800 m on a 2 m-ish grid (deterministic). */
function synthHeights(res: number, size: number): Float32Array {
  const h = new Float32Array(res * res);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = (i + 0.5) / res * size, z = (j + 0.5) / res * size;
      const r = Math.hypot(x - size / 2, z - size / 2) / (size / 2);
      const ridge = Math.abs(Math.sin(x * 0.0021) * Math.cos(z * 0.0017));
      h[j * res + i] = 1800 * Math.min(1, r * r) * (0.4 + 0.6 * ridge) + 40 * Math.sin(x * 0.03) * Math.sin(z * 0.025);
    }
  }
  return h;
}

const SIZE = 4096, RES = 1024, MIN = -2048;
const heights = synthHeights(RES, SIZE);

function config(lodScale = 1): LodConfig {
  return makeLodConfig({ min: MIN, size: SIZE, leafSize: 32, gridN: 32, lodScale });
}

/** Rasterize selected nodes into a leaf-resolution grid of levels (−1 = uncovered; counts overlaps). */
function rasterize(cfg: LodConfig, data: Float32Array, count: number) {
  const n = 2 ** (cfg.levels - 1);
  const level = new Int8Array(n * n).fill(-1);
  const hits = new Uint8Array(n * n);
  for (let k = 0; k < count; k++) {
    const o = k * NODE_STRIDE;
    const ix = Math.round((data[o] - cfg.min) / cfg.leafSize), iz = Math.round((data[o + 1] - cfg.min) / cfg.leafSize);
    const w = Math.round(data[o + 2] / cfg.leafSize);
    for (let z = iz; z < iz + w; z++) for (let x = ix; x < ix + w; x++) { level[z * n + x] = data[o + 3]; hits[z * n + x]++; }
  }
  return { n, level, hits };
}

const cameras: [number, number, number][] = [
  [0, 30, 0], [-1500, 1700, 900], [1900, 600, -1900], [300, 3000, 200], [-2000, 2200, -2000], [1200, 40, 1100],
  [0, 9000, 0], [-700, 1500, 1600],
];

describe('terrain LOD', () => {
  for (const lodScale of [0.75, 1, 1.5]) {
    it(`quadtree selection: neighbours differ by at most one level (lodScale ${lodScale})`, () => {
      const cfg = config(lodScale);
      const sel = new LodSelector(cfg, buildHeightBounds(cfg, heights, RES, 0, 2000));
      for (const [cx, hc, cz] of cameras) {
        const count = sel.select(cx, hc, cz);
        const { n, level } = rasterize(cfg, sel.selection.data, count);
        let worst = 0;
        for (let z = 0; z < n; z++) {
          for (let x = 0; x < n; x++) {
            const l = level[z * n + x];
            if (x + 1 < n) worst = Math.max(worst, Math.abs(l - level[z * n + x + 1]));
            if (z + 1 < n) worst = Math.max(worst, Math.abs(l - level[(z + 1) * n + x]));
          }
        }
        expect(worst, `camera ${cx},${hc},${cz}`).toBeLessThanOrEqual(1);
      }
    });
  }

  it('tile set covers the core square without gaps', () => {
    const cfg = config();
    const sel = new LodSelector(cfg, buildHeightBounds(cfg, heights, RES, 0, 2000));
    for (const [cx, cy, cz] of cameras) {
      const count = sel.select(cx, cy, cz);
      const { hits } = rasterize(cfg, sel.selection.data, count);
      let area = 0;
      for (let k = 0; k < count; k++) area += sel.selection.data[k * NODE_STRIDE + 2] ** 2;
      expect(area).toBeCloseTo(SIZE * SIZE, 3);
      expect(hits.every((h) => h === 1)).toBe(true);
    }
  });

  it('region exclusion leaves exactly the excluded square uncovered', () => {
    const cfg = makeLodConfig({ min: -16384, size: 32768, leafSize: 1024, gridN: 32 });
    const bounds = buildHeightBounds(cfg, new Float32Array(4), 2, 0, 2000);
    const sel = new LodSelector(cfg, bounds);
    const region = (x0: number, z0: number, s: number): 0 | 1 | 2 => {
      const inside = x0 >= -4096 && z0 >= -4096 && x0 + s <= 4096 && z0 + s <= 4096;
      if (inside) return 1;
      const overlap = x0 < 4096 && x0 + s > -4096 && z0 < 4096 && z0 + s > -4096;
      return overlap ? 2 : 0;
    };
    const count = sel.select(100, 500, -200, { region });
    let area = 0;
    for (let k = 0; k < count; k++) {
      const o = k * NODE_STRIDE;
      const x0 = sel.selection.data[o], z0 = sel.selection.data[o + 1], s = sel.selection.data[o + 2];
      expect(region(x0, z0, s)).toBe(0);
      area += s * s;
    }
    expect(area).toBeCloseTo(32768 ** 2 - 8192 ** 2, 0);
  });

  it('morph factor is continuous across range boundaries (shared edges are watertight)', () => {
    for (const lodScale of [0.75, 1]) {
      const cfg = config(lodScale);
      const sel = new LodSelector(cfg, buildHeightBounds(cfg, heights, RES, 0, 2000));
      // morphFactor itself is continuous in distance.
      for (let L = 0; L < cfg.levels - 1; L++) {
        let prev = morphFactor(cfg, L, 0);
        for (let d = 0; d < cfg.ranges[L] * 1.5; d += cfg.ranges[L] / 2000) {
          const k = morphFactor(cfg, L, d);
          expect(Math.abs(k - prev)).toBeLessThan(0.02);
          prev = k;
        }
        expect(morphFactor(cfg, L, cfg.ranges[L])).toBe(1);
      }
      const N = cfg.gridN;
      let checked = 0;
      for (const [cx, hc, cz] of cameras) {
        const count = sel.select(cx, hc, cz);
        const d = sel.selection.data;
        // World-space morphed vertex (x, z) of node k at grid (gx, gz), as the vertex shader computes it.
        const vertex = (k: number, gx: number, gz: number): [number, number] => {
          const o = k * NODE_STRIDE, x0 = d[o], z0 = d[o + 1], s = d[o + 2], L = d[o + 3];
          const px = x0 + gx * s, pz = z0 + gz * s;
          const kk = morphFactor(cfg, L, lodDistance(px - cx, pz - cz, hc));
          return [x0 + morphGrid(gx, N, kk) * s, z0 + morphGrid(gz, N, kk) * s];
        };
        // For every pair (fine, coarse) sharing an edge, every fine edge vertex must land on a coarse edge vertex.
        for (let a = 0; a < count; a++) {
          for (let b = 0; b < count; b++) {
            const oa = a * NODE_STRIDE, ob = b * NODE_STRIDE;
            if (d[ob + 3] !== d[oa + 3] + 1) continue;
            const ax0 = d[oa], az0 = d[oa + 1], as = d[oa + 2], bx0 = d[ob], bz0 = d[ob + 1], bs = d[ob + 2];
            // Shared vertical edge (a's east = b's west or a's west = b's east) or horizontal edge.
            const edges: { aFixed: [number, number] | null; bFixed: number; vertical: boolean }[] = [];
            const zOverlap = az0 >= bz0 && az0 + as <= bz0 + bs, xOverlap = ax0 >= bx0 && ax0 + as <= bx0 + bs;
            if (zOverlap && Math.abs(ax0 + as - bx0) < 1e-6) edges.push({ aFixed: [1, 0], bFixed: 0, vertical: true });
            if (zOverlap && Math.abs(ax0 - (bx0 + bs)) < 1e-6) edges.push({ aFixed: [0, 0], bFixed: 1, vertical: true });
            if (xOverlap && Math.abs(az0 + as - bz0) < 1e-6) edges.push({ aFixed: [0, 1], bFixed: 0, vertical: false });
            if (xOverlap && Math.abs(az0 - (bz0 + bs)) < 1e-6) edges.push({ aFixed: [0, 0], bFixed: 1, vertical: false });
            for (const e of edges) {
              const coarse: [number, number][] = [];
              for (let t = 0; t <= N; t++) coarse.push(e.vertical ? vertex(b, e.bFixed, t / N) : vertex(b, t / N, e.bFixed));
              for (let t = 0; t <= N; t++) {
                const g = t / N;
                const fixed = e.vertical ? e.aFixed![0] : e.aFixed![1];
                const [fx, fz] = e.vertical ? vertex(a, fixed, g) : vertex(a, g, fixed);
                const best = Math.min(...coarse.map(([x, z]) => Math.hypot(x - fx, z - fz)));
                expect(best, `fine node ${a} level ${d[oa + 3]} vs ${b}`).toBeLessThan(1e-3);
                checked++;
              }
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(100);
    }
  });

  it('grid mesh has the expected size and valid indices', () => {
    const g = buildGridMesh(32);
    expect(g.positions.length / 3).toBe(33 * 33 + 4 * 33);
    const vc = g.positions.length / 3;
    expect(g.indices.length).toBe((32 * 32 * 2 + 4 * 32 * 2) * 3);
    for (const i of g.indices) expect(i).toBeLessThan(vc);
    // Surface triangles face up (CCW seen from +Y with x east, z south => cross(e1, e2).y > 0).
    for (let t = 0; t < 32 * 32 * 2; t++) {
      const [a, b, c] = [g.indices[3 * t], g.indices[3 * t + 1], g.indices[3 * t + 2]];
      const ax = g.positions[3 * a], az = g.positions[3 * a + 2];
      const e1x = g.positions[3 * b] - ax, e1z = g.positions[3 * b + 2] - az;
      const e2x = g.positions[3 * c] - ax, e2z = g.positions[3 * c + 2] - az;
      expect(e1z * e2x - e1x * e2z).toBeGreaterThan(0);
    }
  });

  it('sampleHeight hits texel centres and interpolates bilinearly; normals point up', () => {
    const res = 4, h = new Float32Array([0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3]);
    // texel i centre at x = min + (i + 0.5) * size/res; size 8 => spacing 2, min 0
    expect(sampleHeight(h, res, 0, 8, 1, 1)).toBeCloseTo(0);
    expect(sampleHeight(h, res, 0, 8, 3, 5)).toBeCloseTo(1);
    expect(sampleHeight(h, res, 0, 8, 4, 5)).toBeCloseTo(1.5);
    const n = buildNormalRG(h, res, 2);
    // slope dh/dx = 0.5 => normal x = -0.5/sqrt(1.25) => encoded < 128; z component flat => 128
    expect(n[2 * 5]).toBeLessThan(128);
    expect(Math.abs(n[2 * 5 + 1] - 128)).toBeLessThanOrEqual(1);
  });
});
