import { describe, expect, it } from 'vitest';
import type { Capabilities, GameContext, PresetId, RenderPipeline, Settings } from '../src/core/contracts';
import { AUTO_MIN_SCALE, DEFAULT_SETTINGS } from '../src/core/config';
import { PRESETS, choosePreset } from '../src/render/quality';
import { classifyGpu, detectBrowser, snapRefresh } from '../src/render/capabilities';
import { createResolutionController } from '../src/render/resolution';
import {
  decodeRgbe, decodeSkyByte, encodeRgbe, encodeSkyByte, fromHalf, rgbeValue, toHalf, equirectDir, equirectU,
} from '../src/render/rgbe';

function caps(gpu: string, score: number | undefined, w: number, h: number, extra: Partial<Capabilities> = {}): Capabilities {
  const t = classifyGpu(gpu);
  return {
    gpu, tier: t.tier, isSoftware: t.isSoftware, nativeWidth: w, nativeHeight: h, dpr: 2, refreshHz: 120,
    maxTextureSize: 16384, colorBufferFloat: true, floatLinear: true, clipControl: true, timerQuery: false,
    deviceMemoryGB: 8, cores: 8, browser: 'chrome', benchmarkScore: score, ...extra,
  };
}

describe('choosePreset', () => {
  it('SwiftShader → low', () => {
    expect(choosePreset(caps('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 0.01, 960, 540))).toBe('low');
    expect(choosePreset(caps('llvmpipe (LLVM 15.0.7, 256 bits)', 5, 1920, 1080))).toBe('low');
  });
  it('Intel Iris at 4K with score 0.25 → low', () => {
    expect(choosePreset(caps('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)', 0.25, 3840, 2160))).toBe('low');
  });
  it('Apple M3 Pro: score 1.3 at 3456×2234 → low, score 3 at 1920×1080 → high', () => {
    expect(choosePreset(caps('ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)', 1.3, 3456, 2234))).toBe('low');
    expect(choosePreset(caps('ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)', 3, 1920, 1080))).toBe('high');
  });
  it('Apple M2 as measured (19 Dec): low at 1280×720 and 1920×1080 (medium runs 48-50 fps at 720p)', () => {
    const m2 = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)';
    expect(choosePreset(caps(m2, 0.38, 1280, 720))).toBe('low');
    expect(choosePreset(caps(m2, 0.63, 1920, 1080))).toBe('low');
  });
  it('RTX 4080 score 3 at 2560×1440 → ultra', () => {
    expect(choosePreset(caps('ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 (0x00002704) Direct3D11 vs_5_0 ps_5_0, D3D11)', 3, 2560, 1440))).toBe('ultra');
  });
  it('unknown renderer score 1 → medium at 1080p, low at 1440p', () => {
    expect(choosePreset(caps('Some Future GPU', 1, 2560, 1440))).toBe('low');
    expect(choosePreset(caps('', 1, 1920, 1080))).toBe('medium');
  });
  it('never ultra below tier 3, and weak scores fall back', () => {
    expect(choosePreset(caps('ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)', 9, 1920, 1080))).toBe('high');
    expect(choosePreset(caps('ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)', 0.1, 3456, 2234))).toBe('low');
    expect(choosePreset(caps('Apple GPU', undefined, 2880, 1800))).toBe('low'); // Safari masks the GPU: tier 1, default score
  });
});

describe('capabilities helpers', () => {
  it('classifies GPUs into tiers', () => {
    expect(classifyGpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)').tier).toBe(1);
    expect(classifyGpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)').tier).toBe(2);
    expect(classifyGpu('ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)').tier).toBe(3);
    expect(classifyGpu('NVIDIA GeForce RTX 3060 Laptop GPU').tier).toBe(2);
    expect(classifyGpu('NVIDIA GeForce RTX 4070').tier).toBe(3);
    expect(classifyGpu('AMD Radeon RX 6600 XT').tier).toBe(2);
    expect(classifyGpu('AMD Radeon RX 6800').tier).toBe(3);
    expect(classifyGpu('Intel(R) UHD Graphics 620').tier).toBe(1);
  });
  it('detects browsers and snaps refresh rates', () => {
    expect(detectBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toBe('chrome');
    expect(detectBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15')).toBe('safari');
    expect(detectBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe('edge');
    expect(snapRefresh(119.6)).toBe(120);
    expect(snapRefresh(59.9)).toBe(60);
    expect(snapRefresh(143)).toBe(144);
    expect(snapRefresh(NaN)).toBe(60);
  });
});

/* ---------------- resolution controller ---------------- */

interface FakePipeline extends RenderPipeline { calls: number[]; gpuMs: number }
function fakePipeline(): FakePipeline {
  const p = {
    calls: [] as number[], gpuMs: NaN, renderScale: 1,
    render() {}, resize() {}, applySettings() {},
    setRenderScale(s: number) { p.renderScale = s; p.calls.push(s); },
    stats() { return null as never; },
  };
  return p as unknown as FakePipeline;
}
function fakeCtx(c: Capabilities, preset: PresetId, settings: Partial<Settings> = {}): GameContext {
  const value = { ...structuredClone(DEFAULT_SETTINGS), ...settings } as Settings;
  return { caps: c, quality: PRESETS[preset], settings: { value, set() {}, save() {} } } as unknown as GameContext;
}
const fast = () => caps('NVIDIA GeForce RTX 4080', 3, 2560, 1440);
function feed(r: { update(ms: number): void }, ms: number, seconds: number) {
  const n = Math.round((seconds * 1000) / ms);
  for (let i = 0; i < n; i++) r.update(ms);
}

describe('resolution controller', () => {
  it('targets the refresh rate (capped at 120) or the chosen fps', () => {
    const p = fakePipeline();
    expect(createResolutionController(fakeCtx(fast(), 'ultra'), p).targetMs).toBeCloseTo(1000 / 120, 5);
    expect(createResolutionController(fakeCtx(caps('NVIDIA GeForce RTX 4080', 3, 2560, 1440, { refreshHz: 60 }), 'ultra'), p).targetMs).toBeCloseTo(1000 / 60, 5);
    expect(createResolutionController(fakeCtx(fast(), 'ultra', { targetFps: 60 }), p).targetMs).toBeCloseTo(1000 / 60, 5);
  });

  it('starts low on software rendering', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(caps('SwiftShader', 0.01, 960, 540), 'low'), p);
    expect(r.scale).toBeCloseTo(AUTO_MIN_SCALE, 5);
    expect(p.renderScale).toBeCloseTo(AUTO_MIN_SCALE, 5);
  });

  it('resolution lowers under load and recovers', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(fast(), 'ultra'), p);
    expect(r.scale).toBe(1);
    const t = r.targetMs;
    feed(r, t * 1.5, 1.0);
    const low = r.scale;
    expect(low).toBeLessThan(1);
    expect(low).toBeGreaterThanOrEqual(AUTO_MIN_SCALE);
    // Steps are quantised.
    for (const s of p.calls) if (s !== AUTO_MIN_SCALE) expect(Math.abs(s / 0.025 - Math.round(s / 0.025))).toBeLessThan(1e-6);
    feed(r, t, 20);
    expect(r.scale).toBe(1);
  });

  it('resolution ignores outliers (one 200 ms frame changes nothing)', () => {
    for (const startSlow of [false, true]) {
      const pa = fakePipeline(), pb = fakePipeline();
      const a = createResolutionController(fakeCtx(fast(), 'ultra'), pa);
      const b = createResolutionController(fakeCtx(fast(), 'ultra'), pb);
      const t = a.targetMs;
      if (startSlow) { feed(a, t * 1.5, 0.3); feed(b, t * 1.5, 0.3); }
      feed(a, t, 0.4); feed(b, t, 0.4);
      a.update(200);
      feed(a, t, 0.4); feed(b, t, 0.4);
      expect(pa.calls).toEqual(pb.calls);
      expect(a.scale).toBe(b.scale);
    }
  });

  it('a vsync mix of 16.7 and 33.3 ms frames (40 fps) lowers the scale', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(fast(), 'ultra', { targetFps: 60 }), p);
    const t = r.targetMs;
    for (let i = 0; i < 120; i++) r.update(i % 2 ? t * 2 : t);
    expect(r.scale).toBeLessThan(0.95);
  });

  it('one slow frame in five does not lower the scale', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(fast(), 'ultra', { targetFps: 60 }), p);
    const t = r.targetMs;
    for (let i = 0; i < 300; i++) r.update(i % 5 ? t : t * 2);
    expect(r.scale).toBe(1);
  });

  it('persistent very slow frames still lower the scale', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(fast(), 'ultra'), p);
    feed(r, 100, 2);
    expect(r.scale).toBeLessThan(0.9);
  });

  it('a failed probe backs off', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(fast(), 'ultra'), p);
    const t = r.targetMs;
    feed(r, t * 1.5, 0.2); // drop once
    const s1 = r.scale;
    // Simulate vsync: on target while scale <= s1, slow above it.
    const drive = (seconds: number) => { const n = Math.round(seconds * 1000 / t); for (let i = 0; i < n; i++) r.update(r.scale > s1 + 1e-6 ? t * 2 : t); };
    drive(30);
    // It probes up a few times but spends most of the time at s1 (backoff grows: 1.5, 3, 6, 12 s...).
    const raises = p.calls.filter((s, i) => i > 0 && s > p.calls[i - 1]).length;
    expect(raises).toBeGreaterThan(0);
    expect(raises).toBeLessThanOrEqual(5);
    expect(r.scale).toBeLessThanOrEqual(s1 + 0.0251);
  });

  it('resolution follows a new native size after reset', () => {
    const p = fakePipeline();
    const c = caps('NVIDIA GeForce RTX 4080', 3, 1920, 1080);
    const r = createResolutionController(fakeCtx(c, 'ultra'), p);
    expect(r.scale).toBe(1);
    c.nativeWidth = 3840; c.nativeHeight = 2160; // moved to a 4K monitor
    r.reset();
    expect(r.scale).toBeCloseTo(AUTO_MIN_SCALE, 5);
    expect(p.renderScale).toBeCloseTo(AUTO_MIN_SCALE, 5);
    c.nativeWidth = 1920; c.nativeHeight = 1080; // and back
    r.reset();
    expect(r.scale).toBe(1);
    expect(p.renderScale).toBe(1);
    // Same size: reset keeps the scale.
    const before = p.calls.length;
    r.reset();
    expect(p.calls.length).toBe(before);
  });

  it('manual scale is fixed', () => {
    const p = fakePipeline();
    const ctx = fakeCtx(fast(), 'ultra', { resolution: 0.6 });
    const r = createResolutionController(ctx, p);
    expect(r.scale).toBeCloseTo(0.6, 6);
    expect(p.renderScale).toBeCloseTo(0.6, 6);
    feed(r, r.targetMs * 3, 2);
    feed(r, r.targetMs * 0.5, 5);
    expect(r.scale).toBeCloseTo(0.6, 6);
    (ctx.settings.value as Settings).resolution = 'auto';
    r.applySettings(ctx);
    expect(r.scale).toBeGreaterThanOrEqual(AUTO_MIN_SCALE);
    (ctx.settings.value as Settings).resolution = 0.5;
    r.applySettings(ctx);
    expect(p.renderScale).toBeCloseTo(0.5, 6);
  });

  it('respects the preset ceiling', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(fast(), 'low'), p);
    expect(r.scale).toBeLessThanOrEqual(PRESETS.low.maxRenderScale);
    feed(r, r.targetMs, 30);
    expect(r.scale).toBeLessThanOrEqual(PRESETS.low.maxRenderScale + 1e-9);
  });

  it('uses GPU timings when available', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(caps('NVIDIA GeForce RTX 4080', 0.9, 2560, 1440), 'ultra'), p);
    const s0 = r.scale;
    expect(s0).toBeLessThan(1);
    p.gpuMs = r.targetMs * 0.5; // lots of headroom
    feed(r, r.targetMs, 20);
    expect(r.scale).toBe(1);
    p.gpuMs = r.targetMs * 1.05; // over budget even though frames still hit vsync
    feed(r, r.targetMs, 1);
    expect(r.scale).toBeLessThan(1);
  });

  it('ignores a GPU timer that reads longer than the frames (ANGLE Metal)', () => {
    const p = fakePipeline();
    const r = createResolutionController(fakeCtx(fast(), 'ultra'), p);
    expect(r.scale).toBe(1);
    p.gpuMs = r.targetMs * 1.25; // impossible in steady state: the frames still hit vsync
    feed(r, r.targetMs, 5);
    expect(r.scale).toBeGreaterThanOrEqual(0.95);
  });
});

