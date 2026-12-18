import { describe, expect, it } from 'vitest';
import type { RoadData, RoadNode } from '../src/core/contracts';
import { createRoadGraph, GpsNavigator } from '../src/gameplay/routing';

/** Straight road sampled every ~2 m from a to b (flat, y = 0). */
function road(id: number, a: [number, number], b: [number, number], startNode: number, endNode: number): RoadData {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(2, Math.round(len / 2) + 1);
  const samples = new Float32Array(n * 4);
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    samples[i * 4] = a[0] + (b[0] - a[0]) * t;
    samples[i * 4 + 2] = a[1] + (b[1] - a[1]) * t;
    s[i] = len * t;
  }
  return {
    id, name: `road ${id}`, kind: 'asphalt', width: 7, shoulder: 0.8, markings: 'edges', samples, s, length: len,
    bridges: [], barriers: { left: [], right: [] }, startNode, endNode,
  };
}

/**
 * Square A(0,0) B(1000,0) C(1000,1000) D(0,1000) with a diagonal A-C, and a spur from the middle of A-B
 * (x = 500) south to (500, -300) whose junction is not a node of A-B (a T junction found geometrically).
 */
function network() {
  const nodes: RoadNode[] = [
    { id: 0, x: 0, y: 0, z: 0, roads: [0, 3, 4] },
    { id: 1, x: 1000, y: 0, z: 0, roads: [0, 1] },
    { id: 2, x: 1000, y: 0, z: 1000, roads: [1, 2, 4] },
    { id: 3, x: 0, y: 0, z: 1000, roads: [2, 3] },
    { id: 4, x: 500, y: 0, z: 0, roads: [5] },
    { id: 5, x: 500, y: 0, z: -300, roads: [5] },
  ];
  const roads = [
    road(0, [0, 0], [1000, 0], 0, 1),
    road(1, [1000, 0], [1000, 1000], 1, 2),
    road(2, [1000, 1000], [0, 1000], 2, 3),
    road(3, [0, 1000], [0, 0], 3, 0),
    road(4, [0, 0], [1000, 1000], 0, 2),
    road(5, [500, 0], [500, -300], 4, 5),
  ];
  return { roads, nodes, graph: createRoadGraph(roads, nodes) };
}

describe('routing', () => {
  it('shortest path on a synthetic road graph', () => {
    const { graph } = network();
    // A -> C: the diagonal (1414 m) beats A-B-C (2000 m).
    const r1 = graph.route(1, 1, 999, 999);
    expect(r1.roads).toEqual([4]);
    expect(r1.length).toBeGreaterThan(1410);
    expect(r1.length).toBeLessThan(1418);
    // From x = 900 on A-B to z = 100 on B-C: through B, 200 m.
    const r2 = graph.route(900, 3, 1003, 100);
    expect(r2.roads).toEqual([0, 1]);
    expect(r2.length).toBeCloseTo(200, 0);
    // From the end of the spur to B: up the spur, then along A-B through the T junction: 300 + 500 m.
    const r3 = graph.route(500, -300, 1000, 0);
    expect(r3.roads).toEqual([5, 0]);
    expect(r3.length).toBeCloseTo(800, 0);
    // Polyline follows the road: every point lies on a road (y = 0 plane, on one of the lines).
    for (let i = 0; i < r3.points.length; i += 2) {
      const x = r3.points[i], z = r3.points[i + 1];
      expect(Math.abs(x - 500) < 0.01 || Math.abs(z) < 0.01).toBe(true);
    }
  });

  it('route starts and ends at the projected points', () => {
    const { graph } = network();
    // Car 5 m south of A-B at x = 300; waypoint 6 m west of D-A at z = 600.
    const r = graph.route(300, -5, -6, 600);
    const n = r.points.length / 2;
    expect(r.points[0]).toBeCloseTo(300, 3);
    expect(r.points[1]).toBeCloseTo(0, 3);
    expect(r.points[(n - 1) * 2]).toBeCloseTo(0, 3);
    expect(r.points[(n - 1) * 2 + 1]).toBeCloseTo(600, 3);
    expect(r.length).toBeCloseTo(900, 0); // 300 to A, then 600 up D-A
    expect(r.from?.road).toBe(0);
    expect(r.to?.road).toBe(3);
    // Cumulative lengths are monotonic and end at the total.
    for (let i = 1; i < n; i++) expect(r.cum[i]).toBeGreaterThanOrEqual(r.cum[i - 1]);
    expect(r.cum[n - 1]).toBeCloseTo(r.length, 3);
  });

  it('falls back to a straight line without roads', () => {
    const g = createRoadGraph([], []);
    const r = g.route(0, 0, 30, 40);
    expect(Array.from(r.points)).toEqual([0, 0, 30, 40]);
    expect(r.length).toBeCloseTo(50, 5);
  });

  it('reroute when off route', () => {
    const { graph } = network();
    const nav = new GpsNavigator(graph, 30, 1.0, 20);
    const route = nav.setTarget(1000, 500, 100, 0, 0);
    expect(route.length).toBeCloseTo(1400, 0); // along A-B then up B-C
    // On the line: no reroute, progress advances.
    expect(nav.update(500, 2, 0.5)).toBe('none');
    expect(nav.remaining).toBeCloseTo(1000, -1);
    // 45 m off the line, but the rate limit (1 s since the last route) holds.
    expect(nav.update(500, 45, 0.8)).toBe('none');
    // Far off the line (near the diagonal now): reroutes from the new position.
    expect(nav.update(500, 400, 2.0)).toBe('rerouted');
    expect(nav.reroutes).toBe(1);
    const r2 = nav.route!;
    expect(r2.from?.road).toBe(4); // the diagonal is the nearest road from (500, 400)
    expect(Math.hypot(r2.points[0] - 450, r2.points[1] - 450)).toBeLessThan(1);
    // Arriving.
    expect(nav.update(1000, 495, 3.0)).toBe('arrived');
  });
});
