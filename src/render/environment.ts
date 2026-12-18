/**
 * Environment (plan Task 7): the sun with cascaded shadows, the sky dome, image-based lighting from the sky's
 * radiance, the atmosphere (aerial perspective + height fog), large-scale terrain and cloud shadows, and wind.
 *
 * Exposure convention ("pre-exposed" scene units): every light, the environment map and the sky are multiplied by
 * 2^sun.exposure (architecture §6), so a white Lambertian surface lit by sun + sky has radiance ≈ 0.8 in the HDR
 * buffer. Emissive values from other systems therefore read directly as "brightness relative to a white sunlit
 * wall" (≈ 1); the post chain only adds a small per-preset exposure bias before tone mapping.
 *
 * patchMaterial(material, opts) works on any built-in three.js material (Standard, Physical, Lambert, Phong, Basic,
 * Toon) and on ShaderMaterials built from three's chunks:
 *   - the directional-light block of `lights_fragment_begin` is replaced: the cascades are selected/blended by view
 *     depth, the sun (light 0) is applied once, multiplied by the terrain and cloud shadow (twSunVisibility);
 *   - the atmosphere (atmosphere.ts) is applied after `#include <fog_fragment>` (scene.fog stays null);
 *   - `vTwWorldPos` is computed after `#include <fog_vertex>`.
 * Chaining: an existing onBeforeCompile runs first; onBeforeCompile / customProgramCacheKey assigned AFTER patching
 * are chained too (accessor properties on the material), so call order doesn't matter. Idempotent (a second call
 * only updates the options). Shadow-casting directional lights are owned by the environment (cascades).
 * Owner: Task 7.
 */
import {
  AdditiveBlending, Color, PMREMGenerator, ShaderChunk, Vector3,
  type DirectionalLight, type IUniform, type Material, type Mesh, type Texture, type WebGLProgramParametersWithUniforms,
  type WebGLRenderer, type WebGLRenderTarget,
} from 'three';
import type { Environment, GameContext, LightingPresetId, PatchOptions, SkyEntry } from '../core/contracts';
import { TEST_MODE } from '../core/config';
import {
  ATMOSPHERE_PARS, ATMOSPHERE_PRESETS, FOG_APPLY, FOG_APPLY_ADDITIVE, FOG_VERTEX, FOG_VERTEX_PARS,
  createAtmosphereUniforms, makeShadowTexture, setAtmosphere, type AtmosphereUniforms,
} from './atmosphere';
import { CascadedShadows } from './shadows';
import {
  SUN_ANGULAR_RADIUS, createSkyDome, envTextureFromFloat, horizonRing, proceduralBackgroundTexture, proceduralSky,
  skyTextureFromImage, type SkyUniforms, type SunParams,
} from './sky';
import { decodeRgbe, floatsToHalf } from './rgbe';
import { buildTerrainShadow } from './terrainShadow';

/* ---------------- material patch ---------------- */

const CSM_PARS = /* glsl */ `
uniform float twCsmFar[ 4 ];
uniform float twCsmBand[ 4 ];
`;

