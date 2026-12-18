/**
 * Roads system: ribbon chunks (~200 m, frustum- and distance-culled) per road with road-space PBR materials per
 * kind, procedural markings and verges that blend into the terrain. Owner: Task 8.
 */
import {
  BufferAttribute, BufferGeometry, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, Mesh, NoColorSpace,
  RGBAFormat, RepeatWrapping, SRGBColorSpace, Sphere, UnsignedByteType, Vector3, type Material, type Texture,
} from 'three';
import type { GameContext, GameSystem, RoadData } from '../core/contracts';
import { TEST_MODE } from '../core/config';
import { COLUMNS, buildRoadChunks, processJunctions } from './roadMesh';
import { createRoadMaterials, type RoadTextureSet } from './roadMaterial';
import { getNoiseTexture, getRenderWorld, getTerrainShading } from './terrain';

const STYLE: Record<string, number> = { none: 0, edges: 1, 'center_dashed+edges': 2, 'center_solid+edges': 3 };
const PAVED: Record<string, number> = { asphalt: 1, asphalt_old: 1, cobble: 1, gravel: 0, dirt: 0 };
/** Fallback linear albedo and roughness per kind (until Task 4a's sets exist). */
const KIND_FALLBACK: Record<string, { rgb: [number, number, number]; rough: number; tile: number }> = {
  asphalt: { rgb: [0.055, 0.055, 0.058], rough: 0.82, tile: 4 },
  asphalt_old: { rgb: [0.085, 0.083, 0.08], rough: 0.86, tile: 4 },
  cobble: { rgb: [0.12, 0.115, 0.105], rough: 0.8, tile: 3 },
  gravel: { rgb: [0.2, 0.18, 0.15], rough: 0.92, tile: 3 },
  dirt: { rgb: [0.14, 0.11, 0.08], rough: 0.92, tile: 3 },
};

const warned = new Set<string>();
function warnOnce(key: string, ...msg: unknown[]) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(...msg);
}

