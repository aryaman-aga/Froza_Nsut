/**
 * GPS routing on the road graph (Task 12). Pure logic: no three.js scene, no DOM.
 *
 * The graph's vertices are the road network's nodes plus junction points that lie in the middle of a road
 * (a node listed on a road that isn't one of its end nodes, or a road end that touches another road's
 * interior). Edges run along a road between consecutive vertices on it; cost = arc length. Roads are two-way.
 * A route goes from the car's projection on the nearest road to the waypoint's projection (A*, Euclidean
 * heuristic), and comes back as an xz polyline that follows the road samples.
 */
import type { RoadData, RoadNode } from '../core/contracts';

/** Nearest point on a road centreline. */
export interface RoadPoint {
  road: number;     // index into graph.roads (-1 = none)
  seg: number;      // segment index (between samples seg and seg+1)
  s: number;        // arc length along the road
  x: number;
  y: number;
  z: number;
  dist: number;     // xz distance from the query point
}

export interface GpsRoute {
  /** Polyline, xz pairs, from the start projection to the end projection. */
  points: Float32Array;
  /** Cumulative length at each point (m). */
  cum: Float32Array;
  length: number;
  /** Road indices traversed, in order (consecutive duplicates removed). */
  roads: number[];
  from: RoadPoint | null;
  to: RoadPoint | null;
}

interface Edge { to: number; road: number; s0: number; s1: number; cost: number }
interface Station { s: number; v: number }

export interface RoadGraph {
  readonly roads: RoadData[];
  readonly vertexCount: number;
  /** Vertex positions (x, z pairs) for debugging and tests. */
  readonly vertices: Float32Array;
  /** Nearest road point within maxDist (m, default 2000). Returns null when nothing is that close. */
  project(x: number, z: number, maxDist?: number, out?: RoadPoint): RoadPoint | null;
  /** Shortest route along roads; falls back to a straight line when there are no roads nearby. */
  route(x0: number, z0: number, x1: number, z1: number): GpsRoute;
  /** Point at arc length s along road index r (xz only). */
  pointAt(r: number, s: number, out: { x: number; y: number; z: number }): void;
}

const CELL = 64;

export function emptyRoadPoint(): RoadPoint { return { road: -1, seg: 0, s: 0, x: 0, y: 0, z: 0, dist: Infinity }; }

