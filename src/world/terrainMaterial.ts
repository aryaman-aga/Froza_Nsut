/**
 * Terrain material: MeshStandardMaterial + onBeforeCompile (keeps three's PBR lighting, IBL, shadows and the
 * environment's patchMaterial fog). Owner: Task 8.
 *
 * Vertex: CDLOD tile instancing (attributes aNode/aNodeB from terrainLod.ts), exact bilinear heights from a float
 * texture (texelFetch, texel-centre convention), geomorph toward the coarser grid, skirts.
 * Fragment: 8 photo-scanned layers in texture arrays (albedo + height in A, OpenGL normal, ARM). Per pixel the
 * 3–4 strongest splat layers are blended (continuous top-K weights, sharpened by layer height), with hash-offset
 * anti-tiling, triplanar rock on steep slopes, macro colour variation, wetness, a lake-shore wet band and far
 * forest canopy shading. The far ring (beyond the core square) uses procedural layer weights.
 */
import {
  MeshDepthMaterial, MeshStandardMaterial, Vector3, Vector4, type Color, type IUniform, type Texture,
} from 'three';

export const LAYERS = 8;
/** Layer order (architecture §5.3). */
export const LAYER_NAMES = ['grass', 'forest', 'rock', 'scree', 'snow', 'dirt', 'beach', 'field'] as const;

export interface TerrainShaderOptions {
  /** Core terrain (splat maps) or far ring (procedural weights). */
  far: boolean;
  /** Layers blended per pixel (2..4). */
  layersPerPixel: number;
  antiTile: boolean;
  triplanar: boolean;
}

export interface TerrainUniforms {
  [k: string]: IUniform;
  tTerrainHeight: IUniform<Texture | null>;
  tTerrainNormal: IUniform<Texture | null>;
  uTerrainHeightInfo: IUniform<Vector4>; // min, size, res, 1/res
  uTerrainLodCam: IUniform<Vector4>;     // camX, camZ, height above ground, 0
  tSplat0: IUniform<Texture | null>;
  tSplat1: IUniform<Texture | null>;
  tMasks: IUniform<Texture | null>;
  uMapInfo: IUniform<Vector4>;           // min, size, texel size (m), 0
  tLayerAlbedo: IUniform<Texture | null>;
  tLayerNormal: IUniform<Texture | null>;
  tLayerArm: IUniform<Texture | null>;
  uLayerTile: IUniform<number[]>;        // 1 / metres per repeat
  uLayerParams: IUniform<Vector4[]>;     // x normal strength, y macro variation, z wet darkening, w height-blend weight
  tTerrainNoise: IUniform<Texture | null>;
  uTerrainFx: IUniform<Vector4>;         // waterLevel, forest tint start, forest tint end, time
  uCanopyColor: IUniform<Color>;
  uTerrainCamPos: IUniform<Vector3>;
}

/* ------------------------------------------------------------------ */
/* GLSL                                                                 */
/* ------------------------------------------------------------------ */

const VERTEX_PARS = /* glsl */ `
attribute vec4 aNode;   // x0, z0, size, level
attribute vec4 aNodeB;  // morphStart, 1/(morphEnd - morphStart), skirt depth, grid N
uniform highp sampler2D tTerrainHeight;
uniform sampler2D tTerrainNormal;
uniform vec4 uTerrainHeightInfo;
uniform vec4 uTerrainLodCam;
varying vec3 vTerrainPos;

float terrainHeight(vec2 p) {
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

vec3 terrainMacroNormal(vec2 p) {
  vec2 uv = (p - uTerrainHeightInfo.x) / uTerrainHeightInfo.y;
  vec2 n = textureLod(tTerrainNormal, uv, 0.0).xy * 2.0 - 1.0;
  return vec3(n.x, sqrt(max(1.0 - dot(n, n), 0.0)), n.y);
}

// CDLOD vertex: grid position -> morphed world xz and height (skirt vertices pushed down).
void terrainVertex(out vec2 p, out float h) {
  vec2 g = position.xz;
  p = aNode.xy + g * aNode.z;
  vec2 d = p - uTerrainLodCam.xy;
  float dist = sqrt(dot(d, d) + uTerrainLodCam.z * uTerrainLodCam.z);
  float k = clamp((dist - aNodeB.x) * aNodeB.y, 0.0, 1.0);
  vec2 fracPart = fract(g * aNodeB.w * 0.5) * 2.0 / aNodeB.w;
  p -= fracPart * aNode.z * k;
  h = terrainHeight(p) - position.y * aNodeB.z;
}
`;

const VERTEX_NORMAL = /* glsl */ `
vec2 tP; float tH;
terrainVertex(tP, tH);
vec3 objectNormal = terrainMacroNormal(tP);
`;

