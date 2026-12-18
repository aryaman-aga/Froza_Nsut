/**
 * World markers (Task 12): soft emissive light pillars for route starts, speed traps, viewpoints, the GPS
 * waypoint and the next checkpoint gate, plus a low glowing ring that outlines each trigger zone.
 *
 * Two instanced meshes (pillars, rings) share one shader: a MeshBasicMaterial patched to fade with height,
 * towards the silhouette edges (a soft volumetric look) and with distance (invisible when you drive through
 * one, gone beyond ~2.5 km), widening with distance so a far beacon stays a few pixels wide. Colours are HDR
 * (> 1) so bloom picks them up. Both materials go through ctx.env.patchMaterial (aerial perspective and fog).
 * Rebuilt only when the set of markers changes; per frame only a time uniform moves.
 */
import {
  CylinderGeometry, DoubleSide, Group, InstancedMesh, Matrix4, MeshBasicMaterial, Quaternion, Vector3, Color,
  NormalBlending, type IUniform,
} from 'three';
import type { GameContext } from '../core/contracts';

export type MarkerKind = 'route' | 'trap' | 'viewpoint' | 'waypoint' | 'gate' | 'finish';

export interface MarkerSpec { kind: MarkerKind; x: number; y: number; z: number; radius: number; dim?: boolean }

/** Linear HDR colours per kind (also used by the UI for icons, as sRGB hex). */
export const MARKER_COLORS: Record<MarkerKind, { rgb: [number, number, number]; intensity: number; css: string }> = {
  route: { rgb: [1.0, 0.55, 0.16], intensity: 2.6, css: '#ffb347' },
  trap: { rgb: [0.25, 0.62, 1.0], intensity: 2.4, css: '#5cb8ff' },
  viewpoint: { rgb: [0.45, 1.0, 0.72], intensity: 2.0, css: '#7fe8b5' },
  waypoint: { rgb: [0.8, 0.86, 1.0], intensity: 2.2, css: '#e6ecff' },
  gate: { rgb: [1.0, 0.62, 0.2], intensity: 3.2, css: '#ffb347' },
  finish: { rgb: [1.0, 0.92, 0.7], intensity: 3.4, css: '#fff1cc' },
};

const PILLAR_HEIGHT: Record<MarkerKind, number> = { route: 95, trap: 70, viewpoint: 80, waypoint: 120, gate: 16, finish: 22 };
const PILLAR_RADIUS: Record<MarkerKind, number> = { route: 1.7, trap: 1.5, viewpoint: 1.5, waypoint: 2.2, gate: 0.55, finish: 0.7 };
const MAX = 96;

export interface Markers {
  readonly object: Group;
  set(list: readonly MarkerSpec[]): void;
  update(ctx: GameContext): void;
  dispose(): void;
}

function makeMaterial(widen: number, falloff: number, opacity: number, time: IUniform<number>) {
  const m = new MeshBasicMaterial({
    color: 0xffffff, transparent: true, depthWrite: false, side: DoubleSide, blending: NormalBlending, fog: false,
    toneMapped: false,
  });
  m.name = 'marker_pillar';
  const uniforms = {
    uMkTime: time,
    uMkWiden: { value: widen },
    uMkFalloff: { value: falloff },
    uMkOpacity: { value: opacity },
  };
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uMkWiden;
varying float vMkH;
varying float vMkDist;
varying vec3 vMkN;
varying vec3 vMkV;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vMkH = position.y;
vec3 mkOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#ifdef USE_INSTANCING
  mkOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#endif
float mkD = distance(mkOrigin.xz, cameraPosition.xz);
transformed.xz *= mix(1.0, max(1.0, mkD / 320.0), uMkWiden);
vMkDist = smoothstep(5.0, 22.0, mkD) * (1.0 - smoothstep(1900.0, 2700.0, mkD));`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vec3 mkNormal = normal;
#ifdef USE_INSTANCING
  mkNormal = mat3(instanceMatrix) * mkNormal;
#endif
vMkN = normalize(normalMatrix * mkNormal);
vMkV = -mvPosition.xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uMkTime;
uniform float uMkFalloff;
uniform float uMkOpacity;
varying float vMkH;
varying float vMkDist;
varying vec3 vMkN;
varying vec3 vMkV;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float mkEdge = abs(dot(normalize(vMkN), normalize(vMkV)));
float mkH = clamp(vMkH, 0.0, 1.0);
float mkShimmer = 0.88 + 0.12 * sin(mkH * 9.0 - uMkTime * 1.3);
diffuseColor.a *= pow(mkEdge, 1.5) * pow(1.0 - mkH, uMkFalloff) * uMkOpacity * vMkDist * mkShimmer;`);
  };
  m.customProgramCacheKey = () => 'tarnwald-marker-v1';
  return m;
}