const DIR_BLOCK = /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )

	DirectionalLight directionalLight;
	float twSun = 1.0;

	#if defined( TW_CSM ) && defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	if ( receiveShadow ) {
		DirectionalLightShadow directionalLightShadow;
		float twDepth = vViewPosition.z;
		float twLeft = 1.0;
		float twAcc = 0.0;
		float twW = 0.0;
		#pragma unroll_loop_start
		for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
			twW = twLeft * clamp( ( twCsmFar[ i ] - twDepth ) / max( twCsmBand[ i ], 1e-3 ), 0.0, 1.0 );
			if ( twW > 0.0 ) {
				directionalLightShadow = directionalLightShadows[ i ];
				twAcc += twW * getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] );
				twLeft -= twW;
			}
		}
		#pragma unroll_loop_end
		twSun = twAcc + twLeft;
	}
	#endif

	#ifdef TW_TERRAIN_SHADOW
	twSun *= twSunVisibility( vTwWorldPos, length( vViewPosition ) );
	#endif

	directionalLight = directionalLights[ 0 ];
	getDirectionalLightInfo( directionalLight, directLight );
	directLight.color *= twSun;
	RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

	#if NUM_DIR_LIGHTS > 1
	for ( int i = 1; i < NUM_DIR_LIGHTS; i ++ ) {
		if ( i < NUM_DIR_LIGHT_SHADOWS ) continue; // the other cascades: shadow maps only
		directionalLight = directionalLights[ i ];
		getDirectionalLightInfo( directionalLight, directLight );
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	#endif

#endif
`;

/** three's lights_fragment_begin with the directional block replaced (null if the chunk layout is unknown). */
export function buildLightsChunk(src: string): string | null {
  const start = src.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
  const end = src.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )');
  if (start < 0 || end < 0 || end < start) return null;
  return `${src.slice(0, start)}${DIR_BLOCK}\n${src.slice(end)}`;
}

const LIGHTS_CHUNK = buildLightsChunk(ShaderChunk.lights_fragment_begin);
if (!LIGHTS_CHUNK) console.warn('[environment] unknown lights_fragment_begin layout: cascades fall back to three defaults');

interface PatchFlags { fog: boolean; shadows: boolean; terrain: boolean }

/** Pure shader rewrite (exported for tests). Returns which parts were applied. */
export function patchShaderSource(shader: { vertexShader: string; fragmentShader: string }, f: PatchFlags, additive: boolean): { lights: boolean; fog: boolean; pos: boolean } {
  let vs = shader.vertexShader, fs = shader.fragmentShader;
  const res = { lights: false, fog: false, pos: false };
  if (!fs.includes('#include <common>')) return res;
  if (vs.includes('#include <fog_vertex>') && vs.includes('#include <common>')) {
    vs = vs.replace('#include <common>', `#include <common>\n${FOG_VERTEX_PARS}`);
    vs = vs.replace('#include <fog_vertex>', `#include <fog_vertex>\n\t${FOG_VERTEX}`);
    res.pos = true;
  }
  const defs = [
    f.shadows ? '#define TW_CSM' : '',
    f.terrain && res.pos ? '#define TW_TERRAIN_SHADOW' : '',
  ].filter(Boolean).join('\n');
  fs = fs.replace('#include <common>', `#include <common>\n${defs}\n${ATMOSPHERE_PARS}\n${CSM_PARS}`);
  if (LIGHTS_CHUNK && fs.includes('#include <lights_fragment_begin>')) {
    fs = fs.replace('#include <lights_fragment_begin>', LIGHTS_CHUNK);
    res.lights = true;
  }
  if (f.fog && res.pos && fs.includes('#include <fog_fragment>')) {
    fs = fs.replace('#include <fog_fragment>', `#include <fog_fragment>\n\t${additive ? FOG_APPLY_ADDITIVE : FOG_APPLY}`);
    res.fog = true;
  }
  shader.vertexShader = vs;
  shader.fragmentShader = fs;
  return res;
}

