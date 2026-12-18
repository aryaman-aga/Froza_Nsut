import { describe, expect, it } from 'vitest';
import type { RoadData, RoadNode } from '../src/core/contracts';
import { COLUMNS, buildRoadChunks, columnOffsets, processJunctions } from '../src/world/roadMesh';

/** A synthetic road: a gentle S-curve with grade and bank, sampled every 2 m. */
function makeRoad(id: number, n: number, opts: Partial<RoadData> & { x0?: number; z0?: number; dir?: number; curve?: number; grade?: number } = {}): RoadData {
  const samples = new Float32Array(n * 4);
  const s = new Float32Array(n);
  let x = opts.x0 ?? 0, z = opts.z0 ?? 0, h = opts.dir ?? 0, y = 10;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      h += (opts.curve ?? 0.004) * Math.sin(i * 0.01);
      x += Math.sin(h) * 2; z += Math.cos(h) * 2;
      y += (opts.grade ?? 0.05) * 2;
      s[i] = s[i - 1] + 2;
    }
    samples[i * 4] = x; samples[i * 4 + 1] = y; samples[i * 4 + 2] = z; samples[i * 4 + 3] = 0.04 * Math.sin(i * 0.02);
  }
  return {
    id, name: `r${id}`, kind: opts.kind ?? 'asphalt', width: opts.width ?? 7, shoulder: opts.shoulder ?? 0.8,
    markings: 'center_dashed+edges', samples, s, length: s[n - 1], bridges: opts.bridges ?? [],
    barriers: { left: [], right: [] }, startNode: opts.startNode ?? -1, endNode: opts.endNode ?? -1,
  };
}

describe('road mesh', () => {
  it('ribbon has the expected vertex count and no NaN', () => {
    const road = makeRoad(1, 501);
    const chunks = buildRoadChunks(road);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    let samples = 0;
    for (const c of chunks) {
      expect(c.positions.length).toBe(c.sampleCount * COLUMNS * 3);
      expect(c.indices.length).toBe((c.sampleCount - 1) * (COLUMNS - 1) * 6);
      for (const arr of [c.positions, c.normals, c.forward, c.road]) for (const v of arr) expect(Number.isFinite(v)).toBe(true);
      for (const i of c.indices) expect(i).toBeLessThan(c.sampleCount * COLUMNS);
      // Every triangle faces up.
      for (let t = 0; t < c.indices.length; t += 3) {
        const [a, b, d] = [c.indices[t], c.indices[t + 1], c.indices[t + 2]];
        const P = c.positions;
        const e1 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
        const e2 = [P[d * 3] - P[a * 3], P[d * 3 + 1] - P[a * 3 + 1], P[d * 3 + 2] - P[a * 3 + 2]];
        expect(e1[2] * e2[0] - e1[0] * e2[2]).toBeGreaterThan(0);
      }
      samples += c.sampleCount;
    }
    expect(samples).toBe(501 + chunks.length - 1); // boundary samples are shared
  });

  it('surface heights equal y + bank·u', () => {
    const road = makeRoad(2, 220);
    const cols = columnOffsets(road);
    for (const c of buildRoadChunks(road)) {
      for (let k = 0; k < c.sampleCount; k++) {
        const i = c.firstSample + k;
        const y = road.samples[i * 4 + 1], bank = road.samples[i * 4 + 3];
        for (let col = 1; col < COLUMNS - 1; col++) {
          const v = k * COLUMNS + col;
          expect(c.road[v * 4]).toBeCloseTo(cols[col], 5);
          expect(c.positions[v * 3 + 1]).toBeCloseTo(y + bank * cols[col], 4);
          // And the vertex sits at u along R = (−tz, 0, tx) from the centreline.
        }
        // Skirts drop below the shoulder edge.
        expect(c.positions[(k * COLUMNS) * 3 + 1]).toBeLessThan(y + bank * cols[1] - 0.3);
      }
    }
  });

  it('chunks are contiguous in v', () => {
    const road = makeRoad(3, 700);
    const chunks = buildRoadChunks(road, null, { chunkLength: 200 });
    expect(chunks[0].v0).toBe(0);
    expect(chunks[chunks.length - 1].v1).toBeCloseTo(road.length, 4);
    for (let k = 1; k < chunks.length; k++) {
      expect(chunks[k].v0).toBe(chunks[k - 1].v1);
      expect(chunks[k].firstSample).toBe(chunks[k - 1].firstSample + chunks[k - 1].sampleCount - 1);
      expect(chunks[k - 1].v1 - chunks[k - 1].v0).toBeGreaterThanOrEqual(198);
      expect(chunks[k - 1].v1 - chunks[k - 1].v0).toBeLessThanOrEqual(260);
    }
    // v increases monotonically inside each chunk along the centre columns.
    for (const c of chunks) for (let k = 1; k < c.sampleCount; k++) expect(c.road[(k * COLUMNS + 2) * 4 + 1]).toBeGreaterThan(c.road[((k - 1) * COLUMNS + 2) * 4 + 1]);
  });

  it('bridge decks have no hanging skirts', () => {
    const road = makeRoad(4, 100, { bridges: [[40, 120]] });
    const [c] = buildRoadChunks(road);
    const k = 40; // s = 80 m, on the deck
    const y = road.samples[k * 4 + 1], bank = road.samples[k * 4 + 3];
    const cols = columnOffsets(road);
    expect(c.positions[(k * COLUMNS) * 3 + 1]).toBeCloseTo(y + bank * cols[1], 4);
    expect(c.road[(k * COLUMNS) * 4 + 2]).toBe(0);
  });

  it('junctions: the minor road ducks under the major road and loses its markings there', () => {
    // Major road along +z through the node at (0, 0, 200) split into two roads; minor road leaves towards +x.
    const a = makeRoad(10, 101, { curve: 0, grade: 0, endNode: 0 });
    const b = makeRoad(11, 101, { curve: 0, grade: 0, z0: 200, startNode: 0 });
    const m = makeRoad(12, 60, { curve: 0, grade: 0.08, x0: 0, z0: 200, dir: Math.PI / 2, width: 5, shoulder: 0.5, kind: 'gravel', startNode: 0 });
    for (const r of [a, b, m]) for (let i = 0; i < r.samples.length / 4; i++) { r.samples[i * 4 + 1] = i * (r === m ? 0.16 : 0) + 10; r.samples[i * 4 + 3] = 0; }
    const nodes: RoadNode[] = [{ id: 0, x: 0, y: 10, z: 200, roads: [10, 11, 12] }];
    const infos = processJunctions([a, b, m], nodes);
    expect(infos[0].heightOverride).toBeNull();
    expect(infos[1].heightOverride).toBeNull();
    const mi = infos[2];
    expect(mi.marks[0]).toBe(0);
    expect(mi.marks[30]).toBe(7);
    expect(mi.heightOverride).not.toBeNull();
    // Inside the major footprint every overridden vertex is below the major surface (y = 10).
    for (let i = 0; i < 6; i++) for (let col = 0; col < COLUMNS; col++) {
      const h = mi.heightOverride![i * COLUMNS + col];
      if (!Number.isNaN(h)) expect(h).toBeLessThanOrEqual(10 - 0.03);
    }
    const chunks = buildRoadChunks(m, mi);
    for (const v of chunks[0].positions) expect(Number.isFinite(v)).toBe(true);
  });
});
