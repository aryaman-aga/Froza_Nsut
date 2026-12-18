/**
 * Terrain level of detail (CDLOD-style quadtree), pure TypeScript (no three.js scene objects) so it can be
 * unit-tested in Node. Owner: Task 8.
 *
 * - The terrain square [min, min + size]² is a quadtree. Leaves (level 0) are `leafSize` metres wide; every
 *   selected node is drawn with the same (N × N quads) grid mesh, so a level-L node has vertex spacing
 *   leafSize·2^L / N.
 * - Distances use the metric D = sqrt(d_xz² + hc²): horizontal distance plus the camera's height above the ground
 *   below it (one value per frame). It is a 1-Lipschitz function of the horizontal distance, so the crack-free
 *   argument below holds exactly however steep the terrain is (a 3D metric would need the node height ranges).
 * - A node at level L > 0 is subdivided when D(camera, node footprint) < ranges[L − 1]. Children are always
 *   selected whole (no partial nodes). Height bounds (min/max pyramid) are used only for frustum culling.
 * - Vertices morph toward the next coarser grid between morphStart[L] and morphEnd[L] = ranges[L]
 *   (geomorphing): at a boundary between level L and L + 1 the finer side is fully morphed, so there are no
 *   cracks and no pops. ranges[L] = rangeFactor · nodeSize(L) · lodScale with rangeFactor ≥ 4 keeps
 *   neighbours within one level of each other (tested in tests/terrain.test.ts).
 * - Selection is allocation-free per frame (explicit stack, preallocated output).
 */

export interface LodOptions {
  /** World coordinate of the square's min corner (x and z). */
  min: number;
  /** Width of the square (m) = root node size. */
  size: number;
  /** Leaf node size (m). size / leafSize must be a power of two. */
  leafSize: number;
  /** Quads per node edge of the grid mesh (power of two). */
  gridN: number;
  /** ranges[L] = rangeFactor · nodeSize(L) · lodScale. */
  rangeFactor?: number;
  lodScale?: number;
  /** Fraction of the [ranges[L−1], ranges[L]] band where morphing starts at the earliest (default 0.5). */
  morphStartRatio?: number;
  /** Skirt depth (m) per metre of vertex spacing (default 1.5, at least 2 m). */
  skirtPerSpacing?: number;
}

export interface LodConfig {
  readonly min: number;
  readonly size: number;
  readonly leafSize: number;
  readonly gridN: number;
  /** Number of levels: 0 = leaves, levels − 1 = root. */
  readonly levels: number;
  readonly ranges: Float64Array;
  readonly morphStart: Float64Array;
  readonly morphEnd: Float64Array;
  readonly skirt: Float64Array;
}

/** Floats per selected node in LodSelection.data. */
export const NODE_STRIDE = 8;

/**
 * Selected nodes, NODE_STRIDE floats each:
 *   [0] x0, [1] z0, [2] size, [3] level, [4] morphStart, [5] 1/(morphEnd − morphStart), [6] skirt depth, [7] gridN
 */
export interface LodSelection {
  count: number;
  data: Float32Array;
}

export function makeLodConfig(o: LodOptions): LodConfig {
  const ratio = o.size / o.leafSize;
  const levels = Math.round(Math.log2(ratio)) + 1;
  if (!(levels >= 1) || Math.abs(2 ** (levels - 1) - ratio) > 1e-6) throw new Error(`terrainLod: size/leafSize must be a power of two (${o.size}/${o.leafSize})`);
  const rf = Math.max(4, o.rangeFactor ?? 6) * Math.max(0.5, o.lodScale ?? 1);
  const msr = o.morphStartRatio ?? 0.5;
  const skirtPer = o.skirtPerSpacing ?? 1.5;
  const ranges = new Float64Array(levels);
  const morphStart = new Float64Array(levels);
  const morphEnd = new Float64Array(levels);
  const skirt = new Float64Array(levels);
  for (let L = 0; L < levels; L++) {
    const s = o.leafSize * 2 ** L;
    ranges[L] = rf * s;
    const prev = L > 0 ? ranges[L - 1] : 0;
    // The coarser neighbour of a level-L node lies beyond ranges[L]; its own vertices on the shared edge must not
    // have started morphing, which needs morphStart[L + 1] ≥ ranges[L] + the parent's diagonal (with margin).
    const safe = prev + 1.25 * Math.SQRT2 * s;
    morphStart[L] = Math.min(Math.max(prev + msr * (ranges[L] - prev), safe), ranges[L] * 0.97);
    morphEnd[L] = ranges[L];
    skirt[L] = Math.max(2, skirtPer * (s / o.gridN));
  }
  // The root never morphs (there is no coarser grid).
  morphStart[levels - 1] = 1e30;
  morphEnd[levels - 1] = 2e30;
  return { min: o.min, size: o.size, leafSize: o.leafSize, gridN: o.gridN, levels, ranges, morphStart, morphEnd, skirt };
}