/** Build the routing graph. `roads` are the world's parsed roads (flat Float32 samples x, y, z, bank + cumulative s). */
export function createRoadGraph(roads: RoadData[], nodes: RoadNode[]): RoadGraph {
  // ---- spatial grid of segments -------------------------------------------------------------
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const r of roads) {
    const n = r.samples.length >> 2;
    for (let i = 0; i < n; i++) {
      const x = r.samples[i * 4], z = r.samples[i * 4 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) { minX = minZ = 0; maxX = maxZ = 1; }
  const gx0 = Math.floor(minX / CELL) - 1, gz0 = Math.floor(minZ / CELL) - 1;
  const gw = Math.floor(maxX / CELL) - gx0 + 2, gh = Math.floor(maxZ / CELL) - gz0 + 2;
  const cells = new Map<number, number[]>(); // cell -> [road, seg, road, seg, ...]
  const cellKey = (cx: number, cz: number) => (cz - gz0) * gw + (cx - gx0);
  roads.forEach((r, ri) => {
    const n = r.samples.length >> 2;
    for (let i = 0; i + 1 < n; i++) {
      const ax = r.samples[i * 4], az = r.samples[i * 4 + 2], bx = r.samples[i * 4 + 4], bz = r.samples[i * 4 + 6];
      const cx0 = Math.floor(Math.min(ax, bx) / CELL), cx1 = Math.floor(Math.max(ax, bx) / CELL);
      const cz0 = Math.floor(Math.min(az, bz) / CELL), cz1 = Math.floor(Math.max(az, bz) / CELL);
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        const k = cellKey(cx, cz);
        let list = cells.get(k);
        if (!list) cells.set(k, (list = []));
        list.push(ri, i);
      }
    }
  });

  function projectOnSegment(ri: number, i: number, x: number, z: number, out: RoadPoint): number {
    const r = roads[ri], sm = r.samples;
    const ax = sm[i * 4], ay = sm[i * 4 + 1], az = sm[i * 4 + 2];
    const bx = sm[i * 4 + 4], by = sm[i * 4 + 5], bz = sm[i * 4 + 6];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + dx * t, pz = az + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < out.dist) {
      out.road = ri; out.seg = i; out.dist = d;
      out.x = px; out.z = pz; out.y = ay + (by - ay) * t;
      out.s = r.s[i] + (r.s[i + 1] - r.s[i]) * t;
    }
    return d;
  }

  function project(x: number, z: number, maxDist = 2000, out: RoadPoint = emptyRoadPoint()): RoadPoint | null {
    out.road = -1; out.dist = Infinity;
    if (!roads.length) return null;
    const ccx = Math.floor(x / CELL), ccz = Math.floor(z / CELL);
    // Expand rings of cells until a hit is closer than the ring's inner distance.
    const maxRing = Math.ceil(maxDist / CELL) + 1;
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let cz = ccz - ring; cz <= ccz + ring; cz++) {
        for (let cx = ccx - ring; cx <= ccx + ring; cx++) {
          if (Math.max(Math.abs(cx - ccx), Math.abs(cz - ccz)) !== ring) continue;
          if (cx < gx0 || cz < gz0 || cx >= gx0 + gw || cz >= gz0 + gh) continue;
          const list = cells.get(cellKey(cx, cz));
          if (!list) continue;
          for (let k = 0; k < list.length; k += 2) projectOnSegment(list[k], list[k + 1], x, z, out);
        }
      }
      if (out.road >= 0 && out.dist <= ring * CELL) break;
    }
    return out.road >= 0 && out.dist <= maxDist ? out : null;
  }

  function pointAt(ri: number, s: number, out: { x: number; y: number; z: number }) {
    const r = roads[ri], sm = r.samples, S = r.s;
    const n = S.length;
    if (s <= 0 || n < 2) { out.x = sm[0]; out.y = sm[1]; out.z = sm[2]; return; }
    if (s >= S[n - 1]) { out.x = sm[(n - 1) * 4]; out.y = sm[(n - 1) * 4 + 1]; out.z = sm[(n - 1) * 4 + 2]; return; }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid] <= s) lo = mid; else hi = mid; }
    const t = (s - S[lo]) / Math.max(1e-9, S[hi] - S[lo]);
    out.x = sm[lo * 4] + (sm[hi * 4] - sm[lo * 4]) * t;
    out.y = sm[lo * 4 + 1] + (sm[hi * 4 + 1] - sm[lo * 4 + 1]) * t;
    out.z = sm[lo * 4 + 2] + (sm[hi * 4 + 2] - sm[lo * 4 + 2]) * t;
  }

  // ---- vertices and stations ---------------------------------------------------------------
  const vx: number[] = [], vz: number[] = [];
  const nodeVertex = new Map<number, number>();
  const addVertex = (x: number, z: number) => { vx.push(x); vz.push(z); return vx.length - 1; };
  for (const nd of nodes) nodeVertex.set(nd.id, addVertex(nd.x, nd.z));

  const stations: Station[][] = roads.map(() => []);
  const extraLinks: [number, number][] = [];
  function link(a: number, b: number) { if (a !== b) extraLinks.push([a, b]); }
  const tmp = { x: 0, y: 0, z: 0 };
  roads.forEach((r, ri) => {
    const n = r.samples.length >> 2;
    const len = r.length || (r.s.length ? r.s[r.s.length - 1] : 0);
    const endV = (nodeId: number, sampleIdx: number) => {
      const v = nodeVertex.get(nodeId);
      if (v !== undefined) return v;
      const x = r.samples[sampleIdx * 4], z = r.samples[sampleIdx * 4 + 2];
      // Unknown node id: reuse a vertex at the same place, else create one.
      for (let k = 0; k < vx.length; k++) if (Math.hypot(vx[k] - x, vz[k] - z) < 1) return k;
      return addVertex(x, z);
    };
    stations[ri].push({ s: 0, v: endV(r.startNode, 0) }, { s: len, v: endV(r.endNode, Math.max(0, n - 1)) });
  });
  // Junctions in the middle of a road: nodes that list the road but aren't its end nodes.
  const probe = emptyRoadPoint();
  for (const nd of nodes) {
    const v = nodeVertex.get(nd.id)!;
    for (const rid of nd.roads ?? []) {
      const ri = roads.findIndex((r) => r.id === rid);
      if (ri < 0) continue;
      const st = stations[ri];
      if (st.some((q) => q.v === v)) continue;
      probe.dist = Infinity; probe.road = -1;
      const r = roads[ri];
      for (let i = 0; i + 1 < (r.samples.length >> 2); i++) projectOnSegment(ri, i, nd.x, nd.z, probe);
      if (probe.road === ri && probe.dist < 15) st.push({ s: probe.s, v });
    }
  }
  // Road ends touching another road's interior (T junctions without a shared node entry).
  roads.forEach((r, ri) => {
    for (const end of [stations[ri][0], stations[ri][1]]) {
      const x = vx[end.v], z = vz[end.v];
      roads.forEach((o, oi) => {
        if (oi === ri) return;
        const st = stations[oi];
        if (st.some((q) => q.v === end.v)) return;
        probe.dist = Infinity; probe.road = -1;
        for (let i = 0; i + 1 < (o.samples.length >> 2); i++) projectOnSegment(oi, i, x, z, probe);
        if (probe.road !== oi || probe.dist > 2.5) return;
        const len = o.length || o.s[o.s.length - 1];
        // Near an end of the other road: merge with that end vertex instead.
        if (probe.s < 3) { link(end.v, st[0].v); return; }
        if (len - probe.s < 3) { link(end.v, st[1].v); return; }
        st.push({ s: probe.s, v: end.v });
      });
    }
  });
  const V = vx.length;
  const adj: Edge[][] = Array.from({ length: V }, () => []);
  // Separate vertices at the same place (different node ids for one junction): join them for free.
  for (let a = 0; a < V; a++) for (let b = a + 1; b < V; b++) if (Math.hypot(vx[a] - vx[b], vz[a] - vz[b]) < 1.0) link(a, b);
  for (const [a, b] of extraLinks) {
    adj[a].push({ to: b, road: -1, s0: 0, s1: 0, cost: 0 });
    adj[b].push({ to: a, road: -1, s0: 0, s1: 0, cost: 0 });
  }
  stations.forEach((st, ri) => {
    st.sort((a, b) => a.s - b.s);
    for (let k = 0; k + 1 < st.length; k++) {
      const a = st[k], b = st[k + 1];
      const cost = b.s - a.s;
      adj[a.v].push({ to: b.v, road: ri, s0: a.s, s1: b.s, cost });
      adj[b.v].push({ to: a.v, road: ri, s0: b.s, s1: a.s, cost });
    }
  });

  /** Interval [k, k+1] of road ri's stations containing s. */
  function stationInterval(ri: number, s: number): number {
    const st = stations[ri];
    for (let k = 0; k + 1 < st.length; k++) if (s >= st[k].s - 1e-6 && s <= st[k + 1].s + 1e-6) return k;
    return Math.max(0, st.length - 2);
  }

  // ---- polyline assembly ------------------------------------------------------------------
  function appendRoad(pts: number[], ri: number, s0: number, s1: number) {
    const r = roads[ri], S = r.s, sm = r.samples;
    const push = (x: number, z: number) => {
      const n = pts.length;
      if (n >= 2 && Math.abs(pts[n - 2] - x) < 1e-3 && Math.abs(pts[n - 1] - z) < 1e-3) return;
      pts.push(x, z);
    };
    pointAt(ri, s0, tmp); push(tmp.x, tmp.z);
    if (s1 >= s0) { for (let i = 0; i < S.length; i++) if (S[i] > s0 && S[i] < s1) push(sm[i * 4], sm[i * 4 + 2]); }
    else { for (let i = S.length - 1; i >= 0; i--) if (S[i] < s0 && S[i] > s1) push(sm[i * 4], sm[i * 4 + 2]); }
    pointAt(ri, s1, tmp); push(tmp.x, tmp.z);
  }

  function finish(pts: number[], roadList: number[], from: RoadPoint | null, to: RoadPoint | null): GpsRoute {
    const points = new Float32Array(pts);
    const n = points.length >> 1;
    const cum = new Float32Array(Math.max(1, n));
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(points[i * 2] - points[i * 2 - 2], points[i * 2 + 1] - points[i * 2 - 1]);
    const dedup: number[] = [];
    for (const r of roadList) if (r >= 0 && dedup[dedup.length - 1] !== r) dedup.push(r);
    return { points, cum, length: n ? cum[n - 1] : 0, roads: dedup, from, to };
  }

  // ---- A* -----------------------------------------------------------------------------------
  const gScore = new Float64Array(V + 2);
  const prevV = new Int32Array(V + 2);
  const prevE = new Array<Edge | null>(V + 2);
  const closed = new Uint8Array(V + 2);

  function route(x0: number, z0: number, x1: number, z1: number): GpsRoute {
    const from = project(x0, z0, 2500, emptyRoadPoint());
    const to = project(x1, z1, 2500, emptyRoadPoint());
    if (!from || !to) return finish([x0, z0, x1, z1], [], from, to);

    const S = V, T = V + 1;
    const fi = stationInterval(from.road, from.s), ti = stationInterval(to.road, to.s);
    const fst = stations[from.road], tst = stations[to.road];
    const srcEdges: Edge[] = [
      { to: fst[fi].v, road: from.road, s0: from.s, s1: fst[fi].s, cost: from.s - fst[fi].s },
      { to: fst[fi + 1].v, road: from.road, s0: from.s, s1: fst[fi + 1].s, cost: fst[fi + 1].s - from.s },
    ];
    // Edges into T from the two vertices bounding the target's interval.
    const tgtEdge = (v: number): Edge | null => {
      if (v === tst[ti].v) return { to: T, road: to.road, s0: tst[ti].s, s1: to.s, cost: to.s - tst[ti].s };
      if (v === tst[ti + 1].v) return { to: T, road: to.road, s0: tst[ti + 1].s, s1: to.s, cost: tst[ti + 1].s - to.s };
      return null;
    };
    const tgt2 = (v: number): Edge | null => (tst[ti].v === tst[ti + 1].v && v === tst[ti].v)
      ? { to: T, road: to.road, s0: tst[ti + 1].s, s1: to.s, cost: tst[ti + 1].s - to.s } : null; // loop road

    gScore.fill(Infinity); prevV.fill(-1); closed.fill(0); prevE.fill(null);
    const heap: number[] = []; // pairs (f, v) flattened
    const push = (f: number, v: number) => {
      heap.push(f, v);
      let i = (heap.length >> 1) - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p * 2] <= heap[i * 2]) break;
        [heap[p * 2], heap[i * 2]] = [heap[i * 2], heap[p * 2]];
        [heap[p * 2 + 1], heap[i * 2 + 1]] = [heap[i * 2 + 1], heap[p * 2 + 1]];
        i = p;
      }
    };
    const pop = (): number => {
      const v = heap[1];
      const lastV = heap.pop()!;
      const lastF = heap.pop()!;
      if (heap.length) {
        heap[0] = lastF; heap[1] = lastV;
        let i = 0;
        const n = heap.length >> 1;
        for (;;) {
          const l = i * 2 + 1, r = l + 1;
          let m = i;
          if (l < n && heap[l * 2] < heap[m * 2]) m = l;
          if (r < n && heap[r * 2] < heap[m * 2]) m = r;
          if (m === i) break;
          [heap[m * 2], heap[i * 2]] = [heap[i * 2], heap[m * 2]];
          [heap[m * 2 + 1], heap[i * 2 + 1]] = [heap[i * 2 + 1], heap[m * 2 + 1]];
          i = m;
        }
      }
      return v;
    };
    const h = (v: number) => (v === T ? 0 : Math.hypot((v === S ? from.x : vx[v]) - to.x, (v === S ? from.z : vz[v]) - to.z));

    gScore[S] = 0;
    // Same interval of the same road: the direct stretch is a candidate.
    if (from.road === to.road && fi === ti) {
      gScore[T] = Math.abs(to.s - from.s);
      prevV[T] = S;
      prevE[T] = { to: T, road: from.road, s0: from.s, s1: to.s, cost: gScore[T] };
      push(gScore[T], T);
    }
    push(h(S), S);
    while (heap.length) {
      const v = pop();
      if (closed[v]) continue;
      closed[v] = 1;
      if (v === T) break;
      const edges = v === S ? srcEdges : adj[v];
      const relax = (e: Edge) => {
        const g = gScore[v] + e.cost;
        if (g < gScore[e.to]) { gScore[e.to] = g; prevV[e.to] = v; prevE[e.to] = e; push(g + h(e.to), e.to); }
      };
      for (const e of edges) relax(e);
      if (v !== S) {
        const te = tgtEdge(v); if (te) relax(te);
        const t2 = tgt2(v); if (t2) relax(t2);
      }
    }
    if (!Number.isFinite(gScore[T])) return finish([from.x, from.z, to.x, to.z], [from.road, to.road], from, to);

    const chain: Edge[] = [];
    for (let v = T; v !== S && v >= 0; v = prevV[v]) { const e = prevE[v]; if (e) chain.push(e); }
    chain.reverse();
    const pts: number[] = [];
    const roadList: number[] = [];
    for (const e of chain) {
      if (e.road < 0) continue;
      appendRoad(pts, e.road, e.s0, e.s1);
      roadList.push(roads[e.road].id);
    }
    if (pts.length < 4) { pts.length = 0; pts.push(from.x, from.z, to.x, to.z); }
    return finish(pts, roadList, from, to);
  }

  const vertices = new Float32Array(V * 2);
  for (let i = 0; i < V; i++) { vertices[i * 2] = vx[i]; vertices[i * 2 + 1] = vz[i]; }
  return { roads, vertexCount: V, vertices, project, route, pointAt };
}

