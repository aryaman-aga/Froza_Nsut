/**
 * Road materials (MeshStandardMaterial + onBeforeCompile). Owner: Task 8.
 *
 * - `road`: lanes and shoulders. Road-space UVs (u across, v = arc length), photo-scanned PBR set per kind with
 *   hash-offset anti-tiling along the road, tyre-track polish, repair patches, procedural paint markings
 *   (edge lines 0.12 m, centre dashes 3 m on / 6 m off) with wear, and a gravel strip on the outer shoulder.
 * - `verge`: the skirts. Gravel at the inner edge blending into the terrain's own shading (terrainSurface() from
 *   terrainMaterial.ts, with the terrain's normal), so the road edge melts into the ground with no visible seam.
 */
import { MeshStandardMaterial, Vector4, type Texture } from 'three';
import { LAYER_NAMES, TERRAIN_FRAGMENT_PARS, type TerrainUniforms } from './terrainMaterial';

/** Terrain layer used for shoulder and skirt gravel when terrain uniforms exist (LAYER_NAMES[5] = 'dirt'). */
const VERGE_LAYER_INDEX = LAYER_NAMES.indexOf('dirt');

export interface RoadTextureSet { albedo: Texture; normal: Texture; arm: Texture; tile: number }

export interface RoadMaterialOptions {
  kind: string;
  set: RoadTextureSet;
  /** Shoulder/verge gravel set. */
  verge: RoadTextureSet;
  noise: Texture;
  terrain: TerrainUniforms | null;
  antiTile: boolean;
}

const VERTEX_PARS = /* glsl */ `
attribute vec4 aRoad;    // u, v (arc length), region (1 = skirt), marking mask
attribute vec4 aRoadB;   // half width, shoulder, marking style, paved
attribute vec3 aForward;
varying vec4 vRoad;
varying vec4 vRoadB;
flat varying float vMarks;
varying vec3 vForwardW;
varying vec3 vRoadN;
varying vec3 vTerrainPos;
`;
const VERTEX_BEGIN = /* glsl */ `
#include <begin_vertex>
vRoad = aRoad;
vRoadB = aRoadB;
vMarks = aRoad.w;
vForwardW = aForward;
vRoadN = normal;
vTerrainPos = position;
`;

// Texture units: Apple GPUs (ANGLE on Metal) allow 16 per fragment shader, and the environment takes up to 7
// (twShadowTex, envMap, dfgLUT, 2-4 cascade maps). With terrain uniforms available, the gravel/dirt of shoulders
// and skirts comes from the terrain's dirt layer (layer VERGE_LAYER of the layer arrays) instead of separate
// verge textures, and the skirt shares the terrain's noise: road = 7 units, verge = 8 (same as the terrain).
const COMMON_PARS = /* glsl */ `
#ifdef ROAD_TERRAIN
#define tRoadNoise tTerrainNoise
#else
uniform sampler2D tRoadNoise;
#endif
#ifdef VERGE_LAYER
#ifndef ROAD_TERRAIN
uniform highp sampler2DArray tLayerAlbedo;
uniform highp sampler2DArray tLayerNormal;
uniform highp sampler2DArray tLayerArm;
#endif
vec4 vergeAlbedo(vec2 uv, vec2 gx, vec2 gy) { return textureGrad(tLayerAlbedo, vec3(uv, VERGE_LAYER), gx, gy); }
vec3 vergeNormal(vec2 uv, vec2 gx, vec2 gy) { return textureGrad(tLayerNormal, vec3(uv, VERGE_LAYER), gx, gy).xyz; }
vec3 vergeArm(vec2 uv, vec2 gx, vec2 gy) { return textureGrad(tLayerArm, vec3(uv, VERGE_LAYER), gx, gy).xyz; }
#else
uniform sampler2D tVergeAlbedo;
uniform sampler2D tVergeNormal;
uniform sampler2D tVergeArm;
vec4 vergeAlbedo(vec2 uv, vec2 gx, vec2 gy) { return textureGrad(tVergeAlbedo, uv, gx, gy); }
vec3 vergeNormal(vec2 uv, vec2 gx, vec2 gy) { return textureGrad(tVergeNormal, uv, gx, gy).xyz; }
vec3 vergeArm(vec2 uv, vec2 gx, vec2 gy) { return textureGrad(tVergeArm, uv, gx, gy).xyz; }
#endif
uniform vec4 uRoadTiles;   // 1/road tile, 1/verge tile, 0, 0
varying vec4 vRoad;
varying vec4 vRoadB;
flat varying float vMarks;
varying vec3 vForwardW;
varying vec3 vRoadN;

struct RoadSurf { vec3 albedo; float rough; float ao; vec3 n; };

// Road-space frame: R = increasing u, F = increasing v; normal maps are OpenGL (green = image top = -v).
vec3 roadDetailNormal(vec3 N, vec3 F, vec3 tn) {
  vec3 R = cross(F, N);
  return normalize(R * tn.x - F * tn.y + N * tn.z);
}
`;