const VERTEX_BEGIN = /* glsl */ `
vec3 transformed = vec3(tP.x, tH, tP.y);
vTerrainPos = transformed;
`;

const DEPTH_VERTEX_BEGIN = /* glsl */ `
vec2 tP; float tH;
terrainVertex(tP, tH);
vec3 transformed = vec3(tP.x, tH, tP.y);
vTerrainPos = transformed;
`;

/** Fragment declarations + terrainSurface(worldPos) (also used by the road material for verges). */
export const TERRAIN_FRAGMENT_PARS = /* glsl */ `
uniform sampler2D tTerrainNormal;
uniform vec4 uTerrainHeightInfo;
uniform sampler2D tSplat0;
uniform sampler2D tSplat1;
uniform sampler2D tMasks;
uniform vec4 uMapInfo;
uniform highp sampler2DArray tLayerAlbedo;
uniform highp sampler2DArray tLayerNormal;
uniform highp sampler2DArray tLayerArm;
uniform float uLayerTile[8];
uniform vec4 uLayerParams[8];
uniform sampler2D tTerrainNoise;
uniform vec4 uTerrainFx;
uniform vec3 uCanopyColor;
uniform vec3 uTerrainCamPos;
varying vec3 vTerrainPos;

struct TerrainSurface { vec3 albedo; float roughness; float ao; vec3 normal; };

// Tileable value noise texture (R coarse, G finer octave, B blue noise, A cellular); p in texture repeats.
vec4 tNoise(vec2 p) { return texture(tTerrainNoise, p); }

// Cubic B-spline filtered lookup (4 bilinear taps). Bilinear splat weights pushed through the sharp height blend
// draw the 4 m texel grid as stair-steps; the B-spline's C2 surface gives round, organic boundaries instead.
// gx/gy: derivatives of the unwarped lookup (keeps mip selection stable under the domain warp).
vec4 splatLookup(sampler2D s, vec2 uv, vec2 gx, vec2 gy) {
#ifdef TERRAIN_SPLAT_BICUBIC
  vec2 ts = vec2(textureSize(s, 0));
  vec2 p = uv * ts - 0.5;
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / ts;
  vec2 h1 = (i + 1.5 + w3 / g1) / ts;
  return g0.y * (g0.x * textureGrad(s, h0, gx, gy) + g1.x * textureGrad(s, vec2(h1.x, h0.y), gx, gy))
       + g1.y * (g0.x * textureGrad(s, vec2(h0.x, h1.y), gx, gy) + g1.x * textureGrad(s, h1, gx, gy));
#else
  return textureGrad(s, uv, gx, gy);
#endif
}

// Whiteout-blended detail normal for the top (xz) projection: tangent +X, green (image top) = -Z.
vec3 topDetailNormal(vec3 N, vec3 tn) {
  return vec3(N.x + tn.x, abs(tn.z) * N.y, N.z - tn.y);
}

#ifdef TERRAIN_ANTITILE
// Hash-offset tiling (two offset copies blended by a low-frequency noise index).
vec2 atOffA; vec2 atOffB; float atMix;
// Hash-offset anti-tiling for the triplanar side projections, indexed per tile-sized feature in the projection
// plane, so cliff faces don't show the rock tile's repeat in either direction.
vec4 atSide; // xy: offset A, zw: offset B (set per projection)
float atSideMix;
void sideIndex(vec2 tuv) { // tuv: projection coordinates in tile units; about one index feature per tile
  float l = textureLod(tTerrainNoise, tuv * (1.0 / 8.5) + 0.41, 0.0).r * 8.0;
  float ia = floor(l);
  float f = l - ia;
  atSide = vec4(sin(vec2(3.0, 7.0) * ia), sin(vec2(3.0, 7.0) * (ia + 1.0)));
  atSideMix = smoothstep(0.25, 0.75, f);
}
vec4 sampleSide(highp sampler2DArray s, vec2 uv, float layer, vec2 gx, vec2 gy) {
  vec4 a = textureGrad(s, vec3(uv + atSide.xy, layer), gx, gy);
  vec4 b = textureGrad(s, vec3(uv + atSide.zw, layer), gx, gy);
  return mix(a, b, atSideMix);
}
#else
vec4 sampleSide(highp sampler2DArray s, vec2 uv, float layer, vec2 gx, vec2 gy) { return textureGrad(s, vec3(uv, layer), gx, gy); }
void sideIndex(vec2 pw) {}
#endif

vec4 sampleTop(highp sampler2DArray s, vec2 uv, float layer, vec2 gx, vec2 gy) {
#ifdef TERRAIN_ANTITILE
  vec4 a = textureGrad(s, vec3(uv + atOffA, layer), gx, gy);
  vec4 b = textureGrad(s, vec3(uv + atOffB, layer), gx, gy);
  return mix(a, b, atMix);
#else
  return textureGrad(s, vec3(uv, layer), gx, gy);
#endif
}

// Procedural layer weights for the far ring (no splat data there): rock by slope, snow and scree by altitude,
// forest below the treeline. Also blended into the core's last few hundred metres so the seam doesn't show.
float farWeights(vec3 wp, vec3 N, vec4 nzA, vec4 nzB, inout float w[8]) {
  float slope = 1.0 - N.y;
  float hn = wp.y + (nzB.r - 0.5) * 260.0 + (nzA.g - 0.5) * 60.0;
  // Matched to the core's baked splat statistics above 1600 m (about 60 % rock, 30 % snow, 10 % scree):
  // summer snow lies in patches on gentler high ground, the rest is bare rock.
  float alpine = smoothstep(1250.0, 1550.0, hn);
  float rock = max(smoothstep(0.24, 0.36, slope + (nzA.r - 0.5) * 0.08), alpine * 0.7);
  float snow = smoothstep(1500.0, 1800.0, hn) * (1.0 - smoothstep(0.25, 0.5, slope))
             * smoothstep(0.4, 0.6, nzB.r * 0.6 + nzA.g * 0.4 + (hn - 2000.0) / 2000.0);
  rock *= 1.0 - snow;
  float scree = max(1.0 - rock - snow, 0.0) * smoothstep(0.14, 0.24, slope) * smoothstep(900.0, 1500.0, hn);
  float forest = (1.0 - smoothstep(1380.0, 1620.0, hn)) * (1.0 - smoothstep(0.30, 0.42, slope)) * smoothstep(0.32, 0.55, nzB.g + 0.15);
  float rest = max(0.0, 1.0 - rock - snow - scree);
  w[0] = rest * (1.0 - forest); w[1] = rest * forest; w[2] = rock; w[3] = scree; w[4] = snow;
  w[5] = 0.0; w[6] = 0.0; w[7] = 0.0;
  return forest;
}

TerrainSurface terrainSurface(vec3 wp) {
  TerrainSurface S;
  vec2 xz = wp.xz;
  vec2 coreUv = (xz - uTerrainHeightInfo.x) / uTerrainHeightInfo.y;
  vec2 nrm = texture(tTerrainNormal, coreUv).xy * 2.0 - 1.0;
  vec3 N = normalize(vec3(nrm.x, sqrt(max(1.0 - dot(nrm, nrm), 0.0)), nrm.y));
  float dist = distance(uTerrainCamPos, wp);
  vec4 nzA = tNoise(xz * (1.0 / 61.0));
  vec4 nzB = tNoise(xz * (1.0 / 397.0));

  // ---- layer weights -------------------------------------------------------------------------------
  float w[8];
  float forest; float wet; float macroVar;
#ifdef TERRAIN_FAR
  forest = farWeights(wp, N, nzA, nzB, w);
  wet = 0.0;
  macroVar = nzB.r;
#else
  // Domain-warp the 4 m splat lookup a little so layer boundaries aren't bilinear blobs.
  // Domain warp in three octaves (features ~30 m / 8 m / 2.5 m; amplitude about half the feature size, so edges
  // wander organically instead of dithering). Noise channel scales: R features ≈ repeat/8.5, G ≈ repeat/15;
  // B is per-texel white noise and A is fine cellular, so neither is used for warps.
  vec2 warp = (tNoise(xz * (1.0 / 256.0) + 0.11).rg - 0.5) * 16.0
            + (tNoise(xz * (1.0 / 68.0) + 0.37).rg - 0.5) * 6.0
            + (tNoise(xz * (1.0 / 21.0) + 0.73).rg - 0.5) * 2.0;
  vec2 baseUv = (xz - uMapInfo.x) / uMapInfo.y;
  vec2 mapUv = baseUv + warp / uMapInfo.y;
  vec2 mgx = dFdx(baseUv), mgy = dFdy(baseUv);
  vec4 s0 = splatLookup(tSplat0, mapUv, mgx, mgy);
  vec4 s1 = splatLookup(tSplat1, mapUv, mgx, mgy);
  // Masks share the warped B-spline lookup: forest (R) drives the far canopy tint, whose edges would otherwise show
  // the texel staircase from a distance.
  vec4 mk = splatLookup(tMasks, mapUv, mgx, mgy);
  w[0] = s0.r; w[1] = s0.g; w[2] = s0.b; w[3] = s0.a;
  w[4] = s1.r; w[5] = s1.g; w[6] = s1.b; w[7] = s1.a;
  forest = mk.r; wet = mk.g; macroVar = mk.b;
  // Last ~600 m of the core fade into the far ring's procedural weights (no straight seam at the core edge).
  {
    vec2 e2 = min(xz - uMapInfo.x, uMapInfo.x + uMapInfo.y - xz);
    float edgeT = 1.0 - smoothstep(0.0, 600.0, min(e2.x, e2.y) + (nzB.g - 0.5) * 300.0);
    if (edgeT > 0.0) {
      float wf[8];
      float ff = farWeights(wp, N, nzA, nzB, wf);
      for (int i = 0; i < 8; i++) w[i] = mix(w[i], wf[i], edgeT);
      forest = mix(forest, ff, edgeT);
    }
  }
  // Ragged, layer-specific edges: perturb each weight only inside transitions (w·(1-w) is 0 in pure regions),
  // with fine noise (~3 m and ~1 m features), so boundaries break into patches and fingers like real ground.
  {
    vec2 nC = tNoise(xz * (1.0 / 25.0) + 0.21).rg - 0.5;   // ~3 m features
    vec2 nD = tNoise(xz * (1.0 / 8.5) + 0.59).rg - 0.5;    // ~1 m features
    vec2 nE = tNoise(xz * (1.0 / 31.0) + 0.83).rg - 0.5;
    float jit[8];
    jit[0] = nC.x + nD.y * 0.5; jit[1] = nC.y + nD.x * 0.5; jit[2] = nE.x + nD.x * 0.5; jit[3] = nE.y - nD.y * 0.5;
    jit[4] = -nC.x + nD.x * 0.5; jit[5] = -nC.y - nD.y * 0.5; jit[6] = -nE.x + nD.y * 0.5; jit[7] = -nE.y - nD.x * 0.5;
    for (int i = 0; i < 8; i++) w[i] = max(w[i] + jit[i] * w[i] * (1.0 - w[i]) * 2.4, 0.0);
    // Soil, grass and snow don't hold on faces steeper than ~45°: hand their weight to rock there (which is
    // triplanar-mapped; any other layer would be stretched down the slope by the top projection).
    float rockify = 1.0 - smoothstep(0.6, 0.76, N.y + nC.x * 0.12 + nD.y * 0.05);
    if (rockify > 0.0) {
      float moved = 0.0;
      for (int i = 0; i < 8; i++) if (i != 2) { float m = w[i] * rockify; w[i] -= m; moved += m; }
      w[2] += moved;
    }
  }
#endif

  // ---- top-K layers (continuous: subtract the (K+1)-th weight) -----------------------------------
  int i0 = 0, i1 = 0, i2 = 0, i3 = 0, i4 = 0;
  float w0 = -1.0, w1 = -1.0, w2 = -1.0, w3 = -1.0, w4 = -1.0;
  for (int i = 0; i < 8; i++) {
    float x = w[i];
    if (x > w0) { w4 = w3; i4 = i3; w3 = w2; i3 = i2; w2 = w1; i2 = i1; w1 = w0; i1 = i0; w0 = x; i0 = i; }
    else if (x > w1) { w4 = w3; i4 = i3; w3 = w2; i3 = i2; w2 = w1; i2 = i1; w1 = x; i1 = i; }
    else if (x > w2) { w4 = w3; i4 = i3; w3 = w2; i3 = i2; w2 = x; i2 = i; }
    else if (x > w3) { w4 = w3; i4 = i3; w3 = x; i3 = i; }
    else if (x > w4) { w4 = x; i4 = i; }
  }
#if TERRAIN_K == 2
  float cut = w2;
#elif TERRAIN_K == 3
  float cut = w3;
#else
  float cut = w4;
#endif
  vec4 kw = max(vec4(w0, w1, w2, w3) - cut, 0.0);
  ivec4 ki = ivec4(i0, i1, i2, i3);
#if TERRAIN_K < 4
  kw.w = 0.0;
#endif
#if TERRAIN_K < 3
  kw.z = 0.0;
#endif

  // ---- anti-tiling index -------------------------------------------------------------------------
  vec2 dX = dFdx(xz), dY = dFdy(xz);
#ifdef TERRAIN_ANTITILE
  {
    float l = nzB.g * 7.0 + nzA.r * 1.5;
    float ia = floor(l);
    float f = l - ia;
    atOffA = sin(vec2(3.0, 7.0) * ia);
    atOffB = sin(vec2(3.0, 7.0) * (ia + 1.0));
    atMix = smoothstep(0.25, 0.75, f);
  }
#endif

  // Triplanar weights for rock on steep slopes (derivatives taken outside any branch).
  // Narrow blend zones: three stretched projections mixed together read as brushed/smeared rock.
  vec3 triW = pow(max(abs(N) - 0.3, 0.0), vec3(3.0));
  triW /= (triW.x + triW.y + triW.z);
  float steep = 1.0 - smoothstep(0.68, 0.82, N.y);
  vec3 dPx = dFdx(wp), dPy = dFdy(wp);

  // ---- sample the K layers: albedo(+height), normal, ARM -----------------------------------------
  vec3 albedoK[4]; float heightK[4]; vec3 normalK[4]; vec3 armK[4];
  for (int k = 0; k < 4; k++) { albedoK[k] = vec3(0.0); heightK[k] = 0.0; normalK[k] = N; armK[k] = vec3(1.0, 1.0, 0.0); }
  for (int k = 0; k < TERRAIN_K; k++) {
    int li = ki[k];
    float layer = float(li);
    float tile = uLayerTile[li];
    vec4 P = uLayerParams[li];
    vec2 uv = xz * tile;
    vec2 gx = dX * tile, gy = dY * tile;
    vec4 alb; vec3 tn; vec3 arm;
    vec2 muv = uv; vec2 mgx2 = gx, mgy2 = gy; // projection used for the macro (large-scale) sample
    vec3 mR = vec3(1.0, 0.0, 0.0), mU = vec3(0.0, 0.0, -1.0); // its world tangent (u) and bitangent (image up)
    if (kw[k] <= 0.0) continue;
#if defined(TERRAIN_TRIPLANAR) && !defined(TERRAIN_FAR)
    if (li == 2 && steep > 0.0) {
      // Triplanar: top (xz), x-facing (zy), z-facing (xy); green = image top = +Y on the sides.
      vec4 aT = vec4(0.0); vec3 nT = vec3(0.0); vec3 rT = vec3(0.0);
      if (triW.y > 0.02) {
        vec2 u = uv;
        aT += sampleTop(tLayerAlbedo, u, layer, gx, gy) * triW.y;
        vec3 t = sampleTop(tLayerNormal, u, layer, gx, gy).xyz * 2.0 - 1.0;
        t.xy *= P.x;
        nT += topDetailNormal(N, t) * triW.y;
        rT += sampleTop(tLayerArm, u, layer, gx, gy).xyz * triW.y;
      }
      if (triW.x > 0.02) {
        float sx = N.x < 0.0 ? -1.0 : 1.0;
        vec2 u = vec2(-sx * wp.z, -wp.y) * tile;
        vec2 ugx = vec2(-sx * dPx.z, -dPx.y) * tile, ugy = vec2(-sx * dPy.z, -dPy.y) * tile;
        sideIndex(u);
        aT += sampleSide(tLayerAlbedo, u, layer, ugx, ugy) * triW.x;
        vec3 t = sampleSide(tLayerNormal, u, layer, ugx, ugy).xyz * 2.0 - 1.0;
        t.xy *= P.x;
        nT += vec3(abs(t.z) * N.x, N.y + t.y, N.z - sx * t.x) * triW.x;
        rT += sampleSide(tLayerArm, u, layer, ugx, ugy).xyz * triW.x;
      }
      if (triW.z > 0.02) {
        float sz = N.z < 0.0 ? -1.0 : 1.0;
        vec2 u = vec2(sz * wp.x, -wp.y) * tile;
        vec2 ugx = vec2(sz * dPx.x, -dPx.y) * tile, ugy = vec2(sz * dPy.x, -dPy.y) * tile;
        sideIndex(u);
        aT += sampleSide(tLayerAlbedo, u, layer, ugx, ugy) * triW.z;
        vec3 t = sampleSide(tLayerNormal, u, layer, ugx, ugy).xyz * 2.0 - 1.0;
        t.xy *= P.x;
        nT += vec3(N.x + sz * t.x, N.y + t.y, abs(t.z) * N.z) * triW.z;
        rT += sampleSide(tLayerArm, u, layer, ugx, ugy).xyz * triW.z;
      }
      float wsum = (triW.y > 0.02 ? triW.y : 0.0) + (triW.x > 0.02 ? triW.x : 0.0) + (triW.z > 0.02 ? triW.z : 0.0);
      alb = aT / wsum; tn = nT; arm = rT / wsum;
      if (triW.x > triW.y && triW.x >= triW.z) {
        float sx = N.x < 0.0 ? -1.0 : 1.0;
        muv = vec2(-sx * wp.z, -wp.y) * tile; mgx2 = vec2(-sx * dPx.z, -dPx.y) * tile; mgy2 = vec2(-sx * dPy.z, -dPy.y) * tile;
        mR = vec3(0.0, 0.0, -sx); mU = vec3(0.0, 1.0, 0.0);
      } else if (triW.z > triW.y) {
        float sz = N.z < 0.0 ? -1.0 : 1.0;
        muv = vec2(sz * wp.x, -wp.y) * tile; mgx2 = vec2(sz * dPx.x, -dPx.y) * tile; mgy2 = vec2(sz * dPy.x, -dPy.y) * tile;
        mR = vec3(sz, 0.0, 0.0); mU = vec3(0.0, 1.0, 0.0);
      }
      normalK[k] = normalize(tn);
    } else
#endif
    {
      alb = sampleTop(tLayerAlbedo, uv, layer, gx, gy);
#ifdef TERRAIN_FAR
      normalK[k] = N;
      arm = vec3(1.0, 0.9, 0.0);
#else
      vec3 t = sampleTop(tLayerNormal, uv, layer, gx, gy).xyz * 2.0 - 1.0;
      t.xy *= P.x;
      normalK[k] = normalize(topDetailNormal(N, t));
      arm = sampleTop(tLayerArm, uv, layer, gx, gy).xyz;
#endif
    }
#ifdef TERRAIN_ANTITILE
    // Two-scale blend: the same layer ~7x larger modulates brightness, so repeats vanish and big surfaces
    // (cliff faces, scree fields) get large-scale light and dark patches like real ground.
    {
      const float MS = 0.137;
      // Stochastic (per-feature) offsets for the large sample: on big uniform faces even its ~13 m repeat reads as
      // a lattice. Index from smooth noise at about one feature per tile (Quilez, "texture repetition" #3).
      vec2 mUv = muv * MS + 0.29;
      float mk = textureLod(tTerrainNoise, mUv * (1.0 / 8.5) + vec2(0.07, 0.61), 0.0).r * 8.0;
      float mia = floor(mk);
      vec2 mOffA = sin(vec2(3.0, 7.0) * mia), mOffB = sin(vec2(3.0, 7.0) * (mia + 1.0));
      vec3 macroAa = textureGrad(tLayerAlbedo, vec3(mUv + mOffA, layer), mgx2 * MS, mgy2 * MS).rgb;
      vec3 macroAb = textureGrad(tLayerAlbedo, vec3(mUv + mOffB, layer), mgx2 * MS, mgy2 * MS).rgb;
      float mMix = smoothstep(0.2, 0.8, fract(mk) - 0.1 * dot(macroAa - macroAb, vec3(1.0)));
      vec3 macroA = mix(macroAa, macroAb, mMix);
      vec3 avgA = textureLod(tLayerAlbedo, vec3(0.5, 0.5, layer), 20.0).rgb;
      float r = dot(macroA, vec3(0.3, 0.5, 0.2)) / max(dot(avgA, vec3(0.3, 0.5, 0.2)), 1e-3);
      r = pow(r, li == 2 || li == 3 ? 1.7 : 1.3); // photo textures are flat at 40 m; rock and scree get a bit more
      alb.rgb *= clamp(mix(1.0, r, 0.7), 0.5, 1.5);
      // Beyond ~60 m the ~2 m tile repeats as a visible grid (cliff faces, scree fields): hand the albedo over to
      // the 7x sample, whose repeat (~15 m) is a few hundred pixels across at that range.
      float farTile = smoothstep(50.0, 170.0, dist);
      alb.rgb = mix(alb.rgb, macroA, farTile);
#ifndef TERRAIN_FAR
      if (li == 2 && steep > 0.0) {
        // Cliff faces: tens-of-metres light/dark patches plus vertical water-stain streaks (long dark bands down
        // the face), measured in the face's own plane so they don't smear like the xz-based macro noise.
        vec2 pm = muv / tile;
        vec4 nb = textureLod(tTerrainNoise, pm * (1.0 / 330.0) + 0.23, 0.0);
        float sx = pm.x + (nb.r - 0.5) * 40.0; // wander sideways down the face
        float s1 = textureLod(tTerrainNoise, vec2(sx * (1.0 / 70.0), pm.y * (1.0 / 500.0)) + 0.51, 0.0).r;
        float s2 = textureLod(tTerrainNoise, vec2(sx * (1.0 / 23.0), pm.y * (1.0 / 160.0)) + 0.17, 0.0).g;
        float patchV = 0.74 + 0.52 * nb.r;
        // Sparse, uneven stains: only where both scales agree, and only in some stretches of the face.
        float stain = smoothstep(0.55, 0.85, s1 * 0.6 + s2 * 0.5) * smoothstep(0.35, 0.65, nb.g);
        vec3 cliff = alb.rgb * patchV * mix(vec3(1.0), vec3(0.66, 0.64, 0.63), stain);
        cliff = mix(cliff, cliff * vec3(1.08, 1.0, 0.88), smoothstep(0.55, 0.8, nb.g) * (1.0 - stain)); // warm iron tint
        alb.rgb = mix(alb.rgb, cliff, steep);
      }
#endif
#ifndef TERRAIN_FAR
      // The AO/roughness and detail normal repeat at the same 2 m: fade them to the layer's mean and the base normal.
      arm = mix(arm, textureLod(tLayerArm, vec3(0.5, 0.5, layer), 20.0).xyz, farTile);
      if (li != 2 && li != 3) normalK[k] = normalize(mix(normalK[k], N, farTile * 0.8));
      if (li == 2 || li == 3) {
        // Rock and scree also get the large-scale normal: ledges and bulges at ~40 m on faces and slopes.
        vec3 mt = mix(textureGrad(tLayerNormal, vec3(mUv + mOffA, layer), mgx2 * MS, mgy2 * MS).xyz,
                      textureGrad(tLayerNormal, vec3(mUv + mOffB, layer), mgx2 * MS, mgy2 * MS).xyz, mMix) * 2.0 - 1.0;
        vec3 mn = mR * mt.x + mU * mt.y;
        normalK[k] = normalize(mix(normalK[k], N, farTile * 0.8) + mn * 0.9);
      }
#endif
    }
#endif
    albedoK[k] = alb.rgb;
    heightK[k] = alb.a;
    armK[k] = arm;
  }

  // ---- height-sharpened blend ----------------------------------------------------------------------
  vec4 hb;
  for (int k = 0; k < 4; k++) hb[k] = kw[k] * 1.6 + heightK[k] * uLayerParams[ki[k]].w;
  // Sharp height-driven transitions up close; wider, softer ones far away (where texture height can't show and
  // hard edges would alias).
  float soft = smoothstep(60.0, 900.0, dist);
  float hmax = max(max(hb.x, hb.y), max(hb.z, hb.w)) - mix(0.22, 0.55, soft);
  vec4 bw = max(hb - hmax, 0.0) * min(kw * mix(24.0, 6.0, soft), 1.0);
  bw /= max(bw.x + bw.y + bw.z + bw.w, 1e-5);

  vec3 albedo = vec3(0.0); vec3 n = vec3(0.0); vec3 arm = vec3(0.0);
  float macroAmp = 0.0, wetDark = 0.0;
  for (int k = 0; k < 4; k++) {
    if (bw[k] <= 0.0) continue;
    vec4 P = uLayerParams[ki[k]];
    albedo += albedoK[k] * bw[k];
    n += normalK[k] * bw[k];
    arm += armK[k] * bw[k];
    macroAmp += P.y * bw[k];
    wetDark += P.z * bw[k];
  }
  n = normalize(n);

  // ---- macro variation (large-scale colour noise) -----------------------------------------------
  float mv = (nzA.r - 0.5) * 0.6 + (nzB.r - 0.5) * 0.9 + (macroVar - 0.5) * 0.9;
  albedo *= 1.0 + mv * macroAmp;
  // Grassy layers drift between lush and dry tones.
  float grassy = 0.0;
  for (int k = 0; k < 4; k++) if (ki[k] == 0 || ki[k] == 7) grassy += bw[k];
  float dry = smoothstep(0.35, 0.8, nzB.g * 0.5 + nzA.g * 0.3 + macroVar * 0.4);
  albedo = mix(albedo, albedo * vec3(1.22, 1.08, 0.62), grassy * dry * 0.55);

  // ---- wetness (flow) and lake shore -------------------------------------------------------------
  float rough = arm.g;
  float ao = arm.r;
#ifndef TERRAIN_FAR
  float wl = uTerrainFx.x;
  float aboveWater = wp.y - wl;
  float shore = 1.0 - smoothstep(0.05, 0.45 + 0.25 * nzA.g, aboveWater);
  float wetness = clamp(max(wet * 0.8, shore), 0.0, 1.0);
  albedo *= 1.0 - wetness * wetDark;
  rough = mix(rough, 0.18, wetness * 0.75);
  if (aboveWater < 0.0) {
    float depth = -aboveWater;
    albedo *= mix(vec3(1.0), vec3(0.62, 0.74, 0.72), clamp(depth * 0.6, 0.0, 1.0));
  }
#endif

  // ---- far forest canopy shading -----------------------------------------------------------------
  // Crown-sized cells (~7 m) give the canopy dappled light/dark crowns and a ragged edge into clearings.
  float crowns = tNoise(xz * (1.0 / 300.0) + 0.17).a; // A: cellular, ~6 m cells at this scale
  float fEdge = smoothstep(0.2, 0.7, forest + (crowns - 0.5) * 0.7 + (nzA.g - 0.5) * 0.2);
  float ft = fEdge * smoothstep(uTerrainFx.y, uTerrainFx.z, dist);
  if (ft > 0.0) {
    vec3 canopy = uCanopyColor * (0.75 + 0.5 * nzA.r) * mix(vec3(1.0), vec3(1.15, 1.1, 0.8), nzB.g * 0.5);
    canopy *= mix(0.55, 1.35, crowns);
    albedo = mix(albedo, canopy, ft);
    rough = mix(rough, 0.92, ft);
    ao = mix(ao, 0.55, ft);
    n = normalize(mix(n, N, ft * 0.7));
  }

  S.albedo = albedo;
  S.roughness = clamp(rough, 0.04, 1.0);
  S.ao = ao;
  S.normal = n;
  return S;
}
`;

