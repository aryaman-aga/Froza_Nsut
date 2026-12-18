/**
 * The best-run ghost car: the ghost's car at traffic LOD0 (the drivable model for the Ravelle GT, which has no
 * traffic model) drawn with one shared see-through material: tint #cfe6ff with a Fresnel rim, opacity 0.32,
 * no depth write, no shadows, fading out next to the player's car (plan Task 17b).
 * Owner: Task 17b.
 */
import { Color, FrontSide, MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from 'three';
import { clamp, smoothstep } from '../core/math';
import { WHEEL_VERTEX_PARS, WHEEL_NORMAL_VERTEX, WHEEL_POSITION_VERTEX } from './carModels';

export const GHOST_TINT = 0xcfe6ff;
export const GHOST_OPACITY = 0.32;
/** Fully hidden within this distance (m) of the player's car, fully shown beyond GHOST_FAR. */
export const GHOST_NEAR = 3;
export const GHOST_FAR = 8;

/** 0 at ≤ 3 m from the player's car, rising smoothly to 1 at ≥ 8 m. */
export function ghostOpacity(distanceToPlayer: number): number {
  if (!Number.isFinite(distanceToPlayer)) return distanceToPlayer > 0 ? 1 : 0;
  return smoothstep(GHOST_NEAR, GHOST_FAR, distanceToPlayer);
}

export interface GhostMaterial extends MeshStandardMaterial {
  userData: {
    ghost: { uSpin: { value: number }; uSteer: { value: number }; uFade: { value: number }; uGlow: { value: number } };
  };
}

/**
 * The shared ghost material: a dark glassy shell (environment reflections only) with a tinted emissive rim.
 * Wheels turn with uSpin/uSteer (same pivots as traffic cars). Opacity = GHOST_OPACITY × uFade.
 */
export function createGhostMaterial(): GhostMaterial {
  const m = new MeshStandardMaterial({
    name: 'TrafficGhost', color: 0x000000, roughness: 0.18, metalness: 0, emissive: new Color(GHOST_TINT),
    transparent: true, opacity: GHOST_OPACITY, depthWrite: false, side: FrontSide,
  }) as GhostMaterial;
  const u = { uSpin: { value: 0 }, uSteer: { value: 0 }, uFade: { value: 1 }, uGlow: { value: 0.55 } };
  m.userData.ghost = u;
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WHEEL_VERTEX_PARS}\nuniform float uSpin;\nuniform float uSteer;`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${WHEEL_NORMAL_VERTEX('uSpin', 'uSteer')}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WHEEL_POSITION_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uFade;\nuniform float uGlow;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  {
    // Fresnel rim: faces seen edge-on glow and are more opaque; faces seen head-on stay faint.
    float twNv = clamp( abs( dot( normal, normalize( vViewPosition ) ) ), 0.0, 1.0 );
    float twRim = pow( 1.0 - twNv, 2.5 );
    totalEmissiveRadiance *= uGlow * ( 0.18 + 1.6 * twRim );
    diffuseColor.a *= uFade * ( 0.45 + 0.9 * twRim );
  }`);
  };
  m.customProgramCacheKey = () => 'tw-traffic-ghost-v1';
  return m;
}

/** Set the ghost material's per-frame state (wheel pose and fade). */
export function setGhostState(m: GhostMaterial, spin: number, steer: number, fade: number): void {
  const u = m.userData.ghost;
  u.uSpin.value = wrapSpin(spin);
  u.uSteer.value = Number.isFinite(steer) ? clamp(steer, -0.8, 0.8) : 0;
  u.uFade.value = clamp(Number.isFinite(fade) ? fade : 0, 0, 1);
}

/** Accumulated wheel rotation folded into [0, 2π) (shader precision). */
export function wrapSpin(spin: number): number {
  if (!Number.isFinite(spin)) return 0;
  const t = Math.PI * 2;
  const r = spin % t;
  return r < 0 ? r + t : r;
}