const ROAD_PARS = /* glsl */ `
uniform sampler2D tRoadAlbedo;
uniform sampler2D tRoadNormal;
uniform sampler2D tRoadArm;
${COMMON_PARS}
RoadSurf roadSurface() {
  RoadSurf S;
  float u = vRoad.x, v = vRoad.y;
  float hw = vRoadB.x, sh = vRoadB.y, style = vRoadB.z, paved = vRoadB.w;
  float au = abs(u);
  vec3 N = normalize(vRoadN);
  vec3 F = normalize(vForwardW - N * dot(N, vForwardW));

  vec4 nz = texture(tRoadNoise, vec2(v * 0.011, u * 0.013 + 0.37));
  vec4 nzF = texture(tRoadNoise, vec2(v * 0.083, u * 0.09 + 0.71));
  vec2 uv = vec2(u, v) * uRoadTiles.x;
  vec2 gx = dFdx(uv), gy = dFdy(uv);
#ifdef ROAD_ANTITILE
  // Offset index varies at about one feature per tile (Quilez, "texture repetition" #3): an index that changed
  // only every ~90 m left the asphalt's stains in a visible grid over whole stretches of road.
  float l = textureGrad(tRoadNoise, uv * (1.0 / 8.5) + 0.21, gx * (1.0 / 8.5), gy * (1.0 / 8.5)).r * 8.0;
  float ia = floor(l), f = l - ia;
  vec2 oA = sin(vec2(3.0, 7.0) * ia), oB = sin(vec2(3.0, 7.0) * (ia + 1.0));
  vec4 albA = textureGrad(tRoadAlbedo, uv + oA, gx, gy), albB = textureGrad(tRoadAlbedo, uv + oB, gx, gy);
  float m = smoothstep(0.2, 0.8, f - 0.1 * dot(albA.rgb - albB.rgb, vec3(1.0)));
  vec4 alb = mix(albA, albB, m);
  vec3 tn = mix(textureGrad(tRoadNormal, uv + oA, gx, gy).xyz, textureGrad(tRoadNormal, uv + oB, gx, gy).xyz, m) * 2.0 - 1.0;
  vec3 arm = mix(textureGrad(tRoadArm, uv + oA, gx, gy).xyz, textureGrad(tRoadArm, uv + oB, gx, gy).xyz, m);
#else
  vec4 alb = textureGrad(tRoadAlbedo, uv, gx, gy);
  vec3 tn = textureGrad(tRoadNormal, uv, gx, gy).xyz * 2.0 - 1.0;
  vec3 arm = textureGrad(tRoadArm, uv, gx, gy).xyz;
#endif
  vec3 albedo = alb.rgb;
  float rough = arm.g;
  float ao = arm.r;

  // Large-scale tone variation and repair patches (paved roads).
  albedo *= 0.9 + 0.2 * nz.r;
  // Repair patches: occasional rectangles of newer asphalt over one lane (or the full width), a few metres long.
  // (A cellular-noise threshold here gave a regular lattice of dark ovals.)
  float pc = floor(v / 23.0);
  vec4 ph = fract(sin(vec4(pc * 12.9898, pc * 78.233, pc * 37.719, pc * 4.581)) * 43758.5453);
  float pv0 = pc * 23.0 + ph.y * 12.0, pv1 = pv0 + 2.5 + ph.z * 8.0;
  float pu0 = ph.w < 0.75 ? 0.15 : -hw, pu1 = hw - 0.35;
  float pside = ph.w < 0.4 ? -1.0 : 1.0;
  float pu = ph.w < 0.75 ? u * pside : u;
  float pfu = max(fwidth(u), 0.01), pfv = max(fwidth(v), 0.01);
  float patchM = paved * step(ph.x, 0.16)
    * smoothstep(pv0 - pfv, pv0 + pfv, v) * (1.0 - smoothstep(pv1 - pfv, pv1 + pfv, v))
    * smoothstep(pu0 - pfu, pu0 + pfu, pu) * (1.0 - smoothstep(pu1 - pfu, pu1 + pfu, pu));
  albedo = mix(albedo, albedo * 0.78, patchM);
  rough = mix(rough, rough * 0.9, patchM);

  // Tyre tracks: two polished, slightly darker bands per lane (paved); compacted ruts on unpaved roads.
  float laneC = hw * 0.5;
  float dT = min(abs(au - (laneC - 0.78)), abs(au - (laneC + 0.78)));
  if (hw < 2.8) dT = abs(au - 0.82); // single-lane roads: one pair of wheel paths
  float track = 1.0 - smoothstep(0.12, 0.42, dT + (nzF.r - 0.5) * 0.12);
  albedo *= 1.0 - track * mix(0.10, 0.18, 1.0 - paved);
  rough = clamp(rough - track * mix(0.12, 0.08, 1.0 - paved), 0.05, 1.0);

  // Outer shoulder: loose gravel/dirt strip.
  float edgeNoise = (nzF.g - 0.5) * 0.35 + (nz.b - 0.5) * 0.1;
  float vergeT = paved > 0.5
    ? smoothstep(hw + sh * 0.35, hw + sh + 0.05, au + edgeNoise)
    : smoothstep(hw - 0.6, hw + sh, au + edgeNoise) * 0.6;
  // Grass/loose strip down the middle of single-lane unpaved tracks.
  float mid = (1.0 - paved) * (1.0 - smoothstep(0.25, 0.55, au + edgeNoise * 0.5)) * step(hw, 2.6);
  vergeT = max(vergeT, mid * 0.7);
  vec2 vuv = vec2(u, v) * uRoadTiles.y;
  vec2 vgx = dFdx(vuv), vgy = dFdy(vuv);
  if (vergeT > 0.0) {
    vec4 va = vergeAlbedo(vuv, vgx, vgy);
    vec3 vn = vergeNormal(vuv, vgx, vgy) * 2.0 - 1.0;
    vec3 vr = vergeArm(vuv, vgx, vgy);
    albedo = mix(albedo, va.rgb * (0.85 + 0.3 * nzF.b), vergeT);
    tn = mix(tn, vn, vergeT);
    rough = mix(rough, vr.g, vergeT);
    ao = mix(ao, vr.r, vergeT);
  }

  // Paint markings (antialiased), with wear in the wheel paths and noise.
  float marks = floor(vMarks + 0.5);
  float fwu = max(fwidth(u), 0.003);
  float fwv = max(fwidth(v), 0.003);
  float lw = 0.06;
  float edgeU = hw - 0.22;
  float paint = 0.0;
  if (style > 0.5) {
    float eL = (1.0 - smoothstep(lw - fwu, lw + fwu, abs(u + edgeU))) * mod(marks, 2.0);
    float eR = (1.0 - smoothstep(lw - fwu, lw + fwu, abs(u - edgeU))) * mod(floor(marks / 2.0), 2.0);
    paint = max(eL, eR);
  }
  if (style > 1.5) {
    float c = (1.0 - smoothstep(lw - fwu, lw + fwu, abs(u))) * mod(floor(marks / 4.0), 2.0);
    if (style < 2.5) {
      float d = fract(v / 9.0) * 9.0;
      c *= smoothstep(0.0, fwv * 2.0, d) * (1.0 - smoothstep(3.0 - fwv * 2.0, 3.0, d));
    }
    paint = max(paint, c);
  }
  float wear = smoothstep(0.2, 0.62, nzF.a * 0.6 + nz.g * 0.6) * (1.0 - track * 0.6);
  paint *= mix(0.55, 1.0, wear);
  albedo = mix(albedo, vec3(0.70, 0.70, 0.68), paint);
  rough = mix(rough, 0.48, paint);
  tn = mix(tn, vec3(0.0, 0.0, 1.0), paint * 0.7);

  S.albedo = albedo;
  S.rough = clamp(rough, 0.04, 1.0);
  S.ao = ao;
  S.n = roadDetailNormal(N, F, tn);
  return S;
}
`;

