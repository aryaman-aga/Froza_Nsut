/**
 * Static colliders on a uniform hash grid (architecture §7: ColliderWorld). Owner: Task 2.
 *
 * - Shapes: circles (trunks, poles), oriented boxes (buildings, rocks), thick segments (guardrails, walls).
 *   Box `rot` is the rotation about +Y (radians, same sense as Object3D.rotation.y and placements' rotY):
 *   the box's local +X axis points along (cos rot, -sin rot) in world xz, its local +Z along (sin rot, cos rot).
 * - Each collider is registered in every grid cell its footprint can touch (segments only in cells near the
 *   segment, not their whole bounding box).
 * - query() de-duplicates with a per-query stamp (re-entrant: a query from inside a callback has its own
 *   stamps), tests the exact shape against the query circle and allocates nothing.
 * - Don't add or remove colliders from inside a query callback.
 */
import type { Collider, ColliderWorld } from '../core/contracts';

/** Cell index offset/span: keys stay small integers (fast Map keys) for |cell| < 16384 (±262 km at 16 m). */
const OFF = 16384;
const SPAN = 32768;
const MAX_CELL = OFF - 1;

/** Uniform-grid collider world (cell size in m). */
export function createColliderWorld(cellSize = 16): ColliderWorld {
  return new ColliderGrid(cellSize > 0 ? cellSize : 16);
}

class ColliderGrid implements ColliderWorld {
  private cs: number;
  private inv: number;
  private items: (Collider | undefined)[] = [undefined]; // index = id (0 unused)
  private cosR = new Float64Array(64);
  private sinR = new Float64Array(64);
  private freeIds: number[] = [];
  private cells = new Map<number, number[]>();
  private stamps: Uint32Array[] = [];
  private counters: number[] = [];
  private depth = 0;
  private live = 0;

  constructor(cellSize: number) {
    this.cs = cellSize;
    this.inv = 1 / cellSize;
  }

  get count(): number {
    return this.live;
  }

  add(c: Collider): number {
    const id = this.freeIds.length > 0 ? this.freeIds.pop()! : this.items.length;
    if (id === this.items.length) this.items.push(c);
    else this.items[id] = c;
    this.ensure(id + 1);
    if (c.kind === 'box') { this.cosR[id] = Math.cos(c.rot || 0); this.sinR[id] = Math.sin(c.rot || 0); }
    this.cellsOf(id, c, true);
    this.live++;
    return id;
  }

  remove(id: number): void {
    const c = id > 0 ? this.items[id] : undefined;
    if (!c) return;
    this.cellsOf(id, c, false);
    this.items[id] = undefined;
    this.freeIds.push(id);
    this.live--;
  }

