import { describe, expect, it } from 'vitest';
import { createAssetLoader } from '../src/core/assets';
import { modelTemplate } from '../src/core/gltfUtil';
import { Box3, Vector3 } from 'three';

function mockFetch(routes: Record<string, (n: number) => Response>) {
  const calls: Record<string, number> = {};
  const f = (async (url: string) => {
    calls[url] = (calls[url] ?? 0) + 1;
    const r = routes[url];
    return r ? r(calls[url]) : new Response('missing', { status: 404 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const manifest = {
  version: 1, models: {}, terrainLayers: {}, roadSurfaces: {}, textures: {}, sky: {},
  files: { 'a.bin.png': { bytes: 5 } },
  catalog: { tree_fir: { size: [7, 26, 7], category: 'tree' } },
};

describe('assets retry and fallback', () => {
  it('retries 5xx with backoff, then succeeds and counts bytes', async () => {
    const { f, calls } = mockFetch({
      'd/manifest.json': () => new Response(JSON.stringify(manifest)),
      'd/a.bin.png': (n) => (n < 3 ? new Response('busy', { status: 503 }) : new Response(new Uint8Array([1, 2, 3, 4, 5]))),
    });
    const progress: number[] = [];
    const a = await createAssetLoader({ base: 'd/', renderer: null, getQuality: () => null, fetchImpl: f, retryDelays: [1, 1], onProgress: (l) => progress.push(l) });
    const b = await a.bytes('a.bin.png');
    expect([...b]).toEqual([1, 2, 3, 4, 5]);
    expect(calls['d/a.bin.png']).toBe(3);
    expect(a.progress.loaded).toBeGreaterThanOrEqual(5);
  });

  it('fails fast on 404 and 415 (no retries)', async () => {
    const { f, calls } = mockFetch({
      'd/manifest.json': () => new Response(JSON.stringify(manifest)),
      'd/x.glb': () => new Response('unsupported', { status: 415 }),
    });
    const a = await createAssetLoader({ base: 'd/', renderer: null, getQuality: () => null, fetchImpl: f, retryDelays: [1, 1] });
    await expect(a.bytes('x.glb')).rejects.toThrow(/415/);
    expect(calls['d/x.glb']).toBe(1);
    await expect(a.bytes('nope.png')).rejects.toThrow(/404/);
  });

  it('missing manifest gives an empty one; unknown models become placeholder boxes of catalog size', async () => {
    const { f } = mockFetch({});
    const a = await createAssetLoader({ base: 'd/', renderer: null, getQuality: () => null, fetchImpl: f, retryDelays: [] });
    expect(a.manifest.models).toEqual({});
    await expect(a.gltf('tree_fir')).rejects.toThrow();

    const { f: f2 } = mockFetch({ 'd/manifest.json': () => new Response(JSON.stringify(manifest)) });
    const b = await createAssetLoader({ base: 'd/', renderer: null, getQuality: () => null, fetchImpl: f2, retryDelays: [] });
    const t = await modelTemplate(b, 'tree_fir');
    expect(t.userData.placeholder).toBe(true);
    const size = new Box3().setFromObject(t).getSize(new Vector3());
    expect(size.y).toBeCloseTo(26, 3);
    expect(size.x).toBeCloseTo(7, 3);
  });
});