const VERGE_PARS = /* glsl */ `
${COMMON_PARS}
#ifndef ROAD_TERRAIN
varying vec3 vTerrainPos;
#endif
RoadSurf vergeSurface(vec3 wp) {
  RoadSurf S;
  float u = vRoad.x, v = vRoad.y;
  float hw = vRoadB.x, sh = vRoadB.y;
  float out_ = abs(u) - (hw + sh);           // 0 at the shoulder edge, skirt width at the outer edge
  vec4 nzF = texture(tRoadNoise, vec2(v * 0.083, u * 0.09 + 0.71));
  vec2 vuv = vec2(u, v) * uRoadTiles.y;
  vec2 vgx = dFdx(vuv), vgy = dFdy(vuv);
  vec4 va = vergeAlbedo(vuv, vgx, vgy);
  vec3 vn = vergeNormal(vuv, vgx, vgy) * 2.0 - 1.0;
  vec3 vr = vergeArm(vuv, vgx, vgy);
  vec3 N = normalize(vRoadN);
  vec3 F = normalize(vForwardW - N * dot(N, vForwardW));
#ifdef ROAD_TERRAIN
  TerrainSurface T = terrainSurface(wp);
  float t = smoothstep(-0.05, 0.3, out_ + (nzF.g - 0.5) * 0.3);
  S.albedo = mix(va.rgb * 0.9, T.albedo, t);
  S.rough = mix(vr.g, T.roughness, t);
  S.ao = mix(vr.r, T.ao, t);
  // Shade with the terrain's normal (the skirt itself is steep), gravel detail near the road.
  vec3 gN = normalize(mix(N, T.normal, 0.85));
  S.n = normalize(mix(roadDetailNormal(gN, F, vn), T.normal, t));
#else
  S.albedo = va.rgb * mix(1.0, 0.8, smoothstep(0.0, 0.4, out_));
  S.rough = vr.g;
  S.ao = vr.r;
  S.n = roadDetailNormal(normalize(mix(N, vec3(0.0, 1.0, 0.0), 0.8)), F, vn);
#endif
  return S;
}
`;

