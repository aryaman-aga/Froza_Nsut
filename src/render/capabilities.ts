/**
 * Capability probe: GPU (unmasked renderer string) and its tier, native size, refresh rate (median rAF interval
 * snapped to common rates), WebGL extensions, browser. Owner: Task 7.
 */
import type { WebGLRenderer } from 'three';
import type { Capabilities } from '../core/contracts';
import { TEST_MODE } from '../core/config';

const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render driver|microsoft basic|mesa offscreen/i;

/**
 * GPU tier from the renderer string: 0 software, 1 integrated/entry (Intel UHD/Iris, Apple M base, mobile),
 * 2 mid/high laptop (Apple Pro, RTX x050–x060, RX 6600-class), 3 high-end (Apple Max/Ultra, RTX x070+, RX 6800+).
 * Unknown → 1.
 */
export function classifyGpu(gpu: string): { tier: 0 | 1 | 2 | 3; isSoftware: boolean } {
  const s = gpu || '';
  if (SOFTWARE.test(s)) return { tier: 0, isSoftware: true };
  let m = /apple m(\d+)\s*(pro|max|ultra)?/i.exec(s);
  if (m) {
    const v = (m[2] || '').toLowerCase();
    return { tier: v === 'max' || v === 'ultra' ? 3 : v === 'pro' ? 2 : 1, isSoftware: false };
  }
  m = /rtx\s*(?:pro\s*)?(\d{4})/i.exec(s);
  if (m) {
    const cls = Number(m[1]) % 100;
    return { tier: cls >= 70 ? 3 : cls >= 50 ? 2 : 1, isSoftware: false };
  }
  m = /gtx\s*(\d{3,4})/i.exec(s);
  if (m) {
    const n = Number(m[1]);
    return { tier: n >= 1070 && n < 1600 ? 2 : 1, isSoftware: false };
  }
  m = /\brx\s*(\d{4})/i.exec(s);
  if (m) {
    const n = Number(m[1]);
    const cls = n % 1000;
    if (n >= 9000) return { tier: cls >= 70 ? 3 : 2, isSoftware: false };
    if (n >= 6000) return { tier: cls >= 800 ? 3 : cls >= 600 ? 2 : 1, isSoftware: false };
    return { tier: 1, isSoftware: false };
  }
  if (/arc\(tm\)?\s*a7\d0|arc\s*a7\d0|arc\s*b5\d0/i.test(s)) return { tier: 2, isSoftware: false };
  if (/radeon pro w7|radeon pro vii|titan|quadro rtx [568]000|a[456]000/i.test(s)) return { tier: 3, isSoftware: false };
  return { tier: 1, isSoftware: false };
}

export function detectBrowser(ua: string): Capabilities['browser'] {
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'edge';
  if (/Firefox\/|FxiOS/.test(ua)) return 'firefox';
  if (/Chrome\/|CriOS|Chromium\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

const RATES = [60, 75, 90, 100, 120, 144, 165, 240];
/** Snap a measured rate (Hz) to the nearest common refresh rate. */
export function snapRefresh(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 0) return 60;
  let best = 60, d = Infinity;
  for (const r of RATES) {
    const e = Math.abs(r - hz);
    if (e < d) { d = e; best = r; }
  }
  return best;
}

/** Median of a list (copy, sorted). */
export function median(values: number[]): number {
  if (!values.length) return NaN;
  const a = values.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length & 1 ? a[m] : 0.5 * (a[m - 1] + a[m]);
}

/** Median rAF interval over ~`frames` frames, snapped (60 if rAF is throttled, hidden or too slow). */
export function measureRefreshHz(frames = 40, timeoutMs = 1500): Promise<number> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function' || (typeof document !== 'undefined' && document.hidden)) { resolve(60); return; }
    const deltas: number[] = [];
    let last = -1;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const ms = median(deltas);
      resolve(deltas.length >= 8 && ms > 2 ? snapRefresh(1000 / ms) : 60);
    };
    const tick = (t: number) => {
      if (done) return;
      if (last >= 0) deltas.push(t - last);
      last = t;
      if (deltas.length >= frames) finish();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    setTimeout(finish, timeoutMs);
  });
}

/** GPU, native size, refresh rate (measured over ~0.5 s of rAF), extensions, browser. */
export async function probeCapabilities(renderer: WebGLRenderer, canvas: HTMLCanvasElement): Promise<Capabilities> {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  let gpu = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch { gpu = String(gl.getParameter(gl.RENDERER)); }
  const { tier, isSoftware } = classifyGpu(gpu);
  const dpr = (typeof devicePixelRatio === 'number' && devicePixelRatio > 0) ? devicePixelRatio : 1;
  const w = Math.max(1, canvas.clientWidth || canvas.width || 1), h = Math.max(1, canvas.clientHeight || canvas.height || 1);
  const has = (name: string) => { try { return !!gl.getExtension(name); } catch { return false; } };
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as Navigator & { deviceMemory?: number };
  const refreshHz = TEST_MODE || isSoftware ? 60 : await measureRefreshHz(40, 1500);
  return {
    gpu, tier, isSoftware,
    nativeWidth: Math.round(w * dpr), nativeHeight: Math.round(h * dpr), dpr,
    refreshHz,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    colorBufferFloat: has('EXT_color_buffer_float'),
    floatLinear: has('OES_texture_float_linear'),
    clipControl: has('EXT_clip_control'),
    timerQuery: has('EXT_disjoint_timer_query_webgl2'),
    deviceMemoryGB: nav.deviceMemory ?? 8,
    cores: nav.hardwareConcurrency ?? 4,
    browser: detectBrowser(nav.userAgent ?? ''),
  };
}
