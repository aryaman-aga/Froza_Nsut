/**
 * The Ravelle GT on screen: loads the car model (or a procedural stand-in with the same node names), puts it
 * where the physics says it is, animates wheels (steer, suspension, spin) and the steering wheel, drives the
 * lamps and the digital cluster, paints it, gives it a local reflection probe and a soft contact shadow.
 *
 * Smooth motion: physics runs at 240 Hz while frames come at the display's rate. sync() mirrors main.ts's
 * fixed-step accumulator to know how far the frame's real time is ahead of the last physics step (< 1 step)
 * and extrapolates the pose (velocity, angular velocity estimated from successive physics poses) and the
 * wheel spin by that much: no stepping jitter at 60/120/144 Hz, no added latency.
 *
 * Node conventions (architecture §6, plan Task 5): Wheel_XX pivots turn about local +Y by -steerAngle and
 * move along Y with the suspension; Wheel_XX_Spin turns about local +X (+ = rolling forward); SteeringWheel
 * turns about its local +Z by steer × 4 rad (+ = clockwise for the driver = right).
 *
 * Owner: Task 11.
 */
import { Group, Matrix4, Object3D, Quaternion, Vector3, type Material, type Mesh, type MeshStandardMaterial, type Texture } from 'three';
import type { CameraMode, CarSpec, CarVisual, GameContext, VehicleState } from '../core/contracts';
import { MAX_PHYSICS_STEPS, PHYSICS_DT } from '../core/config';
import { clamp } from '../core/math';
import { applyPaint, createPaintMaterial, isPaintMaterial, paintById, PAINTS, type PaintMaterial } from './paints';
import { createGauges, type Gauges } from './gauges';
import { CarLights } from './lights';
import { CarProbe } from './probe';
import { ContactShadow } from './contactShadow';
import { buildFallbackCar } from './fallbackModel';

export const CAR_ID = 'ravelle_gt';
export const STEERING_WHEEL_RATIO = 4.0; // rad of steering wheel per unit of steer input
const GAUGE_LEVEL = 1.2;
const WHEEL_NAMES = ['FL', 'FR', 'RL', 'RR'] as const;
const NO_SHADOW = new Set(['Glass', 'Lens']);

interface WheelBind { pivot: Object3D | null; spin: Object3D | null; restPos: Vector3; restQuat: Quaternion; spinRest: Quaternion }

export interface CarVisualEx extends CarVisual {
  /** True when the Ravelle GT model is in use (false: procedural stand-in). */
  readonly usingModel: boolean;
  readonly probe: CarProbe | null;
  setViewMode(mode: CameraMode): void;
}

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const qA = new Quaternion();
const qB = new Quaternion();
const vA = new Vector3();
const vProbe = new Vector3();

