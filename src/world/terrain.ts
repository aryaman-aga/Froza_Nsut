/**
 * Terrain system: CDLOD quadtree tiles over the core square (instanced grid, heights from a float texture,
 * geomorphing, skirts), a far ring to ±16 km from the far heightmap, and photo-scanned layer shading
 * (terrainMaterial.ts). Owner: Task 8.
 *
 * Exposes the GPU height texture for other systems' shaders as
 *   ctx.scene.userData.heightTexture = { texture, min, size, res }
 * (R32F metres, flipY false, texel-centre convention: uv = ((x − min)/size, (z − min)/size)).
 */
import {
  Color, DataArrayTexture, DataTexture, FloatType, Frustum, InstancedBufferGeometry, InstancedInterleavedBuffer,
  InterleavedBufferAttribute, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, NearestFilter, NoColorSpace,
  RedFormat, RepeatWrapping, RGBAFormat, RGFormat, SRGBColorSpace, Texture, UnsignedByteType, Vector3, Vector4,
  BufferAttribute, ClampToEdgeWrapping, Sphere, DynamicDrawUsage,
} from 'three';
import type { GameContext, GameSystem, RoadData, RoadNode, WorldMeta } from '../core/contracts';
import { TEST_MODE } from '../core/config';
import {
  LodSelector, NODE_STRIDE, buildGridMesh, buildHeightBounds, buildNormalRG, makeLodConfig, sampleHeight,
  type BoxTest, type HeightBounds, type LodConfig, type RegionTest,
} from './terrainLod';
import {
  LAYER_DEFAULTS, LAYER_NAMES, LAYERS, createTerrainMaterials, type TerrainShaderOptions, type TerrainUniforms,
} from './terrainMaterial';

/* ------------------------------------------------------------------ */
/* World data for rendering (defensive: works before Task 2/3 land)     */
/* ------------------------------------------------------------------ */

export interface RenderWorld {
  meta: WorldMeta;
  /** Core heights (m), res² row-major (row = z). */
  heights: Float32Array;
  res: number; min: number; size: number;
  farHeights: Float32Array;
  farRes: number; farMin: number; farSize: number;
  /** 2048² RGBA8 maps (null if unavailable). */
  splat0: Uint8Array | null;
  splat1: Uint8Array | null;
  masks: Uint8Array | null;
  mapsRes: number;
  roads: RoadData[];
  nodes: RoadNode[];
  /** True if real world data was found (from ctx.world or the files). */
  real: boolean;
}

const renderWorldCache = new WeakMap<object, Promise<RenderWorld>>();

/** World data for the terrain/road/water renderers, from ctx.world when it's real, else straight from the files. */
export function getRenderWorld(ctx: GameContext): Promise<RenderWorld> {
  let p = renderWorldCache.get(ctx);
  if (!p) {
    p = loadRenderWorld(ctx);
    renderWorldCache.set(ctx, p);
  }
  return p;
}

const warned = new Set<string>();
function warnOnce(key: string, ...msg: unknown[]) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(...msg);
}

function u16ToMetres(img: { data: Uint8Array | Uint16Array; width: number; height: number }, hMin: number, hMax: number): Float32Array {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  const k = (hMax - hMin) / 65535;
  const d = img.data;
  for (let i = 0; i < n; i++) out[i] = hMin + d[i] * k;
  return out;
}

