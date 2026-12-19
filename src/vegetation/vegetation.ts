/**
 * Vegetation runtime (Task 9): trees, young trees, shrubs, rocks, cliffs and deadwood from the deterministic
 * scatter (scatter.ts), drawn as static instanced LOD groups (world/propsInstancing.ts) with dithered
 * cross-fades and wind. Colliders for every scattered instance whose model has ColliderSpecs.
 *
 * shortcut: the whole core is scattered once at load (main set only, no worker streaming, no impostors;
 * ground cover is rescattered on the main thread whenever the camera enters a new 32 m cell); trees end at their last mesh LOD (~400 m) and the forest splat covers the distance. Upgrade to
 * streamed cells + impostors when load time, memory or the far forest look need it.
 */
import { Box3, Group, Vector3 } from 'three';
import type { GameContext, GameSystem } from '../core/contracts';
import { lodRoots, modelTemplate } from '../core/gltfUtil';
import { nullSystem } from '../app/fallbacks';
import { bakeLod, colliderFor } from '../world/props';
import { ISTRIDE, StaticLodGroup, type LodLevelSpec } from '../world/propsInstancing';
import { createSharedUniforms, quatYaw } from './instancing';
import { GROUND_CELL, MAIN_CELL, STRIDE, scatterCell, scatterDataFromWorld, type CircleLike } from './scatter';
import { SPECIES } from './species';
import { windOptions } from './wind';
import { groundBands } from './groundCover';

/** Species whose models are not built yet borrow a built look-alike (by catalog id). Exported for tests. */
export const STAND_IN: Record<string, string> = {
  tree_larch: 'tree_fir', tree_beech: 'tree_pine', tree_birch: 'tree_pine', tree_broadleaf_small: 'tree_pine_young',
  shrub_a: 'tree_fir_sapling', shrub_b: 'tree_pine_sapling', shrub_c: 'tree_fir_sapling', shrub_d: 'tree_pine_sapling',
};

/** Colour variants: a share of a species' instances (by their random value) draws another model. */
export const VARIANTS: Record<string, [string, number]> = {
  tree_beech: ['tree_maple_autumn', 0.3],     // early autumn: every third broadleaf has turned
  tree_broadleaf_small: ['tree_cherry', 0.4], // cherries in blossom by the village and farms
};

/** Model id to draw for a species id, or null when neither it nor its stand-in is built. */
export function modelFor(id: string, built: (id: string) => boolean): string | null {
  if (built(id)) return id;
  const s = STAND_IN[id];
  return s && built(s) ? s : null;
}

/** Tree LOD band ends for the quality preset (plan: scaled by the mesh distance). */
export function treeEnds(meshDistance: number, levels: number): number[] {
  // Conifers are procedural (~5k / 1.6k triangles) with a 144-triangle billboard last LOD, so the billboard band reaches far.
  return [0.25 * meshDistance, 0.6 * meshDistance, 6 * meshDistance].slice(0, levels);
}

