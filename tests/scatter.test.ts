import { describe, expect, it } from 'vitest';
import {
  MAIN_CELL, STRIDE, scatterCell, scatterDataFromWorld, keepOutDistance, heightAt, roadHalfFootprint,
  type ScatterData, type WorldLike,
} from '../src/vegetation/scatter';
import { SPECIES, SPECIES_INDEX, canopyProbability, createEnv } from '../src/vegetation/species';

/** Synthetic world: 1024 m square, 2 m heights, 4 m maps. Callbacks define heights and masks. */
function synthWorld(opts: {
  height?: (x: number, z: number) => number;
  forest?: (x: number, z: number) => number;
  allowed?: (x: number, z: number) => number;
  layers?: (x: number, z: number) => number[];
  roads?: { samples: number[]; width: number; shoulder: number }[];
  regions?: { id: string; name: string; polygon: [number, number][] }[];
}): WorldLike {
  const min = -512, size = 1024, res = 512, mapRes = 256;
  const heights = new Float32Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = min + (i + 0.5) * size / res, z = min + (j + 0.5) * size / res;
    heights[j * res + i] = opts.height ? opts.height(x, z) : 100;
  }
  const masks = new Uint8Array(mapRes * mapRes * 4), splat0 = new Uint8Array(mapRes * mapRes * 4), splat1 = new Uint8Array(mapRes * mapRes * 4);
  for (let j = 0; j < mapRes; j++) for (let i = 0; i < mapRes; i++) {
    const x = min + (i + 0.5) * size / mapRes, z = min + (j + 0.5) * size / mapRes;
    const o = (j * mapRes + i) * 4;
    masks[o] = Math.round(255 * (opts.forest ? opts.forest(x, z) : 1));
    masks[o + 1] = 80; masks[o + 2] = 128;
    masks[o + 3] = Math.round(255 * (opts.allowed ? opts.allowed(x, z) : 1));
    const l = opts.layers ? opts.layers(x, z) : [0.3, 0.7, 0, 0, 0, 0, 0, 0];
    for (let c = 0; c < 4; c++) { splat0[o + c] = Math.round(255 * l[c]); splat1[o + c] = Math.round(255 * l[c + 4]); }
  }
  return {
    meta: {
      core: { min, size, res, hMin: -100, hMax: 2400 }, maps: { res: mapRes }, lakes: [], rivers: [],
      regions: opts.regions ?? [],
    },
    heights, masks, splat0, splat1,
    roads: { roads: (opts.roads ?? []).map((r) => ({ ...r, samples: new Float32Array(r.samples) })) },
  };
}

function scatterArea(d: ScatterData, density = 1, c0 = -8, c1 = 7): Float32Array[] {
  const out: Float32Array[] = [];
  for (let cz = c0; cz <= c1; cz++) for (let cx = c0; cx <= c1; cx++) out.push(scatterCell(d, 'main', cx, cz, { density }));
  return out;
}

function* instances(cells: Float32Array[]) {
  for (const c of cells) for (let i = 0; i < c.length; i += STRIDE) {
    yield { sp: c[i], x: c[i + 1], y: c[i + 2], z: c[i + 3], scale: c[i + 4], q: [c[i + 5], c[i + 6], c[i + 7], c[i + 8]], r: c[i + 9] };
  }
}

const isTree = (sp: number) => SPECIES[sp].kind === 'tree';

