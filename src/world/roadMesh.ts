/**
 * Road ribbon geometry, pure TypeScript (typed arrays only) so it can be unit-tested in Node. Owner: Task 8.
 *
 * Cross-section per sample (left to right, u = lateral metres, + right of travel):
 *   skirt L | shoulder L | lane L | lane R | shoulder R | skirt R
 *   columns at u = −(w/2+sh+skirt), −(w/2+sh), −w/2, +w/2, +(w/2+sh), +(w/2+sh+skirt)
 * Surface height at u is y + bank·u (architecture §5.4). Skirts slope down into the terrain (the terrain is
 * ≥ 0.15 m below the footprint) and are flattened on bridge decks. Roads are cut into ~200 m chunks (shared
 * boundary samples, so chunks are contiguous in v = arc length).
 *
 * Junctions: at a node with three or more roads, the two highest-ranked roads are the through road; every other
 * road's vertices inside the through road's footprint are conformed 4 cm below its surface (so the major road
 * wins the depth test with no z-fighting), and their markings are switched off there.
 */
import type { RoadData, RoadNode } from '../core/contracts';

export const COLUMNS = 6;

export interface RoadMeshOptions {
  /** Target chunk length (m). */
  chunkLength?: number;
  /** Skirt width (m) beyond the shoulder, and how far it drops. */
  skirtWidth?: number;
  skirtDrop?: number;
}

/** Per-sample overrides from junction processing. */
export interface RoadSampleInfo {
  /** Marking mask per sample: bit 0 left edge line, bit 1 right edge line, bit 2 centre line. */
  marks: Uint8Array;
  /** Vertex-height override per sample and column (NaN = use y + bank·u). */
  heightOverride: Float32Array | null;
}

export interface RoadChunk {
  roadId: number;
  kind: RoadData['kind'];
  /** First and last arc length covered. */
  v0: number;
  v1: number;
  firstSample: number;
  sampleCount: number;
  /** xyz per vertex (COLUMNS vertices per sample). */
  positions: Float32Array;
  normals: Float32Array;
  /** Forward (along-road) unit vector per vertex, for the road-space normal map frame. */
  forward: Float32Array;
  /** Per vertex: u (m), v (arc length, m), region (0 lane/shoulder, 1 skirt), marking mask. */
  road: Float32Array;
  indices: Uint32Array;
  /** Bounding sphere. */
  center: [number, number, number];
  radius: number;
}

const KIND_RANK: Record<string, number> = { asphalt: 5, asphalt_old: 4, cobble: 3, gravel: 2, dirt: 1 };

function onBridge(road: RoadData, s: number): boolean {
  for (const [a, b] of road.bridges) if (s >= a - 0.01 && s <= b + 0.01) return true;
  return false;
}

/** Column lateral offsets for a road (m). */
export function columnOffsets(road: RoadData, skirtWidth = 0.4): number[] {
  const hw = road.width / 2, sh = road.shoulder;
  return [-(hw + sh + skirtWidth), -(hw + sh), -hw, hw, hw + sh, hw + sh + skirtWidth];
}

/** Unit xz tangent at sample i (central difference; one-sided at the ends). */
export function sampleTangent(road: RoadData, i: number, out: { x: number; z: number }) {
  const n = road.samples.length / 4;
  const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
  const dx = road.samples[b * 4] - road.samples[a * 4];
  const dz = road.samples[b * 4 + 2] - road.samples[a * 4 + 2];
  const l = Math.hypot(dx, dz) || 1;
  out.x = dx / l;
  out.z = dz / l;
  return out;
}

/**
 * Build the chunks of one road. `info` (from processJunctions) supplies marking masks and height overrides;
 * without it every marking is on and heights are exactly y + bank·u.
 */
