/**
 * Wind for vegetation (Task 9, architecture §6). Vertex displacement driven by the environment's uWind
 * (xz = direction × strength, y = gustiness) and uTime:
 *   - gust waves travel across the landscape along the wind (neighbouring trees move together, with a lag),
 *   - each plant bends quadratically with its sway weight (`_wind.x`: 0 at the ground → 1 at the crown; or a
 *     height fallback for models without the attribute), keeping branch length roughly constant,
 *   - leaves/needles flutter along their normal (`_wind.y` weight, `_wind.z` phase).
 * Material options per model come from the manifest (`wind` multiplier, bounds height, attribute presence).
 */
import type { BufferGeometry } from 'three';

/** GLSL (vertex, after the instancing attributes): enabled by VEG_WIND, attribute path by VEG_WIND_ATTR. */
export const WIND_GLSL = /* glsl */`
#ifdef VEG_WIND
uniform vec3 uWind;
uniform vec3 uWindParams;
#ifdef VEG_WIND_ATTR
attribute vec3 _wind;
#endif
vec3 vegWind( vec3 base, vec3 local, vec3 w, vec3 n, float rnd ) {
  float ws = length( uWind.xz );
  if ( ws < 1e-4 ) return vec3( 0.0 );
  vec2 d = uWind.xz / ws;
  float t = uTime;
  // Gust waves travel along the wind across the landscape; each plant adds its own phase.
  float ph = dot( base.xz, d ) * 0.045 - t * 1.3;
  float gust = 0.6 + 0.4 * sin( ph ) * sin( ph * 0.41 + 1.7 ) + uWind.y * 0.3 * sin( ph * 0.23 + 0.5 );
  float sway = ws * uWindParams.x * ( 0.7 * gust + 0.22 * sin( t * ( 1.3 + rnd * 0.6 ) + rnd * 6.2831 ) );
  float h = max( uWindParams.y, 0.3 );
  float bend = w.x * w.x * sway * h * 0.018;
  vec3 off = vec3( d.x, 0.0, d.y ) * bend;
  // Small sideways ellipse and a drop that keeps branch length roughly constant.
  off += vec3( -d.y, 0.0, d.x ) * bend * 0.25 * sin( t * 0.9 + rnd * 4.0 );
  off.y -= bend * bend / ( 2.0 * max( length( local.xz ) + local.y, 0.5 ) );
  // Leaf flutter along the normal.
  float fl = sin( t * ( 7.0 + 3.0 * w.z ) + w.z * 6.2831 + base.x * 0.21 ) * w.y * uWindParams.z * ws * 0.035;
  return off + n * fl;
}
#endif
`;

export interface WindOptions { strength: number; height: number; hasAttr: boolean; flutter: number }

/**
 * Wind options for a model: `strength` = manifest wind (0 = static), `height` = model height (m) used by the
 * fallback weights and the bend amplitude, flutter for foliage cards.
 */
export function windOptions(manifestWind: number | undefined, height: number, geometry: BufferGeometry | null, foliage: boolean): WindOptions | null {
  const strength = manifestWind ?? 0;
  if (!(strength > 0)) return null;
  const hasAttr = !!geometry?.getAttribute('_wind');
  return { strength, height: Math.max(0.3, height), hasAttr, flutter: foliage ? 1 : 0.25 };
}
