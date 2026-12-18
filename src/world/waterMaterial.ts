/**
 * Water material: MeshStandardMaterial + onBeforeCompile, alpha-blended over the (already drawn) lake bed.
 * Owner: Task 8.
 *
 * Depth = surface − terrain height (from the shared R32F height texture), Beer–Lambert transmittance along the
 * view ray, single-scattering body colour lit by three's lights (sun + IBL), Schlick Fresnel, two scrolling
 * normal maps (lakes: world space; rivers: flow-aligned, faster on steep reaches with whitewater), sun glitter
 * from the GGX sun lobe, planar reflection (projective lookup, normal-distorted) or IBL, soft shorelines with
 * gentle foam. Output alpha = 1 − (1 − F)·T, so shallows show the real lake bed.
 */
import { Color, Matrix4, MeshStandardMaterial, Vector4, type IUniform, type Texture } from 'three';

export interface WaterUniforms {
  [k: string]: IUniform;
  tTerrainHeight: IUniform<Texture | null>;
  uTerrainHeightInfo: IUniform<Vector4>;
  tWaterNormalA: IUniform<Texture | null>;
  tWaterNormalB: IUniform<Texture | null>;
  tWaterNoise: IUniform<Texture | null>;
  tReflection: IUniform<Texture | null>;
  uReflMatrix: IUniform<Matrix4>;
  uWaterParams: IUniform<Vector4>;    // time, reflection available (0/1), extinction σ (1/m), wave strength
  uWaterScatter: IUniform<Color>;     // body scattering albedo (linear)
  uWaterCam: IUniform<Vector4>;       // camera xyz, 0
}

const VERTEX_PARS = /* glsl */ `
attribute vec4 aFlow; // river: u across, v along (m), flow speed (m/s), whitewater 0..1
attribute vec3 aFlowDir;
varying vec3 vWaterPos;
varying vec4 vFlow;
varying vec3 vFlowDir;
`;
const VERTEX_BEGIN = /* glsl */ `
#include <begin_vertex>
vWaterPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#ifdef WATER_RIVER
vFlow = aFlow;
vFlowDir = aFlowDir;
#else
vFlow = vec4(0.0);
vFlowDir = vec3(0.0, 0.0, 1.0);
#endif
`;

const FRAGMENT_PARS = /* glsl */ `
uniform highp sampler2D tTerrainHeight;
uniform vec4 uTerrainHeightInfo;
uniform sampler2D tWaterNormalA;
uniform sampler2D tWaterNormalB;
uniform sampler2D tWaterNoise;
uniform sampler2D tReflection;
uniform mat4 uReflMatrix;
uniform vec4 uWaterParams;
uniform vec3 uWaterScatter;
uniform vec4 uWaterCam;
varying vec3 vWaterPos;
varying vec4 vFlow;
varying vec3 vFlowDir;

float waterGround(vec2 p) {
  vec2 t = (p - uTerrainHeightInfo.x) / uTerrainHeightInfo.y * uTerrainHeightInfo.z - 0.5;
  vec2 fl = floor(t);
  vec2 f = t - fl;
  int r = int(uTerrainHeightInfo.z) - 1;
  ivec2 i0 = clamp(ivec2(fl), ivec2(0), ivec2(r));
  ivec2 i1 = clamp(ivec2(fl) + 1, ivec2(0), ivec2(r));
  float h00 = texelFetch(tTerrainHeight, ivec2(i0.x, i0.y), 0).r;
  float h10 = texelFetch(tTerrainHeight, ivec2(i1.x, i0.y), 0).r;
  float h01 = texelFetch(tTerrainHeight, ivec2(i0.x, i1.y), 0).r;
  float h11 = texelFetch(tTerrainHeight, ivec2(i1.x, i1.y), 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

struct WaterState { vec3 n; float depth; float foam; float dist; };
WaterState wState;

void waterSurface() {
  vec3 wp = vWaterPos;
  float t = uWaterParams.x;
  float dist = distance(uWaterCam.xyz, wp);
  vec3 nA, nB;
  float strength = uWaterParams.w;
#ifdef WATER_RIVER
  // Flow-aligned frame: F along the flow, R across.
  vec3 F = normalize(vec3(vFlowDir.x, 0.0, vFlowDir.z));
  vec3 R = vec3(-F.z, 0.0, F.x);
  float speed = vFlow.z;
  vec2 uvA = vec2(vFlow.x, vFlow.y - t * speed) / 3.1;
  vec2 uvB = vec2(vFlow.x * 1.3, vFlow.y - t * speed * 1.4) / 1.7 + 0.37;
  vec3 a = texture(tWaterNormalA, uvA).xyz * 2.0 - 1.0;
  vec3 b = texture(tWaterNormalB, uvB).xyz * 2.0 - 1.0;
  vec3 tn = vec3(a.xy + b.xy, a.z * b.z) * vec3(strength * (1.0 + vFlow.w), strength * (1.0 + vFlow.w), 1.0);
  vec3 n = normalize(R * tn.x - F * tn.y + vec3(0.0, 1.0, 0.0) * tn.z);
#else
  vec2 uvA = wp.xz / 19.0 + t * vec2(0.011, 0.007);
  vec2 uvB = mat2(0.8, -0.6, 0.6, 0.8) * wp.xz / 6.3 + t * vec2(-0.017, 0.012);
  vec3 a = texture(tWaterNormalA, uvA).xyz * 2.0 - 1.0;
  vec3 b = texture(tWaterNormalB, uvB).xyz * 2.0 - 1.0;
  // Large slow swell from the noise texture breaks the repetition at distance.
  vec4 sw = texture(tWaterNoise, wp.xz / 410.0 + t * vec2(0.0011, 0.0006));
  float amp = strength * (0.6 + 0.8 * sw.r);
  vec3 tn = vec3((a.xy + b.xy * 0.8) * amp, a.z * b.z);
  // Tangent frame for world-xz UVs: tangent +X, green (image top) = -Z.
  vec3 n = normalize(vec3(tn.x, tn.z, -tn.y));
#endif
  // Fade the wave normals with distance (keeps the far lake from shimmering; mirror-like at grazing angles).
  float fade = 1.0 / (1.0 + dist * 0.0022);
  n = normalize(mix(vec3(0.0, 1.0, 0.0), n, fade));
  float ground = waterGround(wp.xz);
  float depth = max(wp.y - ground, 0.0);
  // Gentle shoreline foam (and whitewater on rivers).
  vec4 fz = texture(tWaterNoise, wp.xz / 3.7 + vec2(t * 0.02, -t * 0.013));
  float shoreFoam = (1.0 - smoothstep(0.02, 0.22 + 0.1 * fz.g, depth)) * smoothstep(0.45, 0.75, fz.r + 0.25 * sin(t * 0.9 + wp.x * 0.3 + wp.z * 0.2));
  float foam = shoreFoam * 0.55;
#ifdef WATER_RIVER
  foam = max(foam, vFlow.w * smoothstep(0.35, 0.7, fz.a + fz.r * 0.4));
#endif
  wState.n = n;
  wState.depth = depth;
  wState.foam = foam;
  wState.dist = dist;
}
`;

