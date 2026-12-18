/**
 * Octahedral impostor material (Task 9). Draws one camera-facing quad per tree instance (same instance
 * attributes as the mesh batches, instancing.ts) and samples the baked atlas (impostorBaker.ts):
 *   - the view direction (in the tree's model space) picks the 3 nearest hemi-octahedral frames and their
 *     barycentric weights; every quad vertex is projected along the view ray onto each frame's plane, so the
 *     three frames line up at the tree's centre (little ghosting while blending);
 *   - premultiplied albedo and coverage are blended, un-premultiplied and alpha-tested;
 *   - normals are decoded per frame (view-space xy + reconstructed z), blended, rotated to world/view space and
 *     fed to MeshStandardMaterial's lighting, so impostors take the same sun, sky light, shadows and fog as
 *     the meshes; leaf translucency uses the baked leafness;
 *   - the LOD band and birth fade use the same dither as the meshes (complementary at the mesh/impostor switch).
 * The depth material faces the shadow camera (orthographic: the light direction) with the nearest frame.
 */
import { DoubleSide, MeshDepthMaterial, MeshStandardMaterial, PlaneGeometry, ShaderChunk, Vector3, Vector4, type BufferGeometry, type IUniform, type WebGLProgramParametersWithUniforms } from 'three';
import type { ImpostorAtlas } from './impostorBaker';
import type { SharedUniforms } from './instancing';

const SHADER_CHUNKS = ShaderChunk as unknown as Record<string, string>;

export interface ImpostorMaterials {
  material: MeshStandardMaterial;
  depth: MeshDepthMaterial;
  band: IUniform<Vector4>;
  depthBand: IUniform<Vector4>;
  birth: IUniform<number>;
}

const COMMON = /* glsl */`
uniform vec4 uImpParams; // x grid N, y radius (model units), z depth push (shadow, fraction of radius), w translucency
uniform vec3 uImpCenter;
vec2 impEncode( vec3 v ) { vec3 n = v / ( abs( v.x ) + abs( v.y ) + abs( v.z ) ); return vec2( n.x + n.z, n.z - n.x ); }
vec3 impDecode( vec2 e ) { vec2 t = vec2( e.x - e.y, e.x + e.y ) * 0.5; return normalize( vec3( t.x, 1.0 - abs( t.x ) - abs( t.y ), t.y ) ); }
vec3 impFrameDir( vec2 f ) { return impDecode( ( f + 0.5 ) / uImpParams.x * 2.0 - 1.0 ); }
void impBasis( vec3 d, out vec3 r, out vec3 u ) {
  r = vec3( d.z, 0.0, -d.x );
  float l = length( r );
  r = l < 1e-5 ? vec3( 1.0, 0.0, 0.0 ) : r / l;
  u = cross( d, r );
}
`;

const VERT_PARS = /* glsl */`
${COMMON}
attribute vec4 iPosScale;
attribute vec4 iQuat;
attribute vec4 iMisc;
uniform vec3 uVegCam;
uniform float uTime;
uniform vec4 uLodBand;
uniform float uBirthFade;
flat varying vec3 vVegFade;
flat varying vec4 vImpQ;
flat varying vec4 vImpF01;
flat varying vec2 vImpF2;
varying vec4 vImpL01;
varying vec2 vImpL2;
varying vec3 vImpW;
vec3 vegRot( vec4 q, vec3 v ) { vec3 t = 2.0 * cross( q.xyz, v ); return v + q.w * t + cross( q.xyz, t ); }
float vegStep( float e, float w, float x ) { return w > 0.001 ? smoothstep( e - w, e + w, x ) : step( e, x ); }
vec2 impLocal( vec3 pm, vec3 vm, vec2 f ) {
  vec3 d = impFrameDir( f );
  vec3 r, u;
  impBasis( d, r, u );
  // Project along the view ray onto the frame plane through the centre.
  vec3 x = pm - vm * ( dot( pm, d ) / max( dot( vm, d ), 0.15 ) );
  return vec2( dot( x, r ), dot( x, u ) ) / ( 2.0 * uImpParams.y ) + 0.5;
}
`;