/** Closest point on a polyline (xz pairs) to (x, z), searching segments [i0, i1). Writes index/t/dist into out. */
export function closestOnPolyline(pts: Float32Array, x: number, z: number, i0: number, i1: number, out: { index: number; t: number; dist: number }) {
  const n = pts.length >> 1;
  const a = Math.max(0, i0), b = Math.min(n - 1, i1);
  out.dist = Infinity;
  for (let i = a; i < b; i++) {
    const ax = pts[i * 2], az = pts[i * 2 + 1], bx = pts[i * 2 + 2], bz = pts[i * 2 + 3];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + dx * t - x, ez = az + dz * t - z;
    const d = Math.sqrt(ex * ex + ez * ez);
    if (d < out.dist) { out.dist = d; out.index = i; out.t = t; }
  }
  if (n === 1) { out.index = 0; out.t = 0; out.dist = Math.hypot(pts[0] - x, pts[1] - z); }
  return out;
}

export type GpsStatus = 'none' | 'rerouted' | 'arrived';

/**
 * Follows a GPS route: tracks the car's progress, re-routes when the car is more than `offRoute` metres
 * away from the line (at most once per `rerouteInterval` s) and reports arrival within `arriveRadius`.
 */
export class GpsNavigator {
  route: GpsRoute | null = null;
  target: { x: number; z: number } | null = null;
  /** Index of the polyline segment nearest the car. */
  index = 0;
  /** Metres left along the route from the car's projection. */
  remaining = 0;
  /** Distance of the car from the line at the last update. */
  offset = 0;
  reroutes = 0;
  private lastReroute = -Infinity;
  private hit = { index: 0, t: 0, dist: 0 };