/* ---------------- sky data formats ---------------- */

describe('rgbe and sky encodings', () => {
  it('rgbe decodes known quadruples', () => {
    expect(rgbeValue(128, 64, 32, 129, 0)).toBeCloseTo(1, 9);
    expect(rgbeValue(128, 64, 32, 129, 1)).toBeCloseTo(0.5, 9);
    expect(rgbeValue(128, 64, 32, 129, 2)).toBeCloseTo(0.25, 9);
    expect(rgbeValue(255, 255, 255, 0, 0)).toBe(0);
    const f = decodeRgbe(new Uint8Array([128, 64, 32, 129, 200, 100, 50, 136, 1, 2, 3, 0]));
    expect(Array.from(f.slice(0, 4))).toEqual([1, 0.5, 0.25, 1]);
    expect(f[4]).toBe(200); expect(f[5]).toBe(100); expect(f[6]).toBe(50);
    expect(f[8]).toBe(0); expect(f[9]).toBe(0);
    const scaled = decodeRgbe(new Uint8Array([128, 64, 32, 129]), 4);
    expect(scaled[0]).toBe(4);
  });

  it('rgbe round-trips within 1 %', () => {
    const q = new Uint8Array(4);
    for (const v of [[0.01, 0.02, 0.03], [1, 0.5, 0.25], [123.4, 99, 3], [40000, 20000, 100]]) {
      encodeRgbe(v[0], v[1], v[2], q);
      const d = decodeRgbe(q);
      const m = Math.max(...v);
      for (let c = 0; c < 3; c++) expect(Math.abs(d[c] - v[c]) / m).toBeLessThan(0.01);
    }
  });

  it('sky curve round-trips with exposure', () => {
    for (const exposure of [-9, -4.5, 0, 1.5]) {
      for (const lp of [0.02, 0.1, 0.18, 0.5, 1, 2, 5]) { // pre-exposed radiance
        const L = lp / Math.pow(2, exposure);
        const back = decodeSkyByte(encodeSkyByte(L, exposure), exposure);
        expect(Math.abs(back / L - 1)).toBeLessThan(lp > 2 ? 0.1 : 0.06);
      }
      expect(decodeSkyByte(encodeSkyByte(0, exposure), exposure)).toBe(0);
    }
  });

  it('half floats convert and clamp', () => {
    for (const v of [0, 1, -2, 0.1, 1234.5, 6e-5]) expect(Math.abs(fromHalf(toHalf(v)) - v)).toBeLessThanOrEqual(Math.abs(v) * 1e-3 + 1e-7);
    expect(fromHalf(toHalf(1e9))).toBe(65504);
    expect(fromHalf(toHalf(NaN))).toBe(0);
  });

  it('equirect convention matches architecture §6', () => {
    const d = { x: 0, y: 0, z: 0 };
    equirectDir(0.5, 0.5, d); // centre column, horizon row: +X
    expect(d.x).toBeCloseTo(1, 6); expect(d.y).toBeCloseTo(0, 6); expect(d.z).toBeCloseTo(0, 6);
    equirectDir(0.75, 0.5, d); // φ = +90° → +Z (south)
    expect(d.z).toBeCloseTo(1, 6);
    equirectDir(0.3, 0, d); // top row: zenith
    expect(d.y).toBeCloseTo(1, 6);
    expect(equirectU(0, 1)).toBeCloseTo(0.75, 6);
    expect(equirectU(-1, 0)).toBeCloseTo(1, 6);
  });
});