function makeMaterial(name: string, pars: string, call: string, uniforms: Record<string, { value: unknown }>, defines: Record<string, string | number>, offsetUnits: number) {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  m.name = name;
  m.defines = defines;
  m.polygonOffset = true;
  m.polygonOffsetFactor = -1;
  m.polygonOffsetUnits = offsetUnits;
  const key = `tarnwald-${name}:${JSON.stringify(defines)}`;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <begin_vertex>', VERTEX_BEGIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${pars}`)
      .replace('#include <map_fragment>', `${call}\ndiffuseColor.rgb *= rSurf.albedo;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rSurf.rough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(rSurf.n, 0.0)).xyz);')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
reflectedLight.indirectDiffuse *= rSurf.ao;
reflectedLight.directDiffuse *= mix(1.0, rSurf.ao, 0.4);`);
  };
  m.customProgramCacheKey = () => key;
  return m;
}

/** Lane/shoulder material and verge material for one road kind. */
export function createRoadMaterials(o: RoadMaterialOptions): { road: MeshStandardMaterial; verge: MeshStandardMaterial } {
  const uniforms: Record<string, { value: unknown }> = {
    tRoadAlbedo: { value: o.set.albedo },
    tRoadNormal: { value: o.set.normal },
    tRoadArm: { value: o.set.arm },
    tVergeAlbedo: { value: o.verge.albedo },
    tVergeNormal: { value: o.verge.normal },
    tVergeArm: { value: o.verge.arm },
    tRoadNoise: { value: o.noise },
    uRoadTiles: { value: new Vector4(1 / Math.max(0.1, o.set.tile), 1 / Math.max(0.1, o.verge.tile), 0, 0) },
  };
  const roadDefs: Record<string, string | number> = {};
  const vergeDefs: Record<string, string | number> = {};
  if (o.antiTile) roadDefs.ROAD_ANTITILE = '';
  if (o.terrain) {
    // Shoulder/skirt gravel from the terrain's dirt layer (see the texture-unit note above).
    roadDefs.VERGE_LAYER = vergeDefs.VERGE_LAYER = `${VERGE_LAYER_INDEX}.0`;
    uniforms.tLayerAlbedo = o.terrain.tLayerAlbedo;
    uniforms.tLayerNormal = o.terrain.tLayerNormal;
    uniforms.tLayerArm = o.terrain.tLayerArm;
    delete uniforms.tVergeAlbedo; delete uniforms.tVergeNormal; delete uniforms.tVergeArm;
  }
  const road = makeMaterial(`road-${o.kind}`, ROAD_PARS, 'RoadSurf rSurf = roadSurface();', uniforms, roadDefs, -4);
  let vergePars = VERGE_PARS;
  const vergeUniforms = { ...uniforms };
  if (o.terrain) {
    delete vergeUniforms.tRoadNoise;
    vergeDefs.ROAD_TERRAIN = '';
    if (o.antiTile) vergeDefs.TERRAIN_SPLAT_BICUBIC = ''; // match the terrain's splat filtering at the skirt edge
    vergeDefs.TERRAIN_K = 2;
    vergePars = `${TERRAIN_FRAGMENT_PARS}\n${VERGE_PARS}`;
    Object.assign(vergeUniforms, o.terrain);
  }
  const verge = makeMaterial(`verge-${o.kind}`, vergePars, 'RoadSurf rSurf = vergeSurface(vTerrainPos);', vergeUniforms, vergeDefs, -2);
  return { road, verge };
}
