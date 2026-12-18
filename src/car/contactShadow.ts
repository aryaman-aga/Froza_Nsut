/**
 * Soft contact shadow under the car: a ground-aligned quad with a blurred rounded-rectangle alpha that
 * darkens the road where skylight can't reach under the body. It sits on the ground below the car
 * (road deck or terrain), follows the ground's slope and fades out when the car is in the air.
 * Owner: Task 11.
 */
import {
  DataTexture, DoubleSide, LinearFilter, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, RGBAFormat, UnsignedByteType,
  Vector3, type Quaternion, type Scene,
} from 'three';
import type { GroundSample, World } from '../core/contracts';
import { clamp, smoothstep } from '../core/math';

/** Rounded-rectangle soft mask (alpha), size w×h texels; core = fraction of the quad that is the car footprint. */
function makeMask(w: number, h: number): DataTexture {
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      // -1..1 across the quad.
      const x = ((i + 0.5) / w) * 2 - 1, y = ((j + 0.5) / h) * 2 - 1;
      // Signed distance to a rounded rectangle (half extents 0.62 × 0.78 of the quad, corner radius 0.25).
      const qx = Math.abs(x) - 0.62 + 0.25, qy = Math.abs(y) - 0.78 + 0.25;
      const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
      const d = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - 0.25;
      // Dark core, soft penumbra; a little darker under the axles' centre line.
      let a = 1 - smoothstep(-0.32, 0.36, d);
      a = Math.pow(a, 1.6);
      const o = (j * w + i) * 4;
      data[o] = data[o + 1] = data[o + 2] = 0;
      data[o + 3] = Math.round(clamp(a, 0, 1) * 255);
    }
  }
  const t = new DataTexture(data, w, h, RGBAFormat, UnsignedByteType);
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

const UP = new Vector3(0, 1, 0);
const vN = new Vector3();
const vF = new Vector3();
const vR = new Vector3();
const m4 = new Matrix4();

export class ContactShadow {
  readonly mesh: Mesh;
  private readonly material: MeshBasicMaterial;
  private readonly sample: GroundSample = { height: 0, nx: 0, ny: 1, nz: 0, surface: 0 as GroundSample['surface'], onRoad: false, onBridge: false, waterDepth: 0 };
  /** Base darkness at the centre (0..1). */
  strength = 0.82;

  constructor(width = 2.55, length = 5.35) {
    const geo = new PlaneGeometry(width, length, 1, 1);
    geo.rotateX(-Math.PI / 2); // lie in XZ, facing +Y; plane's local +Z = car forward
    this.material = new MeshBasicMaterial({
      name: 'CarContactShadow', color: 0x000000, map: makeMask(64, 128), transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, side: DoubleSide, toneMapped: false, fog: false,
    });
    this.mesh = new Mesh(geo, this.material);
    this.mesh.name = 'car.contactShadow';
    this.mesh.renderOrder = 1;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = true;
    this.mesh.matrixAutoUpdate = false;
  }

  addTo(scene: Scene) { scene.add(this.mesh); }

  /** Place under the car at `pos` (model origin, ground level at rest) facing `quat`'s forward. */
  update(world: World | null, pos: Vector3, quat: Quaternion) {
    let h = pos.y, nx = 0, ny = 1, nz = 0;
    if (world) {
      try {
        world.groundAt(pos.x, pos.z, pos.y + 0.6, this.sample);
        if (Number.isFinite(this.sample.height)) { h = this.sample.height; nx = this.sample.nx; ny = this.sample.ny; nz = this.sample.nz; }
      } catch { /* keep the car's own height */ }
    }
    const air = Math.max(0, pos.y - h);
    const fade = 1 - smoothstep(0.05, 0.9, air);
    this.material.opacity = this.strength * fade;
    this.mesh.visible = fade > 0.01 && Number.isFinite(h);
    if (!this.mesh.visible) return;
    vN.set(nx, ny, nz);
    if (vN.lengthSq() < 1e-6) vN.copy(UP);
    vN.normalize();
    vF.set(0, 0, 1).applyQuaternion(quat);
    vF.addScaledVector(vN, -vF.dot(vN));
    if (vF.lengthSq() < 1e-6) vF.set(0, 0, 1);
    vF.normalize();
    vR.crossVectors(vN, vF); // = +X (left) of a frame with Y = normal, Z = forward
    m4.makeBasis(vR, vN, vF);
    m4.setPosition(pos.x, h + 0.015, pos.z);
    this.mesh.matrix.copy(m4);
    this.mesh.matrixWorldNeedsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.map?.dispose();
    this.material.dispose();
  }
}