const FRAGMENT_MAP = /* glsl */ `
TerrainSurface tSurf = terrainSurface(vTerrainPos);
diffuseColor.rgb *= tSurf.albedo;
`;
const FRAGMENT_ROUGHNESS = /* glsl */ `float roughnessFactor = tSurf.roughness;`;
const FRAGMENT_METALNESS = /* glsl */ `float metalnessFactor = 0.0;`;
const FRAGMENT_NORMAL = /* glsl */ `normal = normalize((viewMatrix * vec4(tSurf.normal, 0.0)).xyz);`;
const FRAGMENT_AO = /* glsl */ `
#include <aomap_fragment>
{
  float tAo = tSurf.ao;
  reflectedLight.indirectDiffuse *= tAo;
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float tDotNV = saturate( dot( geometryNormal, geometryViewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( tDotNV, tAo, material.roughness );
  #endif
  // Micro-shadowing: occluded crevices also lose some direct light.
  reflectedLight.directDiffuse *= mix(1.0, tAo, 0.5);
}
`;

export interface TerrainMaterials {
  material: MeshStandardMaterial;
  depthMaterial: MeshDepthMaterial;
}

/**
 * Create the terrain material pair (lit + shadow depth). `uniforms` is shared by reference, so updating
 * `.value` fields later is enough (no recompiles).
 */