  constructor(private graph: RoadGraph, public offRoute = 30, public rerouteInterval = 1.0, public arriveRadius = 20) {}

  setTarget(x: number, z: number, fromX: number, fromZ: number, now = 0): GpsRoute {
    this.target = { x, z };
    this.route = this.graph.route(fromX, fromZ, x, z);
    this.index = 0;
    this.remaining = this.route.length;
    this.lastReroute = now;
    return this.route;
  }

  clear() { this.target = null; this.route = null; this.index = 0; this.remaining = 0; }

  /** Call regularly (a few times per second is enough). */
  update(x: number, z: number, now: number): GpsStatus {
    const r = this.route, tg = this.target;
    if (!r || !tg) return 'none';
    const pts = r.points;
    const n = pts.length >> 1;
    // Search near the last index first, then everywhere if the car seems far away.
    closestOnPolyline(pts, x, z, this.index - 8, this.index + 64, this.hit);
    if (this.hit.dist > this.offRoute) closestOnPolyline(pts, x, z, 0, n, this.hit);
    this.index = this.hit.index;
    this.offset = this.hit.dist;
    const i = this.hit.index;
    const segLen = n > 1 ? r.cum[Math.min(n - 1, i + 1)] - r.cum[i] : 0;
    this.remaining = Math.max(0, r.length - (r.cum[i] + segLen * this.hit.t));
    const toTarget = Math.hypot(tg.x - x, tg.z - z);
    const endX = pts[(n - 1) * 2], endZ = pts[(n - 1) * 2 + 1];
    if (toTarget < this.arriveRadius || (Math.hypot(endX - x, endZ - z) < this.arriveRadius && this.remaining < this.arriveRadius * 1.5)) return 'arrived';
    if (this.hit.dist > this.offRoute && now - this.lastReroute >= this.rerouteInterval) {
      this.route = this.graph.route(x, z, tg.x, tg.z);
      this.index = 0;
      this.remaining = this.route.length;
      this.lastReroute = now;
      this.reroutes++;
      return 'rerouted';
    }
    return 'none';
  }
}
