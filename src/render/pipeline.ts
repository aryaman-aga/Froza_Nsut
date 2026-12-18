/**
 * Post chain (plan Task 7): scene → [N8AO, half resolution] → [bloom + grade] → [SMAA].
 *
 *  - pmndrs EffectComposer with HalfFloat buffers and a float depth texture (reversed depth aware: N8AO and the
 *    composer read renderer.capabilities.reversedDepthBuffer).
 *  - The scene is already pre-exposed by the environment (2^sun.exposure on every light, the IBL and the sky; see
 *    environment.ts), so the grade only adds a small exposure bias per lighting preset before AgX.
 *  - GradeEffect (one merged pass with bloom): subtle radial speed blur (HDR, above ~120 km/h), exposure bias, AgX,
 *    lift/gamma/gain, contrast, saturation, warmth, vignette, grain (also dithers the 8-bit output).
 *  - SMAA runs last on the display-referred image.
 * Render scale: the canvas drawing buffer is native × scale; every target follows composer.setSize.
 * Stats: renderer.info is snapshotted and reset once per frame at the end of render() (so prerender passes of the
 * next frame, e.g. water reflections, count toward that frame). low1Ms = 99th percentile over the last ~2 s.
 * gpuMs: EXT_disjoint_timer_query_webgl2 when available (NaN otherwise), read by the resolution controller.
 * Owner: Task 7.
 */