export function nodeSize(cfg: LodConfig, level: number): number {
  return cfg.leafSize * 2 ** level;
}

/**
 * Per-level min/max heights of every quadtree node (bounding boxes for distance and culling).
 * Built from a res×res heightmap on the texel-centre convention: texel (i, j) sits at
 * min + (i + 0.5)·size/res. Each node's range covers every texel its bilinear samples can touch.
 */
export interface HeightBounds {
  /** per level: Float32Array of [min, max] pairs, row-major over nodes (n × n, n = 2^(levels−1−L)). */
  readonly levels: Float32Array[];
}

export function buildHeightBounds(cfg: LodConfig, heights: ArrayLike<number>, res: number, hMin: number, hMax: number): HeightBounds {
  const out: Float32Array[] = [];
  const nLeaf = 2 ** (cfg.levels - 1);
  const leaf = new Float32Array(nLeaf * nLeaf * 2);
  const texel = cfg.size / res;
  if (heights.length < res * res || res < 2) {
    for (let k = 0; k < nLeaf * nLeaf; k++) { leaf[2 * k] = hMin; leaf[2 * k + 1] = hMax; }
  } else {
    for (let nz = 0; nz < nLeaf; nz++) {
      const z0 = nz * cfg.leafSize, z1 = z0 + cfg.leafSize;
      const j0 = Math.max(0, Math.floor(z0 / texel - 0.5)), j1 = Math.min(res - 1, Math.ceil(z1 / texel - 0.5));
      for (let nx = 0; nx < nLeaf; nx++) {
        const x0 = nx * cfg.leafSize, x1 = x0 + cfg.leafSize;
        const i0 = Math.max(0, Math.floor(x0 / texel - 0.5)), i1 = Math.min(res - 1, Math.ceil(x1 / texel - 0.5));
        let lo = Infinity, hi = -Infinity;
        for (let j = j0; j <= j1; j++) {
          const row = j * res;
          for (let i = i0; i <= i1; i++) {
            const h = heights[row + i];
            if (h < lo) lo = h;
            if (h > hi) hi = h;
          }
        }
        const k = (nz * nLeaf + nx) * 2;
        leaf[k] = lo;
        leaf[k + 1] = hi;
      }
    }
  }
  out.push(leaf);
  let prev = leaf, n = nLeaf;
  for (let L = 1; L < cfg.levels; L++) {
    const m = n / 2;
    const cur = new Float32Array(m * m * 2);
    for (let z = 0; z < m; z++) {
      for (let x = 0; x < m; x++) {
        let lo = Infinity, hi = -Infinity;
        for (let c = 0; c < 4; c++) {
          const k = ((2 * z + (c >> 1)) * n + (2 * x + (c & 1))) * 2;
          if (prev[k] < lo) lo = prev[k];
          if (prev[k + 1] > hi) hi = prev[k + 1];
        }
        cur[(z * m + x) * 2] = lo;
        cur[(z * m + x) * 2 + 1] = hi;
      }
    }
    out.push(cur);
    prev = cur;
    n = m;
  }
  return { levels: out };
}

/** Frustum test for an axis-aligned box; return false to cull the node and all its children. */
export type BoxTest = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) => boolean;
/** Region exclusion (e.g. the far ring skips the core square): 0 = draw, 1 = skip entirely, 2 = partially excluded (subdivide). */
export type RegionTest = (x0: number, z0: number, size: number) => 0 | 1 | 2;

export interface SelectOptions {
  /** Ignore nodes whose box is farther than this from the camera (m). */
  maxDistance?: number;
  /** Frustum (or any) culling test. */
  cull?: BoxTest | null;
  /** Region exclusion. */
  region?: RegionTest | null;
  /** Coarsest level allowed to be emitted below maxDistance (default: root). */
  extraSkirt?: number;
}

