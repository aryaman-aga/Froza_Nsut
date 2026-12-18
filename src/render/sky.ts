/**
 * Sky: the photographic background (bg.jpg, architecture §6) drawn on a camera-centred dome with an analytic,
 * limb-darkened HDR sun disc and a circumsolar glow; the horizon blends into the atmosphere's in-scatter colour so
 * distant ridges meet the sky. Also the procedural fallback sky (when the sky assets are missing) and the helpers
 * that derive the fog's horizon colours from the sky radiance.
 *
 * Everything is pre-exposed (radiance × 2^sun.exposure), so the sky shader outputs L' = c / (1 − c) directly.
 * The dome is drawn after the opaque geometry (renderOrder) with depth test on and no depth write, so only
 * uncovered pixels pay for it.
 * Owner: Task 7.
 */
import {
  BackSide, ClampToEdgeWrapping, Color, DataTexture, HalfFloatType, LinearFilter, Mesh, RepeatWrapping, RGBAFormat,
  SRGBColorSpace, ShaderMaterial, SphereGeometry, Texture, UnsignedByteType, Vector3, type IUniform,
} from 'three';
import { ATMOSPHERE_PARS, FOG_VERTEX_PARS, HORIZON_BINS, type AtmosphereUniforms } from './atmosphere';
import { encodeSkyByte, floatsToHalf, linearToSrgb } from './rgbe';

export const SKY_RADIUS = 30000;
/** Angular radius of the sun disc (rad): the real sun, 0.53° across. */
export const SUN_ANGULAR_RADIUS = 0.00465;

export interface SkyUniforms {
  tSky: IUniform<Texture | null>;
  uSunDisc: IUniform<Vector3>;     // disc radiance (pre-exposed, clamped for the half-float buffer)
  uGlow: IUniform<Vector3>;        // x = HG g, y = strength (× sun irradiance), z = wide-halo strength
  uSunSize: IUniform<number>;      // disc angular radius (rad)
  uHorizonFog: IUniform<number>;   // how much of the in-scatter colour replaces the photo at the horizon
}

// The dome is drawn at the far plane (depth forced), so its radius only has to keep directions accurate for
// cameras that are not at its centre (water reflection, car probe).
const VERT = /* glsl */ `
${FOG_VERTEX_PARS}
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vTwWorldPos = wp.xyz;
	gl_Position = projectionMatrix * viewMatrix * wp;
	#ifdef USE_REVERSED_DEPTH_BUFFER
	gl_Position.z = 1e-7 * gl_Position.w;
	#else
	gl_Position.z = gl_Position.w;
	#endif
}`;

const FRAG = /* glsl */ `
${ATMOSPHERE_PARS}
uniform sampler2D tSky;
uniform vec3 uSunDisc;
uniform vec3 uGlow;
uniform float uSunSize;
uniform float uHorizonFog;

void main() {
	vec3 dir = normalize( vTwWorldPos - cameraPosition );
	float el = dir.y;
	vec2 uv = vec2( atan( dir.z, dir.x ) * 0.15915494309 + 0.5, 1.0 - asin( clamp( el, 0.0, 1.0 ) ) * 0.63661977237 );
	vec3 c = min( texture2D( tSky, uv ).rgb, vec3( 0.9995 ) );
	vec3 L = c / ( 1.0 - c );
	// Below the horizon and in the last degrees above it, the atmosphere's in-scatter colour takes over.
	float mu = dot( dir, twSunDir );
	float g = twFogB.z;
	float phase = ( 1.0 - g * g ) / ( 4.0 * PI * pow( max( 1.0 + g * g - 2.0 * g * mu, 1e-4 ), 1.5 ) );
	vec3 inscatter = twHorizonColor( dir ) + twSunIrr * ( phase * twFogB.y );
	float h = smoothstep( -0.035, 0.05, el );
	L = mix( inscatter, L, h * ( 1.0 - uHorizonFog * ( 1.0 - smoothstep( 0.0, 0.12, el ) ) ) );
	// Circumsolar aureole (the photo's sun and its surroundings were painted out): forward-scattering lobe.
	float gg = uGlow.x;
	float hg = ( 1.0 - gg * gg ) / ( 4.0 * PI * pow( max( 1.0 + gg * gg - 2.0 * gg * mu, 1e-6 ), 1.5 ) );
	float hw = 0.0596831 * ( 1.0 + mu * mu ) * max( mu, 0.0 );
	float above = smoothstep( -0.03, 0.01, el );
	L += twSunIrr * ( ( hg * uGlow.y + hw * uGlow.z ) * above );
	// Limb-darkened sun disc.
	float s = length( cross( dir, twSunDir ) );
	float a = mu > 0.0 ? asin( min( s, 1.0 ) ) : PI;
	float x = a / uSunSize;
	float edge = 1.0 - smoothstep( 0.9, 1.05, x );
	float limb = 1.0 - 0.6 * ( 1.0 - sqrt( max( 1.0 - x * x, 0.0 ) ) );
	L += uSunDisc * ( edge * limb * above );
	gl_FragColor = vec4( max( L, vec3( 0.0 ) ), 1.0 );
}`;