function parseRoads(json: unknown): { roads: RoadData[]; nodes: RoadNode[] } {
  const roads: RoadData[] = [];
  const nodesRaw = (json as { nodes?: RoadNode[] })?.nodes;
  const nodes: RoadNode[] = Array.isArray(nodesRaw) ? nodesRaw.map((n) => ({ id: Number(n.id), x: n.x, y: n.y, z: n.z, roads: (n.roads ?? []).map(Number) })) : [];
  const list = (json as { roads?: unknown[] })?.roads;
  if (!Array.isArray(list)) return { roads, nodes };
  for (const r of list as Record<string, unknown>[]) {
    const raw = r.samples as number[][] | undefined;
    if (!Array.isArray(raw) || raw.length < 2) continue;
    const samples = new Float32Array(raw.length * 4);
    const s = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      samples.set([raw[i][0], raw[i][1], raw[i][2], raw[i][3] ?? 0], i * 4);
      if (i > 0) s[i] = s[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][2] - raw[i - 1][2]);
    }
    const barriers = (r.barriers as RoadData['barriers']) ?? { left: [], right: [] };
    roads.push({
      id: Number(r.id), name: String(r.name ?? ''), kind: (r.kind as RoadData['kind']) ?? 'asphalt',
      width: Number(r.width ?? 6), shoulder: Number(r.shoulder ?? 0.5), markings: (r.markings as RoadData['markings']) ?? 'none',
      samples, s, length: s[s.length - 1], bridges: (r.bridges as [number, number][]) ?? [],
      barriers: { left: barriers.left ?? [], right: barriers.right ?? [] },
      startNode: Number(r.startNode ?? -1), endNode: Number(r.endNode ?? -1),
    });
  }
  return { roads, nodes };
}

async function loadRenderWorld(ctx: GameContext): Promise<RenderWorld> {
  const w = ctx.world;
  let meta: WorldMeta = w.meta;
  const coreOk = (m: WorldMeta, h: ArrayLike<number>) => m.core.res > 2 && h.length >= m.core.res * m.core.res;
  if (coreOk(meta, w.heights)) {
    const farOk = meta.far.res > 2 && w.farHeights.length >= meta.far.res * meta.far.res;
    const mapsOk = w.splat0.length >= meta.maps.res * meta.maps.res * 4;
    return {
      meta, heights: w.heights, res: meta.core.res, min: meta.core.min, size: meta.core.size,
      farHeights: farOk ? w.farHeights : new Float32Array(4), farRes: farOk ? meta.far.res : 2, farMin: meta.far.min, farSize: meta.far.size,
      splat0: mapsOk ? w.splat0 : null, splat1: mapsOk ? w.splat1 : null, masks: mapsOk ? w.masks : null, mapsRes: meta.maps.res,
      ...(w.roads.roads.length ? { roads: w.roads.roads, nodes: w.roads.nodes } : await loadRoadsFile(ctx, meta)),
      real: true,
    };
  }
  // ctx.world is the flat fallback: read the world files ourselves (Task 2 not landed yet).
  try {
    meta = await ctx.assets.json<WorldMeta>('world/world.json');
    const base = 'world/';
    const [hImg, fImg] = await Promise.all([
      ctx.assets.dataImage(base + meta.core.file),
      ctx.assets.dataImage(base + meta.far.file).catch(() => null),
    ]);
    const heights = u16ToMetres(hImg, meta.core.hMin, meta.core.hMax);
    const farHeights = fImg ? u16ToMetres(fImg, meta.far.hMin, meta.far.hMax) : new Float32Array(4);
    const maps = await Promise.all([meta.maps.splat0, meta.maps.splat1, meta.maps.masks].map((f) => ctx.assets.dataImage(base + f).catch(() => null)));
    const rgba = (m: typeof maps[number]) => (m && m.channels === 4 && m.bitDepth === 8 ? (m.data as Uint8Array) : null);
    const rn = await loadRoadsFile(ctx, meta);
    warnOnce('rw', '[terrain] ctx.world is a fallback; rendering from public/data/world directly');
    return {
      meta, heights, res: hImg.width, min: meta.core.min, size: meta.core.size,
      farHeights, farRes: fImg ? fImg.width : 2, farMin: meta.far.min, farSize: meta.far.size,
      splat0: rgba(maps[0]), splat1: rgba(maps[1]), masks: rgba(maps[2]), mapsRes: maps[0]?.width ?? 2,
      ...rn, real: true,
    };
  } catch (e) {
    warnOnce('rw-missing', '[terrain] world data missing; flat placeholder terrain', e);
    return {
      meta: w.meta, heights: new Float32Array(4), res: 2, min: w.meta.core.min, size: w.meta.core.size,
      farHeights: new Float32Array(4), farRes: 2, farMin: w.meta.far.min, farSize: w.meta.far.size,
      splat0: null, splat1: null, masks: null, mapsRes: 2, roads: [], nodes: [], real: false,
    };
  }
}

