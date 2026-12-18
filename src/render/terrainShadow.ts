/**
 * Large-scale terrain shadow for the sun (plan Task 7): "shadow height" maps.
 *
 * S(x, z) = the height below which a point at (x, z) is in the shadow of upstream terrain:
 *   S(p) = max( H(p), S(p + Δ·u) − Δ·tanθ )      (u = horizontal direction toward the sun, θ = sun elevation)
 * A point at height y is sunlit when y ≥ S (shader: soft comparison with a distance-dependent bias).
 * The recurrence is run along lines of a grid rotated to the sun's azimuth (exact marching, no sideways blur),
 * then resampled to an axis-aligned texture. Two levels: the far map (32 m) over the whole far heightmap, then the
 * core (8 m) seeded at its sun-side boundary from the far result, so peaks outside the core still cast shadows in.
 * Heights are stored relative to an offset as half floats (layer 0 core, layer 1 far of the atmosphere's array).
 * Work is chunked with awaits so the main thread stays responsive.
 * Owner: Task 7.
 */
import type { World } from '../core/contracts';

export interface Grid { data: Float32Array; res: number; minX: number; minZ: number; size: number }

/** Bilinear sample of a cell-centred square grid; clamps at the edges. */
export function sampleGrid(g: Grid, x: number, z: number): number {
  const fx = ((x - g.minX) / g.size) * g.res - 0.5;
  const fz = ((z - g.minZ) / g.size) * g.res - 0.5;
  const n = g.res - 1;
  const x0 = fx <= 0 ? 0 : fx >= n ? n : Math.floor(fx);
  const z0 = fz <= 0 ? 0 : fz >= n ? n : Math.floor(fz);
  const tx = fx <= 0 ? 0 : fx >= n ? 0 : fx - x0;
  const tz = fz <= 0 ? 0 : fz >= n ? 0 : fz - z0;
  const x1 = x0 < n ? x0 + 1 : n, z1 = z0 < n ? z0 + 1 : n;
  const d = g.data, r = g.res;
  const a = d[z0 * r + x0] + (d[z0 * r + x1] - d[z0 * r + x0]) * tx;
  const b = d[z1 * r + x0] + (d[z1 * r + x1] - d[z1 * r + x0]) * tx;
  return a + (b - a) * tz;
}

export function insideGrid(g: Grid, x: number, z: number): boolean {
  return x >= g.minX && z >= g.minZ && x <= g.minX + g.size && z <= g.minZ + g.size;
}

export interface PropagateOptions {
  /** Terrain height at a world position. */
  heightAt: (x: number, z: number) => number;
  /** Shadow height just upstream of the region (sun side); default: no shadow from outside. */
  boundary?: (x: number, z: number) => number;
  /** Output square and resolution. */
  minX: number; minZ: number; size: number; res: number;
  /** Unit vector toward the sun. */
  sun: { x: number; y: number; z: number };
  /** Called every few hundred lines; await it to yield. */
  yieldFn?: () => Promise<void>;
}