export function createSkyDome(atm: AtmosphereUniforms): { mesh: Mesh; material: ShaderMaterial; uniforms: SkyUniforms } {
  const uniforms: SkyUniforms = {
    tSky: { value: null },
    uSunDisc: { value: new Vector3() },
    uGlow: { value: new Vector3(0.9, 0.01, 0.02) },
    uSunSize: { value: SUN_ANGULAR_RADIUS },
    uHorizonFog: { value: 0.35 },
  };
  const material = new ShaderMaterial({
    name: 'sky',
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { ...(atm as unknown as Record<string, IUniform>), ...(uniforms as unknown as Record<string, IUniform>) },
    side: BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: false,
  });
  const geo = new SphereGeometry(SKY_RADIUS, 64, 32);
  const mesh = new Mesh(geo, material);
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1e9; // after the opaque world: depth test skips covered pixels
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return { mesh, material, uniforms };
}

/** Wrap a decoded background image (8-bit sRGB, rows zenith → horizon) as the sky texture. */
export function skyTextureFromImage(image: ImageBitmap | HTMLImageElement | HTMLCanvasElement): Texture {
  const t = new Texture(image as HTMLImageElement);
  t.flipY = false;
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  t.anisotropy = 1;
  t.name = 'sky-background';
  t.needsUpdate = true;
  return t;
}

/* ---------------- horizon colours for the fog ---------------- */

/**
 * Average pre-exposed radiance per azimuth bin over elevations ~0.5°–5° of an equirect float RGBA image
 * (rows +90° → −90°, columns per architecture §6). Writes HORIZON_BINS colours into `out`.
 */
export function horizonRing(env: Float32Array, w: number, h: number, out: Vector3[]): Vector3[] {
  const rowOf = (deg: number) => Math.round((0.5 - deg / 180) * h - 0.5);
  const r0 = Math.max(0, rowOf(5)), r1 = Math.min(h - 1, rowOf(0.5));
  const sums = new Float64Array(HORIZON_BINS * 3), counts = new Float64Array(HORIZON_BINS);
  for (let r = r0; r <= r1; r++) {
    for (let c = 0; c < w; c++) {
      // Bin i is centred on u = (i + 0.5) / HORIZON_BINS (the shader's interpolation convention).
      const b = Math.min(HORIZON_BINS - 1, Math.floor(((c + 0.5) / w) * HORIZON_BINS));
      const o = (r * w + c) * 4;
      sums[b * 3] += env[o]; sums[b * 3 + 1] += env[o + 1]; sums[b * 3 + 2] += env[o + 2];
      counts[b]++;
    }
  }
  for (let i = 0; i < HORIZON_BINS; i++) {
    const n = Math.max(1, counts[i]);
    if (!out[i]) out[i] = new Vector3();
    out[i].set(sums[i * 3] / n, sums[i * 3 + 1] / n, sums[i * 3 + 2] / n);
  }
  return out;
}