export async function createCarVisual(ctx: GameContext, spec: CarSpec): Promise<CarVisual> {
  const object = new Group();
  object.name = 'car';

  // 1. Model: the GLB if the manifest lists it, else the procedural stand-in (same node names).
  let model: Object3D | null = null;
  let usingModel = false;
  if (ctx.assets?.manifest?.models?.[CAR_ID]) {
    try {
      const gltf = await ctx.assets.gltf(CAR_ID);
      model = gltf.scene.clone(true);
      usingModel = true;
    } catch (e) {
      console.warn(`[car] ${CAR_ID} failed to load: using the stand-in`, e);
    }
  } else {
    console.warn(`[car] ${CAR_ID} not built yet: using the stand-in`);
  }
  if (!model) model = buildFallbackCar(spec);
  model.name = model.name || CAR_ID;
  object.add(model);

  // 2. Pivots.
  const find = (n: string) => model!.getObjectByName(n) ?? null;
  const wheels: WheelBind[] = WHEEL_NAMES.map((w, i) => {
    const pivot = find(`Wheel_${w}`);
    const spin = find(`Wheel_${w}_Spin`);
    const p = spec.wheelPositions[i];
    return {
      pivot, spin,
      restPos: pivot ? pivot.position.clone() : new Vector3(p[0], p[1], p[2]),
      restQuat: pivot ? pivot.quaternion.clone() : new Quaternion(),
      spinRest: spin ? spin.quaternion.clone() : new Quaternion(),
    };
  });
  const steering = find('SteeringWheel');
  const steeringRest = steering ? steering.quaternion.clone() : new Quaternion();
  const sockets = { cockpit: find('CAM_Cockpit'), hood: find('CAM_Hood'), bumper: find('CAM_Bumper') };
  const missing = [...WHEEL_NAMES.flatMap((w) => [`Wheel_${w}`, `Wheel_${w}_Spin`]), 'SteeringWheel', 'CAM_Cockpit', 'CAM_Hood', 'GaugeScreen']
    .filter((n) => !find(n));
  if (missing.length) console.warn(`[car] model lacks nodes: ${missing.join(', ')}`);

  // 3. Materials.
  const paint: PaintMaterial = createPaintMaterial(ctx.settings?.value?.paint);
  const lights = new CarLights();
  const gauges: Gauges = createGauges();
  let probe: CarProbe | null = null;
  const probeSize = () => Math.max(0, Math.floor(ctx.quality?.carProbeSize ?? 0));
  if (probeSize() > 0 && ctx.renderer) probe = new CarProbe(probeSize());

  const replaced = new Map<Material, Material>();
  const carMaterials = new Set<Material>();
  const gaugeMeshes: Mesh[] = [];
  const gaugeMaterials: MeshStandardMaterial[] = [];
  const convert = (m: Material, meshName: string): Material => {
    let r = replaced.get(m);
    if (r) return r;
    if (m.name === 'Paint' && !isPaintMaterial(m)) {
      const src = m as MeshStandardMaterial;
      if (src.normalMap) { paint.normalMap = src.normalMap; paint.normalScale.copy(src.normalScale); }
      if (src.aoMap) { paint.aoMap = src.aoMap; paint.aoMapIntensity = src.aoMapIntensity; }
      r = paint;
    } else {
      r = m.clone();
      r.name = m.name;
      const s = r as MeshStandardMaterial;
      if (m.name === 'GaugeScreen' && gauges.texture) {
        s.map = null;
        s.color?.setHex(0x000000);
        s.emissive?.setHex(0xffffff);
        s.emissiveMap = gauges.texture;
        s.roughness = 0.18;
        s.metalness = 0;
        gaugeMaterials.push(s);
      }
      if (m.name === 'Glass') glassify(s);
      if (m.name.startsWith('Interior')) s.envMapIntensity = 0.4;
      lights.add(r);
    }
    replaced.set(m, r);
    carMaterials.add(r);
    void meshName;
    return r;
  };
  model.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) mesh.material = mesh.material.map((m) => convert(m, mesh.name));
    else mesh.material = convert(mesh.material, mesh.name);
    const names = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((m) => m.name);
    mesh.castShadow = !names.some((n) => NO_SHADOW.has(n));
    mesh.receiveShadow = true;
    if (names.includes('GaugeScreen')) gaugeMeshes.push(mesh);
  });
  carMaterials.add(paint);
  const setEnvMaps = () => {
    const tex: Texture | null = probe ? probe.texture : null;
    for (const m of carMaterials) {
      const s = m as MeshStandardMaterial;
      if (!('envMap' in s)) continue;
      // Every car material reflects the probe (the interior at reduced intensity); without a probe: the scene's env.
      s.envMap = tex;
      s.needsUpdate = true;
    }
  };
  setEnvMaps();
  for (const m of carMaterials) ctx.env?.patchMaterial?.(m);

  // 4. Contact shadow.
  const contact = new ContactShadow();
  ctx.env?.patchMaterial?.(contact.mesh.material as Material, { fog: false, shadows: false, terrainShadow: false });
  contact.addTo(ctx.scene);

  // Lamp exposure: lamps are display-referred; the post pipeline multiplies by 2^exposure of the sky.
  const applyExposure = () => {
    const realEnv = ctx.env && !/fallback/.test(ctx.env.name ?? '');
    const sky = ctx.assets?.manifest?.sky?.[ctx.settings?.value?.lighting ?? 'golden'];
    const exposure = realEnv && sky ? sky.sun.exposure : 0;
    lights.setExposure(exposure);
    // The cluster: about 1.2× a white surface after exposure (readable, not blooming).
    for (const g of gaugeMaterials) g.emissiveIntensity = GAUGE_LEVEL * Math.pow(2, -exposure);
  };
  applyExposure();

  ctx.scene.add(object);

  // 5. Pose extrapolation state.
  let acc = 0;                 // mirror of main.ts's physics accumulator (s)
  let lastSim = ctx.time?.simTime ?? 0;
  const physPos = new Vector3();
  const physQuat = new Quaternion();
  const omega = new Vector3();  // world angular velocity estimated from successive physics poses
  let havePhys = false;
  let lastState: VehicleState | null = null;
  let viewMode: CameraMode = ctx.settings?.value?.camera ?? 'chase';
  const carInv = new Matrix4();

  const visual: CarVisualEx = {
    name: 'car',
    object,
    sockets,
    paints: PAINTS.map((p) => ({ id: p.id, name: p.name, color: p.color })),
    get usingModel() { return usingModel; },
    get probe() { return probe; },

    setPaint(id: string) {
      applyPaint(paint, paintById(id));
    },

    setViewMode(mode: CameraMode) { viewMode = mode; },

    sync(state: VehicleState, dt: number) {
      lastState = state;
      // How far real time is ahead of the physics state (mirrors main.ts: acc += dt; steps; acc -= steps·DT).
      const sim = ctx.time?.simTime ?? 0;
      const stepping = ctx.mode === 'drive' || ctx.mode === 'title' || ctx.mode === 'benchmark';
      const steps = Math.round((sim - lastSim) / PHYSICS_DT);
      if (stepping) {
        acc += Number.isFinite(dt) ? Math.max(0, dt) : 0;
        acc -= steps * PHYSICS_DT;
        if (steps >= MAX_PHYSICS_STEPS) acc = 0;
        acc = clamp(acc, 0, PHYSICS_DT);
      }
      const p = state.position, q = state.quaternion;
      if (!Number.isFinite(p.x + p.y + p.z + q.x + q.y + q.z + q.w)) return; // keep the last good pose

      // New physics state: estimate the angular velocity from the previous one; detect teleports.
      const dts = sim - lastSim;
      if (havePhys && (dts > 1e-6)) {
        const jumped = physPos.distanceToSquared(p) > 400;
        qA.copy(physQuat).invert();
        qB.copy(q).multiply(qA); // rotation from previous to current (world)
        if (qB.w < 0) { qB.x = -qB.x; qB.y = -qB.y; qB.z = -qB.z; qB.w = -qB.w; }
        const angle = 2 * Math.acos(clamp(qB.w, -1, 1));
        if (jumped || angle > 0.6) {
          omega.set(0, 0, 0);
          if (jumped) probe?.refresh();
        } else {
          const s = Math.sqrt(Math.max(1e-12, 1 - qB.w * qB.w));
          omega.set(qB.x / s, qB.y / s, qB.z / s).multiplyScalar(angle / dts);
          if (angle < 1e-6) omega.set(0, 0, 0);
        }
      }
      if (!havePhys || dts > 1e-6) { physPos.copy(p); physQuat.copy(q); havePhys = true; }
      lastSim = sim;

      // Extrapolated pose at the frame's real time.
      const ahead = stepping ? acc : 0;
      const v = state.velocity;
      object.position.copy(p);
      if (Number.isFinite(v.x + v.y + v.z)) object.position.addScaledVector(v, ahead);
      const w = omega.length();
      if (w > 1e-6 && ahead > 0) {
        qA.setFromAxisAngle(vA.copy(omega).divideScalar(w), w * ahead);
        object.quaternion.multiplyQuaternions(qA, q);
      } else object.quaternion.copy(q);

      // Wheels: steer, suspension, spin.
      for (let i = 0; i < 4; i++) {
        const b = wheels[i], ws = state.wheels[i];
        if (!ws) continue;
        if (b.pivot) {
          const steer = Number.isFinite(ws.steerAngle) ? ws.steerAngle : 0;
          const travel = Number.isFinite(ws.suspensionTravel) ? clamp(ws.suspensionTravel, -0.25, 0.25) : 0;
          b.pivot.position.copy(b.restPos);
          b.pivot.position.y += travel;
          qA.setFromAxisAngle(Y, -steer);
          b.pivot.quaternion.multiplyQuaternions(b.restQuat, qA);
        }
        if (b.spin) {
          let a = Number.isFinite(ws.spinAngle) ? ws.spinAngle : 0;
          if (Number.isFinite(ws.spinRate)) a += ws.spinRate * ahead;
          qA.setFromAxisAngle(X, a % (Math.PI * 2));
          b.spin.quaternion.multiplyQuaternions(b.spinRest, qA);
        }
      }
      if (steering) {
        const s = Number.isFinite(state.steer) ? state.steer : 0;
        qA.setFromAxisAngle(Z, s * STEERING_WHEEL_RATIO);
        steering.quaternion.multiplyQuaternions(steeringRest, qA);
      }
      lights.update(state, dt);
      object.updateMatrixWorld(true);
      carInv.copy(object.matrixWorld).invert();
      paint.userData.paint.uCarInv.value.copy(carInv);
      contact.update(ctx.world ?? null, object.position, object.quaternion);
    },

    update(c: GameContext) {
      if (lastState && gauges.texture) {
        const close = viewMode === 'cockpit' || viewMode === 'hood';
        gauges.update(c.time.now, lastState, c.settings?.value?.units ?? 'kmh', spec.redline, close);
      }
      // Probe: one face per frame while the car moves; skipped when the camera is far from the car.
      if (probe && c.renderer && c.mode !== 'loading') {
        const camDist = c.camera.position.distanceTo(object.position);
        if (camDist < 250) {
          vProbe.set(0, 0.8, 0).applyQuaternion(object.quaternion).add(object.position);
          probe.update(c.renderer, c.scene, vProbe, object);
        }
      }
    },

    applySettings(c: GameContext) {
      // Probe size follows the preset (0 = off: the scene's environment map).
      const want = probeSize();
      if ((probe?.size ?? 0) !== want) {
        probe?.dispose();
        probe = want > 0 && c.renderer ? new CarProbe(want) : null;
        setEnvMaps();
        if (probe) primeProbe();
      } else probe?.refresh();
      applyExposure();
    },

    dispose() {
      object.removeFromParent();
      contact.dispose();
      probe?.dispose();
      gauges.dispose();
      for (const m of carMaterials) m.dispose();
    },
  };

  /** Fill all six faces now (loading, preset changes): never show an empty probe. */
  function primeProbe() {
    if (!probe || !ctx.renderer) return;
    try {
      vProbe.set(0, 0.8, 0).applyQuaternion(object.quaternion).add(object.position);
      probe.update(ctx.renderer, ctx.scene, vProbe, object, true);
    } catch (e) {
      console.warn('[car] probe render failed; using the scene environment', e);
      probe.dispose();
      probe = null;
      setEnvMaps();
    }
  }

  // Initial pose and probe (the car spawns where the physics put it).
  if (ctx.vehicle) visual.sync(ctx.vehicle, 0);
  primeProbe();
  setPaintFromSettings(visual, ctx);
  void gaugeMeshes;
  return visual;
}

function setPaintFromSettings(v: CarVisual, ctx: GameContext) {
  const id = ctx.settings?.value?.paint;
  if (id) v.setPaint(id);
}

/**
 * Glass: reflections are not attenuated by the glass's opacity (as with real glass: the reflection adds on
 * top, only the view through it is tinted). Done by dividing the specular term by alpha before blending.
 */
function glassify(m: MeshStandardMaterial) {
  m.transparent = true;
  m.depthWrite = false;
  m.envMapIntensity = 1.0;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    prev?.call(m, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      'vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;',
      'vec3 outgoingLight = totalDiffuse + totalSpecular / max( diffuseColor.a, 0.05 ) + totalEmissiveRadiance;',
    );
  };
  const prevKey = m.customProgramCacheKey?.bind(m);
  m.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|tarnwald-glass-v1`;
}
