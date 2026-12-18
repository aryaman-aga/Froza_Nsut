/**
 * Runtime impostor baking (Task 9, architecture §6 "impostors are baked by the runtime at load time").
 *
 * Hemi-octahedral impostors: an N×N grid of orthographic views of a tree over the upper hemisphere. View
 * (i, j) looks at the tree from direction hemiOctDecode(((i, j) + 0.5) / N · 2 − 1). All N² views of one pass
 * are rendered in a single draw: N² instances of the tree, each pre-rotated into its view frame and moved to
 * its tile of the atlas, seen by one orthographic camera. Two passes:
 *   albedo atlas (sRGB RGBA8): premultiplied albedo (incl. vertex colour AO), alpha = coverage;
 *   normal atlas (RGBA8):      see below (premultiplied by coverage).
 *   (normal atlas detail: rg = view-space normal xy of that frame · 0.5 + 0.5, z reconstructed facing the
 *   viewer; b = leafness: 1 on alpha-tested foliage cards, 0 on bark; a = coverage)
 * Both are rendered with 4× MSAA and alpha-to-coverage, then mip-mapped; the runtime un-premultiplies.
 *
 * Frame basis (shared with impostorMaterial.ts): right = normalize(cross(+Y, d)), up = cross(d, right).
 */
import {
  Color, DoubleSide, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4, NoColorSpace, OrthographicCamera,
  Scene, RawShaderMaterial, SRGBColorSpace, Texture, Vector3, WebGLRenderTarget, type BufferGeometry, type Material,
  type MeshStandardMaterial, type WebGLRenderer, ClampToEdgeWrapping, GLSL3,
} from 'three';

export interface ImpostorAtlas {
  albedo: Texture;
  normal: Texture;
  /** Views per axis. */
  grid: number;
  /** Frame size (px). */
  frame: number;
  /** Bounding-sphere radius (model units) and centre (model space). */
  radius: number;
  center: Vector3;
  dispose(): void;
}

/** Hemi-octahedral encode: unit vector (y >= 0) -> [-1, 1]². */
export function hemiOctEncode(x: number, y: number, z: number, out: [number, number]): [number, number] {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  const nx = x / s, nz = z / s;
  out[0] = nx + nz; out[1] = nz - nx;
  return out;
}

/** Hemi-octahedral decode: [-1, 1]² -> unit vector (y >= 0). */
export function hemiOctDecode(ex: number, ey: number, out: Vector3): Vector3 {
  const tx = (ex - ey) * 0.5, tz = (ex + ey) * 0.5;
  return out.set(tx, 1 - Math.abs(tx) - Math.abs(tz), tz).normalize();
}

/** Frame view direction for grid cell (i, j). */
export function frameDir(i: number, j: number, n: number, out: Vector3): Vector3 {
  return hemiOctDecode(((i + 0.5) / n) * 2 - 1, ((j + 0.5) / n) * 2 - 1, out);
}

/** Right/up basis of a view direction d (camera at centre + d looking at the centre). */
export function frameBasis(d: Vector3, right: Vector3, up: Vector3): void {
  right.set(d.z, 0, -d.x); // cross(+Y, d)
  const l = right.length();
  if (l < 1e-5) right.set(1, 0, 0); else right.multiplyScalar(1 / l);
  up.crossVectors(d, right);
}

export interface BakePart { geometry: BufferGeometry; material: Material }

const BAKE_VS = /* glsl */`
precision highp float;
in vec3 position;
in vec3 normal;
in vec2 uv;
#ifdef HAS_COLOR
in vec4 color;
#endif
in mat4 instanceMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
out vec2 vUv;
out vec3 vN;
out vec4 vColor;
void main() {
  vUv = uv;
  vN = mat3( instanceMatrix ) * normal; // rows right/up/d: the frame's view-space normal
#ifdef HAS_COLOR
  vColor = color;
#else
  vColor = vec4( 1.0 );
#endif
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4( position, 1.0 );
}
`;

const BAKE_FS = /* glsl */`
precision highp float;
in vec2 vUv;
in vec3 vN;
in vec4 vColor;
uniform vec3 uColor;
uniform float uOpacity;
uniform float uAlphaTest;
uniform float uLeaf;
uniform int uPass;
#ifdef HAS_MAP
uniform sampler2D map;
#endif
layout( location = 0 ) out vec4 outColor;
void main() {
  vec4 c = vec4( uColor, uOpacity ) * vColor;
#ifdef HAS_MAP
  c *= texture( map, vUv );
#endif
  float a = c.a;
  if ( uAlphaTest > 0.0 ) {
    float w = max( fwidth( a ), 1e-3 );
    a = clamp( ( a - uAlphaTest ) / w + 0.5, 0.0, 1.0 );
    if ( a <= 0.0 ) discard;
  } else a = 1.0;
  if ( uPass == 0 ) {
    outColor = vec4( c.rgb, a );
  } else {
    vec3 n = normalize( vN ) * ( gl_FrontFacing ? 1.0 : -1.0 );
    if ( n.z < 0.0 ) n = normalize( vec3( n.xy, 0.05 ) );
    outColor = vec4( n.xy * 0.5 + 0.5, uLeaf, a );
  }
}
`;

