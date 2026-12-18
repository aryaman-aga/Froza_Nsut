/**
 * Helpers for models loaded through AssetLoader.gltf(): kit nodes, placeholders, and baking quantized
 * glTF meshes into plain Float32 geometry (needed before instancing or merging; see architecture §6).
 * Owner: integrator.
 */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Group, Matrix3, Matrix4, Mesh, MeshStandardMaterial,
  type Material, type Object3D,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AssetLoader, ModelEntry } from './contracts';

export interface MeshPart { geometry: BufferGeometry; material: Material; matrix: Matrix4 }
export interface BakedPart { geometry: BufferGeometry; material: Material }

const templates = new Map<string, Promise<Object3D>>();

/**
 * Template object for a model id, in model space (origin on the ground, front +Z). Shared: clone it
 * (`object.clone()`) before adding to a scene, or bake its meshes. Unbuilt or failing ids resolve to a
 * placeholder box of the catalog size (one warning per id).
 */
export function modelTemplate(assets: AssetLoader, id: string): Promise<Object3D> {
  let p = templates.get(id);
  if (!p) {
    p = loadTemplate(assets, id);
    templates.set(id, p);
  }
  return p;
}

async function loadTemplate(assets: AssetLoader, id: string): Promise<Object3D> {
  const entry = assets.manifest.models?.[id];
  if (!entry) {
    console.warn(`[models] "${id}" not built yet: placeholder`);
    return placeholder(assets, id);
  }
  try {
    const gltf = await assets.gltf(id);
    return kitNode(gltf.scene, entry, id);
  } catch (e) {
    console.warn(`[models] "${id}" failed to load: placeholder`, e);
    return placeholder(assets, id);
  }
}

/** The model's root: the whole scene, or the named kit node re-rooted so its own transform is ignored. */
export function kitNode(scene: Object3D, entry: ModelEntry, id: string): Object3D {
  if (!entry.node) {
    scene.name = scene.name || id;
    return scene;
  }
  const node = scene.getObjectByName(entry.node);
  if (!node) throw new Error(`node "${entry.node}" not found`);
  const g = new Group();
  g.name = id;
  for (const c of node.children) g.add(c.clone());
  return g;
}

/** Neutral box of the catalog size (origin on the ground). */
export function placeholder(assets: AssetLoader, id: string): Object3D {
  const size = assets.manifest.catalog?.[id]?.size ?? [1, 1, 1];
  const geo = new BoxGeometry(size[0], size[1], size[2]);
  geo.translate(0, size[1] / 2, 0);
  const m = new Mesh(geo, PLACEHOLDER_MATERIAL);
  m.name = id;
  m.userData.placeholder = true;
  const g = new Group();
  g.name = id;
  g.userData.placeholder = true;
  g.add(m);
  return g;
}

export const PLACEHOLDER_MATERIAL = new MeshStandardMaterial({ color: 0x8a8580, roughness: 0.85, metalness: 0 });

/** LOD roots of a template in order (by the manifest's `lods`), or [template] if it has none. */
export function lodRoots(template: Object3D, entry: ModelEntry | undefined): Object3D[] {
  if (!entry?.lods?.length || template.userData.placeholder) return [template];
  const out: Object3D[] = [];
  for (const l of entry.lods) {
    const n = template.getObjectByName(l.node);
    if (n) out.push(n);
  }
  return out.length ? out : [template];
}

/** Every mesh under root with its matrix relative to root (root's own transform excluded). */
export function extractMeshes(root: Object3D): MeshPart[] {
  const parts: MeshPart[] = [];
  root.updateWorldMatrix(true, true);
  const inv = new Matrix4().copy(root.matrixWorld).invert();
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const matrix = new Matrix4().multiplyMatrices(inv, m.matrixWorld);
    if (mats.length === 1) parts.push({ geometry: m.geometry, material: mats[0], matrix });
    else {
      // Multi-material mesh: split by group.
      for (const grp of m.geometry.groups) {
        const g = m.geometry.clone();
        g.clearGroups();
        g.setDrawRange(grp.start, grp.count);
        parts.push({ geometry: g, material: mats[grp.materialIndex ?? 0], matrix });
      }
    }
  });
  return parts;
}

/** Copy of geometry with every attribute de-quantized to Float32 and the matrix applied. */
export function bakeGeometry(geometry: BufferGeometry, matrix: Matrix4 | null): BufferGeometry {
  const out = new BufferGeometry();
  for (const [name, attr] of Object.entries(geometry.attributes)) {
    const n = attr.count, size = attr.itemSize;
    const arr = new Float32Array(n * size);
    for (let i = 0; i < n; i++) {
      arr[i * size] = attr.getX(i);
      if (size > 1) arr[i * size + 1] = attr.getY(i);
      if (size > 2) arr[i * size + 2] = attr.getZ(i);
      if (size > 3) arr[i * size + 3] = attr.getW(i);
    }
    out.setAttribute(name, new BufferAttribute(arr, size));
  }
  if (geometry.index) {
    const idx = geometry.index;
    const start = geometry.drawRange.start, count = Math.min(geometry.drawRange.count, idx.count - start);
    const src = idx.array as ArrayLike<number>;
    const IndexArray = out.attributes.position.count > 65535 ? Uint32Array : Uint16Array;
    const arr = new IndexArray(count);
    for (let i = 0; i < count; i++) arr[i] = src[start + i];
    out.setIndex(new BufferAttribute(arr, 1));
  }
  if (matrix) {
    out.applyMatrix4(matrix); // positions, normals (normal matrix), tangents
    const det = matrix.determinant();
    if (det < 0 && out.index) {
      // Mirrored transform: flip winding so faces stay front-facing.
      const a = out.index.array as Uint16Array | Uint32Array;
      for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; }
    }
  }
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Bake every mesh under root into model space and merge geometries that share a material (fewer draw calls). */
export function bakeAndMergeByMaterial(root: Object3D): BakedPart[] {
  const byMat = new Map<Material, BufferGeometry[]>();
  for (const p of extractMeshes(root)) {
    const g = bakeGeometry(p.geometry, p.matrix);
    const list = byMat.get(p.material) ?? [];
    list.push(g);
    byMat.set(p.material, list);
  }
  const out: BakedPart[] = [];
  for (const [material, geos] of byMat) {
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(normalizeAttributes(geos), false);
    if (merged) out.push({ geometry: merged, material });
  }
  return out;
}

/** mergeGeometries needs identical attribute sets: keep only attributes present in every geometry. */
function normalizeAttributes(geos: BufferGeometry[]): BufferGeometry[] {
  const common = Object.keys(geos[0].attributes).filter((k) => geos.every((g) => g.attributes[k]));
  for (const g of geos) for (const k of Object.keys(g.attributes)) if (!common.includes(k)) g.deleteAttribute(k);
  const anyIndex = geos.some((g) => g.index);
  if (anyIndex) for (const g of geos) if (!g.index) {
    const n = g.attributes.position.count;
    const arr = new Uint32Array(n);
    for (let i = 0; i < n; i++) arr[i] = i;
    g.setIndex(new BufferAttribute(arr, 1));
  }
  return geos;
}

export const _scratch = { m3: new Matrix3() };