/** Shadow height over the output square (res², row = z). */
export async function propagateShadow(o: PropagateOptions): Promise<Grid> {
  const { res, size } = o;
  const h = size / res;
  const out = new Float32Array(res * res);
  const grid: Grid = { data: out, res, minX: o.minX, minZ: o.minZ, size };
  const hl = Math.hypot(o.sun.x, o.sun.z);
  if (o.sun.y <= 0.002) { out.fill(1e4); return grid; } // sun down: everything shadowed
  if (hl < 1e-4) {                                      // sun overhead: no cast shadows
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) out[j * res + i] = o.heightAt(o.minX + (i + 0.5) * h, o.minZ + (j + 0.5) * h);
    return grid;
  }
  const tanT = o.sun.y / hl;
  const ux = o.sun.x / hl, uz = o.sun.z / hl;          // toward the sun
  const wx = -ux, wz = -uz;                           // marching direction (light travel)
  const vx = -wz, vz = wx;                            // across
  const cx = o.minX + size / 2, cz = o.minZ + size / 2;
  const E = (size / 2) * (Math.abs(wx) + Math.abs(wz)) + 2 * h;
  const n = Math.ceil((2 * E) / h) + 1;
  const R = new Float32Array(n * n);                  // R[line j][step i]
  const drop = h * tanT;
  for (let j = 0; j < n; j++) {
    const b = -E + j * h;
    const bx = cx + b * vx, bz = cz + b * vz;
    let S = o.boundary ? o.boundary(bx - (E + h) * wx, bz - (E + h) * wz) : -1e9;
    for (let i = 0; i < n; i++) {
      const a = -E + i * h;
      const H = o.heightAt(bx + a * wx, bz + a * wz);
      S -= drop;
      if (H > S) S = H;
      R[j * n + i] = S;
    }
    if (o.yieldFn && (j & 127) === 127) await o.yieldFn();
  }
  for (let l = 0; l < res; l++) {
    const pz = o.minZ + (l + 0.5) * h - cz;
    for (let k = 0; k < res; k++) {
      const px = o.minX + (k + 0.5) * h - cx;
      const fi = (px * wx + pz * wz + E) / h;
      const fj = (px * vx + pz * vz + E) / h;
      const i0 = Math.min(n - 2, Math.max(0, Math.floor(fi))), j0 = Math.min(n - 2, Math.max(0, Math.floor(fj)));
      const ti = Math.min(1, Math.max(0, fi - i0)), tj = Math.min(1, Math.max(0, fj - j0));
      const r0 = R[j0 * n + i0] + (R[j0 * n + i0 + 1] - R[j0 * n + i0]) * ti;
      const r1 = R[(j0 + 1) * n + i0] + (R[(j0 + 1) * n + i0 + 1] - R[(j0 + 1) * n + i0]) * ti;
      out[l * res + k] = r0 + (r1 - r0) * tj;
    }
    if (o.yieldFn && (l & 255) === 255) await o.yieldFn();
  }
  return grid;
}

export interface TerrainShadowMaps { core: Grid; far: Grid; offset: number }

/** Both levels for a world and sun direction, or null when the world has no heightmaps. */
export async function buildTerrainShadow(world: World, sun: { x: number; y: number; z: number }, res = 1024,
  yieldFn: () => Promise<void> = () => new Promise((r) => setTimeout(r, 0))): Promise<TerrainShadowMaps | null> {
  const m = world.meta;
  if (!m?.core || m.core.res < 16 || world.heights.length !== m.core.res * m.core.res) return null;
  const core: Grid = { data: world.heights, res: m.core.res, minX: m.core.min, minZ: m.core.min, size: m.core.size };
  const hasFar = m.far && m.far.res >= 16 && world.farHeights.length === m.far.res * m.far.res;
  const farSrc: Grid | null = hasFar ? { data: world.farHeights, res: m.far.res, minX: m.far.min, minZ: m.far.min, size: m.far.size } : null;
  const heightAt = (x: number, z: number) =>
    insideGrid(core, x, z) || !farSrc ? sampleGrid(core, x, z) : sampleGrid(farSrc, x, z);
  const far = farSrc
    ? await propagateShadow({ heightAt: (x, z) => sampleGrid(farSrc, x, z), minX: farSrc.minX, minZ: farSrc.minZ, size: farSrc.size, res, sun, yieldFn })
    : await propagateShadow({ heightAt, minX: core.minX, minZ: core.minZ, size: core.size, res: Math.min(res, 256), sun, yieldFn });
  const coreS = await propagateShadow({
    heightAt, boundary: (x, z) => sampleGrid(far, x, z),
    minX: core.minX, minZ: core.minZ, size: core.size, res, sun, yieldFn,
  });
  const offset = 0.5 * ((m.core.hMin ?? 0) + (m.core.hMax ?? 0));
  return { core: coreS, far, offset };
}