const FRAGMENT_MAP = /* glsl */ `
waterSurface();
diffuseColor.rgb = mix(uWaterScatter, vec3(0.82), wState.foam);
`;
const FRAGMENT_ROUGHNESS = /* glsl */ `float roughnessFactor = mix(0.035 + wState.dist * 0.00002, 0.6, wState.foam);`;
const FRAGMENT_METALNESS = /* glsl */ `float metalnessFactor = 0.0;`;
const FRAGMENT_NORMAL = /* glsl */ `normal = normalize((viewMatrix * vec4(wState.n, 0.0)).xyz);`;

const FRAGMENT_OUTPUT = /* glsl */ `
{
  vec3 V = normalize(uWaterCam.xyz - vWaterPos);
  float NdotV = clamp(dot(wState.n, V), 0.0, 1.0);
  float F = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);
  vec3 refl = reflectedLight.indirectSpecular;
  // Without a planar reflection the IBL mirrors open sky even where the valley walls would be: rays near the
  // horizon (and in the gorge, up to ~35 degrees) see hazy hillside, not sky. Darken them toward it.
  {
    vec3 Rw = reflect(-V, wState.n);
#ifdef WATER_RIVER
    float open = smoothstep(0.05, 0.6, Rw.y);
#else
    float open = smoothstep(0.02, 0.32, Rw.y);
#endif
    refl *= mix(vec3(0.17, 0.19, 0.19), vec3(1.0), open * open);
  }
#ifndef WATER_RIVER
  if (uWaterParams.y > 0.5) {
    vec4 rc = uReflMatrix * vec4(vWaterPos, 1.0);
    vec2 ruv = rc.xy / rc.w + wState.n.xz * 0.045 / (1.0 + wState.dist * 0.004);
    vec4 r = texture(tReflection, clamp(ruv, vec2(0.001), vec2(0.999)));
    if (r.a > 0.5) refl = r.rgb * F;
  }
#endif
  float Tv = exp(-uWaterParams.z * wState.depth / max(V.y, 0.08));
  vec3 body = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse);
  vec3 premul = refl * (1.0 - wState.foam) + reflectedLight.directSpecular + (1.0 - F) * (1.0 - Tv) * body;
  float alpha = 1.0 - (1.0 - F) * Tv;
  premul = mix(premul, body * 1.1, wState.foam * (1.0 - F));
  alpha = max(alpha, wState.foam);
  alpha = clamp(alpha, 0.0, 1.0);
  outgoingLight = premul / max(alpha, 0.001);
  diffuseColor.a = alpha;
}
#include <opaque_fragment>
`;

export function createWaterMaterial(uniforms: WaterUniforms, river: boolean): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.05, metalness: 0, transparent: true });
  m.name = river ? 'water-river' : 'water-lake';
  m.depthWrite = true;
  m.defines = river ? { WATER_RIVER: '' } : {};
  const key = `tarnwald-water:${river ? 'river' : 'lake'}`;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <begin_vertex>', VERTEX_BEGIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', FRAGMENT_MAP)
      .replace('#include <roughnessmap_fragment>', FRAGMENT_ROUGHNESS)
      .replace('#include <metalnessmap_fragment>', FRAGMENT_METALNESS)
      .replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL)
      .replace('#include <opaque_fragment>', FRAGMENT_OUTPUT);
  };
  m.customProgramCacheKey = () => key;
  return m;
}
