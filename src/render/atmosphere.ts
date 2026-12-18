/**
 * Atmosphere and large-scale sun visibility, shared by patchMaterial() and custom shaders (Environment.fogGlsl).
 *
 * Aerial perspective + exponential height fog (identical everywhere):
 *   optical depth τ = Σ_k σ_k · ∫ exp(−(y(t) − h0)/H_k) dt along the view ray (two layers: high haze, low valley
 *   mist), evaluated analytically; transmittance T = exp(−τ · ext_rgb);
 *   colour' = colour · T + inscatter · (1 − T), inscatter = sky radiance at the horizon in the ray's azimuth
 *   (32-entry ring measured from the sky's radiance) + a forward Mie lobe toward the sun (Henyey–Greenstein).
 * Large-scale sun visibility (applied to the sun light only):
 *   terrain shadow: the propagated "shadow height" S(x, z) (terrainShadow.ts) compared with the fragment height;
 *   cloud shadow: a tileable cloud-cover layer projected along the sun onto a cloud deck, scrolling with the wind.
 *   Both live in one sampler2DArray (layer 0 core S, layer 1 far S, layer 2 clouds) to save texture units.
 *
 * Every radiance here is "pre-exposed" (scene units × 2^sun.exposure): see environment.ts.
 *
 * Using it in a custom ShaderMaterial (contract `fogGlsl`):
 *   vertex:    add FOG_VERTEX_PARS before main() and FOG_VERTEX at the end of main() (after gl_Position and a
 *              `vec4 mvPosition` (view-space position) exist), or write `vTwWorldPos = <world position>;` yourself.
 *   fragment:  add `fogGlsl.pars` before main() (declares `varying vec3 vTwWorldPos`) and `fogGlsl.apply` as the
 *              last statement (it rewrites gl_FragColor.rgb; with GLSL 3 outputs `#define gl_FragColor pc_fragColor`
 *              as three does). Merge `fogGlsl.uniforms` into the material's uniforms (shared objects: keep them).
 *   `pars` also compiles in a vertex shader (then assign `vTwWorldPos = ( modelMatrix * vec4( p, 1.0 ) ).xyz;`).
 *   Also available after `pars`: `float twSunVisibility(vec3 worldPos, float viewDistance)` (terrain + cloud shadow,
 *   1 = sunlit), `vec3 twApplyFog(vec3 colour, vec3 worldPos)` and `vec3 twFogTransmittance(vec3 worldPos)`
 *   (additive materials: multiply by it instead of applying the fog).
 * Owner: Task 7.
 */
import { Color, DataArrayTexture, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, Vector3, Vector4, type IUniform } from 'three';

export const HORIZON_BINS = 32;

export interface AtmosphereParams {
  /** Haze: density (1/m) at h0 and scale height (m). */
  hazeDensity: number;
  hazeHeight: number;
  /** Valley mist: density (1/m) at h0 and scale height (m). */
  mistDensity: number;
  mistHeight: number;
  /** Reference height (lake level). */
  h0: number;
  /** Forward-scattering lobe: strength (fraction of the sun irradiance) and HG asymmetry g. */
  mieStrength: number;
  mieG: number;
  /** Per-channel extinction multipliers (blue a little stronger). */
  extinction: [number, number, number];
}

export const ATMOSPHERE_PRESETS: Record<'golden' | 'midday' | 'overcast', AtmosphereParams> = {
  golden: { hazeDensity: 1 / 28000, hazeHeight: 1600, mistDensity: 1 / 16000, mistHeight: 140, h0: 0, mieStrength: 0.12, mieG: 0.78, extinction: [0.82, 1.0, 1.22] },
  midday: { hazeDensity: 1 / 36000, hazeHeight: 1800, mistDensity: 1 / 20000, mistHeight: 120, h0: 0, mieStrength: 0.05, mieG: 0.75, extinction: [0.85, 1.0, 1.2] },
  overcast: { hazeDensity: 1 / 15000, hazeHeight: 1400, mistDensity: 1 / 5000, mistHeight: 180, h0: 0, mieStrength: 0.0, mieG: 0.6, extinction: [0.95, 1.0, 1.05] },
};

/** Shared uniform objects (the same instances go into every patched material). */
export interface AtmosphereUniforms {
  twSunDir: IUniform<Vector3>;
  twSunIrr: IUniform<Color>;
  twFogA: IUniform<Vector4>;
  twFogB: IUniform<Vector4>;
  twFogExt: IUniform<Vector3>;
  twHorizon: IUniform<Vector3[]>;
  twShadowTex: IUniform<DataArrayTexture>;
  twShadowCore: IUniform<Vector4>;
  twShadowFar: IUniform<Vector4>;
  twShadowSoft: IUniform<Vector4>;
  twCloud: IUniform<Vector4>;
  twCloudH: IUniform<number>;
}

