/**
 * WebGL 2 renderer configured for the game (plan Task 7):
 *  - antialias off (SMAA in post), no stencil, high-performance GPU, no alpha;
 *  - reversed depth buffer when EXT_clip_control exists (float depth in the post pipeline): the 0.1 m – 40 km
 *    camera range keeps its precision at distance, so roads, shorelines and far ridges don't z-fight;
 *  - no tone mapping here (AgX in post), sRGB output;
 *  - PCF shadow maps (the environment manages cascades and their update rates);
 *  - renderer.info is reset by the pipeline once per frame (so stats cover every pass of a frame).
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