import { Color, HalfFloatType, Uniform, Vector2, Vector3, type WebGLRenderer } from 'three';
import {
  BlendFunction, BloomEffect, Effect, EffectAttribute, EffectComposer, EffectPass, RenderPass, SMAAEffect, SMAAPreset,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { GameContext, LightingPresetId, PresetId, RenderPipeline, RenderStats } from '../core/contracts';
import { TEST_MODE } from '../core/config';

/* ---------------- grade ---------------- */

/** Display-space grade per lighting preset. lift/gamma/gain are per-channel (ASC CDL-like, on AgX output). */
export interface GradeLook {
  exposure: number;      // stops, on top of the environment's pre-exposure
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  contrast: number;      // around 1
  saturation: number;    // around 1
  vignette: number;      // 0..1 corner darkening
}

export const GRADE_LOOKS: Record<LightingPresetId, GradeLook> = {
  golden: { exposure: 0.0, lift: [0.0, 0.0, 0.006], gamma: [1.0, 1.0, 1.0], gain: [1.03, 1.0, 0.96], contrast: 1.08, saturation: 1.14, vignette: 0.22 },
  midday: { exposure: -0.1, lift: [0.0, 0.0, 0.004], gamma: [1.0, 1.0, 1.0], gain: [1.0, 1.0, 1.0], contrast: 1.06, saturation: 1.08, vignette: 0.2 },
  overcast: { exposure: 0.05, lift: [0.002, 0.002, 0.004], gamma: [1.0, 1.0, 1.0], gain: [1.0, 1.0, 1.01], contrast: 1.1, saturation: 1.05, vignette: 0.18 },
};
/** Small per-quality exposure bias (stops): lower presets lose AO and bloom, which read slightly brighter. */
export const PRESET_EXPOSURE_BIAS: Record<PresetId, number> = { ultra: 0, high: 0, medium: 0, low: -0.05 };

const GRADE_FRAG = /* glsl */ `
#include <tonemapping_pars_fragment>
uniform float uExposure;
uniform vec3 uLift;
uniform vec3 uGammaInv;
uniform vec3 uGain;
uniform vec3 uGrade;        // contrast, saturation, vignette
uniform vec4 uGrain;        // amount, time, -, -
uniform vec3 uBlur;         // amount, centre x, centre y

float twHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = inputColor.rgb;
  // Radial speed blur: add the blurred-minus-sharp scene so bloom (already in inputColor) is kept.
  if (uBlur.x > 0.0) {
    vec2 d = uv - uBlur.yz;
    float w = smoothstep(0.12, 0.75, length(d)) * uBlur.x;
    if (w > 0.001) {
      vec3 acc = vec3(0.0);
      float j = twHash(gl_FragCoord.xy);
      for (int i = 0; i < 6; i++) acc += texture2D(inputBuffer, uv - d * w * 0.06 * (float(i) + j)).rgb;
      c += acc / 6.0 - texture2D(inputBuffer, uv).rgb;
    }
  }
  c = max(c, vec3(0.0)) * uExposure;
  c = AgXToneMapping(c);                      // linear sRGB in [0, 1]
  vec3 g = pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)); // grade in a perceptual space
  g = uGain * (g + uLift * (1.0 - g));
  g = pow(max(g, vec3(0.0)), uGammaInv);
  g = (g - 0.5) * uGrade.x + 0.5;
  float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
  g = mix(vec3(l), g, uGrade.y);
  vec2 v = uv - 0.5;
  g *= 1.0 - uGrade.z * smoothstep(0.25, 0.95, dot(v, v) * 2.6);
  g += (twHash(gl_FragCoord.xy + fract(uGrain.y) * 1931.0) - 0.5) * uGrain.x;
  outputColor = vec4(pow(clamp(g, 0.0, 1.0), vec3(2.2)), inputColor.a);
}
`;

class GradeEffect extends Effect {
  constructor() {
    super('TarnwaldGrade', GRADE_FRAG, {
      blendFunction: BlendFunction.SET,
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, Uniform>([
        ['uExposure', new Uniform(1)],
        ['uLift', new Uniform(new Vector3())],
        ['uGammaInv', new Uniform(new Vector3(1, 1, 1))],
        ['uGain', new Uniform(new Vector3(1, 1, 1))],
        ['uGrade', new Uniform(new Vector3(1, 1, 0))],
        ['uGrain', new Uniform(new Float32Array([0, 0, 0, 0]))],
        ['uBlur', new Uniform(new Vector3(0, 0.5, 0.55))],
      ]),
    });
  }
  u(name: string) { return this.uniforms.get(name)!; }
  setLook(look: GradeLook, biasStops: number): void {
    this.u('uExposure').value = 2 ** (look.exposure + biasStops);
    (this.u('uLift').value as Vector3).fromArray(look.lift);
    (this.u('uGammaInv').value as Vector3).set(1 / look.gamma[0], 1 / look.gamma[1], 1 / look.gamma[2]);
    (this.u('uGain').value as Vector3).fromArray(look.gain);
    (this.u('uGrade').value as Vector3).set(look.contrast, look.saturation, look.vignette);
  }
}

/* ---------------- stats helpers ---------------- */

const RING = 512;
const LOW_WINDOW_MS = 2000;

/** 99th percentile of the frame times in the last `windowMs` (ring of times and durations). Exported for tests. */
export function percentile99(durs: Float64Array, stamps: Float64Array, count: number, now: number, windowMs: number, scratch: Float64Array): number {
  let n = 0;
  for (let i = 0; i < count; i++) if (now - stamps[i] <= windowMs) scratch[n++] = durs[i];
  if (n === 0) return 0;
  const s = scratch.subarray(0, n).sort();
  return s[Math.min(n - 1, Math.floor(0.99 * n))];
}

/* ---------------- GPU timer ---------------- */

interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }
class GpuTimer {
  private gl: WebGL2RenderingContext;
  private ext: TimerExt | null;
  private queries: (WebGLQuery | null)[] = [];
  private busy: boolean[] = [];
  private next = 0;
  private active = -1;
  ms = Number.NaN;
  constructor(renderer: WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    if (this.ext) for (let i = 0; i < 4; i++) { this.queries.push(this.gl.createQuery()); this.busy.push(false); }
  }
  begin(): void {
    if (!this.ext) return;
    this.poll();
    const i = this.next;
    if (this.busy[i] || !this.queries[i]) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.queries[i]!);
    this.active = i;
  }
  end(): void {
    if (!this.ext || this.active < 0) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.busy[this.active] = true;
    this.next = (this.active + 1) % this.queries.length;
    this.active = -1;
  }
  private poll(): void {
    const gl = this.gl, ext = this.ext!;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    for (let i = 0; i < this.queries.length; i++) {
      const q = this.queries[i];
      if (!this.busy[i] || !q) continue;
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      this.busy[i] = false;
      if (disjoint) continue;
      const ms = ns / 1e6;
      this.ms = Number.isFinite(this.ms) ? this.ms + (ms - this.ms) * 0.2 : ms;
    }
  }
}