/** Cosine-weighted irradiance of the upper hemisphere on a horizontal plane (luminance), from an equirect. */
export function skyIrradiance(env: Float32Array, w: number, h: number): number {
  let e = 0;
  const dphi = (2 * Math.PI) / w, dth = Math.PI / h;
  for (let r = 0; r < h >> 1; r++) {
    const th = (0.5 - (r + 0.5) / h) * Math.PI;
    const wgt = Math.sin(th) * Math.cos(th) * dphi * dth;
    let row = 0;
    for (let c = 0; c < w; c++) {
      const o = (r * w + c) * 4;
      row += 0.2126 * env[o] + 0.7152 * env[o + 1] + 0.0722 * env[o + 2];
    }
    e += row * wgt;
  }
  return e;
}

/* ---------------- procedural fallback sky ---------------- */

export interface SunParams { direction: [number, number, number]; color: [number, number, number]; illuminance: number; exposure: number }
export interface ProceduralSky {
  sun: SunParams;
  /** Full-sphere equirect, linear pre-exposed RGBA float (rows +90° → −90°). */
  env: Float32Array; envW: number; envH: number;
  /** Upper hemisphere background, 8-bit sRGB curve-encoded RGBA (rows zenith → horizon). */
  bg: Uint8Array; bgW: number; bgH: number;
}

interface SkyLook { elevation: number; azimuth: number; zenith: number[]; horizon: number[]; horizonSun: number[]; ground: number[]; sunColor: number[]; sunToSky: number; glow: number; haze: number }
const LOOKS: Record<'golden' | 'midday' | 'overcast', SkyLook> = {
  // azimuth: heading of the sun (atan2(x, z)); golden toward the south-west over the lake, midday south.
  golden: { elevation: 8, azimuth: -0.72, zenith: [0.09, 0.16, 0.34], horizon: [0.46, 0.42, 0.45], horizonSun: [1.25, 0.78, 0.42], ground: [0.09, 0.075, 0.06], sunColor: [1.0, 0.72, 0.45], sunToSky: 6.5, glow: 0.9, haze: 0.55 },
  midday: { elevation: 56, azimuth: 0.15, zenith: [0.13, 0.27, 0.62], horizon: [0.62, 0.72, 0.86], horizonSun: [0.78, 0.82, 0.88], ground: [0.12, 0.11, 0.1], sunColor: [1.0, 0.96, 0.9], sunToSky: 7.5, glow: 0.35, haze: 0.35 },
  overcast: { elevation: 38, azimuth: 0.4, zenith: [0.62, 0.65, 0.7], horizon: [0.55, 0.57, 0.6], horizonSun: [0.62, 0.62, 0.62], ground: [0.1, 0.1, 0.1], sunColor: [1.0, 0.97, 0.93], sunToSky: 0.35, glow: 0.15, haze: 1.0 },
};

