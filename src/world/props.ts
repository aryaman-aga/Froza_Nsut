/**
 * Buildings, bridges, harbour pieces and road furniture from world.placements (Task 9).
 *
 * - Placements are grouped by asset id; each id becomes a StaticLodGroup (propsInstancing.ts): one instanced
 *   batch per (LOD level, material part), dithered cross-fades between levels, instances re-assigned to levels
 *   as the camera moves.
 * - LOD distances come from the manifest (`lods[].maxDistance`). Small props are culled beyond
 *   quality.propDistance; large props and boats reach at least 1.5 km; buildings and bridges are never culled
 *   (their last level reaches to the horizon).
 * - Colliders from the manifest's ColliderSpecs (yaw only) are registered in ctx.colliders at load. Unbuilt
 *   buildings get a footprint box from the catalog size, so the car cannot drive through a placeholder house.
 * - Missing models draw the neutral placeholder box of the catalog size (bridges hang below the deck).
 */
import { Group, Matrix4, Quaternion, Vector3, type BufferGeometry, type Material, type Object3D } from 'three';
import type { Collider, ColliderSpec, GameContext, GameSystem, ModelEntry } from '../core/contracts';
import { bakeAndMergeByMaterial, lodRoots, modelTemplate } from '../core/gltfUtil';
import { createSharedUniforms, quatYaw, type SharedUniforms } from '../vegetation/instancing';
import { ISTRIDE, StaticLodGroup, type LodLevelSpec } from './propsInstancing';
import { hash01 } from '../core/math';

export interface PropsSystem extends GameSystem {
  readonly groups: ReadonlyMap<string, StaticLodGroup>;
  /** Collider ids registered in ctx.colliders. */
  readonly colliderIds: readonly number[];
  /** Debug/test: instances of `id` currently assigned to `level` (after the last update). */
  debugInstances(id: string, level?: number): { x: number; y: number; z: number; scale: number; q: [number, number, number, number] }[];
}

type Category = ModelEntry['category'];

const DEFAULT_ENDS: Record<string, number[]> = {
  building: [120, 1e9], bridge: [300, 1e9], prop: [60, 250], boat: [120, 1500], tree: [45, 160], shrub: [40, 150],
  groundcover: [30, 60], rock: [40, 150], car: [100, 1000],
};

/** Collider for one spec at a placement (yaw only, uniform scale). Exported for tests. */
export function colliderFor(spec: ColliderSpec, x: number, y: number, z: number, yaw: number, scale: number): Collider | null {
  const off = spec.offset ?? [0, 0, 0];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  // Model +X (left) and +Z (front) rotated by heading yaw: X -> (cos, -sin), Z -> (sin, cos).
  const ox = (off[0] * c + off[2] * s) * scale, oz = (-off[0] * s + off[2] * c) * scale;
  if (spec.type === 'cylinder') {
    const r = (spec.radius ?? 0.3) * scale;
    const h = (spec.height ?? 2) * scale;
    const cy = y + off[1] * scale;
    // Offsets are centres (like boxes); a cylinder whose centre sits at its base (offset y = 0) still covers
    // the ground: span base..top when the centre is at or below half height.
    const y0 = off[1] * scale <= h * 0.5 ? Math.min(y, cy) : cy - h / 2;
    return { kind: 'circle', x: x + ox, z: z + oz, r, y0, y1: Math.max(y0 + h, cy + h / 2) };
  }
  const size = spec.size ?? [1, spec.height ?? 1, 1];
  const h = size[1] * scale;
  const cy = y + off[1] * scale;
  return { kind: 'box', x: x + ox, z: z + oz, hx: (size[0] * scale) / 2, hz: (size[2] * scale) / 2, rot: yaw, y0: cy - h / 2, y1: cy + h / 2 };
}