export function createTerrainMaterials(uniforms: TerrainUniforms, opts: TerrainShaderOptions): TerrainMaterials {
  const defines: Record<string, string | number> = {
    TERRAIN_K: Math.max(2, Math.min(4, Math.round(opts.layersPerPixel))),
  };
  if (opts.far) defines.TERRAIN_FAR = '';
  if (opts.antiTile && !opts.far) { defines.TERRAIN_ANTITILE = ''; defines.TERRAIN_SPLAT_BICUBIC = ''; }
  if (opts.triplanar && !opts.far) defines.TERRAIN_TRIPLANAR = '';
  const key = `tarnwald-terrain:${JSON.stringify(defines)}`;

  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  material.name = opts.far ? 'terrain-far' : 'terrain';
  material.defines = { ...defines };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <beginnormal_vertex>', VERTEX_NORMAL)
      .replace('#include <begin_vertex>', VERTEX_BEGIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TERRAIN_FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', FRAGMENT_MAP)
      .replace('#include <roughnessmap_fragment>', FRAGMENT_ROUGHNESS)
      .replace('#include <metalnessmap_fragment>', FRAGMENT_METALNESS)
      .replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL)
      .replace('#include <aomap_fragment>', FRAGMENT_AO);
  };
  material.customProgramCacheKey = () => key;

  const depthMaterial = new MeshDepthMaterial();
  depthMaterial.name = `${material.name}-depth`;
  depthMaterial.defines = { ...defines };
  depthMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <begin_vertex>', DEPTH_VERTEX_BEGIN);
  };
  depthMaterial.customProgramCacheKey = () => `${key}:depth`;
  return { material, depthMaterial };
}