export function buildRoadChunks(road: RoadData, info: RoadSampleInfo | null = null, opts: RoadMeshOptions = {}): RoadChunk[] {
  const n = road.samples.length / 4;
  if (n < 2) return [];
  const chunkLen = opts.chunkLength ?? 200;
  const skirtW = opts.skirtWidth ?? 0.4;
  const skirtDrop = opts.skirtDrop ?? 0.6;
  const S = road.samples, sArr = road.s;
  const cols = columnOffsets(road, skirtW);
  // Chunk boundaries by arc length (shared boundary samples).
  const bounds: number[] = [0];
  let lastS = 0;
  for (let i = 1; i < n - 1; i++) {
    if (sArr[i] - lastS >= chunkLen && (n - 1 - i) * 1 > 2) { bounds.push(i); lastS = sArr[i]; }
  }
  bounds.push(n - 1);
  const chunks: RoadChunk[] = [];
  const t = { x: 0, z: 1 };
  for (let c = 0; c + 1 < bounds.length; c++) {
    const i0 = bounds[c], i1 = bounds[c + 1];
    const count = i1 - i0 + 1;
    const vc = count * COLUMNS;
    const positions = new Float32Array(vc * 3);
    const normals = new Float32Array(vc * 3);
    const forward = new Float32Array(vc * 3);
    const attr = new Float32Array(vc * 4);
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = 0; k < count; k++) {
      const i = i0 + k;
      const x = S[i * 4], y = S[i * 4 + 1], z = S[i * 4 + 2], bank = S[i * 4 + 3];
      sampleTangent(road, i, t);
      const rx = -t.z, rz = t.x; // right vector R = (−tz, 0, tx)
      // Grade from neighbours (for the normal and the forward vector).
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const ds = Math.max(1e-3, sArr[b] - sArr[a]);
      const grade = (S[b * 4 + 1] - S[a * 4 + 1]) / ds;
      // Surface frame: forward F = (tx, grade, tz)/|.|, right Rb = (rx, bank, rz)/|.|, normal = Rb × F... (up).
      const fl = Math.hypot(1, grade);
      const fx = t.x / fl, fy = grade / fl, fz = t.z / fl;
      const bl = Math.hypot(1, bank);
      const bx = rx / bl, by = bank / bl, bz = rz / bl;
      // N = Rb × F (up; tilts toward −R when the right side is higher).
      let nx = by * fz - bz * fy, ny = bz * fx - bx * fz, nz = bx * fy - by * fx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const bridge = onBridge(road, sArr[i]);
      const marks = info ? info.marks[i] : 7;
      for (let col = 0; col < COLUMNS; col++) {
        const skirt = col === 0 || col === COLUMNS - 1;
        let u = cols[col];
        if (skirt && bridge) u = col === 0 ? cols[1] : cols[COLUMNS - 2]; // no skirt on decks
        let h = y + bank * u;
        const ov = info?.heightOverride ? info.heightOverride[i * COLUMNS + col] : NaN;
        if (!Number.isNaN(ov)) h = ov;
        if (skirt && !bridge) h = y + bank * cols[col === 0 ? 1 : COLUMNS - 2] - skirtDrop;
        const px = x + rx * u, pz = z + rz * u;
        const v = (k * COLUMNS + col);
        positions[v * 3] = px; positions[v * 3 + 1] = h; positions[v * 3 + 2] = pz;
        normals[v * 3] = nx; normals[v * 3 + 1] = ny; normals[v * 3 + 2] = nz;
        forward[v * 3] = fx; forward[v * 3 + 1] = fy; forward[v * 3 + 2] = fz;
        attr[v * 4] = u;
        attr[v * 4 + 1] = sArr[i];
        attr[v * 4 + 2] = skirt && !bridge ? 1 : 0;
        attr[v * 4 + 3] = marks;
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (h < minY) minY = h; if (h > maxY) maxY = h;
        if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      }
    }
    // Triangles: for each segment and each of the COLUMNS − 1 strips, two triangles facing up.
    const quads = (count - 1) * (COLUMNS - 1);
    const indices = new Uint32Array(quads * 6);
    let p = 0;
    for (let k = 0; k + 1 < count; k++) {
      for (let col = 0; col + 1 < COLUMNS; col++) {
        const a = k * COLUMNS + col, b = a + 1, c2 = a + COLUMNS, d = c2 + 1;
        // a = (k, col), b = (k, col + 1) one column to the right, c2/d one sample ahead.
        // (b − a) × (c2 − a) = R × F = +Y, so (a, b, c2) and (b, d, c2) are counter-clockwise seen from above.
        indices[p++] = a; indices[p++] = b; indices[p++] = c2;
        indices[p++] = b; indices[p++] = d; indices[p++] = c2;
      }
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
    let r2 = 0;
    for (let v = 0; v < vc; v++) {
      const dx = positions[v * 3] - cx, dy = positions[v * 3 + 1] - cy, dz = positions[v * 3 + 2] - cz;
      r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
    }
    chunks.push({
      roadId: road.id, kind: road.kind, v0: sArr[i0], v1: sArr[i1], firstSample: i0, sampleCount: count,
      positions, normals, forward, road: attr, indices, center: [cx, cy, cz], radius: Math.sqrt(r2),
    });
  }
  return chunks;
}

/* ------------------------------------------------------------------ */
/* Junctions                                                            */
/* ------------------------------------------------------------------ */

function rank(r: RoadData): number {
  return (KIND_RANK[r.kind] ?? 0) * 100 + r.width;
}

