/**
 * Cascaded shadow maps for the sun (plan Task 7).
 *
 * One DirectionalLight per cascade, each with its own shadow map, rendered by three's shadow pass (so instancing,
 * alpha-tested foliage and customDepthMaterial work as usual, and casters are frustum-culled per cascade).
 * Light 0 carries the sun's intensity (it is Environment.sunLight); the others have intensity 0 and only provide
 * shadow maps. Patched materials (environment.ts) pick and blend cascades by view depth and apply light 0 once;
 * unpatched lit materials still get the right sunlight, with cascade 0's shadow only.
 *
 * Cascades are fitted to bounding spheres of view-frustum slices (size independent of camera rotation; the FOV and
 * aspect are quantised so zooming doesn't change texel sizes) and snapped to the shadow-map texel grid in light
 * space, so shadows don't shimmer. The far cascades re-render every other frame (alternating), the near ones every
 * frame; a cascade's light only moves on frames its map re-renders, so lookups always match their map.
 * Owner: Task 7.
 */
import { Color, DirectionalLight, Group, MathUtils, Vector3, type IUniform, type Object3D, type PerspectiveCamera } from 'three';

export interface CascadeOptions {
  cascades: number;
  mapSize: number;
  distance: number;
}

export const MAX_CASCADES = 4;
const LAMBDA = 0.86;
const SPLIT_NEAR = 3;
const CASTER_MARGIN = 260;

const _x = new Vector3(), _y = new Vector3(), _z = new Vector3(), _c = new Vector3(), _up = new Vector3();

/** Practical split scheme (log/uniform blend). Returns the far distance of each cascade. */
export function cascadeSplits(n: number, near: number, far: number, out: number[] = []): number[] {
  out.length = 0;
  const n0 = Math.max(near, SPLIT_NEAR);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const log = n0 * Math.pow(far / n0, t);
    const uni = n0 + (far - n0) * t;
    out.push(i === n ? far : LAMBDA * log + (1 - LAMBDA) * uni);
  }
  return out;
}

/** Bounding sphere of a perspective frustum slice [n, f]: centre distance along the view axis and radius. */
export function sliceSphere(n: number, f: number, fovDeg: number, aspect: number): { z: number; r: number } {
  const t = Math.tan(MathUtils.degToRad(fovDeg) * 0.5);
  const k = t * t * (1 + aspect * aspect);
  const z = Math.min(f, 0.5 * (n + f) * (1 + k));
  const r = Math.sqrt((f - z) * (f - z) + f * f * k);
  return { z, r };
}

export class CascadedShadows {
  readonly group = new Group();
  lights: DirectionalLight[] = [];
  /** View-space far distance of each cascade (shader: twCsmFar) and its blend band (twCsmBand). */
  readonly far: IUniform<number[]> = { value: [0, 0, 0, 0] };
  readonly band: IUniform<number[]> = { value: [0, 0, 0, 0] };
  private opts: CascadeOptions = { cascades: 0, mapSize: 0, distance: 0 };
  private readonly sunDir = new Vector3(0.5, 0.5, 0.5).normalize();
  private readonly sunColor = new Color(1, 1, 1);
  private sunIntensity = 1;
  private shadowIntensity = 1;
  private splits: number[] = [];
  private frame = 0;
  private forceAll = true;

  constructor(parent: Object3D, opts: CascadeOptions) {
    this.group.name = 'sun-cascades';
    parent.add(this.group);
    this.configure(opts);
  }

  /** The sun light (cascade 0). */
  get sun(): DirectionalLight { return this.lights[0]; }

  configure(opts: CascadeOptions) {
    const n = MathUtils.clamp(Math.round(opts.cascades), 1, MAX_CASCADES);
    const o = { cascades: n, mapSize: Math.max(256, Math.round(opts.mapSize)), distance: Math.max(30, opts.distance) };
    if (o.cascades !== this.opts.cascades || o.mapSize !== this.opts.mapSize) {
      // Keep light 0 (other systems hold a reference to it as Environment.sunLight); rebuild the rest.
      const keep = this.lights[0];
      for (let i = this.lights.length - 1; i >= 0; i--) {
        const l = this.lights[i];
        if (i > 0 || o.mapSize !== this.opts.mapSize) { l.shadow.map?.dispose(); l.shadow.map = null; }
        if (i > 0) { this.group.remove(l, l.target); l.dispose(); }
      }
      this.lights = [];
      for (let i = 0; i < n; i++) {
        const l = i === 0 && keep ? keep : new DirectionalLight(0xffffff, 0);
        l.name = i === 0 ? 'sun' : `sun-cascade-${i}`;
        l.castShadow = true;
        l.shadow.mapSize.set(o.mapSize, o.mapSize);
        l.shadow.autoUpdate = false;
        l.shadow.needsUpdate = true;
        l.shadow.camera.near = 0.5;
        if (!l.parent) this.group.add(l, l.target);
        this.lights.push(l);
      }
    }
    this.opts = o;
    this.applySun();
    this.forceAll = true;
  }