/** Squared distance from (px, py, pz) to an AABB. */
function boxDist2(px: number, py: number, pz: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
  const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
  const dz = pz < z0 ? z0 - pz : pz > z1 ? pz - z1 : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Reusable quadtree selector (one per terrain / shadow selection). */
export class LodSelector {
  readonly selection: LodSelection;
  private readonly stack: Int32Array;

  constructor(readonly cfg: LodConfig, readonly bounds: HeightBounds, capacity = 4096) {
    this.selection = { count: 0, data: new Float32Array(capacity * NODE_STRIDE) };
    // Depth-first stack of (level, ix, iz); 3 ints per entry, at most 3·levels + 1 pending entries.
    this.stack = new Int32Array((cfg.levels * 4 + 8) * 3);
  }

  get capacity() { return this.selection.data.length / NODE_STRIDE; }

  /**
   * Select nodes for a camera at (cx, cz) whose height above the ground below it is `hc` (≥ 0).
   * Returns the number of selected nodes.
   */
  select(cx: number, hc: number, cz: number, opts?: SelectOptions): number {
    const cfg = this.cfg, sel = this.selection, data = sel.data, st = this.stack, cap = this.capacity;
    const maxD = opts?.maxDistance ?? Infinity;
    const maxD2 = maxD * maxD;
    const cull = opts?.cull ?? null, region = opts?.region ?? null;
    const extraSkirt = opts?.extraSkirt ?? 0;
    let count = 0;
    let sp = 0;
    st[sp++] = cfg.levels - 1; st[sp++] = 0; st[sp++] = 0;
    while (sp > 0) {
      const iz = st[--sp], ix = st[--sp], L = st[--sp];
      const s = cfg.leafSize * 2 ** L;
      const x0 = cfg.min + ix * s, z0 = cfg.min + iz * s;
      let partial = false;
      if (region) {
        const r = region(x0, z0, s);
        if (r === 1) continue;
        partial = r === 2;
      }
      const n = 2 ** (cfg.levels - 1 - L);
      const b = this.bounds.levels[L];
      const k = (iz * n + ix) * 2;
      const skirt = cfg.skirt[L] + extraSkirt;
      const y0 = b[k] - skirt, y1 = b[k + 1];
      const d2 = boxDist2(cx, 0, cz, x0, 0, z0, x0 + s, 0, z0 + s) + hc * hc;
      if (d2 > maxD2) continue;
      if (cull && !cull(x0, y0, z0, x0 + s, y1, z0 + s)) continue;
      const r = L > 0 ? cfg.ranges[L - 1] : 0;
      if (L > 0 && (d2 < r * r || partial)) {
        // Push children in reverse so they pop in row-major order (deterministic output).
        for (let c = 3; c >= 0; c--) {
          st[sp++] = L - 1; st[sp++] = 2 * ix + (c & 1); st[sp++] = 2 * iz + (c >> 1);
        }
        continue;
      }
      if (partial) continue; // a partially excluded leaf can't be drawn (callers align regions to leaves)
      if (count >= cap) continue;
      const o = count * NODE_STRIDE;
      data[o] = x0;
      data[o + 1] = z0;
      data[o + 2] = s;
      data[o + 3] = L;
      data[o + 4] = cfg.morphStart[L];
      data[o + 5] = 1 / Math.max(1e-6, cfg.morphEnd[L] - cfg.morphStart[L]);
      data[o + 6] = skirt;
      data[o + 7] = cfg.gridN;
      count++;
    }
    sel.count = count;
    return count;
  }
}

/** Distance metric shared by selection and the vertex shader: horizontal distance with the camera's height above ground. */
export function lodDistance(dx: number, dz: number, hc: number): number {
  return Math.sqrt(dx * dx + dz * dz + hc * hc);
}

/** CPU mirror of the vertex shader's morph factor for a vertex at metric distance d (lodDistance) on a level-L node. */
export function morphFactor(cfg: LodConfig, level: number, d: number): number {
  const a = cfg.morphStart[level], b = cfg.morphEnd[level];
  const t = (d - a) / Math.max(1e-6, b - a);
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/**
 * CPU mirror of the vertex shader's geomorph: grid coordinate g ∈ [0, 1] (multiples of 1/N) on a node of
 * `size` metres; odd vertices slide toward the coarser grid by k. Returns the morphed grid coordinate.
 */
export function morphGrid(g: number, gridN: number, k: number): number {
  const half = g * gridN * 0.5;
  const frac = (half - Math.floor(half)) * 2 / gridN;
  return g - frac * k;
}

/**
 * The shared grid mesh: (N + 1)² surface vertices on [0, 1]² (position = (gx, 0, gz)) followed by a skirt ring of
 * 4·(N + 1) vertices (position.y = 1 marks a skirt vertex, pushed down by the node's skirt depth in the shader).
 * Triangles use one diagonal orientation everywhere ((i, j)–(i + 1, j + 1)), which the geomorph collapses onto
 * the next coarser grid exactly. Counter-clockwise seen from above (+Y).
 */
export function buildGridMesh(N: number): { positions: Float32Array; indices: Uint16Array | Uint32Array; surfaceVertices: number } {
  const V = N + 1;
  const surface = V * V;
  const skirtCount = 4 * V;
  const positions = new Float32Array((surface + skirtCount) * 3);
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < V; i++) {
      const o = (j * V + i) * 3;
      positions[o] = i / N;
      positions[o + 1] = 0;
      positions[o + 2] = j / N;
    }
  }
  // Skirt rings: edges z = 0 (north), x = 1 (east), z = 1 (south), x = 0 (west); each V vertices.
  const edge = (e: number, t: number): [number, number] => (e === 0 ? [t, 0] : e === 1 ? [V - 1, t] : e === 2 ? [t, V - 1] : [0, t]);
  for (let e = 0; e < 4; e++) {
    for (let t = 0; t < V; t++) {
      const [i, j] = edge(e, t);
      const o = (surface + e * V + t) * 3;
      positions[o] = i / N;
      positions[o + 1] = 1;
      positions[o + 2] = j / N;
    }
  }
  const triCount = N * N * 2 + 4 * N * 2;
  const total = surface + skirtCount;
  const indices = total > 65535 ? new Uint32Array(triCount * 3) : new Uint16Array(triCount * 3);
  let p = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * V + i, b = a + 1, c = a + V, d = c + 1;
      // Seen from +Y with x right and z down (south), CCW from above: a, c, d and a, d, b.
      indices[p++] = a; indices[p++] = c; indices[p++] = d;
      indices[p++] = a; indices[p++] = d; indices[p++] = b;
    }
  }
  // Skirt quads between each surface edge and its skirt copy. Orientation doesn't matter much (skirts are seen
  // from outside the node only); the material is single-sided, so emit both windings for robustness.
  for (let e = 0; e < 4; e++) {
    for (let t = 0; t < N; t++) {
      const [i0, j0] = edge(e, t);
      const [i1, j1] = edge(e, t + 1);
      const s0 = j0 * V + i0, s1 = j1 * V + i1;
      const k0 = surface + e * V + t, k1 = k0 + 1;
      // Outward-facing winding per edge (north/west edges face −z/−x).
      if (e === 0 || e === 3) {
        indices[p++] = s0; indices[p++] = k1; indices[p++] = k0;
        indices[p++] = s0; indices[p++] = s1; indices[p++] = k1;
      } else {
        indices[p++] = s0; indices[p++] = k0; indices[p++] = k1;
        indices[p++] = s0; indices[p++] = k1; indices[p++] = s1;
      }
    }
  }
  return { positions, indices, surfaceVertices: surface };
}