/** Default per-layer parameters: normal strength, macro variation amplitude, wet darkening, height-blend weight. */
export const LAYER_DEFAULTS: Record<string, { tile: number; params: [number, number, number, number]; fallback: [number, number, number]; rough: number }> = {
  grass: { tile: 2.0, params: [1.0, 0.45, 0.25, 0.35], fallback: [0.20, 0.26, 0.09], rough: 0.92 },
  forest: { tile: 2.5, params: [1.0, 0.35, 0.30, 0.45], fallback: [0.16, 0.12, 0.08], rough: 0.9 },
  rock: { tile: 6.0, params: [1.0, 0.28, 0.35, 0.7], fallback: [0.36, 0.34, 0.31], rough: 0.8 },
  scree: { tile: 4.0, params: [1.0, 0.3, 0.3, 0.7], fallback: [0.40, 0.38, 0.35], rough: 0.85 },
  snow: { tile: 4.0, params: [0.8, 0.08, 0.05, 0.3], fallback: [0.86, 0.88, 0.92], rough: 0.6 },
  dirt: { tile: 2.5, params: [1.0, 0.35, 0.4, 0.5], fallback: [0.26, 0.20, 0.14], rough: 0.88 },
  beach: { tile: 2.0, params: [1.0, 0.25, 0.4, 0.6], fallback: [0.42, 0.39, 0.33], rough: 0.8 },
  field: { tile: 3.0, params: [1.0, 0.5, 0.3, 0.35], fallback: [0.30, 0.30, 0.12], rough: 0.9 },
};