function fallbackSet(kind: string): RoadTextureSet {
  const f = KIND_FALLBACK[kind] ?? KIND_FALLBACK.asphalt;
  const N = 64;
  const a = new Uint8Array(N * N * 4), n = new Uint8Array(N * N * 4), r = new Uint8Array(N * N * 4);
  const toSrgb = (c: number) => Math.round(255 * Math.min(1, c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < N * N; i++) {
    const v = 0.7 + 0.6 * rnd();
    a[i * 4] = toSrgb(f.rgb[0] * v); a[i * 4 + 1] = toSrgb(f.rgb[1] * v); a[i * 4 + 2] = toSrgb(f.rgb[2] * v); a[i * 4 + 3] = 255;
    n[i * 4] = 128 + Math.round((rnd() - 0.5) * 40); n[i * 4 + 1] = 128 + Math.round((rnd() - 0.5) * 40); n[i * 4 + 2] = 245; n[i * 4 + 3] = 255;
    r[i * 4] = 255; r[i * 4 + 1] = Math.round(f.rough * 255); r[i * 4 + 2] = 0; r[i * 4 + 3] = 255;
  }
  const tex = (d: Uint8Array, srgb: boolean) => {
    const t = new DataTexture(d, N, N, RGBAFormat, UnsignedByteType);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { albedo: tex(a, true), normal: tex(n, false), arm: tex(r, false), tile: f.tile * 0.5 };
}

async function loadSet(ctx: GameContext, kind: string): Promise<RoadTextureSet> {
  const e = ctx.assets.manifest.roadSurfaces?.[kind];
  if (!e) {
    warnOnce(`road-${kind}`, `[roads] road surface "${kind}" not built yet; procedural stand-in`);
    return fallbackSet(kind);
  }
  try {
    const [albedo, normal, arm] = await Promise.all([
      ctx.assets.texture(e.albedo, { srgb: true }),
      ctx.assets.texture(e.normal, { srgb: false }),
      ctx.assets.texture(e.arm, { srgb: false }),
    ]);
    return { albedo, normal, arm, tile: e.tile };
  } catch (err) {
    warnOnce(`road-${kind}-err`, `[roads] road surface "${kind}" failed to load; procedural stand-in`, err);
    return fallbackSet(kind);
  }
}

interface ChunkMesh { mesh: Mesh; center: Vector3; radius: number }

/** Merge cell size (m) for road chunks. */
const CELL = 1000;

/** Reorder a chunk's triangles: lane/shoulder strips first (group 0), skirt strips after (group 1). */
function splitStrips(indices: Uint32Array): { index: Uint32Array; roadCount: number } {
  const strips = COLUMNS - 1;
  const tris = indices.length / 3;
  const out = new Uint32Array(indices.length);
  let p = 0;
  for (const wantSkirt of [false, true]) {
    for (let t = 0; t < tris; t++) {
      const strip = Math.floor(t / 2) % strips;
      const isSkirt = strip === 0 || strip === strips - 1;
      if (isSkirt !== wantSkirt) continue;
      out[p++] = indices[t * 3]; out[p++] = indices[t * 3 + 1]; out[p++] = indices[t * 3 + 2];
    }
  }
  const roadTris = (tris / strips) * (strips - 2);
  return { index: out, roadCount: roadTris * 3 };
}

export async function createRoads(ctx: GameContext): Promise<GameSystem> {
  const rw = await getRenderWorld(ctx);
  const roads: RoadData[] = rw.roads;
  if (!roads.length) {
    warnOnce('no-roads', '[roads] no road data; nothing to draw');
    return { name: 'roads(empty)' };
  }
  const infos = processJunctions(roads, rw.nodes);
  const noise = await getNoiseTexture(ctx);
  const terrainU = getTerrainShading(ctx);
  const kinds = [...new Set(roads.map((r) => r.kind as string))];
  const needed = [...new Set([...kinds, 'gravel', 'dirt'])];
  const sets = new Map<string, RoadTextureSet>();
  await Promise.all(needed.map(async (k) => { sets.set(k, await loadSet(ctx, k)); }));
  const antiTile = ctx.quality.id !== 'low';
  const mats = new Map<string, { road: Material; verge: Material }>();
  for (const k of kinds) {
    const verge = sets.get(PAVED[k] ? 'gravel' : 'dirt')!;
    const m = createRoadMaterials({ kind: k, set: sets.get(k)!, verge, noise, terrain: terrainU, antiTile });
    ctx.env.patchMaterial(m.road);
    ctx.env.patchMaterial(m.verge);
    mats.set(k, m);
  }

  const group = new Group();
  group.name = 'roads';
  const chunks: ChunkMesh[] = [];
  let triangles = 0;
  // Draw calls: every ~200 m ribbon chunk as its own mesh cost ~2 draws each (lanes + verge), ~490 per frame
  // with the water reflection. Chunks are merged per (kind, 1 km cell) instead; culling stays per cell.
  type Part = { c: ReturnType<typeof buildRoadChunks>[number]; road: RoadData; index: Uint32Array; roadCount: number };
  const cells = new Map<string, Part[]>();
  roads.forEach((road, ri) => {
    for (const c of buildRoadChunks(road, infos[ri])) {
      const key = `${road.kind}:${Math.floor(c.center[0] / CELL)}:${Math.floor(c.center[2] / CELL)}`;
      const { index, roadCount } = splitStrips(c.indices);
      let list = cells.get(key);
      if (!list) cells.set(key, (list = []));
      list.push({ c, road, index, roadCount });
    }
  });
  for (const [key, parts] of cells) {
    let vc = 0, ic = 0;
    for (const p of parts) { vc += p.c.positions.length / 3; ic += p.index.length; }
    const pos = new Float32Array(vc * 3), nor = new Float32Array(vc * 3), fwd = new Float32Array(vc * 3);
    const rd = new Float32Array(vc * 4), rb = new Float32Array(vc * 4);
    const index = new Uint32Array(ic);
    let v0 = 0, ri = 0, si = 0;
    for (const p of parts) si += p.roadCount; // verge triangles go after all lane triangles
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const { c, road, index: idx, roadCount } of parts) {
      const n = c.positions.length / 3;
      pos.set(c.positions, v0 * 3); nor.set(c.normals, v0 * 3); fwd.set(c.forward, v0 * 3); rd.set(c.road, v0 * 4);
      const style = STYLE[road.markings] ?? 0, paved = PAVED[road.kind] ?? 1;
      for (let v = v0; v < v0 + n; v++) { rb[v * 4] = road.width / 2; rb[v * 4 + 1] = road.shoulder; rb[v * 4 + 2] = style; rb[v * 4 + 3] = paved; }
      for (let i = 0; i < idx.length; i++) {
        if (i < roadCount) index[ri++] = idx[i] + v0; else index[si++] = idx[i] + v0;
      }
      for (let k = 0; k < 3; k++) {
        box.min[k] = Math.min(box.min[k], c.center[k] - c.radius);
        box.max[k] = Math.max(box.max[k], c.center[k] + c.radius);
      }
      v0 += n;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('normal', new BufferAttribute(nor, 3));
    g.setAttribute('aForward', new BufferAttribute(fwd, 3));
    g.setAttribute('aRoad', new BufferAttribute(rd, 4));
    g.setAttribute('aRoadB', new BufferAttribute(rb, 4));
    g.setIndex(new BufferAttribute(index, 1));
    g.addGroup(0, ri, 0);
    g.addGroup(ri, ic - ri, 1);
    // Bounding sphere around the parts' spheres (conservative).
    const center = new Vector3((box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2);
    let radius = 0;
    for (const { c } of parts) radius = Math.max(radius, center.distanceTo(new Vector3(...c.center)) + c.radius);
    g.boundingSphere = new Sphere(center.clone(), radius);
    const kind = key.slice(0, key.indexOf(':'));
    const m = mats.get(kind)!;
    const mesh = new Mesh(g, [m.road, m.verge]);
    mesh.name = `roads-${key}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.renderOrder = 5; // before the terrain (early-z rejects the ground under the road)
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    chunks.push({ mesh, center, radius });
    triangles += ic / 3;
  }
  group.matrixAutoUpdate = false;
  ctx.scene.add(group);

  let maxDist = 6000;
  const sys: GameSystem & { stats(): Record<string, number> } = {
    name: 'roads',
    update(c: GameContext) {
      const p = c.camera.position;
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        const d = ch.center.distanceTo(p) - ch.radius;
        ch.mesh.visible = d < maxDist;
      }
    },
    applySettings(c: GameContext) {
      maxDist = c.quality.id === 'low' ? 3500 : 6000;
    },
    stats() {
      let visible = 0;
      for (const ch of chunks) if (ch.mesh.visible) visible++;
      return { chunks: chunks.length, visible, triangles };
    },
    dispose() {
      ctx.scene.remove(group);
      for (const ch of chunks) ch.mesh.geometry.dispose();
      for (const m of mats.values()) { m.road.dispose(); m.verge.dispose(); }
      for (const s of sets.values()) for (const t of [s.albedo, s.normal, s.arm] as Texture[]) t.dispose();
    },
  };
  sys.applySettings!(ctx);
  if (TEST_MODE) (window as unknown as { __tarnwald?: Record<string, unknown> }).__tarnwald!.roads = sys;
  return sys;
}