/** Bilinear height on the texel-centre convention (CPU mirror of the vertex shader), clamped at the edges. */
export function sampleHeight(heights: ArrayLike<number>, res: number, min: number, size: number, x: number, z: number): number {
  const tx = ((x - min) / size) * res - 0.5;
  const tz = ((z - min) / size) * res - 0.5;
  const fx = Math.floor(tx), fz = Math.floor(tz);
  const ax = tx - fx, az = tz - fz;
  const i0 = fx < 0 ? 0 : fx > res - 1 ? res - 1 : fx;
  const i1 = fx + 1 < 0 ? 0 : fx + 1 > res - 1 ? res - 1 : fx + 1;
  const j0 = fz < 0 ? 0 : fz > res - 1 ? res - 1 : fz;
  const j1 = fz + 1 < 0 ? 0 : fz + 1 > res - 1 ? res - 1 : fz + 1;
  const h00 = heights[j0 * res + i0], h10 = heights[j0 * res + i1];
  const h01 = heights[j1 * res + i0], h11 = heights[j1 * res + i1];
  return (h00 + (h10 - h00) * ax) * (1 - az) + (h01 + (h11 - h01) * ax) * az;
}

/**
 * Slope normals of a heightmap (central differences at the texel spacing), packed RG8 (x, z mapped from
 * [−1, 1] to [0, 255]; y is reconstructed as sqrt(1 − x² − z²)). Used for per-pixel terrain lighting.
 */
export function buildNormalRG(heights: ArrayLike<number>, res: number, spacing: number, out?: Uint8Array): Uint8Array {
  const o = out ?? new Uint8Array(res * res * 2);
  const inv = 1 / (2 * spacing);
  for (let j = 0; j < res; j++) {
    const jm = j > 0 ? j - 1 : 0, jp = j < res - 1 ? j + 1 : res - 1;
    const sz = (jp - jm) === 2 ? inv : inv * 2;
    for (let i = 0; i < res; i++) {
      const im = i > 0 ? i - 1 : 0, ip = i < res - 1 ? i + 1 : res - 1;
      const sx = (ip - im) === 2 ? inv : inv * 2;
      const dx = (heights[j * res + ip] - heights[j * res + im]) * sx;
      const dz = (heights[jp * res + i] - heights[jm * res + i]) * sz;
      const l = 1 / Math.sqrt(dx * dx + dz * dz + 1);
      const k = (j * res + i) * 2;
      o[k] = Math.round((-dx * l * 0.5 + 0.5) * 255);
      o[k + 1] = Math.round((-dz * l * 0.5 + 0.5) * 255);
    }
  }
  return o;
}