/* ---------------- pipeline ---------------- */

const SPEED_BLUR_START = 120 / 3.6;
const SPEED_BLUR_FULL = 240 / 3.6;

class Pipeline implements RenderPipeline {
  private ctx: GameContext;
  private composer: EffectComposer;
  private renderPass: RenderPass;
  private ao: N8AOPostPass | null = null;
  private bloom: BloomEffect | null = null;
  private grade = new GradeEffect();
  private smaa: SMAAEffect | null = null;
  private mainPass: EffectPass | null = null;
  private smaaPass: EffectPass | null = null;
  private built = '';
  private scale = 1;
  private size = { w: 1, h: 1, dpr: 1 };
  private timer: GpuTimer;
  // timing
  private last = performance.now();
  private ms = 16.7;
  private durs = new Float64Array(RING);
  private stamps = new Float64Array(RING);
  private scratch = new Float64Array(RING);
  private ringN = 0;
  private ringI = 0;
  private low1 = 16.7;
  private lowAt = 0;
  private calls = 0;
  private tris = 0;
  private blur = 0;

  constructor(ctx: GameContext) {
    this.ctx = ctx;
    const r = ctx.renderer;
    r.setPixelRatio(1);
    this.composer = new EffectComposer(r, { frameBufferType: HalfFloatType, depthBuffer: true, stencilBuffer: false, multisampling: 0 });
    this.composer.autoRenderToScreen = true;
    this.renderPass = new RenderPass(ctx.scene, ctx.camera);
    this.timer = new GpuTimer(r);
    this.applySettings(ctx);
  }

  get renderScale() { return this.scale; }
  get gpuMs() { return this.timer.ms; }