/**
 * Bake an impostor atlas for parts (model-space geometry + source materials) with the given bounds.
 * frame: pixels per view; grid: views per axis (8 → 64 views).
 */
export function bakeImpostor(renderer: WebGLRenderer, parts: BakePart[], bounds: { min: Vector3; max: Vector3 }, grid = 8, frame = 128): ImpostorAtlas {
  const center = new Vector3().addVectors(bounds.min, bounds.max).multiplyScalar(0.5);
  // Radius of the sphere around the centre that holds every vertex (tighter than the box diagonal).
  let r2 = 0;
  const v = new Vector3();
  for (const p of parts) {
    const pos = p.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).sub(center);
      r2 = Math.max(r2, v.lengthSq());
    }
  }
  const radius = Math.sqrt(r2) * 1.01 + 1e-3;
  const size = grid * frame;
  const mkRT = (srgb: boolean) => {
    const rt = new WebGLRenderTarget(size, size, { samples: 4, depthBuffer: true });
    rt.texture.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    rt.texture.generateMipmaps = true;
    rt.texture.minFilter = LinearMipmapLinearFilter;
    rt.texture.magFilter = LinearFilter;
    rt.texture.wrapS = rt.texture.wrapT = ClampToEdgeWrapping;
    rt.texture.anisotropy = 4;
    return rt;
  };
  const rtAlbedo = mkRT(true);
  const rtNormal = mkRT(false);

  // One instance per view: model -> view frame (rows right, up, d), then to the tile centre.
  const n2 = grid * grid;
  const mats: Matrix4[] = [];
  const d = new Vector3(), right = new Vector3(), up = new Vector3();
  const toCenter = new Matrix4().makeTranslation(-center.x, -center.y, -center.z);
  for (let j = 0; j < grid; j++) {
    for (let i = 0; i < grid; i++) {
      frameDir(i, j, grid, d);
      frameBasis(d, right, up);
      const rot = new Matrix4().set(
        right.x, right.y, right.z, 0,
        up.x, up.y, up.z, 0,
        d.x, d.y, d.z, 0,
        0, 0, 0, 1,
      );
      const tile = new Matrix4().makeTranslation((i + 0.5) * 2 * radius, (j + 0.5) * 2 * radius, 0);
      mats.push(tile.multiply(rot).multiply(toCenter));
    }
  }
  const cam = new OrthographicCamera(0, grid * 2 * radius, grid * 2 * radius, 0, radius * 0.5, radius * 3.5);
  cam.position.set(0, 0, radius * 2);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const scene = new Scene();
  const bakeMats: RawShaderMaterial[] = [];
  const meshes: InstancedMesh[] = [];
  for (const p of parts) {
    const src = p.material as MeshStandardMaterial;
    const hasMap = !!src.map;
    const hasColor = !!p.geometry.attributes.color && !!(src as { vertexColors?: boolean }).vertexColors;
    const leaf = (src.alphaTest ?? 0) > 0 || src.transparent ? 1 : 0;
    const m = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: BAKE_VS,
      fragmentShader: BAKE_FS,
      defines: { ...(hasMap ? { HAS_MAP: '' } : {}), ...(hasColor ? { HAS_COLOR: '' } : {}) },
      uniforms: {
        map: { value: src.map ?? null },
        uColor: { value: (src.color ?? new Color(1, 1, 1)).clone() },
        uOpacity: { value: src.opacity ?? 1 },
        uAlphaTest: { value: src.alphaTest ?? 0 },
        uLeaf: { value: leaf },
        uPass: { value: 0 },
      },
      side: DoubleSide,
    });
    m.alphaToCoverage = true;
    bakeMats.push(m);
    const im = new InstancedMesh(p.geometry, m, n2);
    for (let k = 0; k < n2; k++) im.setMatrixAt(k, mats[k]);
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;
    scene.add(im);
    meshes.push(im);
  }

  const prevTarget = renderer.getRenderTarget();
  const prevClear = new Color();
  renderer.getClearColor(prevClear);
  const prevAlpha = renderer.getClearAlpha();
  const prevAuto = renderer.autoClear;
  const prevShadow = renderer.shadowMap.enabled;
  renderer.shadowMap.enabled = false;
  renderer.autoClear = true;
  try {
    for (const [pass, rt] of [[0, rtAlbedo], [1, rtNormal]] as const) {
      for (const m of bakeMats) m.uniforms.uPass.value = pass;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, false);
      renderer.render(scene, cam);
    }
  } finally {
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.autoClear = prevAuto;
    renderer.shadowMap.enabled = prevShadow;
    for (const m of bakeMats) m.dispose();
    for (const im of meshes) im.dispose();
  }
  return {
    albedo: rtAlbedo.texture, normal: rtNormal.texture, grid, frame, radius, center,
    dispose() { rtAlbedo.dispose(); rtNormal.dispose(); },
  };
}