describe('vegetation scatter', () => {
  it('scatter is deterministic per cell', () => {
    const w = synthWorld({ height: (x, z) => 300 + 0.05 * x + 20 * Math.sin(z / 40), forest: (x) => (x > 0 ? 1 : 0.4) });
    const d = scatterDataFromWorld(w, []);
    const a = scatterCell(d, 'main', 2, -3, { density: 1 });
    // Evaluate other cells in between: the result must not depend on order or history.
    scatterCell(d, 'main', -1, 1, { density: 1 });
    scatterCell(d, 'ground', 0, 0, { density: 1 });
    const b = scatterCell(d, 'main', 2, -3, { density: 1 });
    expect(a.length).toBeGreaterThan(STRIDE * 20);
    expect(Array.from(b)).toEqual(Array.from(a));
    // A quantized copy (as sent to the worker) gives the same placements.
    const dq = scatterDataFromWorld(w, [], { quantize: true });
    const c = scatterCell(dq, 'main', 2, -3, { density: 1 });
    expect(c.length).toBe(a.length);
    for (let i = 0; i < a.length; i++) expect(Math.abs(c[i] - a[i])).toBeLessThan(0.02);
    // Every instance stays inside its cell and has a unit quaternion and finite values.
    for (const it of instances([a])) {
      expect(it.x).toBeGreaterThanOrEqual(2 * MAIN_CELL); expect(it.x).toBeLessThan(3 * MAIN_CELL);
      expect(it.z).toBeGreaterThanOrEqual(-3 * MAIN_CELL); expect(it.z).toBeLessThan(-2 * MAIN_CELL);
      expect(Math.hypot(...it.q)).toBeCloseTo(1, 4);
      expect(Number.isFinite(it.y) && it.scale > 0).toBe(true);
    }
  });

  it('no instances where masks A = 0 or on road footprints', () => {
    // Allowed only for x > -100; a road crossing diagonally; dense forest everywhere.
    const road = { samples: [] as number[], width: 7, shoulder: 0.8 };
    for (let s = -700; s <= 700; s += 2) road.samples.push(s, 100, s * 0.6 + 40, 0);
    const w = synthWorld({ allowed: (x) => (x > -100 ? 1 : 0), roads: [road] });
    const d = scatterDataFromWorld(w, [{ x: 200, z: -200, r: 12 }]);
    const cells = scatterArea(d, 1);
    let n = 0;
    const hw = roadHalfFootprint(road);
    for (const it of instances(cells)) {
      n++;
      // A = 0 texels: x < -100 (texel centres every 4 m): nothing left of -100 minus one texel.
      expect(it.x).toBeGreaterThan(-104);
      // Distance to the road centreline (z = 0.6x + 40) beyond the footprint.
      const dist = Math.abs(0.6 * it.x - it.z + 40) / Math.hypot(0.6, 1);
      expect(dist).toBeGreaterThan(hw);
      // Building circle.
      expect(Math.hypot(it.x - 200, it.z + 200)).toBeGreaterThan(12);
    }
    expect(n).toBeGreaterThan(1000);
    expect(keepOutDistance(d.keepOut, 0, 40)).toBeLessThan(0);
  });

  it('density follows the forest mask', () => {
    // Forest density ramps from 0 (x = -512) to 1 (x = 512).
    const w = synthWorld({ forest: (x) => Math.max(0, Math.min(1, (x + 512) / 1024)), layers: () => [0.5, 0.5, 0, 0, 0, 0, 0, 0] });
    const d = scatterDataFromWorld(w, []);
    const bins = new Array(8).fill(0);
    for (const it of instances(scatterArea(d, 1))) if (isTree(it.sp)) bins[Math.min(7, Math.floor((it.x + 512) / 128))]++;
    for (let i = 1; i < 8; i++) expect(bins[i]).toBeGreaterThanOrEqual(bins[i - 1] * 0.95);
    expect(bins[7]).toBeGreaterThan(5 * Math.max(1, bins[0]));
    // Dense forest: ~250-400 canopy trees per hectare at full density.
    const perHa = bins[7] / (128 * 1024 / 10000);
    expect(perHa).toBeGreaterThan(200);
    expect(perHa).toBeLessThan(450);
    // Lower quality density thins the forest but keeps it a forest.
    let low = 0;
    for (const it of instances(scatterArea(d, 0.45))) if (isTree(it.sp) && it.x >= 384) low++;
    expect(low).toBeLessThan(bins[7]);
    expect(low).toBeGreaterThan(bins[7] * 0.55);
    // Probability is 0 without forest away from meadows, and rises with the mask.
    const e = createEnv();
    e.w[0] = 0; e.w[1] = 1; e.forest = 0; e.h = 400;
    expect(canopyProbability(e)).toBe(0);
    e.forest = 0.5; const p5 = canopyProbability(e);
    e.forest = 1; const p10 = canopyProbability(e);
    expect(p10).toBeGreaterThan(p5);
  });

  it('species respect altitude bands', () => {
    // Heights from 0 m (north edge) to 1900 m (south edge); forest everywhere.
    const w = synthWorld({ height: (_x, z) => ((z + 512) / 1024) * 1900, layers: () => [0.35, 0.55, 0.1, 0, 0, 0, 0, 0] });
    const d = scatterDataFromWorld(w, []);
    const seen = new Set<string>();
    for (const it of instances(scatterArea(d, 1))) {
      const def = SPECIES[it.sp];
      seen.add(def.id);
      if (def.kind !== 'tree' && def.kind !== 'young') continue;
      const h = heightAt(d, it.x, it.z);
      expect(h).toBeGreaterThanOrEqual(def.alt[0] - 1);
      expect(h).toBeLessThanOrEqual(def.alt[3] + 1);
    }
    for (const id of ['tree_fir', 'tree_pine', 'tree_larch', 'tree_beech', 'tree_birch']) expect(seen.has(id)).toBe(true);
    // Larch is a treeline species, beech a valley species.
    expect(SPECIES[SPECIES_INDEX.tree_larch].alt[0]).toBeGreaterThan(600);
    expect(SPECIES[SPECIES_INDEX.tree_beech].alt[3]).toBeLessThan(1000);
  });

  it('trees are grounded on slopes (base at or below the terrain under the footprint)', () => {
    const w = synthWorld({ height: (x, z) => 400 + 0.7 * x + 15 * Math.sin(z / 25) });
    const d = scatterDataFromWorld(w, []);
    for (const it of instances(scatterArea(d, 1, -2, 1))) {
      const def = SPECIES[it.sp];
      const r = def.footprint * it.scale;
      const lowest = Math.min(heightAt(d, it.x, it.z), heightAt(d, it.x + r, it.z), heightAt(d, it.x - r, it.z), heightAt(d, it.x, it.z + r), heightAt(d, it.x, it.z - r));
      expect(it.y).toBeLessThanOrEqual(lowest + 1e-3);
      expect(it.y).toBeGreaterThan(lowest - 3 * it.scale);
    }
  });
});