/** A plausible analytic sky for a lighting preset (used when sky assets are missing). */
export function proceduralSky(preset: 'golden' | 'midday' | 'overcast', envW = 512, bgW = 2048): ProceduralSky {
  const k = LOOKS[preset];
  const el = (k.elevation * Math.PI) / 180;
  const sd = new Vector3(Math.sin(k.azimuth) * Math.cos(el), Math.sin(el), Math.cos(k.azimuth) * Math.cos(el)).normalize();
  const envH = envW >> 1;
  const env = new Float32Array(envW * envH * 4);
  const d = new Vector3();
  const radiance = (out: number[], dir: Vector3) => {
    const y = dir.y;
    const mu = dir.dot(sd);
    // Horizon colour leans toward the sun's colour in its azimuth.
    const hx = Math.hypot(dir.x, dir.z) || 1, sx = Math.hypot(sd.x, sd.z) || 1;
    const az = Math.max(0, (dir.x * sd.x + dir.z * sd.z) / (hx * sx));
    const toward = Math.pow(az, 3);
    const up = Math.pow(Math.max(y, 0), 0.45);
    const glow = k.glow * (0.08 / Math.pow(1.08 - Math.min(mu, 1) * 0.9999, 1.4)) * 0.02;
    for (let c = 0; c < 3; c++) {
      const hor = k.horizon[c] + (k.horizonSun[c] - k.horizon[c]) * toward;
      let v = hor + (k.zenith[c] - hor) * up;
      v += glow * k.sunColor[c] * (0.4 + 0.6 * (1 - up));
      if (y < 0) v = v + (k.ground[c] - v) * Math.min(1, -y * 12);
      out[c] = v;
    }
  };
  const rgb = [0, 0, 0];
  for (let r = 0; r < envH; r++) {
    for (let c = 0; c < envW; c++) {
      const phi = ((c + 0.5) / envW - 0.5) * 2 * Math.PI;
      const th = (0.5 - (r + 0.5) / envH) * Math.PI;
      d.set(Math.cos(phi) * Math.cos(th), Math.sin(th), Math.sin(phi) * Math.cos(th));
      radiance(rgb, d);
      const o = (r * envW + c) * 4;
      env[o] = rgb[0]; env[o + 1] = rgb[1]; env[o + 2] = rgb[2]; env[o + 3] = 1;
    }
  }
  // Calibrate: sky irradiance, sun share, exposure (same definitions as the sky asset tool).
  const eSky = skyIrradiance(env, envW, envH);
  const illuminance = eSky * k.sunToSky;
  const eTotal = illuminance * Math.max(sd.y, 0) + eSky;
  const exposure = Math.log2((0.8 * Math.PI) / eTotal);
  const pre = Math.pow(2, exposure);
  for (let i = 0; i < env.length; i += 4) { env[i] *= pre; env[i + 1] *= pre; env[i + 2] *= pre; }
  const bgH = bgW >> 2;
  const bg = new Uint8Array(bgW * bgH * 4);
  for (let r = 0; r < bgH; r++) {
    const th = (1 - (r + 0.5) / bgH) * (Math.PI / 2);
    for (let c = 0; c < bgW; c++) {
      const phi = ((c + 0.5) / bgW - 0.5) * 2 * Math.PI;
      d.set(Math.cos(phi) * Math.cos(th), Math.sin(th), Math.sin(phi) * Math.cos(th));
      radiance(rgb, d);
      const o = (r * bgW + c) * 4;
      bg[o] = encodeSkyByte(rgb[0], exposure); bg[o + 1] = encodeSkyByte(rgb[1], exposure); bg[o + 2] = encodeSkyByte(rgb[2], exposure); bg[o + 3] = 255;
    }
  }
  const mx = Math.max(...k.sunColor);
  return {
    sun: { direction: [sd.x, sd.y, sd.z], color: [k.sunColor[0] / mx, k.sunColor[1] / mx, k.sunColor[2] / mx], illuminance, exposure },
    env, envW, envH, bg, bgW, bgH,
  };
}

/** Background DataTexture from the procedural sky (same encoding and orientation as bg.jpg). */
export function proceduralBackgroundTexture(p: ProceduralSky): Texture {
  const t = new DataTexture(p.bg, p.bgW, p.bgH, RGBAFormat, UnsignedByteType);
  t.flipY = false;
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  t.name = 'sky-background(procedural)';
  t.needsUpdate = true;
  return t;
}

/**
 * Half-float equirect texture for PMREM from a pre-exposed float RGBA image (rows +90° → −90°). Rows are flipped
 * into three's equirect orientation (v = 1 at the zenith); optional 2× box downsample.
 */
export function envTextureFromFloat(env: Float32Array, w: number, h: number, downsample = false): DataTexture {
  let src = env, W = w, H = h;
  if (downsample && w >= 1024) {
    W = w >> 1; H = h >> 1;
    src = new Float32Array(W * H * 4);
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const o = (r * W + c) * 4;
      for (let ch = 0; ch < 4; ch++) {
        const a = ((2 * r) * w + 2 * c) * 4 + ch, b = a + w * 4;
        src[o + ch] = 0.25 * (env[a] + env[a + 4] + env[b] + env[b + 4]);
      }
    }
  }
  const half = new Uint16Array(W * H * 4);
  const row = new Float32Array(W * 4);
  for (let r = 0; r < H; r++) {
    row.set(src.subarray(r * W * 4, (r + 1) * W * 4));
    half.set(floatsToHalf(row), (H - 1 - r) * W * 4);
  }
  const t = new DataTexture(half, W, H, RGBAFormat, HalfFloatType);
  t.flipY = false;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  t.wrapS = RepeatWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.name = 'sky-radiance';
  t.needsUpdate = true;
  return t;
}

/** Colour helper: linear → CSS hex (debug). */
export function linearToCss(c: Color): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(1, linearToSrgb(v))) * 255).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}