  query(x: number, z: number, radius: number, fn: (c: Collider, id: number) => void): void {
    const r = radius > 0 ? radius : 0;
    if (!(x - x === 0 && z - z === 0) || r === Infinity) {
      if (r === Infinity) this.queryAll(x, z, r, fn);
      return;
    }
    const inv = this.inv;
    const ix0 = clampCell(Math.floor((x - r) * inv)), ix1 = clampCell(Math.floor((x + r) * inv));
    const iz0 = clampCell(Math.floor((z - r) * inv)), iz1 = clampCell(Math.floor((z + r) * inv));
    if ((ix1 - ix0 + 1) * (iz1 - iz0 + 1) > this.cells.size) { this.queryAll(x, z, r, fn); return; }
    const d = this.depth++;
    try {
      const stamps = this.stampsAt(d);
      const st = this.nextStamp(d);
      const cells = this.cells, items = this.items;
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const bucket = cells.get((ix + OFF) * SPAN + (iz + OFF));
          if (bucket === undefined) continue;
          for (let k = 0; k < bucket.length; k++) {
            const id = bucket[k];
            if (stamps[id] === st) continue;
            stamps[id] = st;
            const c = items[id]!;
            if (this.overlaps(c, id, x, z, r)) fn(c, id);
          }
        }
      }
    } finally {
      this.depth--;
    }
  }

  /** Every collider (huge query radius): iterate buckets instead of cells. */
  private queryAll(x: number, z: number, r: number, fn: (c: Collider, id: number) => void) {
    const d = this.depth++;
    try {
      const stamps = this.stampsAt(d);
      const st = this.nextStamp(d);
      for (const bucket of this.cells.values()) {
        for (let k = 0; k < bucket.length; k++) {
          const id = bucket[k];
          if (stamps[id] === st) continue;
          stamps[id] = st;
          const c = this.items[id]!;
          if (r === Infinity || this.overlaps(c, id, x, z, r)) fn(c, id);
        }
      }
    } finally {
      this.depth--;
    }
  }

  /** Exact test: does the collider's footprint intersect the circle (x, z, r)? */
  private overlaps(c: Collider, id: number, x: number, z: number, r: number): boolean {
    if (c.kind === 'circle') {
      const dx = x - c.x, dz = z - c.z, rr = r + c.r;
      return dx * dx + dz * dz <= rr * rr;
    }
    if (c.kind === 'box') {
      const dx = x - c.x, dz = z - c.z;
      const co = this.cosR[id], si = this.sinR[id];
      const lx = dx * co - dz * si, lz = dx * si + dz * co;
      const ex = lx > c.hx ? lx - c.hx : lx < -c.hx ? -c.hx - lx : 0;
      const ez = lz > c.hz ? lz - c.hz : lz < -c.hz ? -c.hz - lz : 0;
      return ex * ex + ez * ez <= r * r;
    }
    const rr = r + c.r;
    return segDist2(x, z, c.x0, c.z0, c.x1, c.z1) <= rr * rr;
  }

  /** Insert into (or remove from) every cell the collider's footprint can touch. */
  private cellsOf(id: number, c: Collider, insert: boolean) {
    const cs = this.cs, inv = this.inv;
    let minX: number, minZ: number, maxX: number, maxZ: number;
    if (c.kind === 'circle') {
      minX = c.x - c.r; maxX = c.x + c.r; minZ = c.z - c.r; maxZ = c.z + c.r;
    } else if (c.kind === 'box') {
      const co = Math.abs(this.cosR[id]), si = Math.abs(this.sinR[id]);
      const ex = co * c.hx + si * c.hz, ez = si * c.hx + co * c.hz;
      minX = c.x - ex; maxX = c.x + ex; minZ = c.z - ez; maxZ = c.z + ez;
    } else {
      minX = Math.min(c.x0, c.x1) - c.r; maxX = Math.max(c.x0, c.x1) + c.r;
      minZ = Math.min(c.z0, c.z1) - c.r; maxZ = Math.max(c.z0, c.z1) + c.r;
    }
    if (!Number.isFinite(minX + maxX + minZ + maxZ)) return; // a broken collider is never found
    const ix0 = clampCell(Math.floor(minX * inv)), ix1 = clampCell(Math.floor(maxX * inv));
    const iz0 = clampCell(Math.floor(minZ * inv)), iz1 = clampCell(Math.floor(maxZ * inv));
    // segments: only cells within reach of the segment (cell centre to segment <= r + half diagonal)
    const reach = c.kind === 'segment' ? c.r + cs * Math.SQRT1_2 + 1e-6 : 0;
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        if (c.kind === 'segment' && (ix1 > ix0 || iz1 > iz0)) {
          if (segDist2((ix + 0.5) * cs, (iz + 0.5) * cs, c.x0, c.z0, c.x1, c.z1) > reach * reach) continue;
        }
        const key = (ix + OFF) * SPAN + (iz + OFF);
        let bucket = this.cells.get(key);
        if (insert) {
          if (bucket === undefined) { bucket = []; this.cells.set(key, bucket); }
          bucket.push(id);
        } else if (bucket !== undefined) {
          const k = bucket.indexOf(id);
          if (k >= 0) {
            bucket[k] = bucket[bucket.length - 1];
            bucket.pop();
            if (bucket.length === 0) this.cells.delete(key);
          }
        }
      }
    }
  }

  private ensure(n: number) {
    if (this.cosR.length < n) {
      let cap = this.cosR.length;
      while (cap < n) cap *= 2;
      const c = new Float64Array(cap); c.set(this.cosR); this.cosR = c;
      const s = new Float64Array(cap); s.set(this.sinR); this.sinR = s;
      for (let d = 0; d < this.stamps.length; d++) {
        const st = new Uint32Array(cap); st.set(this.stamps[d]); this.stamps[d] = st;
      }
    }
  }

  private stampsAt(d: number): Uint32Array {
    while (this.stamps.length <= d) {
      this.stamps.push(new Uint32Array(this.cosR.length));
      this.counters.push(0);
    }
    return this.stamps[d];
  }

  private nextStamp(d: number): number {
    let st = (this.counters[d] + 1) >>> 0;
    if (st === 0) { this.stamps[d].fill(0); st = 1; }
    this.counters[d] = st;
    return st;
  }
}

const clampCell = (i: number) => (i < -MAX_CELL ? -MAX_CELL : i > MAX_CELL ? MAX_CELL : i);

function segDist2(x: number, z: number, x0: number, z0: number, x1: number, z1: number): number {
  const dx = x1 - x0, dz = z1 - z0;
  const L2 = dx * dx + dz * dz;
  let t = L2 > 0 ? ((x - x0) * dx + (z - z0) * dz) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = x - x0 - t * dx, ez = z - z0 - t * dz;
  return ex * ex + ez * ez;
}
