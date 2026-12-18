/**
 * Car paints: eight clear-coated finishes on one MeshPhysicalMaterial (switching paint changes uniforms only,
 * never the shader). The base layer gets a view-dependent "flop" (metallic paints darken and pearls shift hue
 * towards grazing angles while the clear coat keeps its own smooth Fresnel reflection) and metallic flakes:
 * a fine normal noise in car space that fades out once a flake is smaller than a pixel (no shimmer at a
 * distance, sparkle in close-ups). Owner: Task 11.
 */
import { Color, Matrix4, MeshPhysicalMaterial, type Material, type WebGLProgramParametersWithUniforms } from 'three';

export interface PaintDef {
  id: string;
  name: string;
  /** Swatch colour for the UI (sRGB hex) and the base colour of the paint. */
  color: string;
  metalness: number;
  roughness: number;
  /** Colour towards grazing angles (sRGB hex) and how far the base colour goes towards it. */
  flop: string;
  flopAmount: number;
  /** Flake normal strength (0 = solid paint). */
  flake: number;
  clearcoatRoughness: number;
}

/** Plan Task 11: id: name. Default alpine_white. */
export const PAINTS: PaintDef[] = [
  { id: 'alpine_white', name: 'Alpine white', color: '#e9eae5', metalness: 0.0, roughness: 0.32, flop: '#cfd2d2', flopAmount: 0.35, flake: 0.0, clearcoatRoughness: 0.03 },
  { id: 'glacier_silver', name: 'Glacier silver', color: '#c3c7cb', metalness: 0.88, roughness: 0.36, flop: '#53585e', flopAmount: 0.75, flake: 0.28, clearcoatRoughness: 0.03 },
  { id: 'graphite', name: 'Graphite', color: '#5b5f64', metalness: 0.82, roughness: 0.38, flop: '#232528', flopAmount: 0.65, flake: 0.26, clearcoatRoughness: 0.03 },
  { id: 'midnight_blue', name: 'Midnight blue', color: '#1d2f60', metalness: 0.72, roughness: 0.36, flop: '#070c1d', flopAmount: 0.65, flake: 0.3, clearcoatRoughness: 0.03 },
  { id: 'rosso_vivo', name: 'Vivid red', color: '#b3121b', metalness: 0.12, roughness: 0.3, flop: '#5e0610', flopAmount: 0.5, flake: 0.08, clearcoatRoughness: 0.03 },
  { id: 'forest_green', name: 'Forest green', color: '#20493a', metalness: 0.7, roughness: 0.38, flop: '#081a12', flopAmount: 0.62, flake: 0.26, clearcoatRoughness: 0.03 },
  { id: 'sunset_orange', name: 'Sunset orange pearl', color: '#e0661f', metalness: 0.45, roughness: 0.32, flop: '#a8191b', flopAmount: 0.7, flake: 0.22, clearcoatRoughness: 0.03 },
  { id: 'obsidian', name: 'Obsidian black', color: '#131417', metalness: 0.6, roughness: 0.32, flop: '#050506', flopAmount: 0.5, flake: 0.3, clearcoatRoughness: 0.025 },
];

export const DEFAULT_PAINT = 'alpine_white';

export function paintById(id: string): PaintDef {
  return PAINTS.find((p) => p.id === id) ?? PAINTS[0];
}

export interface PaintMaterial extends MeshPhysicalMaterial {
  userData: {
    paint: {
      uCarInv: { value: Matrix4 };
      uFlake: { value: number };
      uFlakeScale: { value: number };
      uFlopColor: { value: Color };
      uFlopAmount: { value: number };
    };
    paintId: string;
  };
}

const VERT_PARS = /* glsl */ `
uniform mat4 uCarInv;
varying vec3 vCarPos;
`;
const VERT_MAIN = /* glsl */ `
vCarPos = ( uCarInv * ( modelMatrix * vec4( transformed, 1.0 ) ) ).xyz;
`;
const FRAG_PARS = /* glsl */ `
uniform float uFlake;
uniform float uFlakeScale;
uniform vec3 uFlopColor;
uniform float uFlopAmount;
varying vec3 vCarPos;
vec3 paintHash3( vec3 p ) {
  p = vec3( dot( p, vec3( 127.1, 311.7, 74.7 ) ), dot( p, vec3( 269.5, 183.3, 246.1 ) ), dot( p, vec3( 113.5, 271.9, 124.6 ) ) );
  return fract( sin( p ) * 43758.5453 ) * 2.0 - 1.0;
}
`;
const FRAG_MAIN = /* glsl */ `
{
  // Metallic flakes (~0.4 mm cells in car space); fade once a cell is below about a pixel.
  vec3 fp = vCarPos * uFlakeScale;
  float foot = length( fwidth( fp ) );
  float vis = 1.0 - smoothstep( 0.3, 0.9, foot );
  if ( uFlake > 0.0 && vis > 0.0 ) {
    vec3 h = paintHash3( floor( fp ) );
    normal = normalize( normal + h * ( uFlake * vis ) );
  }
  // Flop: towards grazing angles the base coat darkens (metallics) or shifts hue (pearl).
  float nv = clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 );
  float flop = 1.0 - nv;
  diffuseColor.rgb = mix( diffuseColor.rgb, uFlopColor, uFlopAmount * flop * flop );
}
`;

/** One paint material for the whole car; applyPaint() switches finishes without recompiling. */
export function createPaintMaterial(initial = DEFAULT_PAINT): PaintMaterial {
  const m = new MeshPhysicalMaterial({
    name: 'Paint',
    color: 0xffffff,
    metalness: 0.6,
    roughness: 0.35,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.0,
  }) as PaintMaterial;
  const uniforms = {
    uCarInv: { value: new Matrix4() },
    uFlake: { value: 0 },
    uFlakeScale: { value: 2500 },
    uFlopColor: { value: new Color() },
    uFlopAmount: { value: 0 },
  };
  m.userData.paint = uniforms;
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${FRAG_MAIN}`);
  };
  m.customProgramCacheKey = () => 'tarnwald-paint-v1';
  applyPaint(m, paintById(initial));
  return m;
}

export function applyPaint(m: PaintMaterial, p: PaintDef) {
  m.color.set(p.color);              // sRGB hex -> linear working space
  m.metalness = p.metalness;
  m.roughness = p.roughness;
  m.clearcoat = 1.0;
  m.clearcoatRoughness = p.clearcoatRoughness;
  const u = m.userData.paint;
  u.uFlake.value = p.flake;
  u.uFlopColor.value.set(p.flop);
  u.uFlopAmount.value = p.flopAmount;
  m.userData.paintId = p.id;
}

/** True if the material is one of ours (the paint), so loaders don't replace it twice. */
export const isPaintMaterial = (m: Material): m is PaintMaterial => !!(m as PaintMaterial).userData?.paint;
