/**
 * Local reflection probe for the car: a cube render target at the car's centre, one face rendered per frame
 * (the car itself hidden, shadow maps not re-rendered), converted to PMREM by three.js after each full cube.
 * The paint, glass and chrome reflect the road, trees and buildings around the car instead of only the sky.
 * Stops updating while the car stands still (after a full cube); `refresh()` forces a full update
 * (lighting change). Owner: Task 11.
 */
import {
  HalfFloatType, LinearFilter, PerspectiveCamera, Vector3, WebGLCubeRenderTarget,
  type Object3D, type Scene, type Texture, type WebGLRenderer,
} from 'three';

const DIRS: [number, number, number, number, number, number][] = [
  // look direction, up (WebGL cube convention, as three's CubeCamera)
  [1, 0, 0, 0, 1, 0],
  [-1, 0, 0, 0, 1, 0],
  [0, 1, 0, 0, 0, -1],
  [0, -1, 0, 0, 0, 1],
  [0, 0, 1, 0, 1, 0],
  [0, 0, -1, 0, 1, 0],
];

export class CarProbe {
  readonly target: WebGLCubeRenderTarget;
  private readonly cams: PerspectiveCamera[] = [];
  private face = 0;
  private pending = 6;                 // faces still needed for a complete fresh cube
  private readonly lastPos = new Vector3(Infinity, 0, 0);
  private readonly tmp = new Vector3();

  constructor(readonly size: number, near = 0.3, far = 1500) {
    this.target = new WebGLCubeRenderTarget(size, { type: HalfFloatType, generateMipmaps: false, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: true });
    this.target.texture.name = 'CarProbe';
    for (const d of DIRS) {
      const c = new PerspectiveCamera(90, 1, near, far);
      c.up.set(d[3], d[4], d[5]);
      c.lookAt(d[0], d[1], d[2]);
      c.updateMatrixWorld();
      this.cams.push(c);
    }
  }

  get texture(): Texture { return this.target.texture; }

  /** Force a full refresh over the next 6 frames (lighting preset changed, teleport). */
  refresh() { this.pending = 6; }

  /**
   * Render one face from `pos`. `hide` (the car) is made invisible meanwhile. `all` renders all six faces
   * (loading, teleports). Returns true if a face was rendered.
   */
  update(renderer: WebGLRenderer, scene: Scene, pos: Vector3, hide: Object3D | null, all = false): boolean {
    const moved = this.tmp.copy(pos).sub(this.lastPos).lengthSq() > 0.25 * 0.25;
    if (!moved && this.pending <= 0 && !all) return false;
    if (moved && this.pending <= 0) this.pending = 6;
    const prevTarget = renderer.getRenderTarget();
    const prevFace = renderer.getActiveCubeFace();
    const prevMip = renderer.getActiveMipmapLevel();
    const sm = renderer.shadowMap;
    const prevAuto = sm.autoUpdate, prevNeeds = sm.needsUpdate;
    const prevXr = renderer.xr.enabled;
    const prevVisible = hide ? hide.visible : true;
    sm.autoUpdate = false;      // reuse this frame's shadow maps: don't re-render them for the probe
    sm.needsUpdate = false;
    renderer.xr.enabled = false;
    if (hide) hide.visible = false;
    try {
      const n = all ? 6 : 1;
      for (let i = 0; i < n; i++) {
        const cam = this.cams[this.face];
        cam.position.copy(pos);
        cam.updateMatrixWorld();
        renderer.setRenderTarget(this.target, this.face, 0);
        renderer.clear(true, true, false);
        renderer.render(scene, cam);
        this.face = (this.face + 1) % 6;
        this.pending--;
      }
    } finally {
      if (hide) hide.visible = prevVisible;
      sm.autoUpdate = prevAuto;
      sm.needsUpdate = prevNeeds;
      renderer.xr.enabled = prevXr;
      renderer.setRenderTarget(prevTarget, prevFace, prevMip);
    }
    this.lastPos.copy(pos);
    // After each complete cube the PMREM is regenerated (lazily, by three.js, on next use).
    if (this.face === 0 || all) this.target.texture.needsPMREMUpdate = true;
    return true;
  }

  dispose() { this.target.dispose(); }
}