/** Nearest point on a road polyline within sample range [i0, i1]: returns s, u (signed, + right), surface y. */
function projectOnRoad(r: RoadData, x: number, z: number, i0: number, i1: number, out: { s: number; u: number; y: number; d: number }) {
  const S = r.samples;
  out.d = Infinity;
  for (let i = i0; i < i1; i++) {
    const ax = S[i * 4], az = S[i * 4 + 2], bx = S[(i + 1) * 4], bz = S[(i + 1) * 4 + 2];
    const ex = bx - ax, ez = bz - az;
    const l2 = ex * ex + ez * ez || 1e-9;
    let tt = ((x - ax) * ex + (z - az) * ez) / l2;
    tt = tt < 0 ? 0 : tt > 1 ? 1 : tt;
    const px = ax + ex * tt, pz = az + ez * tt;
    const d = Math.hypot(x - px, z - pz);
    if (d < out.d) {
      const l = Math.sqrt(l2);
      const tx = ex / l, tz = ez / l;
      const u = (x - px) * -tz + (z - pz) * tx; // R = (−tz, tx)
      const y = S[i * 4 + 1] + (S[(i + 1) * 4 + 1] - S[i * 4 + 1]) * tt;
      const bank = S[i * 4 + 3] + (S[(i + 1) * 4 + 3] - S[i * 4 + 3]) * tt;
      out.d = d; out.u = u; out.s = r.s[i] + (r.s[i + 1] - r.s[i]) * tt; out.y = y + bank * u;
    }
  }
  return out;
}

/**
 * Junction processing for all roads: marking masks and height overrides of minor roads inside major roads'
 * footprints. Returns one RoadSampleInfo per road (same order as `roads`).
 */
export function processJunctions(roads: RoadData[], nodes: RoadNode[], skirtWidth = 0.4): RoadSampleInfo[] {
  const byId = new Map<number, RoadData>();
  roads.forEach((r) => byId.set(r.id, r));
  const infos = roads.map((r) => ({ marks: new Uint8Array(r.samples.length / 4).fill(7), heightOverride: null as Float32Array | null }));
  const infoById = new Map<number, RoadSampleInfo>();
  roads.forEach((r, k) => infoById.set(r.id, infos[k]));
  const hit = { s: 0, u: 0, y: 0, d: 0 };
  for (const node of nodes) {
    const ids = [...new Set(node.roads)].filter((id) => byId.has(id));
    if (ids.length < 3) continue;
    const sorted = ids.map((id) => byId.get(id)!).sort((a, b) => rank(b) - rank(a));
    const majors = sorted.slice(0, 2);
    const minors = sorted.slice(2);
    for (const minor of minors) {
      const n = minor.samples.length / 4;
      const atStart = minor.startNode === node.id || (minor.endNode !== node.id && Math.hypot(minor.samples[0] - node.x, minor.samples[2] - node.z) < Math.hypot(minor.samples[(n - 1) * 4] - node.x, minor.samples[(n - 1) * 4 + 2] - node.z));
      const info = infoById.get(minor.id)!;
      const cols = columnOffsets(minor, skirtWidth);
      // Walk away from the node while any part of the cross-section is inside a major footprint.
      for (let k = 0; k < n; k++) {
        const i = atStart ? k : n - 1 - k;
        const x = minor.samples[i * 4], y = minor.samples[i * 4 + 1], z = minor.samples[i * 4 + 2], bank = minor.samples[i * 4 + 3];
        const t = sampleTangent(minor, i, { x: 0, z: 0 });
        const rx = -t.z, rz = t.x;
        let anyInside = false;
        for (let col = 0; col < COLUMNS; col++) {
          const u = cols[col];
          const px = x + rx * u, pz = z + rz * u;
          let best = Infinity, bestY = NaN;
          for (const major of majors) {
            const mn = major.samples.length / 4;
            // Search only near the node end of the major road for speed.
            const nearStart = Math.hypot(major.samples[0] - node.x, major.samples[2] - node.z) < Math.hypot(major.samples[(mn - 1) * 4] - node.x, major.samples[(mn - 1) * 4 + 2] - node.z);
            const span = Math.min(mn - 1, 40);
            const i0 = nearStart ? 0 : mn - 1 - span, i1 = nearStart ? span : mn - 1;
            projectOnRoad(major, px, pz, i0, i1, hit);
            const half = major.width / 2 + major.shoulder;
            if (Math.abs(hit.u) <= half && hit.d < best) { best = hit.d; bestY = hit.y - 0.04; }
          }
          if (!Number.isNaN(bestY)) {
            anyInside = true;
            if (!info.heightOverride) info.heightOverride = new Float32Array(n * COLUMNS).fill(NaN);
            // Only push down (never lift a minor road above its own surface).
            const own = y + bank * u;
            info.heightOverride[i * COLUMNS + col] = Math.min(own, bestY);
          }
        }
        if (anyInside) info.marks[i] = 0;
        else if (k > 2) break;
      }
    }
  }
  return infos;
}