export async function createVegetation(ctx: GameContext): Promise<GameSystem> {
  const w = ctx.world;
  if (!w || !w.heights?.length) return nullSystem('vegetation(no world)');
  const manifest = ctx.assets.manifest;
  const catalog = manifest.catalog ?? {};
  const built = (id: string) => !!manifest.models?.[id];

  // Keep trees off buildings and bridges.
  const circles: CircleLike[] = [];
  for (const it of w.placements?.items ?? []) {
    const c = catalog[it.asset];
    if (c && (c.category === 'building' || c.category === 'bridge')) {
      circles.push({ x: it.x, z: it.z, r: (Math.hypot(c.size[0], c.size[2]) / 2) * (it.scale ?? 1) + 1.5 });
    }
  }
  const data = scatterDataFromWorld(w, circles);

  // Scatter every main cell of the core, grouped by the model that draws it.
  const t0 = performance.now();
  const density = ctx.quality.vegetationDensity;
  const recs = new Map<string, number[]>();
  const c0 = Math.floor(data.coreMin / MAIN_CELL), c1 = Math.ceil((data.coreMin + data.coreSize) / MAIN_CELL);
  const drawId = SPECIES.map((s) => modelFor(s.id, built));
  for (let cz = c0; cz < c1; cz++) {
    for (let cx = c0; cx < c1; cx++) {
      const out = scatterCell(data, 'main', cx, cz, { density });
      for (let o = 0; o < out.length; o += STRIDE) {
        let id = drawId[out[o]];
        if (!id) continue;
        const v = VARIANTS[id];
        if (v && out[o + 9] < v[1] && built(v[0])) id = v[0];
        let l = recs.get(id);
        if (!l) recs.set(id, (l = []));
        for (let k = 0; k < STRIDE; k++) l.push(out[o + k]);
      }
    }
  }

  const root = new Group();
  root.name = 'vegetation';
  root.matrixAutoUpdate = false;
  ctx.scene.add(root);
  const shared = createSharedUniforms(ctx.env);
  const groups: StaticLodGroup[] = [], treeGroups: StaticLodGroup[] = [];
  const colliderIds: number[] = [];
  const box = new Box3(), size = new Vector3();

  // One instanced LOD group per model id; ground cover groups start empty and are streamed below.
  const makeGroup = async (id: string, inst: Float32Array, isGround: boolean): Promise<StaticLodGroup | null> => {
    const entry = manifest.models?.[id];
    let template;
    try { template = await modelTemplate(ctx.assets, id); } catch (e) { console.warn(`[vegetation] ${id}: no model`, e); return null; }
    if (template.userData.placeholder) return null;
    const roots = lodRoots(template, entry);
    const specs: LodLevelSpec[] = [];
    const gb = isGround ? groundBands(id, entry, ctx.quality) : null;
    try {
      roots.forEach((r, i) => specs.push({ parts: bakeLod(template, r), end: gb?.ends[i] ?? entry?.lods?.[i]?.maxDistance ?? 160, castShadow: gb ? gb.castShadow : entry?.castShadow ?? true }));
    } catch (e) { console.warn(`[vegetation] ${id}: bake failed`, e); return null; }
    if (!specs.length) return null;
    box.setFromObject(template).getSize(size);
    const foliage = entry?.category === 'tree' || entry?.category === 'shrub' || (isGround && id !== 'stone_small' && id !== 'branches_dry');
    const wind = windOptions(entry?.wind, size.y, specs[0].parts[0]?.geometry ?? null, foliage);
    const g = new StaticLodGroup(id, inst, specs, shared, root, { dither: true, wind, tint: foliage ? 0.12 : 0.06, translucency: foliage ? 0.35 : 0 });
    groups.push(g);
    return g;
  };

  await Promise.all([...recs.keys()].map(async (id) => {
    const entry = manifest.models?.[id];
    const inst = Float32Array.from(recs.get(id)!);
    const g = await makeGroup(id, inst, false);
    if (!g) return;
    if (entry?.category === 'tree') { treeGroups.push(g); g.setEnds(treeEnds(ctx.quality.treeMeshDistance, g.levels.length)); }
    for (const sp of entry?.colliders ?? []) {
      for (let i = 0; i < inst.length; i += ISTRIDE) {
        const c = colliderFor(sp, inst[i + 1], inst[i + 2], inst[i + 3], quatYaw(inst[i + 5], inst[i + 6], inst[i + 7], inst[i + 8]), inst[i + 4]);
        if (c) colliderIds.push(ctx.colliders.add(c));
      }
    }
  }));

  // Ground cover: grass, flowers, ferns and stones in 32 m cells around the camera, rescattered when it changes cell.
  const groundIds = [...new Set(SPECIES.filter((s) => s.kind === 'ground').map((s) => modelFor(s.id, built)).filter((x): x is string => !!x))];
  const groundGroups = new Map<string, StaticLodGroup>();
  await Promise.all(groundIds.map(async (id) => { const g = await makeGroup(id, new Float32Array(0), true); if (g) groundGroups.set(id, g); }));
  const cellCache = new Map<string, Float32Array>();
  let gcx = NaN, gcz = NaN;
  const streamGround = (x: number, z: number, q: GameContext['quality']) => {
    const cx = Math.floor(x / GROUND_CELL), cz = Math.floor(z / GROUND_CELL);
    if (cx === gcx && cz === gcz) return;
    gcx = cx; gcz = cz;
    const r = Math.ceil(q.groundCoverDistance / GROUND_CELL) + 1;
    const lists = new Map<string, number[]>();
    const keep = new Set<string>();
    for (let j = cz - r; j <= cz + r; j++) {
      for (let i = cx - r; i <= cx + r; i++) {
        const k = `${i},${j}`;
        keep.add(k);
        let out = cellCache.get(k);
        if (!out) cellCache.set(k, (out = scatterCell(data, 'ground', i, j, { density: q.vegetationDensity })));
        for (let o = 0; o < out.length; o += STRIDE) {
          const id = drawId[out[o]];
          if (!id || !groundGroups.has(id)) continue;
          let l = lists.get(id);
          if (!l) lists.set(id, (l = []));
          for (let k2 = 0; k2 < STRIDE; k2++) l.push(out[o + k2]);
        }
      }
    }
    for (const k of cellCache.keys()) if (!keep.has(k)) cellCache.delete(k);
    for (const [id, g] of groundGroups) g.setInstances(Float32Array.from(lists.get(id) ?? []));
  };

  const total = groups.reduce((a, g) => a + g.instanceCount, 0);
  console.info(`[vegetation] ${total} instances of ${groups.length} models, ${colliderIds.length} colliders, ${Math.round(performance.now() - t0)} ms`);

  return {
    name: 'vegetation',
    update(c: GameContext) {
      const p = c.camera.position;
      shared.uVegCam.value.copy(p);
      streamGround(p.x, p.z, c.quality);
      for (const g of groups) g.update(p.x, p.y, p.z);
    },
    applySettings(c: GameContext) {
      for (const g of treeGroups) g.setEnds(treeEnds(c.quality.treeMeshDistance, g.levels.length));
      for (const [id, g] of groundGroups) g.setEnds(groundBands(id, manifest.models?.[id], c.quality).ends);
      cellCache.clear(); gcx = NaN;
    },
    dispose() {
      for (const g of groups) g.dispose();
      for (const id of colliderIds) ctx.colliders.remove(id);
      root.removeFromParent();
    },
  };
}
