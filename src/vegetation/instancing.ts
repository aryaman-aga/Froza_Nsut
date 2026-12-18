/**
 * Instanced batches for vegetation and props (Task 9).
 *
 * A batch draws one baked geometry (one LOD part, one material) for many instances with compact per-instance
 * attributes instead of 4×4 matrices:
 *   iPosScale (x, y, z, uniform scale), iQuat (rotation quaternion), iMisc (rand 0..1, birth time s, -, -).
 * The material is a clone of the source material with an onBeforeCompile patch that
 *   - transforms the vertex by the instance (position, normal, tangent),
 *   - applies wind sway (vegetation; `_wind` vertex attribute or a height fallback, architecture §6),
 *   - cross-fades level-of-detail bands with a screen-door dither (complementary between neighbouring bands,
 *     so a tree never pops and never doubles), plus a fade-in for freshly streamed instances,
 *   - collapses instances that are outside their band in the vertex shader (no fragments, cheap),
 *   - adds leaf translucency to foliage (light through leaves when the sun is behind them; shadowed like
 *     direct light because it lives in the direct-light term).
 * The same patch (without dither) is applied to the custom depth material used for shadow maps.
 */
import {
  BufferAttribute, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Material, Mesh, MeshDepthMaterial,
  MeshStandardMaterial, ShaderChunk, Vector3, Vector4, type BufferGeometry, type IUniform, type WebGLProgramParametersWithUniforms,
} from 'three';

/** Uniforms shared by every batch material (owned by the vegetation/props systems, updated per frame). */
export interface SharedUniforms {
  /** Main camera position (LOD distances; also valid in shadow and reflection passes). */
  uVegCam: IUniform<Vector3>;
  /** Seconds (environment uTime). */
  uTime: IUniform<number>;
  /** Environment wind: xz = direction × strength, y = gustiness. */
  uWind: IUniform<Vector3>;
}

export function createSharedUniforms(env?: { uniforms?: { uTime?: IUniform<number>; uWind?: IUniform<Vector3> } } | null): SharedUniforms {
  return {
    uVegCam: { value: new Vector3() },
    uTime: env?.uniforms?.uTime ?? { value: 0 },
    uWind: env?.uniforms?.uWind ?? { value: new Vector3(0.7, 0.3, 0.3) },
  };
}

export interface BatchMaterialOptions {
  /** Wind: strength multiplier (manifest `wind`), model height (m) for the fallback weights and amplitude. */
  wind?: { strength: number; height: number; hasAttr: boolean; flutter: number } | null;
  /** Leaf translucency 0..1 (foliage cards). */
  translucency?: number;
  /** Per-instance albedo variation amount (0..1). */
  tint?: number;
  /** Dither the LOD band (main pass). Shadow casters use hard cuts. */
  dither?: boolean;
}

export const STRIDE_POS = 4, STRIDE_QUAT = 4, STRIDE_MISC = 4;

const GLSL_COMMON_V = /* glsl */`
attribute vec4 iPosScale;
attribute vec4 iQuat;
attribute vec4 iMisc;
uniform vec3 uVegCam;
uniform float uTime;
uniform vec4 uLodBand;
uniform float uBirthFade;
flat varying vec3 vVegFade;
vec3 vegRot( vec4 q, vec3 v ) { vec3 t = 2.0 * cross( q.xyz, v ); return v + q.w * t + cross( q.xyz, t ); }
float vegStep( float e, float w, float x ) { return w > 0.001 ? smoothstep( e - w, e + w, x ) : step( e, x ); }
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

/** Vertex body injected right after <begin_vertex>. Expects `objectNormal` only in the main material. */
function vertexTransform(hasNormal: boolean): string {
  return /* glsl */`
  vec3 vegLocal = transformed * iPosScale.w;
  vec3 vegN = ${hasNormal ? 'objectNormal' : 'vegRot( iQuat, normal )'};
  transformed = vegRot( iQuat, vegLocal ) + iPosScale.xyz;
  #ifdef VEG_WIND
    #ifdef VEG_WIND_ATTR
      vec3 vegW = _wind;
    #else
      vec3 vegW = vec3( clamp( vegLocal.y / max( uWindParams.y * iPosScale.w, 0.3 ), 0.0, 1.0 ), 0.0, iMisc.x );
    #endif
    transformed += vegWind( iPosScale.xyz, vegLocal, vegW, vegN, iMisc.x );
  #endif
  float vegDist = distance( uVegCam, iPosScale.xyz );
  float vegFi = uLodBand.x > 0.0 ? vegStep( uLodBand.x, uLodBand.z, vegDist ) : 1.0;
  float vegFo = 1.0 - vegStep( uLodBand.y, uLodBand.w, vegDist );
  float vegFb = uBirthFade > 0.0 ? clamp( ( uTime - iMisc.y ) / uBirthFade, 0.0, 1.0 ) : 1.0;
  vVegFade = vec3( 1.0 - vegFi, vegFo * vegFb, iMisc.x );
  bool vegCulled = vVegFade.y <= vVegFade.x || iPosScale.w <= 0.0;