async function loadRoadsFile(ctx: GameContext, meta: WorldMeta): Promise<{ roads: RoadData[]; nodes: RoadNode[] }> {
  if (!meta.roads) return { roads: [], nodes: [] };
  try {
    return parseRoads(await ctx.assets.json('world/' + meta.roads));
  } catch {
    return { roads: [], nodes: [] };
  }
}

/** Terrain shading uniforms (for materials that reuse terrainSurface(), e.g. road verges); null until the terrain exists. */
const terrainShading = new WeakMap<object, TerrainUniforms>();
export function getTerrainShading(ctx: GameContext): TerrainUniforms | null {
  return terrainShading.get(ctx) ?? null;
}

/** Bilinear height of the render world (core inside the core square, far outside). */
export function renderHeightAt(rw: RenderWorld, x: number, z: number): number {
  const inCore = x >= rw.min && z >= rw.min && x <= rw.min + rw.size && z <= rw.min + rw.size;
  if (inCore || rw.farRes <= 2) return sampleHeight(rw.heights, rw.res, rw.min, rw.size, x, z);
  return sampleHeight(rw.farHeights, rw.farRes, rw.farMin, rw.farSize, x, z);
}

/* ------------------------------------------------------------------ */
/* Textures                                                             */
/* ------------------------------------------------------------------ */