describe('pipeline and benchmark helpers', () => {
  it('low1Ms is the 99th percentile of the last 2 s', async () => {
    const { percentile99 } = await import('../src/render/pipeline');
    const n = 200, durs = new Float64Array(512), stamps = new Float64Array(512), scratch = new Float64Array(512);
    for (let i = 0; i < n; i++) { durs[i] = i === 150 ? 80 : i === 151 ? 60 : 8; stamps[i] = 1000 + i * 8; }
    durs[0] = 500; stamps[0] = 0; // older than the window: ignored
    expect(percentile99(durs, stamps, n, 1000 + n * 8, 2000, scratch)).toBe(60);
    expect(percentile99(durs, stamps, 0, 0, 2000, scratch)).toBe(0);
  });
  it('startup score is pixel throughput relative to the reference', async () => {
    const { scoreFromTimes, REF_THROUGHPUT } = await import('../src/render/benchmark');
    const ms = (3456 * 2234) / REF_THROUGHPUT;
    expect(scoreFromTimes([ms, ms * 0.9, ms * 1.1, 1000, 0.1], 3456, 2234)).toBeCloseTo(1, 1);
    expect(scoreFromTimes([ms * 2, ms * 2, ms * 2], 3456, 2234)).toBeCloseTo(0.5, 5);
    expect(scoreFromTimes([], 100, 100)).toBe(1);
  });
});