/** Shared billboard + frame selection body (after <begin_vertex>; `transformed` is replaced). */
function vertBody(shadow: boolean): string {
  return /* glsl */`
  float impS = iPosScale.w;
  vec4 impQi = vec4( -iQuat.xyz, iQuat.w );
  vec3 impC = iPosScale.xyz + vegRot( iQuat, uImpCenter * impS );
  // Direction from the tree toward the viewer (orthographic shadow cameras: toward the light).
  vec3 impV = isOrthographic ? vec3( viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2] ) : normalize( cameraPosition - impC );
  vec3 impR = cross( vec3( 0.0, 1.0, 0.0 ), impV );
  float impRl = length( impR );
  impR = impRl < 1e-4 ? vec3( 1.0, 0.0, 0.0 ) : impR / impRl;
  vec3 impU = cross( impV, impR );
  float impRad = uImpParams.y * impS;
  vec3 impP = ( position.x * impR + position.y * impU ) * impRad;
  transformed = impC + impP${shadow ? ' - impV * uImpParams.z * impRad' : ''};
  // Frame selection in model space.
  vec3 impVm = vegRot( impQi, impV );
  impVm.y = max( impVm.y, 0.0 );
  impVm = normalize( impVm + vec3( 0.0, 1e-4, 0.0 ) );
  vec3 impPm = vegRot( impQi, impP ) / max( impS, 1e-4 );
  float impN = uImpParams.x;
  vec2 impG = clamp( ( impEncode( impVm ) * 0.5 + 0.5 ) * impN - 0.5, vec2( 0.0 ), vec2( impN - 1.0 ) );
  ${shadow ? `
  vec2 impF0 = floor( impG + 0.5 );
  vImpF01 = vec4( impF0, impF0 );
  vImpF2 = impF0;
  vImpW = vec3( 1.0, 0.0, 0.0 );
  vImpL01 = vec4( impLocal( impPm, impVm, impF0 ), 0.0, 0.0 );
  vImpL2 = vec2( 0.0 );` : `
  vec2 impCell = min( floor( impG ), vec2( impN - 2.0 ) );
  vec2 impFr = impG - impCell;
  bool impUp = impFr.x + impFr.y > 1.0;
  vec2 impFA = impCell + ( impUp ? vec2( 1.0 ) : vec2( 0.0 ) );
  vec2 impFB = impCell + vec2( 1.0, 0.0 );
  vec2 impFC = impCell + vec2( 0.0, 1.0 );
  vImpW = impUp ? vec3( impFr.x + impFr.y - 1.0, 1.0 - impFr.y, 1.0 - impFr.x ) : vec3( 1.0 - impFr.x - impFr.y, impFr.x, impFr.y );
  vImpF01 = vec4( impFA, impFB );
  vImpF2 = impFC;
  vImpL01 = vec4( impLocal( impPm, impVm, impFA ), impLocal( impPm, impVm, impFB ) );
  vImpL2 = impLocal( impPm, impVm, impFC );`}
  vImpQ = iQuat;
  float vegDist = distance( uVegCam, iPosScale.xyz );
  float vegFi = uLodBand.x > 0.0 ? vegStep( uLodBand.x, uLodBand.z, vegDist ) : 1.0;
  float vegFar = iMisc.z > 0.0 ? min( uLodBand.y, iMisc.z ) : uLodBand.y;
  float vegFo = 1.0 - vegStep( vegFar, uLodBand.w, vegDist );
  float vegFb = uBirthFade > 0.0 ? clamp( ( uTime - iMisc.y ) / uBirthFade, 0.0, 1.0 ) : 1.0;
  vVegFade = vec3( 1.0 - vegFi, vegFo * vegFb, iMisc.x );
  bool vegCulled = vVegFade.y <= vVegFade.x || impS <= 0.0;
`;
}