export function createMarkers(ctx: Pick<GameContext, 'scene' | 'env'>): Markers {
  const object = new Group();
  object.name = 'gameplay-markers';
  const time: IUniform<number> = { value: 0 };
  // Unit open cylinders, base at y = 0, top at y = 1.
  const geo = new CylinderGeometry(1, 1, 1, 32, 1, true).translate(0, 0.5, 0);
  const pillarMat = makeMaterial(1, 1.35, 0.62, time);
  const ringMat = makeMaterial(0, 2.2, 0.75, time);
  for (const m of [pillarMat, ringMat]) {
    try { ctx.env?.patchMaterial(m, { shadows: false, terrainShadow: false }); } catch { /* fog only, optional */ }
  }
  const pillars = new InstancedMesh(geo, pillarMat, MAX);
  const rings = new InstancedMesh(geo, ringMat, MAX);
  for (const im of [pillars, rings]) {
    im.frustumCulled = false; // the shader widens far pillars; there are only a few dozen instances
    im.castShadow = false;
    im.receiveShadow = false;
    im.count = 0;
    im.renderOrder = 5;
    // Allocate the colour attribute up front so the shader variant (instance colours) never changes.
    im.setColorAt(0, new Color(1, 1, 1));
    object.add(im);
  }
  pillars.name = 'marker-pillars';
  rings.name = 'marker-rings';
  ctx.scene.add(object);

  const m4 = new Matrix4(), q = new Quaternion(), p = new Vector3(), s = new Vector3(), c = new Color();

  return {
    object,
    set(list) {
      let np = 0, nr = 0;
      for (const mk of list) {
        if (np >= MAX) break;
        const col = MARKER_COLORS[mk.kind];
        const k = (mk.dim ? 0.45 : 1) * col.intensity;
        c.setRGB(col.rgb[0] * k, col.rgb[1] * k, col.rgb[2] * k);
        const r = PILLAR_RADIUS[mk.kind], h = PILLAR_HEIGHT[mk.kind];
        p.set(mk.x, mk.y - 0.5, mk.z);
        s.set(r, h, r);
        pillars.setMatrixAt(np, m4.compose(p, q, s));
        pillars.setColorAt(np, c);
        np++;
        if (mk.kind !== 'gate' && mk.kind !== 'finish' && mk.radius > 0 && nr < MAX) {
          p.set(mk.x, mk.y - 0.3, mk.z);
          s.set(mk.radius, 1.1, mk.radius);
          rings.setMatrixAt(nr, m4.compose(p, q, s));
          c.multiplyScalar(0.8);
          rings.setColorAt(nr, c);
          nr++;
        }
      }
      pillars.count = np;
      rings.count = nr;
      pillars.instanceMatrix.needsUpdate = true;
      rings.instanceMatrix.needsUpdate = true;
      if (pillars.instanceColor) pillars.instanceColor.needsUpdate = true;
      if (rings.instanceColor) rings.instanceColor.needsUpdate = true;
    },
    update(c2) {
      time.value = c2.time.now % 1000;
    },
    dispose() {
      ctx.scene.remove(object);
      geo.dispose();
      pillarMat.dispose();
      ringMat.dispose();
      pillars.dispose();
      rings.dispose();
    },
  };
}