`;
}

const GLSL_CULL = /* glsl */`
  if ( vegCulled ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
`;

const GLSL_COMMON_F = /* glsl */`
flat varying vec3 vVegFade;
float vegIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
`;
const GLSL_DITHER_F = /* glsl */`
  {
    float vegNz = fract( vegIGN( gl_FragCoord.xy ) + vVegFade.z * 7.0 );
    if ( vegNz < vVegFade.x || vegNz >= vVegFade.y ) discard;
  }
`;

/** Replace an #include with its expanded chunk, edited by fn (no-op if the include is absent). */
function editChunk(src: string, chunk: string, fn: (s: string) => string): string {
  const inc = `#include <${chunk}>`;
  if (!src.includes(inc)) return src;
  return src.replace(inc, fn((ShaderChunk as unknown as Record<string, string>)[chunk] ?? ''));
}

function patchVertex(shader: WebGLProgramParametersWithUniforms, isDepth: boolean): void {
  let vs = shader.vertexShader;
  vs = vs.replace('#include <common>', `#include <common>\n${GLSL_COMMON_V}`);
  if (!isDepth) {
    vs = vs.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
  objectNormal = vegRot( iQuat, objectNormal );
  #ifdef USE_TANGENT
    objectTangent = vegRot( iQuat, objectTangent );
  #endif`);
  }
  vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertexTransform(!isDepth)}`);
  vs = vs.replace('#include <project_vertex>', `#include <project_vertex>\n${GLSL_CULL}`);
  shader.vertexShader = vs;
}

/** Per-material state referenced by the shader patch. */
interface PatchState {
  shared: SharedUniforms;
  band: IUniform<Vector4>;
  birth: IUniform<number>;
  windParams: IUniform<Vector3>;
  tint: number;
  translucency: number;
  dither: boolean;
  wind: boolean;
  windAttr: boolean;
}