  setSun(dir: Vector3, color: Color, intensity: number, shadowIntensity = 1) {
    this.sunDir.copy(dir).normalize();
    this.sunColor.copy(color);
    this.sunIntensity = intensity;
    this.shadowIntensity = shadowIntensity;
    this.applySun();
    this.forceAll = true;
  }

  private applySun() {
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      l.color.copy(this.sunColor);
      l.intensity = i === 0 ? this.sunIntensity : 0;
      l.shadow.intensity = this.shadowIntensity;
      // A sun near the zenith needs another up vector for the light basis.
      l.shadow.camera.up.set(0, 1, 0);
      if (Math.abs(this.sunDir.y) > 0.99) l.shadow.camera.up.set(0, 0, 1);
    }
  }

  /** Re-fit cascades to the camera; call once per frame before rendering. */
  update(camera: PerspectiveCamera) {
    const n = this.lights.length;
    const dist = Math.min(this.opts.distance, camera.far * 0.95);
    cascadeSplits(n, camera.near, dist, this.splits);
    const far = this.far.value, band = this.band.value;
    for (let i = 0; i < MAX_CASCADES; i++) { far[i] = 0; band[i] = 0; }
    // Quantised projection so the sphere radius (and texel size) stays put while FOV/aspect animate.
    const fovQ = Math.ceil(camera.fov / 4) * 4;
    const aspQ = Math.ceil(camera.aspect * 8) / 8;
    _up.copy(this.lights[0].shadow.camera.up);
    _z.copy(this.sunDir);
    _x.crossVectors(_up, _z).normalize();
    _y.crossVectors(_z, _x);
    const f = this.frame++;
    for (let i = 0; i < n; i++) {
      const fi = this.splits[i];
      const ni = i === 0 ? camera.near : this.splits[i - 1] - band[i - 1];
      far[i] = fi;
      band[i] = (fi - (i === 0 ? camera.near : this.splits[i - 1])) * (i === n - 1 ? 0.22 : 0.12);
      // Near cascades every frame; with 3+ cascades the far ones alternate (cascade 2 on even frames, 3 on odd).
      const due = this.forceAll || i < 2 || n < 3 || (n === 3 ? (f & 1) === 0 : (f & 1) === (i & 1 ? 1 : 0));
      if (!due) continue;
      const { z, r: r0 } = sliceSphere(ni, fi, fovQ, aspQ);
      const light = this.lights[i];
      const size = this.opts.mapSize;
      const r = r0 * (1 + 2 / size);
      const texel = (2 * r) / size;
      // Sphere centre in world space, then snapped to the texel grid in light space.
      _c.set(0, 0, -z).applyMatrix4(camera.matrixWorld);
      const lx = Math.round(_c.dot(_x) / texel) * texel;
      const ly = Math.round(_c.dot(_y) / texel) * texel;
      const lz = _c.dot(_z);
      _c.copy(_x).multiplyScalar(lx).addScaledVector(_y, ly).addScaledVector(_z, lz);
      light.target.position.copy(_c);
      light.position.copy(_c).addScaledVector(_z, r + CASTER_MARGIN);
      light.target.updateMatrixWorld();
      light.updateMatrixWorld();
      const cam = light.shadow.camera;
      cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
      cam.near = 0.5;
      cam.far = 2 * r + CASTER_MARGIN + 1;
      cam.updateProjectionMatrix();
      const depthRange = cam.far - cam.near;
      light.shadow.normalBias = texel * 1.4;
      light.shadow.bias = -(texel * 0.5 + 0.02) / depthRange;
      light.shadow.radius = i === 0 ? 2.2 : 1.6;
      light.shadow.needsUpdate = true;
    }
    this.forceAll = false;
  }

  /** Re-render every cascade next frame (teleports, lighting changes). */
  invalidate() { this.forceAll = true; }

  dispose() {
    for (const l of this.lights) { l.shadow.map?.dispose(); l.dispose(); }
    this.group.removeFromParent();
    this.lights = [];
  }
}
