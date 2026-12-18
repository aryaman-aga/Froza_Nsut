/**
 * Asset loading: fetch with retries and byte progress, exact data-PNG decoding, containers,
 * textures via createImageBitmap, GLB models (container PNG -> GLTFLoader with meshopt).
 * Owner: integrator.
 */
import {
  Texture, SRGBColorSpace, NoColorSpace, RepeatWrapping, ClampToEdgeWrapping, LinearMipmapLinearFilter,
  LinearFilter, type WebGLRenderer,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { AssetLoader, DataImage, Manifest, QualityPreset } from './contracts';
import { decodePng, unpackContainer, toArrayBuffer } from './png';

export interface AssetLoaderOptions {
  /** Data root relative to the page, e.g. "data/". */
  base: string;
  renderer: WebGLRenderer | null;
  getQuality: () => QualityPreset | null;
  /** Called whenever byte progress changes. */
  onProgress?: (loaded: number, total: number) => void;
  /** Injected fetch (tests). */
  fetchImpl?: typeof fetch;
  /** Retry delays in ms (default [400, 1200]: 3 attempts). */
  retryDelays?: number[];
}

const EMPTY_MANIFEST: Manifest = { version: 1, models: {}, terrainLayers: {}, roadSurfaces: {}, textures: {}, sky: {}, files: {}, catalog: {} };

export class AssetError extends Error {
  constructor(public path: string, public status: number, message: string) { super(message); }
}

/** Load the manifest (missing manifest -> empty one, with a warning) and create the loader. */
export async function createAssetLoader(opts: AssetLoaderOptions): Promise<AssetLoader> {
  const loader = new Loader(opts, EMPTY_MANIFEST);
  try {
    loader.manifest = await loader.json<Manifest>('manifest.json');
  } catch (e) {
    console.warn('[assets] manifest.json unavailable; running without assets', e);
  }
  return loader;
}

class Loader implements AssetLoader {
  manifest: Manifest;
  private loaded = 0;
  private total = 0;
  private gltfCache = new Map<string, Promise<GLTF>>();
  private gltfLoader: GLTFLoader;
  private fetchImpl: typeof fetch;
  private warned = new Set<string>();

  constructor(private opts: AssetLoaderOptions, manifest: Manifest) {
    this.manifest = manifest;
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a));
    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setMeshoptDecoder(MeshoptDecoder);
  }

  get progress() { return { loaded: this.loaded, total: Math.max(this.total, this.loaded) }; }

  url(path: string): string {
    return this.opts.base + path.replace(/^\/+/, '');
  }

  has(idOrPath: string): boolean {
    return idOrPath in (this.manifest.models ?? {}) || idOrPath in (this.manifest.files ?? {});
  }

  private report() { this.opts.onProgress?.(this.loaded, Math.max(this.total, this.loaded)); }

  /** Fetch with retries (network errors and 5xx; 404/415 fail fast) and streamed byte progress. */
  async bytes(path: string): Promise<Uint8Array> {
    const expected = this.manifest.files?.[path]?.bytes ?? 0;
    this.total += expected;
    this.report();
    const delays = this.opts.retryDelays ?? [400, 1200];
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      let got = 0;
      try {
        const res = await this.fetchImpl(this.url(path));
        if (!res.ok) {
          const err = new AssetError(path, res.status, `${path}: HTTP ${res.status}`);
          if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw Object.assign(err, { fatal: true });
          throw err;
        }
        const len = Number(res.headers.get('content-length')) || 0;
        if (!expected && len) { this.total += len; }
        if (!res.body) {
          const buf = new Uint8Array(await res.arrayBuffer());
          got = buf.length;
          this.loaded += got;
          this.report();
          return buf;
        }
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          got += value.length;
          this.loaded += value.length;
          this.report();
        }
        if (chunks.length === 1) return chunks[0];
        const out = new Uint8Array(got);
        let o = 0;
        for (const c of chunks) { out.set(c, o); o += c.length; }
        return out;
      } catch (e) {
        this.loaded -= got; // retry counts again
        lastErr = e;
        if ((e as { fatal?: boolean }).fatal || attempt === delays.length) break;
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
    }
    this.total -= expected;
    this.report();
    throw lastErr instanceof Error ? lastErr : new Error(`${path}: ${String(lastErr)}`);
  }

  async json<T = unknown>(path: string): Promise<T> {
    const b = await this.bytes(path);
    return JSON.parse(new TextDecoder().decode(b)) as T;
  }

  async dataImage(path: string): Promise<DataImage> {
    const img = await decodePng(await this.bytes(path));
    return { width: img.width, height: img.height, channels: img.channels, bitDepth: img.bitDepth, data: img.data, text: img.text };
  }

  async container(path: string): Promise<Uint8Array> {
    return (await unpackContainer(await this.bytes(path))).bytes;
  }

  async bitmap(path: string, maxSize?: number): Promise<ImageBitmap> {
    const bytes = await this.bytes(path);
    const type = path.endsWith('.webp') ? 'image/webp' : path.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const blob = new Blob([toArrayBuffer(bytes)], { type });
    const limit = maxSize ?? this.opts.getQuality()?.textureMaxSize ?? 4096;
    // Decode once to learn the size; downscale in the decoder when above the preset's limit.
    const full = await createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    if (Math.max(full.width, full.height) <= limit) return full;
    const s = limit / Math.max(full.width, full.height);
    const w = Math.max(1, Math.round(full.width * s)), h = Math.max(1, Math.round(full.height * s));
    full.close();
    return createImageBitmap(blob, {
      imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
      resizeWidth: w, resizeHeight: h, resizeQuality: 'high',
    });
  }

  /** Texture with flipY = false (image row 0 at v = 0, like glTF). Colour textures pass srgb: true. */
  async texture(path: string, opts: { srgb?: boolean; repeat?: boolean; flipY?: boolean; anisotropy?: number } = {}): Promise<Texture> {
    const bmp = await this.bitmap(path);
    const tex = new Texture(bmp as unknown as HTMLImageElement);
    tex.flipY = false; // ImageBitmaps can't be flipped on upload; keep glTF's convention everywhere
    tex.colorSpace = opts.srgb ? SRGBColorSpace : NoColorSpace;
    tex.wrapS = tex.wrapT = opts.repeat === false ? ClampToEdgeWrapping : RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    const maxAniso = this.opts.renderer?.capabilities.getMaxAnisotropy() ?? 1;
    tex.anisotropy = Math.min(opts.anisotropy ?? this.opts.getQuality()?.anisotropy ?? 4, maxAniso);
    tex.name = path;
    tex.needsUpdate = true;
    return tex;
  }

  async gltf(id: string): Promise<GLTF> {
    const entry = this.manifest.models?.[id];
    if (!entry) throw new AssetError(id, 404, `model "${id}" is not in the manifest`);
    let p = this.gltfCache.get(entry.file);
    if (!p) {
      p = this.container(entry.file).then((bytes) => new Promise<GLTF>((resolve, reject) => {
        this.gltfLoader.parse(toArrayBuffer(bytes), this.url(entry.file.replace(/[^/]+$/, '')), resolve, reject);
      }));
      this.gltfCache.set(entry.file, p);
      p.catch(() => this.gltfCache.delete(entry.file));
    }
    return p;
  }

  /** Warn once per key. */
  warnOnce(key: string, ...msg: unknown[]) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(...msg);
  }
}