const FRAG_PARS = /* glsl */`
${COMMON}
uniform sampler2D uImpAlbedo;
uniform sampler2D uImpNormal;
flat varying vec3 vVegFade;
flat varying vec4 vImpQ;
flat varying vec4 vImpF01;
flat varying vec2 vImpF2;
varying vec4 vImpL01;
varying vec2 vImpL2;
varying vec3 vImpW;
float vegLeafT = 0.0;
float vegIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
vec3 vegRotF( vec4 q, vec3 v ) { vec3 t = 2.0 * cross( q.xyz, v ); return v + q.w * t + cross( q.xyz, t ); }
vec2 impAtlasUv( vec2 f, vec2 l ) {
  float e = 0.5 / ( uImpParams.x * 64.0 );
  return ( f + clamp( l, vec2( e ), vec2( 1.0 - e ) ) ) / uImpParams.x;
}
float impInside( vec2 l ) { return step( 0.0, l.x ) * step( l.x, 1.0 ) * step( 0.0, l.y ) * step( l.y, 1.0 ); }
`;

const FRAG_DITHER = /* glsl */`
  {
    float vegNz = fract( vegIGN( gl_FragCoord.xy ) + vVegFade.z * 7.0 );
    if ( vegNz < vVegFade.x || vegNz >= vVegFade.y ) discard;
  }
`;

const FRAG_SAMPLE_ALBEDO = /* glsl */`
  float impW0 = vImpW.x * impInside( vImpL01.xy ), impW1 = vImpW.y * impInside( vImpL01.zw ), impW2 = vImpW.z * impInside( vImpL2 );
  vec2 impUv0 = impAtlasUv( vImpF01.xy, vImpL01.xy ), impUv1 = impAtlasUv( vImpF01.zw, vImpL01.zw ), impUv2 = impAtlasUv( vImpF2, vImpL2 );
  vec4 impA = texture2D( uImpAlbedo, impUv0 ) * impW0 + texture2D( uImpAlbedo, impUv1 ) * impW1 + texture2D( uImpAlbedo, impUv2 ) * impW2;
  float impCov = impA.a / max( impW0 + impW1 + impW2, 1e-4 );
`;

const FRAG_MAP = /* glsl */`
${FRAG_SAMPLE_ALBEDO}
  diffuseColor.rgb *= impA.rgb / max( impA.a, 1e-4 );
  diffuseColor.a = impCov;
  {
    float r = vVegFade.z;
    diffuseColor.rgb *= ( 1.0 + 0.16 * ( fract( r * 13.7 ) - 0.5 ) ) * mix( vec3( 1.0 ), mix( vec3( 1.04, 1.02, 0.9 ), vec3( 0.95, 1.0, 1.06 ), fract( r * 7.3 ) ), 0.35 );
  }
`;

const FRAG_NORMAL = /* glsl */`
  {
    vec4 n0 = texture2D( uImpNormal, impUv0 ), n1 = texture2D( uImpNormal, impUv1 ), n2 = texture2D( uImpNormal, impUv2 );
    vec3 d, r, u, acc = vec3( 0.0 );
    float leaf = 0.0, wsum = 0.0;
    vec2 xy;
    // Frame 0
    d = impFrameDir( vImpF01.xy ); impBasis( d, r, u );
    xy = ( n0.xy / max( n0.a, 1e-4 ) ) * 2.0 - 1.0;
    acc += ( xy.x * r + xy.y * u + sqrt( max( 0.0, 1.0 - dot( xy, xy ) ) ) * d ) * n0.a * impW0;
    leaf += n0.b * impW0; wsum += n0.a * impW0;
    // Frame 1
    d = impFrameDir( vImpF01.zw ); impBasis( d, r, u );
    xy = ( n1.xy / max( n1.a, 1e-4 ) ) * 2.0 - 1.0;
    acc += ( xy.x * r + xy.y * u + sqrt( max( 0.0, 1.0 - dot( xy, xy ) ) ) * d ) * n1.a * impW1;
    leaf += n1.b * impW1; wsum += n1.a * impW1;
    // Frame 2
    d = impFrameDir( vImpF2 ); impBasis( d, r, u );
    xy = ( n2.xy / max( n2.a, 1e-4 ) ) * 2.0 - 1.0;
    acc += ( xy.x * r + xy.y * u + sqrt( max( 0.0, 1.0 - dot( xy, xy ) ) ) * d ) * n2.a * impW2;
    leaf += n2.b * impW2; wsum += n2.a * impW2;
    vec3 nm = length( acc ) > 1e-5 ? normalize( acc ) : vec3( 0.0, 1.0, 0.0 );
    vec3 nw = vegRotF( vImpQ, nm );
    normal = normalize( ( viewMatrix * vec4( nw, 0.0 ) ).xyz );
    vegLeafT = uImpParams.w * clamp( leaf / max( wsum, 1e-4 ), 0.0, 1.0 );
  }
`;