/** Bake a LOD root into model-space parts (includes the LOD node's own transform relative to the template). */
export function bakeLod(template: Object3D, lodRoot: Object3D): { geometry: BufferGeometry; material: Material }[] {
  template.updateWorldMatrix(true, true);
  const parts = bakeAndMergeByMaterial(lodRoot);
  if (lodRoot !== template) {
    const rel = new Matrix4().copy(template.matrixWorld).invert().multiply(lodRoot.matrixWorld);
    if (!isIdentity(rel)) for (const p of parts) { p.geometry.applyMatrix4(rel); p.geometry.computeBoundingSphere(); }
  }
  return parts;
}

function isIdentity(m: Matrix4): boolean {
  const e = m.elements;
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let i = 0; i < 16; i++) if (Math.abs(e[i] - id[i]) > 1e-6) return false;
  return true;
}

export async function createProps(ctx: GameContext): Promise<PropsSystem> {
  const root = new Group();
  root.name = 'props';
  root.matrixAutoUpdate = false;
  ctx.scene.add(root);
  const shared: SharedUniforms = createSharedUniforms(ctx.env);
  const manifest = ctx.assets.manifest;
  const catalog = manifest.catalog ?? {};
  const pl = ctx.world?.placements ?? { items: [], oriented: [] };

  // Group placements by id as [0, x, y, z, scale, qx, qy, qz, qw, rand] records.
  const recs = new Map<string, number[]>();
  const q = new Quaternion();
  const Y = new Vector3(0, 1, 0);
  let bad = 0;
  const push = (id: string, x: number, y: number, z: number, s: number, qx: number, qy: number, qz: number, qw: number) => {
    const ql = Math.hypot(qx, qy, qz, qw);
    if (!id || ![x, y, z, s, ql].every(Number.isFinite) || ql < 1e-6 || s <= 0) { bad++; return; }
    let l = recs.get(id);
    if (!l) recs.set(id, (l = []));
    const n = l.length / ISTRIDE;
    l.push(0, x, y, z, s, qx / ql, qy / ql, qz / ql, qw / ql, hash01(n, id.length, 77));
  };
  for (const it of pl.items ?? []) {
    q.setFromAxisAngle(Y, it.rotY ?? 0);
    push(it.asset, it.x, it.y, it.z, it.scale ?? 1, q.x, q.y, q.z, q.w);
  }
  for (const o of pl.oriented ?? []) {
    if (!o.p || !o.q) { bad++; continue; }
    push(o.asset, o.p[0], o.p[1], o.p[2], o.scale ?? 1, o.q[0], o.q[1], o.q[2], o.q[3]);
  }
  if (bad) console.warn(`[props] skipped ${bad} malformed placements`);

  // Colliders (registered at load; yaw only).
  const colliderIds: number[] = [];
  for (const [id, l] of recs) {
    const entry = manifest.models?.[id];
    let specs = entry?.colliders;
    const cat = entry?.category ?? catalog[id]?.category;
    if (!specs?.length && !entry && cat === 'building' && catalog[id]) {
      const sz = catalog[id].size;
      specs = [{ type: 'box', size: [sz[0], sz[1], sz[2]], offset: [0, sz[1] / 2, 0] }];
    }
    if (!specs?.length) continue;
    for (let i = 0; i < l.length; i += ISTRIDE) {
      const yaw = quatYaw(l[i + 5], l[i + 6], l[i + 7], l[i + 8]);
      for (const sp of specs) {
        const c = colliderFor(sp, l[i + 1], l[i + 2], l[i + 3], yaw, l[i + 4]);
        if (c) colliderIds.push(ctx.colliders.add(c));
      }
    }
  }

  // Models (placeholders for unbuilt ids), one LOD group per id.
  const groups = new Map<string, StaticLodGroup>();
  const meta = new Map<string, { cat: Category; ends: number[]; small: boolean }>();
  const ids = [...recs.keys()];
  await Promise.all(ids.map(async (id) => {
    const entry = manifest.models?.[id];
    const cat: Category = entry?.category ?? catalog[id]?.category ?? 'prop';
    let template: Object3D;
    try {
      template = await modelTemplate(ctx.assets, id);
    } catch (e) {
      console.warn(`[props] ${id}: no model`, e);
      return;
    }
    const roots = lodRoots(template, entry);
    const placeholder = !!template.userData.placeholder;
    const size = catalog[id]?.size ?? [1, 1, 1];
    const small = cat === 'prop' && Math.max(size[0], size[1], size[2]) < 6;
    const ends = placeholder || !entry?.lods?.length
      ? (DEFAULT_ENDS[cat] ?? DEFAULT_ENDS.prop).slice(placeholder ? 1 : 0)
      : entry.lods.slice(0, roots.length).map((l) => l.maxDistance);
    const specs: LodLevelSpec[] = [];
    for (let li = 0; li < roots.length; li++) {
      let parts;
      try { parts = bakeLod(template, roots[li]); } catch (e) { console.warn(`[props] ${id}: bake failed`, e); return; }
      if (placeholder && cat === 'bridge') for (const p of parts) p.geometry.translate(0, -size[1] - 0.06, 0);
      specs.push({ parts, end: ends[li] ?? ends[ends.length - 1] ?? 250, castShadow: entry?.castShadow ?? true });
    }
    if (!specs.length) return;
    meta.set(id, { cat, ends: specs.map((s) => s.end), small });
    applyEnds(specs.map((s) => s.end), cat, small, ctx.quality.propDistance).forEach((e, i) => { specs[i].end = e; });
    const g = new StaticLodGroup(id, Float32Array.from(recs.get(id)!), specs, shared, root, { dither: true });
    groups.set(id, g);
  }));

  const total = [...recs.values()].reduce((a, l) => a + l.length / ISTRIDE, 0);
  console.info(`[props] ${total} placements of ${groups.size} models, ${colliderIds.length} colliders`);

  const cam = new Vector3();
  const system: PropsSystem = {
    name: 'props',
    groups,
    colliderIds,
    update(c: GameContext) {
      cam.copy(c.camera.position);
      shared.uVegCam.value.copy(cam);
      for (const g of groups.values()) g.update(cam.x, cam.y, cam.z);
    },
    applySettings(c: GameContext) {
      for (const [id, g] of groups) {
        const m = meta.get(id);
        if (m) g.setEnds(applyEnds(m.ends, m.cat, m.small, c.quality.propDistance));
      }
    },
    debugInstances(id: string, level = 0) {
      const g = groups.get(id);
      const L = g?.levels[level];
      if (!L) return [];
      const out = [];
      const p = L.store.pos.array as Float32Array, qq = L.store.quat.array as Float32Array;
      for (let i = 0; i < L.store.count; i++) {
        out.push({ x: p[i * 4], y: p[i * 4 + 1], z: p[i * 4 + 2], scale: p[i * 4 + 3], q: [qq[i * 4], qq[i * 4 + 1], qq[i * 4 + 2], qq[i * 4 + 3]] as [number, number, number, number] });
      }
      return out;
    },
    dispose() {
      for (const g of groups.values()) g.dispose();
      groups.clear();
      for (const id of colliderIds) ctx.colliders.remove(id);
      root.removeFromParent();
    },
  };
  return system;
}

/** Band ends after the culling policy: small props stop at propDistance, buildings and bridges never stop. */
function applyEnds(ends: number[], cat: Category, small: boolean, propDistance: number): number[] {
  const out = ends.slice();
  const last = out.length - 1;
  if (cat === 'building' || cat === 'bridge') out[last] = 1e9;
  else if (small) {
    for (let i = 0; i <= last; i++) out[i] = Math.min(out[i], propDistance);
    // Keep bands ordered and non-empty.
    for (let i = 1; i <= last; i++) out[i] = Math.max(out[i], out[i - 1] + 1);
  } else out[last] = Math.max(out[last], 1500);
  return out;
}