  /** (Re)build the pass list when the preset's ao/bloom/smaa change. */
  private build(ctx: GameContext): void {
    const q = ctx.quality;
    const key = `${q.ao}|${q.bloom}|${q.smaa}|${q.id}`;
    if (key === this.built) return;
    this.built = key;
    const c = this.composer;
    c.removeAllPasses();
    this.mainPass?.dispose(); this.smaaPass?.dispose();
    this.mainPass = null; this.smaaPass = null;
    c.addPass(this.renderPass);
    if (q.ao) {
      if (!this.ao) {
        this.ao = new N8AOPostPass(ctx.scene, ctx.camera, 16, 16);
        const a = this.ao.configuration;
        a.gammaCorrection = false;    // the buffer is linear HDR
        a.halfRes = true;
        a.screenSpaceRadius = false;
        a.aoRadius = 2.0;             // metres
        a.distanceFalloff = 1.0;
        a.intensity = 2.2;
        a.color = new Color(0, 0, 0);
      }
      // Measured on an M2 at 1920×1080: 16 samples + 2 denoise iterations ≈ 8 ms, 8 + 1 ≈ 3-4 ms.
      const a = this.ao.configuration;
      a.aoSamples = q.id === 'ultra' ? 16 : q.id === 'high' ? 12 : 8;
      a.denoiseSamples = q.id === 'medium' ? 4 : 8;
      a.denoiseRadius = q.id === 'medium' ? 8 : 12;
      a.denoiseIterations = q.id === 'medium' ? 1 : 2;
      c.addPass(this.ao);
    }
    if (q.bloom && !this.bloom) {
      this.bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.0, luminanceSmoothing: 0.35, intensity: 0.45, radius: 0.72, levels: 7 });
    }
    this.mainPass = q.bloom && this.bloom ? new EffectPass(ctx.camera, this.bloom, this.grade) : new EffectPass(ctx.camera, this.grade);
    c.addPass(this.mainPass);
    if (q.smaa) {
      this.smaa ??= new SMAAEffect({ preset: q.id === 'ultra' || q.id === 'high' ? SMAAPreset.HIGH : SMAAPreset.MEDIUM });
      this.smaaPass = new EffectPass(ctx.camera, this.smaa);
      c.addPass(this.smaaPass);
    }
    this.applySize();
  }

  private applySize(): void {
    const w = Math.max(1, Math.round(this.size.w * this.size.dpr * this.scale));
    const h = Math.max(1, Math.round(this.size.h * this.size.dpr * this.scale));
    this.ctx.renderer.setPixelRatio(1);
    this.composer.setSize(w, h, false);
  }

  setRenderScale(s: number): void {
    const v = Math.min(1, Math.max(0.25, s));
    if (Math.abs(v - this.scale) < 1e-4) return;
    this.scale = v;
    this.applySize();
  }

  resize(w: number, h: number, dpr: number): void {
    this.size.w = w; this.size.h = h; this.size.dpr = dpr;
    this.applySize();
  }

  render(c: GameContext): void {
    const now = performance.now();
    const dt = Math.min(now - this.last, 1000);
    this.last = now;
    this.ms += (dt - this.ms) * 0.1;
    this.durs[this.ringI] = dt; this.stamps[this.ringI] = now;
    this.ringI = (this.ringI + 1) % RING; this.ringN = Math.min(this.ringN + 1, RING);

    if (this.renderPass.mainCamera !== c.camera) {
      this.composer.setMainCamera(c.camera);
      if (this.ao) this.ao.camera = c.camera;
    }
    // Speed blur (drive mode only), eased so it never pops.
    const v = c.mode === 'drive' ? c.vehicle.speed : 0;
    const target = Math.min(1, Math.max(0, (v - SPEED_BLUR_START) / (SPEED_BLUR_FULL - SPEED_BLUR_START)));
    this.blur += (target - this.blur) * Math.min(1, dt / 250);
    (this.grade.u('uBlur').value as Vector3).x = this.blur < 0.01 ? 0 : this.blur * 0.35;
    const grain = this.grade.u('uGrain').value as Float32Array;
    grain[1] = (grain[1] + 0.618034) % 1;

    this.timer.begin();
    this.composer.render(dt / 1000);
    this.timer.end();

    const info = c.renderer.info;
    this.calls = info.render.calls;
    this.tris = info.render.triangles;
    info.reset();
  }

  stats(): RenderStats {
    const r = this.ctx.renderer;
    const now = performance.now();
    if (now - this.lowAt > 250) {
      this.lowAt = now;
      this.low1 = percentile99(this.durs, this.stamps, this.ringN, now, LOW_WINDOW_MS, this.scratch) || this.ms;
    }
    return {
      fps: 1000 / this.ms, frameMs: this.ms, low1Ms: this.low1,
      renderWidth: r.domElement.width, renderHeight: r.domElement.height,
      nativeWidth: Math.round(this.size.w * this.size.dpr), nativeHeight: Math.round(this.size.h * this.size.dpr),
      scale: this.scale, drawCalls: this.calls, triangles: this.tris,
      textures: r.info.memory.textures, geometries: r.info.memory.geometries, gpu: this.ctx.caps.gpu, preset: this.ctx.quality.id,
    };
  }

  applySettings(c: GameContext): void {
    this.ctx = c;
    this.build(c);
    const lighting = (c.env as { preset?: LightingPresetId }).preset ?? c.settings.value.lighting;
    this.grade.setLook(GRADE_LOOKS[lighting] ?? GRADE_LOOKS.golden, PRESET_EXPOSURE_BIAS[c.quality.id] ?? 0);
    (this.grade.u('uGrain').value as Float32Array)[0] = 0.012;
  }
}

/** Post chain: N8AO, bloom, AgX tone mapping, grade, SMAA, vignette, grain, speed blur. */
export async function createPipeline(ctx: GameContext): Promise<RenderPipeline> {
  const p = new Pipeline(ctx);
  if (TEST_MODE) (window as unknown as { __tarnwaldPipeline?: unknown }).__tarnwaldPipeline = p;
  return p;
}
