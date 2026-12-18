/**
 * WebGL 2 renderer configured for the game (plan Task 7):
 *  - antialias off (SMAA in post), no stencil, high-performance GPU, no alpha;
 *  - reversed depth buffer when EXT_clip_control exists (float depth in the post pipeline): the 0.1 m – 40 km
 *    camera range keeps its precision at distance, so roads, shorelines and far ridges don't z-fight;
 *  - no tone mapping here (AgX in post), sRGB output;
 *  - PCF shadow maps (the environment manages cascades and their update rates);
 *  - renderer.info is reset by the pipeline once per frame (so stats cover every pass of a frame);
 *  - float uniform arrays and matrices equal to the last value sent to their location are not re-sent.
 * Owner: Task 7.
 */
import { NoToneMapping, PCFShadowMap, SRGBColorSpace, WebGLRenderer } from 'three';
import { TEST_MODE } from '../core/config';

/** WebGL 2 renderer configured for the game (no tone mapping here: the post pipeline does it). */
export function createRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
  const params = {
    canvas, antialias: false, stencil: false, depth: true, alpha: false, premultipliedAlpha: true,
    powerPreference: 'high-performance' as const, preserveDrawingBuffer: false, reversedDepthBuffer: true,
  };
  const renderer = new WebGLRenderer(params);
  renderer.toneMapping = NoToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = true; // per-light `shadow.autoUpdate/needsUpdate` decide (render/shadows.ts)
  renderer.info.autoReset = false;
  // Shader error checks force synchronous compile status queries; keep them in dev and tests only.
  const dev = (import.meta as { env?: { PROD?: boolean } }).env?.PROD !== true;
  renderer.debug.checkShaderErrors = dev || TEST_MODE;
  renderer.setPixelRatio(1);
  dedupeUniformUploads(renderer.getContext() as WebGL2RenderingContext);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    console.error('[render] WebGL context lost');
  });
  canvas.addEventListener('webglcontextrestored', () => console.warn('[render] WebGL context restored; reload if the image stays black'));
  return renderer;
}

/** True when the renderer runs with a reversed (1 = near, 0 = far) depth buffer. */
export function usesReversedDepth(renderer: WebGLRenderer): boolean {
  const caps = renderer.capabilities as unknown as { reversedDepthBuffer?: boolean };
  return caps.reversedDepthBuffer === true && renderer.state.buffers.depth.getReversed() === true;
}

type GlFn = (...a: unknown[]) => void;

/**
 * Skips float uniform-array and matrix uploads whose value equals the last one sent to that location.
 * three.js re-sends every array uniform (the cascades' directionalShadowMatrix, the atmosphere's twHorizon ring,
 * the terrain's uLayerParams…) on each material switch without checking, and each call costs ~10-25 µs on ANGLE
 * Metal; most carry unchanged values. A uniform location belongs to one program, and GL keeps a program's
 * uniform values, so an equal value can be skipped safely. Calls with a source offset/length are passed through.
 */
export function dedupeUniformUploads(gl: WebGL2RenderingContext): void {
  const cache = new WeakMap<WebGLUniformLocation, Float64Array>();
  const same = (loc: WebGLUniformLocation, v: ArrayLike<number>): boolean => {
    let c = cache.get(loc);
    if (c && c.length === v.length) {
      let i = 0;
      while (i < v.length && c[i] === v[i]) i++;
      if (i === v.length) return true;
    } else {
      c = new Float64Array(v.length);
      cache.set(loc, c);
    }
    for (let i = 0; i < v.length; i++) c[i] = v[i];
    return false;
  };
  const g = gl as unknown as Record<string, GlFn>;
  for (const name of ['uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv']) {
    const orig = g[name].bind(gl);
    g[name] = (loc: unknown, v: unknown, ...rest: unknown[]) => {
      if (loc && rest.length === 0 && v && typeof (v as ArrayLike<number>).length === 'number') {
        if (same(loc as WebGLUniformLocation, v as ArrayLike<number>)) return;
      } else if (loc) cache.delete(loc as WebGLUniformLocation);
      orig(loc, v, ...rest);
    };
  }
  for (const name of ['uniformMatrix3fv', 'uniformMatrix4fv']) {
    const orig = g[name].bind(gl);
    g[name] = (loc: unknown, t: unknown, v: unknown, ...rest: unknown[]) => {
      if (loc && !t && rest.length === 0 && v && typeof (v as ArrayLike<number>).length === 'number') {
        if (same(loc as WebGLUniformLocation, v as ArrayLike<number>)) return;
      } else if (loc) cache.delete(loc as WebGLUniformLocation);
      orig(loc, t, v, ...rest);
    };
  }
  // three sets one location with uniform3f (Vector3/Color value) or uniform3fv (array value): a scalar-form write
  // must drop the cached array, or a later equal array write would be skipped while GL holds the scalar value.
  for (const name of ['uniform1f', 'uniform2f', 'uniform3f', 'uniform4f']) {
    const orig = g[name].bind(gl);
    g[name] = (loc: unknown, ...rest: unknown[]) => {
      if (loc) cache.delete(loc as WebGLUniformLocation);
      orig(loc, ...rest);
    };
  }
}