const TRANSLUCENCY = `vec3 irradiance = dotNL * directLight.color;
	{
		float backNL = saturate( - dot( geometryNormal, directLight.direction ) );
		float fwd = pow( saturate( dot( - geometryViewDir, directLight.direction ) ), 6.0 );
		vec3 leafT = material.diffuseColor * ( vec3( 1.0 ) + material.diffuseColor * 2.0 );
		reflectedLight.directDiffuse += directLight.color * leafT * vegLeafT * ( 0.55 * backNL + 1.1 * fwd * ( 0.4 + backNL ) );
	}`;

/** Quad geometry for impostors (corners in [-1, 1]). */
export function impostorGeometry(): BufferGeometry {
  const g = new PlaneGeometry(2, 2, 1, 1);
  return g;
}

export function impostorMaterials(atlas: ImpostorAtlas, shared: SharedUniforms, translucency: number, shadowPush = 0.35): ImpostorMaterials {
  const band: IUniform<Vector4> = { value: new Vector4(0, 1e9, 0, 0) };
  const depthBand: IUniform<Vector4> = { value: new Vector4(0, 1e9, 0, 0) };
  const birth: IUniform<number> = { value: 0 };
  const params: IUniform<Vector4> = { value: new Vector4(atlas.grid, atlas.radius, shadowPush, translucency) };
  const center: IUniform<Vector3> = { value: atlas.center.clone() };
  const albedo = { value: atlas.albedo };
  const normalTex = { value: atlas.normal };

  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, side: DoubleSide, alphaTest: 0.5 });
  material.name = 'impostor';
  material.onBeforeCompile = (s: WebGLProgramParametersWithUniforms) => {
    Object.assign(s.uniforms, {
      uVegCam: shared.uVegCam, uTime: shared.uTime, uLodBand: band, uBirthFade: birth, uImpParams: params, uImpCenter: center,
      uImpAlbedo: albedo, uImpNormal: normalTex,
    });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertBody(false)}`)
      .replace('#include <project_vertex>', '#include <project_vertex>\n  if ( vegCulled ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${FRAG_DITHER}`)
      .replace('#include <map_fragment>', FRAG_MAP)
      .replace('#include <normal_fragment_maps>', FRAG_NORMAL);
    // Translucency lives in the direct-light term (shadowed like direct light).
    const inc = '#include <lights_physical_pars_fragment>';
    const chunk = SHADER_CHUNKS.lights_physical_pars_fragment ?? '';
    if (s.fragmentShader.includes(inc) && chunk.includes('vec3 irradiance = dotNL * directLight.color;')) {
      s.fragmentShader = s.fragmentShader.replace(inc, () => chunk.replace('vec3 irradiance = dotNL * directLight.color;', TRANSLUCENCY));
    }
  };
  material.customProgramCacheKey = () => 'veg-impostor-1';

  const depth = new MeshDepthMaterial();
  depth.onBeforeCompile = (s: WebGLProgramParametersWithUniforms) => {
    Object.assign(s.uniforms, {
      uVegCam: shared.uVegCam, uTime: shared.uTime, uLodBand: depthBand, uBirthFade: { value: 0 }, uImpParams: params, uImpCenter: center,
      uImpAlbedo: albedo, uImpNormal: normalTex,
    });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertBody(true)}`)
      .replace('#include <project_vertex>', '#include <project_vertex>\n  if ( vegCulled ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <map_fragment>', `${FRAG_SAMPLE_ALBEDO}\n  diffuseColor.a = impCov;`);
  };
  depth.customProgramCacheKey = () => 'veg-impostor-depth-1';
  return { material, depth, band, depthBand, birth };
}