function applyPatch(shader: WebGLProgramParametersWithUniforms, st: PatchState, isDepth: boolean): void {
  shader.uniforms.uVegCam = st.shared.uVegCam;
  shader.uniforms.uTime = st.shared.uTime;
  shader.uniforms.uWind = st.shared.uWind;
  shader.uniforms.uLodBand = st.band;
  shader.uniforms.uBirthFade = st.birth;
  shader.uniforms.uWindParams = st.windParams;
  const defs: string[] = [];
  if (st.wind) defs.push('#define VEG_WIND');
  if (st.wind && st.windAttr) defs.push('#define VEG_WIND_ATTR');
  shader.vertexShader = defs.join('\n') + '\n' + shader.vertexShader;
  patchVertex(shader, isDepth);
  let fs = shader.fragmentShader;
  fs = fs.replace('#include <common>', `#include <common>\n${GLSL_COMMON_F}`);
  if (st.dither) fs = fs.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${GLSL_DITHER_F}`);
  if (!isDepth) {
    if (st.tint > 0) {
      // Per-instance albedo variation: brightness and a slight yellow/blue-green shift.
      fs = fs.replace('#include <map_fragment>', `#include <map_fragment>
  {
    float r = vVegFade.z;
    float b = 1.0 + ${st.tint.toFixed(3)} * ( fract( r * 13.7 ) - 0.5 ) * 0.9;
    vec3 shift = mix( vec3( 1.04, 1.02, 0.9 ), vec3( 0.95, 1.0, 1.06 ), fract( r * 7.3 ) );
    diffuseColor.rgb *= b * mix( vec3( 1.0 ), shift, ${st.tint.toFixed(3)} );
  }`);
    }
    if (st.translucency > 0) {
      // Light through leaves: back-lit diffuse transmission + a forward-scatter lobe toward the sun.
      fs = editChunk(fs, 'lights_physical_pars_fragment', (c) => c.replace(
        'vec3 irradiance = dotNL * directLight.color;',
        `vec3 irradiance = dotNL * directLight.color;
	{
		float backNL = saturate( - dot( geometryNormal, directLight.direction ) );
		float fwd = pow( saturate( dot( - geometryViewDir, directLight.direction ) ), 6.0 );
		vec3 leafT = material.diffuseColor * ( vec3( 1.0 ) + material.diffuseColor * 2.0 );
		reflectedLight.directDiffuse += directLight.color * leafT * ${st.translucency.toFixed(3)} * ( 0.55 * backNL + 1.1 * fwd * ( 0.4 + backNL ) );
	}`));
    }
  }
  shader.fragmentShader = fs;
}

export interface BatchMaterials {
  material: Material;
  depth: MeshDepthMaterial;
  /** x = fade-in centre (<= 0: none), y = fade-out centre, z = fade-in half width, w = fade-out half width (m). */
  band: IUniform<Vector4>;
  depthBand: IUniform<Vector4>;
  /** Seconds over which freshly streamed instances fade in (0 = off). */
  birth: IUniform<number>;
}

let keySeq = 0;

/** Instanced variant of a source material (cloned; maps shared) and its shadow depth material. */
export function batchMaterials(src: Material, shared: SharedUniforms, opts: BatchMaterialOptions = {}): BatchMaterials {
  const material = src.clone();
  const band: IUniform<Vector4> = { value: new Vector4(0, 1e9, 0, 0) };
  const depthBand: IUniform<Vector4> = { value: new Vector4(0, 1e9, 0, 0) };
  const birth: IUniform<number> = { value: 0 };
  const w = opts.wind;
  const st: PatchState = {
    shared, band, birth, windParams: { value: new Vector3(w?.strength ?? 0, w?.height ?? 1, w?.flutter ?? 0) },
    tint: opts.tint ?? 0, translucency: opts.translucency ?? 0, dither: opts.dither !== false,
    wind: !!w && w.strength > 0, windAttr: !!w?.hasAttr,
  };
  const key = `veg:${st.wind ? 1 : 0}${st.windAttr ? 1 : 0}:${st.dither ? 1 : 0}:${st.tint.toFixed(3)}:${st.translucency.toFixed(3)}`;
  material.onBeforeCompile = (shader) => applyPatch(shader, st, false);
  material.customProgramCacheKey = () => key;
  (material as Material & { userData: Record<string, unknown> }).userData.vegBand = band;

  const depth = new MeshDepthMaterial();
  const dst: PatchState = { ...st, band: depthBand, birth: { value: 0 }, dither: false, tint: 0, translucency: 0 };
  depth.onBeforeCompile = (shader) => applyPatch(shader, dst, true);
  depth.customProgramCacheKey = () => `vegdepth:${dst.wind ? 1 : 0}${dst.windAttr ? 1 : 0}`;
  keySeq++;
  return { material, depth, band, depthBand, birth };
}

/* ------------------------------------------------------------------ */
/* Instance buffers                                                     */
/* ------------------------------------------------------------------ */

/** Instance attribute storage shared by one or more batch meshes (e.g. every material part of one LOD). */
export class InstanceStore {
  capacity: number;
  /** Instances in use (draw count); slots past this are not drawn. */
  count = 0;
  pos: InstancedBufferAttribute;
  quat: InstancedBufferAttribute;
  misc: InstancedBufferAttribute;
  readonly geometries: InstancedBufferGeometry[] = [];
  private dirtyLo = Infinity;
  private dirtyHi = -1;

  constructor(capacity: number) {
    this.capacity = Math.max(16, capacity);
    this.pos = this.attr(4);
    this.quat = this.attr(4);
    this.misc = this.attr(4);
  }

  private attr(size: number) {
    const a = new InstancedBufferAttribute(new Float32Array(this.capacity * size), size);
    a.setUsage(DynamicDrawUsage);
    return a;
  }

  /** Geometry drawing this store's instances with the given (baked, Float32) base geometry. */
  geometryFor(base: BufferGeometry): InstancedBufferGeometry {
    const g = new InstancedBufferGeometry();
    for (const [name, a] of Object.entries(base.attributes)) g.setAttribute(name, a as BufferAttribute);
    if (base.index) g.setIndex(base.index);
    g.setAttribute('iPosScale', this.pos);
    g.setAttribute('iQuat', this.quat);
    g.setAttribute('iMisc', this.misc);
    g.instanceCount = this.count;
    g.boundingSphere = base.boundingSphere?.clone() ?? null;
    g.boundingBox = base.boundingBox?.clone() ?? null;
    this.geometries.push(g);
    return g;
  }

  /** Make sure `n` slots exist (grows by 1.5×; geometries get the new attributes). */
  reserve(n: number): void {
    if (n <= this.capacity) return;
    const cap = Math.max(n, Math.ceil(this.capacity * 1.5));
    const grow = (a: InstancedBufferAttribute) => {
      const b = new InstancedBufferAttribute(new Float32Array(cap * a.itemSize), a.itemSize);
      b.setUsage(DynamicDrawUsage);
      (b.array as Float32Array).set(a.array as Float32Array);
      return b;
    };
    this.pos = grow(this.pos); this.quat = grow(this.quat); this.misc = grow(this.misc);
    this.capacity = cap;
    for (const g of this.geometries) {
      g.setAttribute('iPosScale', this.pos); g.setAttribute('iQuat', this.quat); g.setAttribute('iMisc', this.misc);
    }
    this.dirtyLo = 0; this.dirtyHi = this.count;
  }

  /** Write one instance. */
  set(i: number, x: number, y: number, z: number, scale: number, qx: number, qy: number, qz: number, qw: number, rand: number, birth: number): void {
    const p = this.pos.array as Float32Array, q = this.quat.array as Float32Array, m = this.misc.array as Float32Array;
    const o = i * 4;
    p[o] = x; p[o + 1] = y; p[o + 2] = z; p[o + 3] = scale;
    q[o] = qx; q[o + 1] = qy; q[o + 2] = qz; q[o + 3] = qw;
    m[o] = rand; m[o + 1] = birth; m[o + 2] = 0; m[o + 3] = 0;
    if (i < this.dirtyLo) this.dirtyLo = i;
    if (i + 1 > this.dirtyHi) this.dirtyHi = i + 1;
  }

  /** Copy instance src -> dst (compaction). */
  copy(dst: number, src: number): void {
    for (const a of [this.pos, this.quat, this.misc]) {
      const arr = a.array as Float32Array;
      arr[dst * 4] = arr[src * 4]; arr[dst * 4 + 1] = arr[src * 4 + 1]; arr[dst * 4 + 2] = arr[src * 4 + 2]; arr[dst * 4 + 3] = arr[src * 4 + 3];
    }
    if (dst < this.dirtyLo) this.dirtyLo = dst;
    if (dst + 1 > this.dirtyHi) this.dirtyHi = dst + 1;
  }

  /** Hide one slot (scale 0: culled in the vertex shader). */
  clear(i: number): void {
    (this.pos.array as Float32Array)[i * 4 + 3] = 0;
    if (i < this.dirtyLo) this.dirtyLo = i;
    if (i + 1 > this.dirtyHi) this.dirtyHi = i + 1;
  }

  setCount(n: number): void {
    this.count = n;
    for (const g of this.geometries) g.instanceCount = n;
  }

  /** Upload the changed range (partial bufferSubData). */
  flush(): void {
    if (this.dirtyHi <= this.dirtyLo) return;
    const lo = this.dirtyLo, n = this.dirtyHi - this.dirtyLo;
    for (const a of [this.pos, this.quat, this.misc]) {
      a.clearUpdateRanges();
      a.addUpdateRange(lo * a.itemSize, n * a.itemSize);
      a.needsUpdate = true;
    }
    this.dirtyLo = Infinity; this.dirtyHi = -1;
  }

  dispose(): void { for (const g of this.geometries) g.dispose(); this.geometries.length = 0; }
}

/** First-fit range allocator over [0, capacity) with coalescing frees (streamed cells get contiguous blocks). */
export class SlotAllocator {
  /** Free ranges sorted by start: [start, length] pairs. */
  private free: number[] = [];
  highWater = 0;
  constructor(public capacity: number) { this.free = [0, capacity]; }

  alloc(n: number): number {
    if (n <= 0) return 0;
    for (let k = 0; k < this.free.length; k += 2) {
      const s = this.free[k], len = this.free[k + 1];
      if (len >= n) {
        if (len === n) this.free.splice(k, 2); else { this.free[k] = s + n; this.free[k + 1] = len - n; }
        if (s + n > this.highWater) this.highWater = s + n;
        return s;
      }
    }
    return -1;
  }

  release(start: number, n: number): void {
    if (n <= 0) return;
    // Insert sorted and coalesce with neighbours.
    let k = 0;
    while (k < this.free.length && this.free[k] < start) k += 2;
    this.free.splice(k, 0, start, n);
    if (k + 2 < this.free.length && this.free[k] + this.free[k + 1] === this.free[k + 2]) {
      this.free[k + 1] += this.free[k + 3]; this.free.splice(k + 2, 2);
    }
    if (k >= 2 && this.free[k - 2] + this.free[k - 1] === this.free[k]) {
      this.free[k - 1] += this.free[k + 1]; this.free.splice(k, 2);
    }
    // Lower the high-water mark when the tail is free.
    const last = this.free.length - 2;
    if (last >= 0 && this.free[last] + this.free[last + 1] === this.capacity) this.highWater = Math.min(this.highWater, this.free[last]);
  }

  /** Extend capacity (after the store grew). */
  grow(capacity: number): void {
    if (capacity <= this.capacity) return;
    const last = this.free.length - 2;
    if (last >= 0 && this.free[last] + this.free[last + 1] === this.capacity) this.free[last + 1] += capacity - this.capacity;
    else this.free.push(this.capacity, capacity - this.capacity);
    this.capacity = capacity;
  }

  get used(): number { let f = 0; for (let k = 1; k < this.free.length; k += 2) f += this.free[k]; return this.capacity - f; }
}

/** A mesh for one (geometry part, material) of a store. Never frustum-culled (instances span the world). */
export function batchMesh(store: InstanceStore, base: BufferGeometry, mats: BatchMaterials, name: string, castShadow: boolean, receiveShadow = true): Mesh {
  const mesh = new Mesh(store.geometryFor(base), mats.material);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  mesh.customDepthMaterial = mats.depth;
  return mesh;
}

/** Yaw (heading of the rotated +Z axis) of a quaternion, for colliders. */
export function quatYaw(qx: number, qy: number, qz: number, qw: number): number {
  // Rotated +Z: (2(xz + wy), 2(yz - wx), 1 - 2(x² + y²)).
  const fx = 2 * (qx * qz + qw * qy);
  const fz = 1 - 2 * (qx * qx + qy * qy);
  return Math.atan2(fx, fz);
}

export function isStandard(m: Material): m is MeshStandardMaterial {
  return (m as MeshStandardMaterial).isMeshStandardMaterial === true;
}