describe('uniform upload dedupe', () => {
  it('skips equal array/matrix uploads per location, and a scalar write drops the cached value', async () => {
    const { dedupeUniformUploads } = await import('../src/render/renderer');
    const sent: string[] = [];
    const log = (n: string) => (_l: unknown, ...a: unknown[]) => { sent.push(`${n} ${a.map((x) => (ArrayBuffer.isView(x) || Array.isArray(x) ? Array.from(x as ArrayLike<number>).join(',') : String(x))).join(' ')}`); };
    const names = ['uniform1f', 'uniform2f', 'uniform3f', 'uniform4f', 'uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv', 'uniformMatrix3fv', 'uniformMatrix4fv'];
    const gl = Object.fromEntries(names.map((n) => [n, log(n)])) as unknown as WebGL2RenderingContext;
    dedupeUniformUploads(gl);
    const a = {} as WebGLUniformLocation, b = {} as WebGLUniformLocation;
    gl.uniform3fv(a, [1, 2, 3]);
    gl.uniform3fv(a, new Float32Array([1, 2, 3])); // equal: skipped
    gl.uniform3fv(b, [1, 2, 3]);                   // other location: sent
    gl.uniform3f(a, 4, 5, 6);
    gl.uniform3fv(a, [1, 2, 3]);                   // GL now holds 4,5,6: must be sent
    gl.uniformMatrix4fv(a, false, new Float32Array(16));
    gl.uniformMatrix4fv(a, false, new Float32Array(16)); // equal: skipped
    expect(sent).toEqual(['uniform3fv 1,2,3', 'uniform3fv 1,2,3', 'uniform3f 4 5 6', 'uniform3fv 1,2,3', `uniformMatrix4fv false ${new Array(16).fill(0).join(',')}`]);
  });
});