function floatTexture(data: Float32Array, res: number, linear: boolean): DataTexture {
  const t = new DataTexture(data, res, res, RedFormat, FloatType);
  t.minFilter = linear ? LinearFilter : NearestFilter;
  t.magFilter = linear ? LinearFilter : NearestFilter;
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.flipY = false;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

function byteTexture(data: Uint8Array, res: number, format: typeof RGFormat | typeof RGBAFormat, anisotropy = 1): DataTexture {
  const t = new DataTexture(data, res, res, format, UnsignedByteType);
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = true;
  t.flipY = false;
  t.unpackAlignment = format === RGFormat ? 2 : 4;
  t.colorSpace = NoColorSpace;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

/** 256² tileable RGBA noise (R value noise, G finer octave, B hashed, A cellular-ish), used if textures.noise is missing. */
export function makeNoiseTexture(): DataTexture {
  const N = 256;
  const data = new Uint8Array(N * N * 4);
  const hash = (x: number, y: number, s: number) => {
    let h = (Math.imul(x & 255, 374761393) + Math.imul(y & 255, 668265263) + Math.imul(s, 2246822519)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const value = (x: number, y: number, period: number, s: number) => {
    const fx = (x / N) * period, fy = (y / N) * period;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const g = (a: number, b: number) => hash(((a % period) + period) % period, ((b % period) + period) % period, s);
    return (g(ix, iy) * (1 - sx) + g(ix + 1, iy) * sx) * (1 - sy) + (g(ix, iy + 1) * (1 - sx) + g(ix + 1, iy + 1) * sx) * sy;
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 4;
      const r = value(x, y, 8, 1) * 0.6 + value(x, y, 16, 2) * 0.28 + value(x, y, 32, 3) * 0.12;
      const g = value(x, y, 32, 4) * 0.6 + value(x, y, 64, 5) * 0.4;
      // Cellular-ish: distance to hashed points on a 16-cell grid.
      const cx = (x / N) * 16, cy = (y / N) * 16;
      let best = 9;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const gx = Math.floor(cx) + dx, gy = Math.floor(cy) + dy;
          const px = gx + hash(((gx % 16) + 16) % 16, ((gy % 16) + 16) % 16, 7), py = gy + hash(((gx % 16) + 16) % 16, ((gy % 16) + 16) % 16, 8);
          best = Math.min(best, Math.hypot(px - cx, py - cy));
        }
      }
      data[o] = Math.round(r * 255);
      data[o + 1] = Math.round(g * 255);
      data[o + 2] = Math.round(hash(x, y, 9) * 255);
      data[o + 3] = Math.round(Math.min(1, best) * 255);
    }
  }
  const t = new DataTexture(data, N, N, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

const noiseCache = new WeakMap<object, Promise<Texture>>();
/** The shared noise texture (manifest textures.noise or a generated one). */
export function getNoiseTexture(ctx: GameContext): Promise<Texture> {
  let p = noiseCache.get(ctx);
  if (!p) {
    const path = ctx.assets.manifest.textures?.noise;
    p = (path ? ctx.assets.texture(path, { srgb: false, repeat: true }).catch(() => makeNoiseTexture()) : Promise.resolve(makeNoiseTexture()));
    noiseCache.set(ctx, p);
  }
  return p;
}

type MapKind = 'albedo' | 'normal' | 'arm';

/** Procedural stand-in for a missing layer map (small, upscaled by the decoder). */
async function fallbackLayerBitmap(layer: string, kind: MapKind, size: number): Promise<ImageBitmap> {
  const N = 128;
  const img = new ImageData(N, N);
  const d = LAYER_DEFAULTS[layer] ?? LAYER_DEFAULTS.grass;
  const toSrgb = (c: number) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  let seed = 1;
  for (const ch of layer) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rnd = (x: number, y: number) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + seed) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 4;
      const n = (rnd(x, y) + rnd(x >> 2, y >> 2) + rnd(x >> 4, y >> 4)) / 3;
      if (kind === 'albedo') {
        const v = 0.75 + 0.5 * n;
        img.data[o] = toSrgb(d.fallback[0] * v); img.data[o + 1] = toSrgb(d.fallback[1] * v); img.data[o + 2] = toSrgb(d.fallback[2] * v);
        img.data[o + 3] = Math.round(n * 255);
      } else if (kind === 'normal') {
        img.data[o] = 128 + Math.round((rnd(x + 7, y) - 0.5) * 30); img.data[o + 1] = 128 + Math.round((rnd(x, y + 7) - 0.5) * 30);
        img.data[o + 2] = 250; img.data[o + 3] = 255;
      } else {
        img.data[o] = 255; img.data[o + 1] = Math.round(d.rough * 255); img.data[o + 2] = 0; img.data[o + 3] = 255;
      }
    }
  }
  return createImageBitmap(img, { resizeWidth: size, resizeHeight: size, resizeQuality: 'pixelated', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}

interface LayerArrays { albedo: DataArrayTexture; normal: DataArrayTexture; arm: DataArrayTexture; tiles: number[]; missing: string[] }

async function loadLayerArrays(ctx: GameContext, sizes: Record<MapKind, number>): Promise<LayerArrays> {
  const layersMf = ctx.assets.manifest.terrainLayers ?? {};
  const missing: string[] = [];
  const make = (size: number, srgb: boolean) => {
    const t = new DataArrayTexture(null, size, size, LAYERS);
    t.format = RGBAFormat;
    t.type = UnsignedByteType;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.mipmapsAutoUpdate = false;
    t.anisotropy = Math.min(ctx.quality.anisotropy, ctx.renderer.capabilities.getMaxAnisotropy());
    t.flipY = false;
    t.unpackAlignment = 4;
    t.source.dataReady = false;
    t.needsUpdate = true;
    return t;
  };
  const arrays: Record<MapKind, DataArrayTexture> = { albedo: make(sizes.albedo, true), normal: make(sizes.normal, false), arm: make(sizes.arm, false) };
  const tiles: number[] = [];
  const jobs: Promise<{ kind: MapKind; layer: number; bmp: ImageBitmap }>[] = [];
  LAYER_NAMES.forEach((name, li) => {
    const set = layersMf[name];
    tiles.push(set?.tile ?? LAYER_DEFAULTS[name].tile);
    if (!set) missing.push(name);
    for (const kind of ['albedo', 'normal', 'arm'] as MapKind[]) {
      const size = sizes[kind];
      const path = set?.[kind];
      const job = (async () => {
        let bmp: ImageBitmap;
        try {
          if (!path) throw new Error('missing');
          bmp = await ctx.assets.bitmap(path, size);
          if (bmp.width !== size || bmp.height !== size) {
            const r = await createImageBitmap(bmp, { resizeWidth: size, resizeHeight: size, resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
            bmp.close();
            bmp = r;
          }
        } catch (e) {
          if (path) warnOnce(`layer-${name}-${kind}`, `[terrain] ${path} failed; procedural stand-in`, e);
          bmp = await fallbackLayerBitmap(name, kind, size);
        }
        return { kind, layer: li, bmp };
      })();
      jobs.push(job);
    }
  });
  const results = await Promise.all(jobs);
  const pos = new Vector3();
  const counts: Record<MapKind, number> = { albedo: 0, normal: 0, arm: 0 };
  for (const r of results) {
    const arr = arrays[r.kind];
    counts[r.kind]++;
    arr.mipmapsAutoUpdate = counts[r.kind] === LAYERS; // generate mipmaps once, after the last layer
    const src = new Texture(r.bmp as unknown as HTMLImageElement);
    src.flipY = false;
    pos.set(0, 0, r.layer);
    ctx.renderer.copyTextureToTexture(src, arr, null, pos);
    src.dispose();
    r.bmp.close();
  }
  if (missing.length) warnOnce('layers-missing', `[terrain] terrain layers not built yet (procedural stand-ins): ${missing.join(', ')}`);
  return { ...arrays, tiles, missing };
}

/* ------------------------------------------------------------------ */
/* The terrain system                                                   */
/* ------------------------------------------------------------------ */

interface TileSet {
  cfg: LodConfig;
  bounds: HeightBounds;
  selector: LodSelector;
  buffer: InstancedInterleavedBuffer;
}

function makeTileSet(cfg: LodConfig, bounds: HeightBounds, capacity: number): TileSet {
  const selector = new LodSelector(cfg, bounds, capacity);
  const buffer = new InstancedInterleavedBuffer(selector.selection.data, NODE_STRIDE, 1);
  buffer.setUsage(DynamicDrawUsage);
  return { cfg, bounds, selector, buffer };
}

function presetShader(ctx: GameContext, far: boolean): TerrainShaderOptions {
  const id = ctx.quality.id;
  return {
    far,
    layersPerPixel: far ? 2 : id === 'low' ? 2 : id === 'ultra' ? 4 : 3,
    antiTile: id !== 'low',
    triplanar: id !== 'low',
  };
}

export async function createTerrain(ctx: GameContext): Promise<GameSystem> {
  const rw = await getRenderWorld(ctx);
  const caps = ctx.caps;
  const q = ctx.quality;
  const linearFloat = !!caps.floatLinear;

  // Height + normal textures (core and far).
  const coreHeights = rw.res > 2 ? rw.heights : new Float32Array(4);
  const coreRes = rw.res > 2 ? rw.res : 2;
  const heightTex = floatTexture(coreHeights, coreRes, linearFloat);
  heightTex.name = 'terrain-height';
  const coreNormal = byteTexture(buildNormalRG(coreHeights, coreRes, rw.size / coreRes), coreRes, RGFormat, 4);
  const farRes = rw.farRes > 2 ? rw.farRes : 2;
  const farData = rw.farRes > 2 ? rw.farHeights : new Float32Array(4);
  const farHeightTex = floatTexture(farData, farRes, linearFloat);
  const farNormal = byteTexture(buildNormalRG(farData, farRes, rw.farSize / farRes), farRes, RGFormat, 2);
  ctx.scene.userData.heightTexture = { texture: heightTex, min: rw.min, size: rw.size, res: coreRes };

  // Splat and mask maps.
  const mapsRes = rw.mapsRes;
  const fallbackSplat = () => { const d = new Uint8Array(16); for (let i = 0; i < 4; i++) d[i * 4] = 255; return d; };
  const splat0 = byteTexture(rw.splat0 ?? fallbackSplat(), rw.splat0 ? mapsRes : 2, RGBAFormat, 4);
  const splat1 = byteTexture(rw.splat1 ?? new Uint8Array(16), rw.splat1 ? mapsRes : 2, RGBAFormat, 4);
  const masks = byteTexture(rw.masks ?? new Uint8Array([0, 0, 128, 255, 0, 0, 128, 255, 0, 0, 128, 255, 0, 0, 128, 255]), rw.masks ? mapsRes : 2, RGBAFormat, 4);

  // Layer texture arrays.
  const maxTex = Math.min(q.textureMaxSize, caps.maxTextureSize || 4096);
  const sizes: Record<MapKind, number> = {
    albedo: Math.min(2048, maxTex),
    normal: maxTex >= 4096 ? 2048 : Math.min(1024, maxTex),
    arm: Math.min(1024, maxTex),
  };
  const [layers, noise] = await Promise.all([loadLayerArrays(ctx, sizes), getNoiseTexture(ctx)]);

  const layerParams = LAYER_NAMES.map((n) => new Vector4(...LAYER_DEFAULTS[n].params));
  const waterLevel = rw.meta.waterLevel ?? 0;
  const makeUniforms = (far: boolean): TerrainUniforms => ({
    tTerrainHeight: { value: far ? farHeightTex : heightTex },
    tTerrainNormal: { value: far ? farNormal : coreNormal },
    uTerrainHeightInfo: { value: far ? new Vector4(rw.farMin, rw.farSize, farRes, 1 / farRes) : new Vector4(rw.min, rw.size, coreRes, 1 / coreRes) },
    uTerrainLodCam: { value: new Vector4() },
    tSplat0: { value: splat0 },
    tSplat1: { value: splat1 },
    tMasks: { value: masks },
    uMapInfo: { value: new Vector4(rw.min, rw.size, rw.size / Math.max(2, mapsRes), 0) },
    tLayerAlbedo: { value: layers.albedo },
    tLayerNormal: { value: layers.normal },
    tLayerArm: { value: layers.arm },
    uLayerTile: { value: layers.tiles.map((t) => 1 / Math.max(0.1, t)) },
    uLayerParams: { value: layerParams },
    tTerrainNoise: { value: noise },
    uTerrainFx: { value: new Vector4(waterLevel, 0, 1, 0) },
    uCanopyColor: { value: new Color(0.028, 0.046, 0.026) },
    uTerrainCamPos: { value: new Vector3() },
  });
  const coreU = makeUniforms(false);
  const farU = makeUniforms(true);
  terrainShading.set(ctx, coreU);

  // Geometry: one grid mesh shared by all tiles; per-instance node data straight from the selector buffers.
  const GRID_N = 32;
  const grid = buildGridMesh(GRID_N);
  const makeGeometry = (main: TileSet, shadow: TileSet | null) => {
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new BufferAttribute(grid.positions, 3));
    g.setIndex(new BufferAttribute(grid.indices, 1));
    g.setAttribute('aNode', new InterleavedBufferAttribute(main.buffer, 4, 0));
    g.setAttribute('aNodeB', new InterleavedBufferAttribute(main.buffer, 4, 4));
    if (shadow) {
      g.setAttribute('aNodeS', new InterleavedBufferAttribute(shadow.buffer, 4, 0));
      g.setAttribute('aNodeBS', new InterleavedBufferAttribute(shadow.buffer, 4, 4));
    }
    g.instanceCount = 0;
    g.boundingSphere = new Sphere(new Vector3(), 1e7);
    return g;
  };

  // LOD configs.
  let core!: TileSet, shadowTiles!: TileSet, far!: TileSet;
  const buildTileSets = () => {
    const spacing = Math.max(0.25, q.terrainBaseSpacing);
    const leaf = GRID_N * spacing;
    const cfg = makeLodConfig({ min: rw.min, size: rw.size, leafSize: leaf, gridN: GRID_N, lodScale: ctx.quality.terrainLodScale });
    const bounds = buildHeightBounds(cfg, coreHeights, coreRes, rw.meta.core.hMin, rw.meta.core.hMax);
    core = makeTileSet(cfg, bounds, 4096);
    // Shadow casters: one level coarser (≥ 2 m spacing), tighter ranges; reuses the bounds pyramid.
    const scfg = makeLodConfig({ min: rw.min, size: rw.size, leafSize: leaf * 2, gridN: GRID_N, rangeFactor: 4 });
    shadowTiles = makeTileSet(scfg, { levels: bounds.levels.slice(1) }, 4096);
    const fcfg = makeLodConfig({ min: rw.farMin, size: rw.farSize, leafSize: rw.farSize / 32, gridN: GRID_N, rangeFactor: 6 });
    far = makeTileSet(fcfg, buildHeightBounds(fcfg, farData, farRes, rw.meta.far.hMin, rw.meta.far.hMax), 4096);
  };
  buildTileSets();
  // Pre-flight for the core grid spacing: square size must be a power-of-two multiple of the leaf.
  const coreOpts = presetShader(ctx, false);
  const coreMats = createTerrainMaterials(coreU, coreOpts);
  const farMats = createTerrainMaterials(farU, presetShader(ctx, true));
  coreMats.depthMaterial.defines = { ...coreMats.depthMaterial.defines, aNode: 'aNodeS', aNodeB: 'aNodeBS' };
  for (const m of [coreMats.material, farMats.material]) ctx.env.patchMaterial(m, { fog: true, shadows: true, terrainShadow: true });

  const coreMesh = new Mesh(makeGeometry(core, shadowTiles), coreMats.material);
  coreMesh.name = 'terrain';
  coreMesh.frustumCulled = false;
  coreMesh.receiveShadow = true;
  coreMesh.castShadow = q.shadowCascades > 0;
  coreMesh.customDepthMaterial = coreMats.depthMaterial;
  coreMesh.renderOrder = 10; // after other opaque objects: occluded terrain fragments fail early-z
  coreMesh.matrixAutoUpdate = false;
  let mainCount = 0, shadowCount = 0;
  coreMesh.onBeforeShadow = () => { (coreMesh.geometry as InstancedBufferGeometry).instanceCount = shadowCount; };
  coreMesh.onAfterShadow = () => { (coreMesh.geometry as InstancedBufferGeometry).instanceCount = mainCount; };

  const farMesh = new Mesh(makeGeometry(far, null), farMats.material);
  farMesh.name = 'terrain-far';
  farMesh.frustumCulled = false;
  farMesh.receiveShadow = false;
  farMesh.castShadow = false;
  farMesh.renderOrder = 11;
  farMesh.matrixAutoUpdate = false;
  const farOn = rw.farRes > 2;
  farMesh.visible = farOn;
  ctx.scene.add(coreMesh, farMesh);

  // Per-frame scratch (no allocations in update).
  const frustum = new Frustum();
  const projScreen = new Matrix4();
  const cull: BoxTest = (x0, y0, z0, x1, y1, z1) => {
    const planes = frustum.planes;
    for (let i = 0; i < 6; i++) {
      const p = planes[i];
      const px = p.normal.x > 0 ? x1 : x0, py = p.normal.y > 0 ? y1 : y0, pz = p.normal.z > 0 ? z1 : z0;
      if (p.normal.x * px + p.normal.y * py + p.normal.z * pz + p.constant < 0) return false;
    }
    return true;
  };
  const cmin = rw.min, cmax = rw.min + rw.size;
  const region: RegionTest = (x0, z0, s) => {
    const x1 = x0 + s, z1 = z0 + s;
    if (x0 >= cmin && z0 >= cmin && x1 <= cmax && z1 <= cmax) return 1;
    if (x0 < cmax && x1 > cmin && z0 < cmax && z1 > cmin) return 2;
    return 0;
  };
  const selectOpts = { cull, region: null as RegionTest | null, maxDistance: Infinity };
  const shadowOpts = { cull: null, region: null, maxDistance: 500 };
  const farOpts = { cull, region, maxDistance: Infinity };

  const applyQualityUniforms = () => {
    const d = ctx.quality.treeImpostorDistance;
    coreU.uTerrainFx.value.set(waterLevel, d * 0.7, d * 1.05, 0);
    farU.uTerrainFx.value.set(waterLevel, 0, 1, 0);
    shadowOpts.maxDistance = ctx.quality.shadowDistance + 250;
    coreMesh.castShadow = ctx.quality.shadowCascades > 0;
  };
  applyQualityUniforms();
  let appliedSpacing = q.terrainBaseSpacing, appliedLodScale = q.terrainLodScale, appliedPreset = q.id;

  const sys: GameSystem & { stats(): Record<string, number> } = {
    name: 'terrain',
    update(c: GameContext) {
      const cam = c.camera;
      const p = cam.position;
      const ground = renderHeightAt(rw, p.x, p.z);
      const hc = Math.max(0, p.y - ground);
      coreU.uTerrainLodCam.value.set(p.x, p.z, hc, 0);
      farU.uTerrainLodCam.value.set(p.x, p.z, hc, 0);
      coreU.uTerrainCamPos.value.copy(p);
      farU.uTerrainCamPos.value.copy(p);
      coreU.uTerrainFx.value.w = c.time.now;
      projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreen);

      mainCount = core.selector.select(p.x, hc, p.z, selectOpts);
      const g = coreMesh.geometry as InstancedBufferGeometry;
      g.instanceCount = mainCount;
      core.buffer.clearUpdateRanges();
      core.buffer.addUpdateRange(0, mainCount * NODE_STRIDE);
      core.buffer.needsUpdate = true;
      if (coreMesh.castShadow) {
        shadowCount = shadowTiles.selector.select(p.x, hc, p.z, shadowOpts);
        shadowTiles.buffer.clearUpdateRanges();
        shadowTiles.buffer.addUpdateRange(0, shadowCount * NODE_STRIDE);
        shadowTiles.buffer.needsUpdate = true;
      }
      if (farOn) {
        const fc = far.selector.select(p.x, hc, p.z, farOpts);
        (farMesh.geometry as InstancedBufferGeometry).instanceCount = fc;
        far.buffer.clearUpdateRanges();
        far.buffer.addUpdateRange(0, fc * NODE_STRIDE);
        far.buffer.needsUpdate = true;
      }
    },
    applySettings(c: GameContext) {
      const nq = c.quality;
      applyQualityUniforms();
      if (nq.terrainBaseSpacing !== appliedSpacing || nq.terrainLodScale !== appliedLodScale) {
        appliedSpacing = nq.terrainBaseSpacing; appliedLodScale = nq.terrainLodScale;
        buildTileSets();
        coreMesh.geometry.dispose();
        farMesh.geometry.dispose();
        coreMesh.geometry = makeGeometry(core, shadowTiles);
        farMesh.geometry = makeGeometry(far, null);
      }
      if (nq.id !== appliedPreset) {
        appliedPreset = nq.id;
        const o = presetShader(c, false);
        const defs = coreMats.material.defines as Record<string, unknown>;
        defs.TERRAIN_K = Math.max(2, Math.min(4, o.layersPerPixel));
        if (o.antiTile) { defs.TERRAIN_ANTITILE = ''; defs.TERRAIN_SPLAT_BICUBIC = ''; } else { delete defs.TERRAIN_ANTITILE; delete defs.TERRAIN_SPLAT_BICUBIC; }
        if (o.triplanar) defs.TERRAIN_TRIPLANAR = ''; else delete defs.TERRAIN_TRIPLANAR;
        coreMats.material.needsUpdate = true;
      }
    },
    stats() {
      return { coreTiles: mainCount, shadowTiles: shadowCount, farTiles: (farMesh.geometry as InstancedBufferGeometry).instanceCount };
    },
    dispose() {
      ctx.scene.remove(coreMesh, farMesh);
      coreMesh.geometry.dispose();
      farMesh.geometry.dispose();
      for (const t of [heightTex, coreNormal, farHeightTex, farNormal, splat0, splat1, masks, layers.albedo, layers.normal, layers.arm]) t.dispose();
      coreMats.material.dispose(); coreMats.depthMaterial.dispose(); farMats.material.dispose(); farMats.depthMaterial.dispose();
    },
  };
  if (TEST_MODE) (window as unknown as { __tarnwald?: Record<string, unknown> }).__tarnwald!.terrain = sys;
  return sys;
}
