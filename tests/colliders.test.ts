/** Task 2: static collider grid (circles, oriented boxes, thick segments). */
import { describe, expect, it } from 'vitest';
import type { Collider } from '../src/core/contracts';
import { createColliderWorld } from '../src/world/colliders';

function ids(w: ReturnType<typeof createColliderWorld>, x: number, z: number, r: number): number[] {
  const out: number[] = [];
  w.query(x, z, r, (_c, id) => { out.push(id); });
  return out.sort((a, b) => a - b);
}

describe('colliders', () => {
  it('query finds overlapping circle/box/segment colliders and nothing far away', () => {
    const w = createColliderWorld(16);
    const circle = w.add({ kind: 'circle', x: 10, z: 10, r: 0.5, y0: 0, y1: 8 });
    const box = w.add({ kind: 'box', x: 50, z: 0, hx: 2, hz: 1, rot: Math.PI / 4, y0: 0, y1: 6 });
    const seg = w.add({ kind: 'segment', x0: -30, z0: -30, x1: -10, z1: -30, r: 0.2, y0: 0, y1: 0.8 });
    expect(w.count).toBe(3);
    expect(new Set([circle, box, seg]).size).toBe(3);

    expect(ids(w, 10.8, 10, 0.5)).toEqual([circle]); // 0.8 < 0.5 + 0.5
    expect(ids(w, 11.2, 10, 0.5)).toEqual([]); // 1.2 > 1.0
    expect(ids(w, 0, 0, 1)).toEqual([]);
    expect(ids(w, -20, -29, 1)).toEqual([seg]); // 1 < 1 + 0.2
    expect(ids(w, -20, -28.5, 1)).toEqual([]); // 1.5 > 1.2
    expect(ids(w, -8.9, -30, 1)).toEqual([seg]); // past the end cap: 1.1 < 1.2
    expect(ids(w, -8.7, -30, 1)).toEqual([]);

    // box rotated 45 degrees (heading convention: local +X axis turned by rot about +Y)
    const c = Math.cos(Math.PI / 4), s = Math.sin(Math.PI / 4);
    // along the box's local x axis: half extent 2
    const ax = (d: number) => [50 + c * d, 0 - s * d] as const;
    const [px, pz] = ax(2.4);
    expect(ids(w, px, pz, 0.5)).toEqual([box]); // 0.4 from the face
    const [qx, qz] = ax(2.7);
    expect(ids(w, qx, qz, 0.5)).toEqual([]); // 0.7 from the face
    expect(ids(w, 50, 0, 0.1)).toEqual([box]); // inside
    // the unrotated corner region (52, 1) is outside the rotated box
    expect(ids(w, 52, 1, 0.05)).toEqual([]);

    // y spans are kept as given
    let got: Collider | null = null;
    w.query(10, 10, 0.1, (col) => { got = col; });
    expect(got).toMatchObject({ kind: 'circle', y0: 0, y1: 8 });
    // a large radius finds everything once
    expect(ids(w, 0, 0, 200)).toEqual([circle, box, seg].sort((a, b) => a - b));
  });

  it('no duplicates across cells', () => {
    const w = createColliderWorld(4);
    const big = w.add({ kind: 'box', x: 0, z: 0, hx: 30, hz: 20, rot: 0.3, y0: 0, y1: 10 });
    const wall = w.add({ kind: 'segment', x0: -100, z0: 50, x1: 100, z1: 60, r: 0.3, y0: 0, y1: 1 });
    const tree = w.add({ kind: 'circle', x: 7.99, z: 8.01, r: 3, y0: 0, y1: 20 });
    const seen = new Map<number, number>();
    for (let k = 0; k < 3; k++) {
      seen.clear();
      w.query(0, 20, 120, (_c, id) => { seen.set(id, (seen.get(id) ?? 0) + 1); });
      expect([...seen.keys()].sort((a, b) => a - b)).toEqual([big, wall, tree].sort((a, b) => a - b));
      for (const n of seen.values()) expect(n).toBe(1);
    }
    // nested query from inside the callback still reports each collider once per query
    let outer = 0, inner = 0;
    w.query(0, 0, 50, () => {
      outer++;
      w.query(7.99, 8.01, 1, () => { inner++; });
    });
    expect(outer).toBe(2); // box and tree (the wall is 50+ m away)
    expect(inner).toBe(4); // box and tree, each of the 2 inner queries
  });

  it('remove works', () => {
    const w = createColliderWorld();
    const a = w.add({ kind: 'circle', x: 0, z: 0, r: 1, y0: 0, y1: 1 });
    const b = w.add({ kind: 'circle', x: 1, z: 0, r: 1, y0: 0, y1: 1 });
    const c = w.add({ kind: 'segment', x0: -40, z0: 0, x1: 40, z1: 0, r: 0.2, y0: 0, y1: 1 });
    expect(ids(w, 0, 0, 1)).toEqual([a, b, c]);
    w.remove(b);
    expect(w.count).toBe(2);
    expect(ids(w, 0, 0, 1)).toEqual([a, c]);
    w.remove(c);
    w.remove(c); // twice is harmless
    w.remove(12345); // unknown ids too
    expect(ids(w, 30, 0, 1)).toEqual([]);
    expect(w.count).toBe(1);
    const d = w.add({ kind: 'box', x: 30, z: 0, hx: 1, hz: 1, rot: 0, y0: 0, y1: 2 });
    expect(ids(w, 30, 0, 1)).toEqual([d]);
    expect(ids(w, 0, 0, 1)).toEqual([a]);
    // churn: many adds and removes keep the structure consistent
    const live = new Map<number, number>();
    for (let k = 0; k < 2000; k++) {
      const x = ((k * 7919) % 400) - 200;
      const id = w.add({ kind: 'circle', x, z: 0.5, r: 0.4, y0: 0, y1: 2 });
      live.set(id, x);
      if (k % 3 === 0) { w.remove(id); live.delete(id); }
    }
    expect(w.count).toBe(2 + live.size);
    for (const [id, x] of [...live].slice(0, 50)) expect(ids(w, x, 0.5, 0.01)).toContain(id);
  });

  it('queries do not allocate per call (smoke: 200k queries are fast)', () => {
    const w = createColliderWorld(16);
    for (let k = 0; k < 5000; k++) w.add({ kind: 'circle', x: ((k * 37) % 1000) - 500, z: ((k * 91) % 1000) - 500, r: 0.4, y0: 0, y1: 10 });
    let n = 0;
    const fn = () => { n++; };
    const t0 = performance.now();
    for (let k = 0; k < 200000; k++) w.query(((k * 13) % 1000) - 500, ((k * 29) % 1000) - 500, 3, fn);
    expect(performance.now() - t0).toBeLessThan(400);
    expect(n).toBeGreaterThan(0);
  });
});