type Obc = (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;
interface PatchState { flags: PatchFlags; key: string; inner: Obc | null; innerKey: (() => string) | null }
const PATCHED = new WeakMap<Material, PatchState>();

function flagKey(f: PatchFlags) { return `${f.fog ? 1 : 0}${f.shadows ? 1 : 0}${f.terrain ? 1 : 0}`; }

/* ---------------- look per preset ---------------- */

interface Look {
  disc: number;        // sun disc visibility (0 = hidden behind cloud)
  glowG: number; glow: number; halo: number;
  horizonFog: number;
  wind: number; gust: number;
  cloud: number; cloudSpeed: number;
  shadowIntensity: number;
}
const LOOKS: Record<LightingPresetId, Look> = {
  golden: { disc: 1, glowG: 0.93, glow: 0.012, halo: 0.03, horizonFog: 0.3, wind: 0.7, gust: 0.35, cloud: 0.12, cloudSpeed: 6, shadowIntensity: 1 },
  midday: { disc: 1, glowG: 0.95, glow: 0.006, halo: 0.015, horizonFog: 0.3, wind: 1.0, gust: 0.5, cloud: 0.45, cloudSpeed: 9, shadowIntensity: 1 },
  overcast: { disc: 0, glowG: 0.75, glow: 0.04, halo: 0.0, horizonFog: 0.45, wind: 1.4, gust: 0.7, cloud: 0, cloudSpeed: 12, shadowIntensity: 0.85 },
};
/** Cap for the pre-exposed sun-disc radiance (the HDR buffer is half float; bloom handles the rest). */
const DISC_MAX = 40;

interface LoadedSky {
  preset: LightingPresetId;
  sun: SunParams;
  env: Float32Array; envW: number; envH: number;
  background: Texture;
  source: 'assets' | 'procedural';
}

const nextTask = () => new Promise<void>((r) => setTimeout(r, 0));

/* ---------------- environment ---------------- */

class EnvironmentImpl implements Environment {
  readonly name = 'environment';
  readonly sunDirection = new Vector3(-0.6, 0.3, 0.7).normalize();
  readonly sunColor = new Color(1, 1, 1);
  readonly uniforms: Environment['uniforms'];
  readonly atm: AtmosphereUniforms;
  readonly fogGlsl: Environment['fogGlsl'];
  readonly csm: CascadedShadows;
  readonly sky: { mesh: Mesh; uniforms: SkyUniforms };
  envMap: Texture | null = null;
  preset: LightingPresetId = 'golden';
  source: 'assets' | 'procedural' = 'procedural';
  private envRT: WebGLRenderTarget | null = null;
  private pmrem: PMREMGenerator | null = null;
  private shared: Record<string, IUniform>;
  private look: Look = LOOKS.golden;
  private loadToken = 0;
  private shadowToken = 0;
  private cloud: Uint16Array | null = null;
  private cloudPromise: Promise<void> | null = null;
  private windAngle = Math.atan2(-0.7, 0.7); // blowing toward the north-east (from the south-west)
  private lastTime = 0;

  constructor(private readonly ctx: GameContext) {
    this.uniforms = {
      uTime: { value: 0 },
      uWind: { value: new Vector3(0.5, 0.4, -0.5) },
      uSunDir: { value: this.sunDirection },
      uSunColor: { value: this.sunColor },
      uCameraPos: { value: new Vector3() },
    };
    this.atm = createAtmosphereUniforms(this.uniforms.uSunDir, this.uniforms.uSunColor);
    const q = ctx.quality;
    this.csm = new CascadedShadows(ctx.scene, { cascades: q.shadowCascades, mapSize: q.shadowMapSize, distance: q.shadowDistance });
    this.shared = { ...(this.atm as unknown as Record<string, IUniform>), twCsmFar: this.csm.far, twCsmBand: this.csm.band };
    this.fogGlsl = { pars: ATMOSPHERE_PARS, apply: FOG_APPLY, uniforms: this.atm as unknown as Record<string, IUniform> };
    const dome = createSkyDome(this.atm);
    this.sky = { mesh: dome.mesh, uniforms: dome.uniforms };
    ctx.scene.add(dome.mesh);
    ctx.scene.background = null;
    ctx.scene.fog = null;
  }

  get sunLight(): DirectionalLight { return this.csm.lights[0]; }

  /* ---- materials ---- */

  patchMaterial(material: Material, opts?: PatchOptions): void {
    const flags: PatchFlags = { fog: opts?.fog !== false, shadows: opts?.shadows !== false, terrain: opts?.terrainShadow !== false };
    const existing = PATCHED.get(material);
    if (existing) {
      const k = flagKey(flags);
      if (k !== existing.key) { existing.flags = flags; existing.key = k; material.needsUpdate = true; }
      return;
    }
    const own = (name: string) => Object.prototype.hasOwnProperty.call(material, name);
    const st: PatchState = {
      flags, key: flagKey(flags),
      inner: own('onBeforeCompile') ? (material.onBeforeCompile as Obc) : null,
      innerKey: own('customProgramCacheKey') ? material.customProgramCacheKey : null,
    };
    PATCHED.set(material, st);
    const shared = this.shared;
    const wrapper: Obc = function (this: Material, shader, renderer) {
      st.inner?.call(this, shader, renderer);
      const additive = material.blending === AdditiveBlending;
      patchShaderSource(shader, st.flags, additive);
      Object.assign(shader.uniforms, shared);
    };
    const keyFn = function (this: Material): string {
      const base = st.innerKey ? st.innerKey.call(material) : st.inner ? st.inner.toString() : '';
      return `${base}|tw1:${st.key}${material.blending === AdditiveBlending ? 'a' : ''}`;
    };
    Object.defineProperty(material, 'onBeforeCompile', {
      configurable: true, enumerable: true,
      get: () => wrapper,
      set: (fn: Obc) => { if (fn !== wrapper) { st.inner = fn; material.needsUpdate = true; } },
    });
    Object.defineProperty(material, 'customProgramCacheKey', {
      configurable: true, enumerable: true,
      get: () => keyFn,
      set: (fn: () => string) => { if (fn !== keyFn) st.innerKey = fn; },
    });
    material.needsUpdate = true;
  }

  /* ---- lighting presets ---- */

  async setLighting(preset: LightingPresetId): Promise<void> {
    const token = ++this.loadToken;
    const sky = await this.loadSky(preset);
    if (token !== this.loadToken) { sky.background.dispose(); return; }
    this.applySky(sky);
  }

  private bgMaxSize(): number {
    const cap = Math.min(8192, this.ctx.caps.maxTextureSize || 4096);
    return this.ctx.quality.id === 'low' ? Math.min(cap, 4096) : cap;
  }

  private async loadSky(preset: LightingPresetId): Promise<LoadedSky> {
    const entry: SkyEntry | undefined = this.ctx.assets.manifest?.sky?.[preset];
    if (entry) {
      try {
        const [img, bmp] = await Promise.all([
          this.ctx.assets.dataImage(entry.radiance),
          this.ctx.assets.bitmap(entry.background, this.bgMaxSize()),
        ]);
        if (img.channels !== 4 || img.bitDepth !== 8) throw new Error(`${entry.radiance}: expected RGBA8 RGBE`);
        const env = decodeRgbe(img.data as Uint8Array, 2 ** entry.sun.exposure);
        return {
          preset, sun: entry.sun, env, envW: img.width, envH: img.height,
          background: skyTextureFromImage(bmp), source: 'assets',
        };
      } catch (e) {
        console.warn(`[environment] sky "${preset}" assets failed, using the procedural sky:`, e);
      }
    }
    const p = proceduralSky(preset);
    return { preset, sun: p.sun, env: p.env, envW: p.envW, envH: p.envH, background: proceduralBackgroundTexture(p), source: 'procedural' };
  }

  private applySky(s: LoadedSky) {
    const ctx = this.ctx;
    this.preset = s.preset;
    this.source = s.source;
    this.look = LOOKS[s.preset];
    // Sun: colour normalised to max 1, illuminance is the luminance of the normal-incidence irradiance.
    const [r, g, b] = s.sun.color;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const intensity = (s.sun.illuminance / Math.max(lum, 1e-4)) * 2 ** s.sun.exposure;
    this.sunDirection.set(s.sun.direction[0], s.sun.direction[1], s.sun.direction[2]).normalize();
    const col = new Color(r, g, b);
    this.sunColor.copy(col).multiplyScalar(intensity);
    this.csm.setSun(this.sunDirection, col, intensity, this.look.shadowIntensity);
    // Sky dome.
    const su = this.sky.uniforms;
    const old = su.tSky.value;
    su.tSky.value = s.background;
    if (old && old !== s.background) old.dispose();
    const omega = Math.PI * SUN_ANGULAR_RADIUS * SUN_ANGULAR_RADIUS;
    const peak = Math.max(this.sunColor.r, this.sunColor.g, this.sunColor.b, 1e-6);
    const k = Math.min(1 / omega, DISC_MAX / peak) * this.look.disc;
    su.uSunDisc.value.set(this.sunColor.r * k, this.sunColor.g * k, this.sunColor.b * k);
    su.uGlow.value.set(this.look.glowG, this.look.glow, this.look.halo);
    su.uHorizonFog.value = this.look.horizonFog;
    // Atmosphere and its horizon colours.
    setAtmosphere(this.atm, ATMOSPHERE_PRESETS[s.preset]);
    horizonRing(s.env, s.envW, s.envH, this.atm.twHorizon.value);
    this.atm.twCloud.value.w = this.look.cloud;
    // Image-based lighting.
    const big = ctx.quality.id === 'ultra' || ctx.quality.id === 'high';
    const tex = envTextureFromFloat(s.env, s.envW, s.envH, !big);
    if (!this.pmrem) { this.pmrem = new PMREMGenerator(ctx.renderer); }
    const rt = this.pmrem.fromEquirectangular(tex);
    tex.dispose();
    this.envRT?.dispose();
    this.envRT = rt;
    this.envMap = rt.texture;
    ctx.scene.environment = rt.texture;
    ctx.scene.environmentIntensity = 1;
    this.csm.invalidate();
    void this.rebuildShadowTexture();
  }

  /* ---- terrain + cloud shadow texture ---- */

  private async loadClouds(): Promise<void> {
    const path = this.ctx.assets.manifest?.textures?.cloud_shadow;
    const N = 1024;
    let px: Uint8ClampedArray | null = null;
    if (path) {
      try {
        const bmp = await this.ctx.assets.bitmap(path, N);
        const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(N, N) : Object.assign(document.createElement('canvas'), { width: N, height: N });
        const g = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (g) { g.drawImage(bmp, 0, 0, N, N); px = g.getImageData(0, 0, N, N).data; }
        bmp.close?.();
      } catch (e) { console.warn('[environment] cloud_shadow texture failed, using procedural clouds', e); }
    }
    const out = new Float32Array(N * N);
    if (px) {
      for (let i = 0; i < N * N; i++) out[i] = px[i * 4] / 255;
    } else {
      // Procedural tileable cover: a few octaves of wrapped value noise.
      const v = (x: number, y: number, s: number) => {
        const h = (i: number, j: number) => { const n = Math.sin(((i % s) + s) % s * 127.1 + (((j % s) + s) % s) * 311.7) * 43758.5453; return n - Math.floor(n); };
        const xi = Math.floor(x), yi = Math.floor(y), tx = x - xi, ty = y - yi;
        const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
        const a = h(xi, yi) + (h(xi + 1, yi) - h(xi, yi)) * sx, bb = h(xi, yi + 1) + (h(xi + 1, yi + 1) - h(xi, yi + 1)) * sx;
        return a + (bb - a) * sy;
      };
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        let f = 0, amp = 0.5, s = 4;
        for (let o = 0; o < 5; o++) { f += amp * v((x / N) * s, (y / N) * s, s); amp *= 0.5; s *= 2; }
        out[y * N + x] = Math.min(1, Math.max(0, (f - 0.48) * 3.5));
      }
    }
    this.cloud = floatsToHalf(out);
  }

  private async rebuildShadowTexture(): Promise<void> {
    const token = ++this.shadowToken;
    if (!this.cloudPromise) this.cloudPromise = this.loadClouds();
    await this.cloudPromise;
    let maps = null;
    try {
      maps = await buildTerrainShadow(this.ctx.world, this.sunDirection, 1024, nextTask);
    } catch (e) { console.warn('[environment] terrain shadow failed', e); }
    if (token !== this.shadowToken) return;
    const N = 1024;
    const data = new Uint16Array(N * N * 3);
    if (maps) {
      const core = new Float32Array(N * N), far = new Float32Array(N * N);
      for (let i = 0; i < N * N; i++) { core[i] = maps.core.data[i] - maps.offset; far[i] = maps.far.data[i] - maps.offset; }
      data.set(floatsToHalf(core), 0);
      data.set(floatsToHalf(far), N * N);
    } else {
      data.fill(0xfbff, 0, 2 * N * N); // −65504: never shadowed
    }
    if (this.cloud) data.set(this.cloud, 2 * N * N);
    const tex = makeShadowTexture(data, N);
    tex.name = 'sun-visibility';
    const old = this.atm.twShadowTex.value;
    this.atm.twShadowTex.value = tex;
    old?.dispose();
    if (maps) {
      this.atm.twShadowCore.value.set(maps.core.minX, maps.core.minZ, 1 / maps.core.size, maps.offset);
      this.atm.twShadowFar.value.set(maps.far.minX, maps.far.minZ, 1 / maps.far.size, maps.offset);
    } else {
      this.atm.twShadowCore.value.set(0, 0, 0, 0);
      this.atm.twShadowFar.value.set(0, 0, 0, 0);
    }
  }

  /* ---- per frame ---- */

  update(ctx: GameContext): void {
    const t = ctx.time.now;
    const dt = Math.min(0.25, Math.max(0, t - this.lastTime));
    this.lastTime = t;
    this.uniforms.uTime.value = t;
    const cam = ctx.camera;
    this.uniforms.uCameraPos.value.copy(cam.position);
    this.sky.mesh.position.copy(cam.position);
    this.sky.mesh.updateMatrixWorld();
    // Wind: slow veer around the south-westerly, gusts.
    const L = this.look;
    const ang = this.windAngle + 0.25 * Math.sin(t * 0.013) + 0.08 * Math.sin(t * 0.071);
    const strength = L.wind * (1 + 0.18 * Math.sin(t * 0.07) + 0.08 * Math.sin(t * 0.29 + 1.3));
    this.uniforms.uWind.value.set(Math.cos(ang) * strength, L.gust * (0.8 + 0.2 * Math.sin(t * 0.11)), Math.sin(ang) * strength);
    // Clouds drift with the wind aloft.
    const cl = this.atm.twCloud.value;
    const s = L.cloudSpeed * dt * cl.z;
    cl.x = (cl.x - Math.cos(ang) * s) % 1;
    cl.y = (cl.y - Math.sin(ang) * s) % 1;
    this.csm.update(cam);
  }

  applySettings(ctx: GameContext): void {
    const q = ctx.quality;
    this.csm.configure({ cascades: q.shadowCascades, mapSize: q.shadowMapSize, distance: q.shadowDistance });
  }

  dispose(): void {
    this.csm.dispose();
    this.envRT?.dispose();
    this.pmrem?.dispose();
    this.sky.mesh.removeFromParent();
    this.atm.twShadowTex.value?.dispose();
  }
}

/** Sky, IBL, sun with cascaded shadows, atmosphere; patchMaterial(). Loads ctx.settings.value.lighting. */
export async function createEnvironment(ctx: GameContext): Promise<Environment> {
  const env = new EnvironmentImpl(ctx);
  await env.setLighting(ctx.settings.value.lighting);
  if (TEST_MODE) (window as unknown as { __tarnwaldEnv?: unknown }).__tarnwaldEnv = env;
  return env;
}
