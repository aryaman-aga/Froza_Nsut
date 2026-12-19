/**
 * Static instanced LOD groups (Task 9): one model id with its LOD levels, drawn with the shared instanced
 * batches from src/vegetation/instancing.ts. Instances never move; each update re-assigns them to LOD levels
 * by distance to the camera (with fade margins so the shader's dithered cross-fade has both neighbours).
 * Instances are bucketed in square tiles so far tiles are skipped without touching their instances.
 */
import type { BufferGeometry, Material, Mesh, Object3D } from 'three';
import { InstanceStore, batchMaterials, batchMesh, type BatchMaterialOptions, type BatchMaterials, type SharedUniforms } from '../vegetation/instancing';

/** Instance record layout (same as the scatter output): [tag, x, y, z, scale, qx, qy, qz, qw, rand]. */
export const ISTRIDE = 10;

export interface LodLevelSpec {
  /** Baked parts (model-space Float32 geometry + source material). */
  parts: { geometry: BufferGeometry; material: Material }[];
  /** Band end distance (m); the band starts where the previous level ends. */
  end: number;
  castShadow: boolean;
}

export interface LodLevel {
  store: InstanceStore;
  meshes: Mesh[];
  mats: BatchMaterials[];
  start: number;
  end: number;
}

/** Fade half-width at a band boundary at distance d (m). */
export const fadeHalfWidth = (d: number) => Math.max(1.5, d * 0.06);

export class StaticLodGroup {
  readonly levels: LodLevel[] = [];
  /** Tile size (m) for skipping far instances. */
  private tile = 256;
  private tiles: { cx: number; cz: number; r: number; idx: Int32Array }[] = [];
  private lastX = NaN; private lastY = NaN; private lastZ = NaN;
  private dirtyBands = true;

  constructor(
    readonly id: string,
    public inst: Float32Array,
    specs: LodLevelSpec[],
    shared: SharedUniforms,
    parent: Object3D,
    matOpts: BatchMaterialOptions = {},
  ) {
    const n = inst.length / ISTRIDE;
    let start = 0;
    for (let li = 0; li < specs.length; li++) {
      const s = specs[li];
      const store = new InstanceStore(Math.min(n, 64));
      const meshes: Mesh[] = [];
      const mats: BatchMaterials[] = [];
      for (let pi = 0; pi < s.parts.length; pi++) {
        const part = s.parts[pi];
        // Materials are per level (the band uniform differs).
        const m = batchMaterials(part.material, shared, matOpts);
        mats.push(m);
        const mesh = batchMesh(store, part.geometry, m, `${id}:L${li}:${pi}`, s.castShadow);
        mesh.visible = false;
        parent.add(mesh);
        meshes.push(mesh);
      }
      this.levels.push({ store, meshes, mats, start, end: s.end });
      start = s.end;
    }
    this.buildTiles();
    this.applyBands();
  }

  private buildTiles(): void {
    const n = this.inst.length / ISTRIDE;
    const byTile = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const x = this.inst[i * ISTRIDE + 1], z = this.inst[i * ISTRIDE + 3];
      const k = `${Math.floor(x / this.tile)},${Math.floor(z / this.tile)}`;
      let l = byTile.get(k);
      if (!l) byTile.set(k, (l = []));
      l.push(i);
    }
    for (const [k, list] of byTile) {
      const [tx, tz] = k.split(',').map(Number);
      // Tile radius covers instance extents roughly (models up to ~40 m).
      this.tiles.push({ cx: (tx + 0.5) * this.tile, cz: (tz + 0.5) * this.tile, r: this.tile * 0.7072 + 40, idx: Int32Array.from(list) });
    }
  }

  /** Change band ends (e.g. quality.propDistance changed). */
  setEnds(ends: number[]): void {
    let start = 0;
    for (let i = 0; i < this.levels.length; i++) {
      const L = this.levels[i];
      L.start = start;
      L.end = ends[i] ?? L.end;
      start = L.end;
    }
    this.applyBands();
  }

  private applyBands(): void {
    // Both sides of a boundary use the boundary's width, so the dithered cross-fade is complementary.
    for (let i = 0; i < this.levels.length; i++) {
      const L = this.levels[i];
      for (const m of L.mats) {
        m.band.value.set(i > 0 ? L.start : 0, L.end, i > 0 ? fadeHalfWidth(L.start) : 0, fadeHalfWidth(Math.min(L.end, 1e6)));
        m.depthBand.value.copy(m.band.value);
      }
    }
    this.dirtyBands = true;
  }

  /** Re-assign instances to levels when the camera moved more than `moveThreshold` m (or bands changed). */
  update(cx: number, cy: number, cz: number, moveThreshold = 2): void {
    const dx = cx - this.lastX, dy = cy - this.lastY, dz = cz - this.lastZ;
    if (!this.dirtyBands && dx * dx + dy * dy + dz * dz < moveThreshold * moveThreshold) return;
    this.lastX = cx; this.lastY = cy; this.lastZ = cz;
    this.dirtyBands = false;
    const levels = this.levels;
    const nl = levels.length;
    const counts = this.counts ?? (this.counts = new Int32Array(nl));
    counts.fill(0);
    const maxEnd = levels[nl - 1].end + fadeHalfWidth(Math.min(levels[nl - 1].end, 1e6)) + moveThreshold;
    const I = this.inst;
    for (const t of this.tiles) {
      const tdx = t.cx - cx, tdz = t.cz - cz;
      const td = Math.sqrt(tdx * tdx + tdz * tdz) - t.r;
      if (td > maxEnd) continue;
      const idx = t.idx;
      for (let k = 0; k < idx.length; k++) {
        const o = idx[k] * ISTRIDE;
        const ex = I[o + 1] - cx, ey = I[o + 2] - cy, ez = I[o + 3] - cz;
        const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
        for (let li = 0; li < nl; li++) {
          const L = levels[li];
          const wIn = li > 0 ? fadeHalfWidth(L.start) + moveThreshold : 0;
          const wOut = fadeHalfWidth(Math.min(L.end, 1e6)) + moveThreshold;
          if (d < L.start - wIn || d > L.end + wOut) continue;
          const c = counts[li]++;
          L.store.reserve(c + 1);
          L.store.set(c, I[o + 1], I[o + 2], I[o + 3], I[o + 4], I[o + 5], I[o + 6], I[o + 7], I[o + 8], I[o + 9], -1e9);
        }
      }
    }
    for (let li = 0; li < nl; li++) {
      const L = levels[li];
      L.store.setCount(counts[li]);
      L.store.flush();
      for (const m of L.meshes) m.visible = counts[li] > 0;
    }
  }
  private counts: Int32Array | null = null;

  /** Replace every instance (streamed ground cover); the next update re-assigns them. */
  setInstances(inst: Float32Array): void {
    this.inst = inst;
    this.tiles = [];
    this.buildTiles();
    this.dirtyBands = true;
  }

  get instanceCount(): number { return this.inst.length / ISTRIDE; }

  dispose(): void {
    for (const L of this.levels) {
      for (const m of L.meshes) m.removeFromParent();
      for (const m of L.mats) { m.material.dispose(); m.depth.dispose(); }
      L.store.dispose();
    }
  }
}