/** 1×1×3 neutral data: S far below any terrain (lit), no clouds. */
export function neutralShadowTexture(): DataArrayTexture {
  const t = new DataArrayTexture(new Uint16Array([0xfbff, 0xfbff, 0]), 1, 1, 3); // −65504, −65504, 0
  t.format = RedFormat;
  t.type = HalfFloatType;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

/** Array texture with core/far shadow heights (m) and the cloud layer (0..1), half floats, size×size each. */
export function makeShadowTexture(data: Uint16Array, size: number): DataArrayTexture {
  const t = new DataArrayTexture(data, size, size, 3);
  t.format = RedFormat;
  t.type = HalfFloatType;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export function createAtmosphereUniforms(sunDir: IUniform<Vector3>, sunIrr: IUniform<Color>): AtmosphereUniforms {
  const horizon: Vector3[] = [];
  for (let i = 0; i < HORIZON_BINS; i++) horizon.push(new Vector3(0.5, 0.6, 0.75));
  return {
    twSunDir: sunDir,
    twSunIrr: sunIrr,
    twFogA: { value: new Vector4() },
    twFogB: { value: new Vector4() },
    twFogExt: { value: new Vector3(1, 1, 1) },
    twHorizon: { value: horizon },
    twShadowTex: { value: neutralShadowTexture() },
    twShadowCore: { value: new Vector4(0, 0, 0, 0) },
    twShadowFar: { value: new Vector4(0, 0, 0, 0) },
    twShadowSoft: { value: new Vector4(1.5, 0.0015, 4, 0.004) },
    twCloud: { value: new Vector4(0, 0, 1 / 3000, 0) },
    twCloudH: { value: 2600 },
  };
}

export function setAtmosphere(u: AtmosphereUniforms, p: AtmosphereParams) {
  u.twFogA.value.set(p.hazeDensity, 1 / p.hazeHeight, p.mistDensity, 1 / p.mistHeight);
  u.twFogB.value.set(p.h0, p.mieStrength, p.mieG, 0);
  u.twFogExt.value.set(p.extinction[0], p.extinction[1], p.extinction[2]);
}

/** GLSL: uniforms + functions. Needs `cameraPosition` and PI (three's prefix/common provide them). */
export const ATMOSPHERE_PARS = /* glsl */ `
#ifndef TW_ATMOSPHERE
#define TW_ATMOSPHERE
#ifndef PI
#define PI 3.141592653589793
#endif
uniform vec3 twSunDir;
uniform vec3 twSunIrr;
uniform vec4 twFogA;
uniform vec4 twFogB;
uniform vec3 twFogExt;
uniform vec3 twHorizon[ ${HORIZON_BINS} ];
uniform highp sampler2DArray twShadowTex;
uniform vec4 twShadowCore;
uniform vec4 twShadowFar;
uniform vec4 twShadowSoft;
uniform vec4 twCloud;
uniform float twCloudH;
varying vec3 vTwWorldPos;

vec3 twHorizonColor( vec3 dir ) {
	float a = atan( dir.z, dir.x ) * 0.15915494309 + 0.5;
	float f = a * ${HORIZON_BINS}.0 - 0.5;
	float i0 = floor( f );
	float t = f - i0;
	int a0 = int( mod( i0 + ${HORIZON_BINS}.0, ${HORIZON_BINS}.0 ) );
	int a1 = int( mod( i0 + ${HORIZON_BINS + 1}.0, ${HORIZON_BINS}.0 ) );
	return mix( twHorizon[ a0 ], twHorizon[ a1 ], t );
}

// ∫_0^dist density · exp( −( y0 + t·dy/dist ) · invH ) dt   (y0 relative to h0)
float twOpticalDepth( float density, float invH, float y0, float dy, float dist ) {
	float x = dy * invH;
	float k = abs( x ) > 1e-3 ? ( 1.0 - exp( -x ) ) / x : 1.0 - 0.5 * x;
	return density * exp( clamp( -y0 * invH, -60.0, 60.0 ) ) * dist * k;
}

// Transmittance camera → worldPos (use alone for additive materials: colour *= T).
vec3 twFogTransmittance( vec3 worldPos ) {
	vec3 v = worldPos - cameraPosition;
	float dist = length( v );
	float y0 = cameraPosition.y - twFogB.x;
	float tau = twOpticalDepth( twFogA.x, twFogA.y, y0, v.y, dist ) + twOpticalDepth( twFogA.z, twFogA.w, y0, v.y, dist );
	return exp( -tau * twFogExt );
}

vec3 twApplyFog( vec3 color, vec3 worldPos ) {
	vec3 v = worldPos - cameraPosition;
	vec3 dir = normalize( v + vec3( 0.0, 1e-6, 0.0 ) );
	vec3 T = twFogTransmittance( worldPos );
	float g = twFogB.z;
	float mu = dot( dir, twSunDir );
	float phase = ( 1.0 - g * g ) / ( 4.0 * PI * pow( max( 1.0 + g * g - 2.0 * g * mu, 1e-4 ), 1.5 ) );
	vec3 inscatter = twHorizonColor( dir ) + twSunIrr * ( phase * twFogB.y );
	return color * T + inscatter * ( 1.0 - T );
}

// 1 = sunlit. Terrain shadow from the propagated shadow height S (metres) at this position.
float twTerrainSunVisibility( vec3 p, float dist ) {
	// twShadowCore/Far = ( minX, minZ, 1 / size (0 = off), height offset )
	float S = -65504.0;
	vec2 uvc = ( p.xz - twShadowCore.xy ) * twShadowCore.z;
	if ( twShadowCore.z > 0.0 && uvc.x >= 0.0 && uvc.y >= 0.0 && uvc.x <= 1.0 && uvc.y <= 1.0 ) {
		S = textureLod( twShadowTex, vec3( uvc, 0.0 ), 0.0 ).r + twShadowCore.w;
	} else if ( twShadowFar.z > 0.0 ) {
		vec2 uvf = clamp( ( p.xz - twShadowFar.xy ) * twShadowFar.z, vec2( 0.0 ), vec2( 1.0 ) );
		S = textureLod( twShadowTex, vec3( uvf, 1.0 ), 0.0 ).r + twShadowFar.w;
	}
	float bias = twShadowSoft.x + dist * twShadowSoft.y;
	float soft = twShadowSoft.z + dist * twShadowSoft.w;
	return 1.0 - smoothstep( bias, bias + soft, S - p.y );
}

// 1 = no cloud between this point and the sun.
float twCloudVisibility( vec3 p ) {
	float t = max( twCloudH - p.y, 0.0 ) / max( twSunDir.y, 0.08 );
	vec2 q = p.xz + twSunDir.xz * t;
	float c = texture( twShadowTex, vec3( q * twCloud.z + twCloud.xy, 2.0 ) ).r;
	return 1.0 - twCloud.w * c;
}

float twSunVisibility( vec3 p, float dist ) {
	return twTerrainSunVisibility( p, dist ) * twCloudVisibility( p );
}
#endif
`;

export const FOG_VERTEX_PARS = /* glsl */ `varying vec3 vTwWorldPos;`;
/** World position from the view-space position (works for instancing, skinning, displacement). */
export const FOG_VERTEX = /* glsl */ `vTwWorldPos = cameraPosition + ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz;`;
export const FOG_APPLY = /* glsl */ `gl_FragColor.rgb = twApplyFog( gl_FragColor.rgb, vTwWorldPos );`;
/** For additive-blended materials: attenuate only (in-scatter would be added twice). */
export const FOG_APPLY_ADDITIVE = /* glsl */ `gl_FragColor.rgb *= twFogTransmittance( vTwWorldPos );`;

/* ---------------- CPU mirror (tests, CPU-side queries) ---------------- */

function opticalDepth(density: number, invH: number, y0: number, dy: number, dist: number): number {
  const x = dy * invH;
  const k = Math.abs(x) > 1e-3 ? (1 - Math.exp(-x)) / x : 1 - 0.5 * x;
  return density * Math.exp(Math.max(-60, Math.min(60, -y0 * invH))) * dist * k;
}

/** Fog transmittance (green channel) between a camera and a point, same maths as the shader. */
export function fogTransmittance(p: AtmosphereParams, cam: { x: number; y: number; z: number }, pt: { x: number; y: number; z: number }): number {
  const vx = pt.x - cam.x, vy = pt.y - cam.y, vz = pt.z - cam.z;
  const dist = Math.hypot(vx, vy, vz);
  const y0 = cam.y - p.h0;
  const tau = opticalDepth(p.hazeDensity, 1 / p.hazeHeight, y0, vy, dist) + opticalDepth(p.mistDensity, 1 / p.mistHeight, y0, vy, dist);
  return Math.exp(-tau * p.extinction[1]);
}
