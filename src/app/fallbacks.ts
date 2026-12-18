/**
 * Minimal working stand-ins for every system. Two uses:
 *  1. Stub modules (src/<area>/*.ts) start as thin wrappers around these, until their owners replace them.
 *  2. main.ts falls back to these when a real module fails to load or throws during creation,
 *     so one broken system never stops the game from starting.
 * Owner: integrator. Keep them small, allocation-free per frame and dependency-free.
 */
import {
  AmbientLight, BoxGeometry, Color, CylinderGeometry, DirectionalLight, Group, HemisphereLight, Mesh,
  MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion, Vector3, WebGLRenderer, type Material,
  type Scene, type Texture,
} from 'three';
import type {
  AudioSystem, AssistSettings, Autopilot, BenchmarkResult, CameraMode, CameraRig, Capabilities, CarSpec, CarVisual,
  Collider, ColliderWorld, ChallengeData, Environment, GameContext, GameSystem, Gameplay, GroundSample, Input,
  InputState, PresetId, QualityPreset, RenderPipeline, RenderStats, ResolutionController, RoadHit, RoadNetwork,
  TrafficSystem, UI, UIDeps, VehicleInput, VehicleSim, VehicleState, WheelState, World, WorldMeta,
} from '../core/contracts';
import { Surface } from '../core/contracts';
import { clamp, damp, wrapAngle } from '../core/math';

export const nullSystem = (name: string): GameSystem => ({ name });

/* ---------------- render ---------------- */

export function fallbackRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
  const r = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
  r.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  return r;
}

export function fallbackCaps(renderer: WebGLRenderer, canvas: HTMLCanvasElement): Capabilities {
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  const dpr = devicePixelRatio || 1;
  return {
    gpu, tier: /swiftshader|llvmpipe|software/i.test(gpu) ? 0 : 1, isSoftware: /swiftshader|llvmpipe|software/i.test(gpu),
    nativeWidth: Math.round(canvas.clientWidth * dpr), nativeHeight: Math.round(canvas.clientHeight * dpr), dpr,
    refreshHz: 60, maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), colorBufferFloat: !!gl.getExtension('EXT_color_buffer_float'),
    floatLinear: !!gl.getExtension('OES_texture_float_linear'), clipControl: false, timerQuery: false,
    deviceMemoryGB: (navigator as { deviceMemory?: number }).deviceMemory ?? 8, cores: navigator.hardwareConcurrency ?? 4, browser: 'other',
  };
}

const base: QualityPreset = {
  id: 'medium', shadowMapSize: 2048, shadowCascades: 3, shadowDistance: 300, vegetationDensity: 0.7,
  treeMeshDistance: 160, treeImpostorDistance: 1500, groundCoverDistance: 60, propDistance: 400,
  terrainBaseSpacing: 1, terrainLodScale: 1, textureMaxSize: 2048, anisotropy: 8, ao: true, bloom: true, smaa: true,
  waterReflectionScale: 0.5, carProbeSize: 128, maxRenderScale: 1,
};
export const FALLBACK_PRESETS: Record<PresetId, QualityPreset> = {
  ultra: { ...base, id: 'ultra', shadowMapSize: 4096, shadowCascades: 4, shadowDistance: 500, vegetationDensity: 1, treeMeshDistance: 220, treeImpostorDistance: 2500, groundCoverDistance: 90, propDistance: 700, terrainBaseSpacing: 0.5, terrainLodScale: 1.5, textureMaxSize: 4096, anisotropy: 16, waterReflectionScale: 0.75, carProbeSize: 256 },
  high: { ...base, id: 'high', shadowMapSize: 4096, shadowCascades: 4, shadowDistance: 400, vegetationDensity: 0.85, treeMeshDistance: 190, treeImpostorDistance: 2000, groundCoverDistance: 75, propDistance: 550, terrainLodScale: 1.25, anisotropy: 16, waterReflectionScale: 0.6, carProbeSize: 256 },
  medium: base,
  low: { ...base, id: 'low', shadowMapSize: 1024, shadowCascades: 2, shadowDistance: 180, vegetationDensity: 0.45, treeMeshDistance: 110, treeImpostorDistance: 900, groundCoverDistance: 35, propDistance: 250, terrainBaseSpacing: 2, terrainLodScale: 0.75, textureMaxSize: 1024, anisotropy: 4, ao: false, bloom: false, waterReflectionScale: 0, carProbeSize: 0, maxRenderScale: 0.85 },
};

export function fallbackEnvironment(ctx: GameContext): Environment {
  const sun = new DirectionalLight(0xfff1dd, 3);
  sun.position.set(-300, 400, 300);
  const sunDirection = sun.position.clone().normalize();
  const hemi = new HemisphereLight(0xbfd4ff, 0x5a5040, 1.2);
  ctx.scene.add(sun, sun.target, hemi);
  ctx.scene.background = new Color(0x9fb8d6);
  return {
    name: 'env(fallback)', sunLight: sun, sunDirection, sunColor: sun.color, envMap: null,
    uniforms: {
      uTime: { value: 0 }, uWind: { value: new Vector3(1, 0.3, 0) }, uSunDir: { value: sunDirection },
      uSunColor: { value: sun.color }, uCameraPos: { value: new Vector3() },
    },
    patchMaterial(_m: Material) { /* no-op */ },
    fogGlsl: { pars: '', apply: '', uniforms: {} },
    async setLighting() { /* fixed */ },
    update(c) { this.uniforms.uTime.value = c.time.now; this.uniforms.uCameraPos.value.copy(c.camera.position); },
  };
}

export function fallbackPipeline(ctx: GameContext): RenderPipeline {
  let scale = 1;
  let last = performance.now(), fps = 60, ms = 16.7;
  const r = ctx.renderer;
  const size = { w: 1, h: 1, dpr: 1 };
  const apply = () => { r.setPixelRatio(size.dpr * scale); r.setSize(size.w, size.h, false); };
  return {
    get renderScale() { return scale; },
    setRenderScale(s) { scale = clamp(s, 0.25, 1); apply(); },
    resize(w, h, dpr) { size.w = w; size.h = h; size.dpr = dpr; apply(); },
    render(c) {
      const now = performance.now();
      ms = damp(ms, now - last, 5, 0.1); fps = 1000 / ms; last = now;
      r.render(c.scene, c.camera);
    },
    stats(): RenderStats {
      const info = r.info;
      return {
        fps, frameMs: ms, low1Ms: ms, renderWidth: r.domElement.width, renderHeight: r.domElement.height,
        nativeWidth: Math.round(size.w * size.dpr), nativeHeight: Math.round(size.h * size.dpr), scale,
        drawCalls: info.render.calls, triangles: info.render.triangles, textures: info.memory.textures,
        geometries: info.memory.geometries, gpu: ctx.caps.gpu, preset: ctx.quality.id,
      };
    },
    applySettings() { /* nothing */ },
  };
}

export function fallbackResolution(): ResolutionController {
  return { update() {}, scale: 1, targetMs: 1000 / 60, reset() {}, applySettings() {} };
}

export function fallbackBenchmarkResult(ctx: GameContext): BenchmarkResult {
  return { seconds: 0, frames: 0, avgFps: 0, low1Fps: 0, avgScale: 1, renderWidth: 0, renderHeight: 0, preset: ctx.quality.id, gpu: ctx.caps.gpu };
}

/* ---------------- world ---------------- */

const EMPTY_CHALLENGES: ChallengeData = { version: 1, routes: [], speedTraps: [], viewpoints: [], fastTravel: [] };

/** Flat world at y = 0 with no roads (used when world data or worldData.ts is unavailable). */
export function fallbackWorld(): World {
  const meta: WorldMeta = {
    version: 1, name: 'Tarnwald (fallback)',
    core: { min: -4096, size: 8192, res: 2, file: '', hMin: 0, hMax: 0 },
    far: { min: -16384, size: 32768, res: 2, file: '', hMin: 0, hMax: 0 },
    boundary: 3950, waterLevel: -1000, lakes: [], rivers: [],
    maps: { res: 2, splat0: '', splat1: '', masks: '' },
    layers: ['grass', 'forest', 'rock', 'scree', 'snow', 'dirt', 'beach', 'field'],
    regions: [], spawn: { x: 0, z: 0, heading: 0 }, roads: '', placements: '', challenges: '', mapImage: '',
  };
  const roads: RoadNetwork = {
    roads: [], nodes: [],
    nearest(_x, _z, out: RoadHit) {
      out.road = -1; out.index = 0; out.s = 0; out.u = 0; out.y = 0; out.bank = 0; out.tangentX = 0; out.tangentZ = 1;
      out.distance = Infinity; out.onRoad = false; out.onBridge = false; out.kind = null;
      return out;
    },
    pointAt(_r, _s, out) { out.x = 0; out.y = 0; out.z = 0; out.tx = 0; out.tz = 1; out.bank = 0; },
  };
  return {
    meta, heights: new Float32Array(4), farHeights: new Float32Array(4),
    splat0: new Uint8Array(16), splat1: new Uint8Array(16), masks: new Uint8Array(16),
    roads, placements: { items: [], oriented: [] }, challenges: EMPTY_CHALLENGES,
    heightAt: () => 0,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    layerWeightsAt: (_x, _z, out) => { out.fill(0); out[0] = 1; return out; },
    maskAt: (_x, _z, out) => { out.fill(0); out[3] = 1; return out; },
    surfaceAt: () => Surface.Grass,
    waterDepthAt: () => 0,
    groundAt(_x, _z, _y, out: GroundSample) {
      out.height = 0; out.nx = 0; out.ny = 1; out.nz = 0; out.surface = Surface.Asphalt;
      out.onRoad = false; out.onBridge = false; out.waterDepth = 0;
      return out;
    },
    regionAt: () => null,
    inBounds: (x, z) => Math.abs(x) < 3950 && Math.abs(z) < 3950,
  };
}

/** Brute-force collider list (fine for a few hundred). */
export function fallbackColliders(): ColliderWorld {
  const list = new Map<number, Collider>();
  let next = 1;
  return {
    add(c) { list.set(next, c); return next++; },
    remove(id) { list.delete(id); },
    query(x, z, radius, fn) {
      for (const [id, c] of list) {
        const cx = c.kind === 'segment' ? (c.x0 + c.x1) / 2 : c.x;
        const cz = c.kind === 'segment' ? (c.z0 + c.z1) / 2 : c.z;
        const ext = c.kind === 'circle' ? c.r : c.kind === 'box' ? Math.hypot(c.hx, c.hz) : Math.hypot(c.x1 - c.x0, c.z1 - c.z0) / 2 + c.r;
        if (Math.hypot(cx - x, cz - z) <= ext + radius) fn(c, id);
      }
    },
    get count() { return list.size; },
  };
}

/** A big flat ground plane so something is visible. */
export function fallbackTerrain(ctx: GameContext): GameSystem {
  const geo = new PlaneGeometry(8000, 8000, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new MeshStandardMaterial({ color: 0x55663f, roughness: 0.95 });
  ctx.env.patchMaterial(mat);
  const mesh = new Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain(fallback)';
  ctx.scene.add(mesh);
  return { name: 'terrain(fallback)', dispose() { ctx.scene.remove(mesh); geo.dispose(); mat.dispose(); } };
}

/* ---------------- vehicle ---------------- */

function wheel(): WheelState {
  return {
    position: new Vector3(), steerAngle: 0, spinAngle: 0, spinRate: 0, compression: 0, suspensionTravel: 0,
    contact: true, surface: Surface.Asphalt, slipRatio: 0, slipAngle: 0, load: 0, skid: 0,
  };
}

export function emptyVehicleState(): VehicleState {
  return {
    position: new Vector3(), quaternion: new Quaternion(), velocity: new Vector3(), angularVelocity: new Vector3(),
    speed: 0, forwardSpeed: 0, rpm: 900, gear: 1, throttle: 0, brake: 0, steer: 0,
    wheels: [wheel(), wheel(), wheel(), wheel()], lateralG: 0, longitudinalG: 0, onGround: true,
    surface: Surface.Asphalt, inWater: false, impact: 0, absActive: false, tcsActive: false, escActive: false, odometer: 0,
  };
}

export const FALLBACK_SPEC: CarSpec = {
  name: 'Ravelle GT', mass: 1550, wheelbase: 2.62, trackFront: 1.65, trackRear: 1.62, cgHeight: 0.46, wheelRadius: 0.345,
  wheelPositions: [[0.825, 0.345, 1.31], [-0.825, 0.345, 1.31], [0.81, 0.345, -1.31], [-0.81, 0.345, -1.31]],
  maxSteer: 0.6, redline: 7400, idleRpm: 850, gears: [3.4, 2.36, 1.75, 1.36, 1.09, 0.89, 0.74], reverseRatio: 3.2, finalDrive: 3.36,
};

/** Kinematic arcade car on the world's ground: enough to drive around while the real physics is built. */
export function fallbackSim(world: World, spec: CarSpec = FALLBACK_SPEC): VehicleSim {
  const state = emptyVehicleState();
  let heading = 0;
  const g: GroundSample = { height: 0, nx: 0, ny: 1, nz: 0, surface: Surface.Asphalt, onRoad: false, onBridge: false, waterDepth: 0 };
  const up = new Vector3(0, 1, 0);
  const place = () => {
    world.groundAt(state.position.x, state.position.z, state.position.y + 2, g);
    state.position.y = g.height;
    state.quaternion.setFromAxisAngle(up, heading);
  };
  return {
    state, spec,
    step(dt: number, input: VehicleInput) {
      const v = state.forwardSpeed;
      const acc = input.throttle * 7 - input.brake * (v > 0 ? 12 : -6) - v * 0.02 - Math.sign(v) * 0.3;
      state.forwardSpeed = clamp(v + acc * dt, -15, 80);
      if (Math.abs(state.forwardSpeed) < 0.05 && input.throttle === 0) state.forwardSpeed = 0;
      state.steer = damp(state.steer, input.steer, 8, dt);
      heading = wrapAngle(heading - state.steer * 0.6 * state.forwardSpeed / (spec.wheelbase + 0.02 * state.forwardSpeed * state.forwardSpeed) * dt);
      state.position.x += Math.sin(heading) * state.forwardSpeed * dt;
      state.position.z += Math.cos(heading) * state.forwardSpeed * dt;
      place();
      state.speed = Math.abs(state.forwardSpeed);
      state.velocity.set(Math.sin(heading), 0, Math.cos(heading)).multiplyScalar(state.forwardSpeed);
      state.throttle = input.throttle; state.brake = input.brake;
      state.rpm = spec.idleRpm + (state.speed / 80) * (spec.redline - spec.idleRpm);
      state.odometer += state.speed * dt;
      for (const w of state.wheels) { w.spinRate = state.forwardSpeed / spec.wheelRadius; w.spinAngle += w.spinRate * dt; }
      state.wheels[0].steerAngle = state.wheels[1].steerAngle = state.steer * spec.maxSteer;
    },
    teleport(x, z, h) { state.position.set(x, 0, z); heading = h; state.forwardSpeed = 0; state.speed = 0; place(); },
    resetToRoad() {
      const hit = world.roads.nearest(state.position.x, state.position.z, {} as RoadHit, 400);
      if (hit.road >= 0) {
        state.position.x -= (-hit.tangentZ) * hit.u; state.position.z -= hit.tangentX * hit.u;
        heading = Math.atan2(hit.tangentX, hit.tangentZ);
      }
      state.forwardSpeed = 0; place();
    },
    setAssists(_a: AssistSettings) {},
    setTransmission() {},
  };
}

export function fallbackAutopilot(): Autopilot {
  return { drive: () => ({ throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false }), progress: 0, reset() {} };
}

/* ---------------- car, camera ---------------- */

export function fallbackCar(ctx: GameContext, spec: CarSpec = FALLBACK_SPEC): CarVisual {
  const object = new Group();
  object.name = 'car(fallback)';
  const paint = new MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.6, roughness: 0.35 });
  const dark = new MeshStandardMaterial({ color: 0x111111, roughness: 0.8 });
  ctx.env.patchMaterial(paint); ctx.env.patchMaterial(dark);
  const body = new Mesh(new BoxGeometry(1.9, 0.7, 4.5), paint);
  body.position.y = 0.65; body.castShadow = true;
  const cabin = new Mesh(new BoxGeometry(1.6, 0.45, 2.0), paint);
  cabin.position.set(0, 1.2, -0.3); cabin.castShadow = true;
  object.add(body, cabin);
  const wheels: Object3D[] = [];
  for (const p of spec.wheelPositions) {
    const w = new Mesh(new CylinderGeometry(spec.wheelRadius, spec.wheelRadius, 0.28, 20).rotateZ(Math.PI / 2), dark);
    w.position.set(p[0], p[1], p[2]);
    w.castShadow = true;
    object.add(w); wheels.push(w);
  }
  const cockpit = new Object3D(); cockpit.position.set(0.37, 1.06, -0.3);
  const hood = new Object3D(); hood.position.set(0, 1.12, 0.55);
  const bumper = new Object3D(); bumper.position.set(0, 0.45, 2.3);
  object.add(cockpit, hood, bumper);
  ctx.scene.add(object);
  return {
    name: 'car(fallback)', object, sockets: { cockpit, hood, bumper },
    paints: [{ id: 'alpine_white', name: 'Alpine white', color: '#e8e8e4' }],
    setPaint() {},
    sync(state) {
      object.position.copy(state.position);
      object.quaternion.copy(state.quaternion);
      for (let i = 0; i < 4; i++) { wheels[i].rotation.x = state.wheels[i].spinAngle; }
    },
  };
}

export function fallbackCamera(ctx: GameContext, car: CarVisual): CameraRig {
  const tmp = new Vector3(), look = new Vector3();
  let mode: CameraMode = 'chase';
  let fly = false;
  const rig: CameraRig = {
    name: 'camera(fallback)',
    get mode() { return mode; },
    set mode(m) { mode = m; },
    setMode(m) { mode = m; fly = false; },
    cycle() { mode = mode === 'chase' ? 'far' : mode === 'far' ? 'hood' : mode === 'hood' ? 'cockpit' : 'chase'; },
    startFlyover() { fly = true; },
    updateRig(c, state) {
      const cam = c.camera;
      if (fly) {
        const t = c.time.now * 0.03;
        cam.position.set(Math.sin(t) * 120 + state.position.x, state.position.y + 40, Math.cos(t) * 120 + state.position.z);
        cam.lookAt(state.position);
      } else {
        const back = mode === 'far' ? 11 : 7, up = mode === 'far' ? 3.4 : 2.3;
        tmp.set(0, up, -back).applyQuaternion(state.quaternion).add(state.position);
        cam.position.lerp(tmp, mode === 'hood' || mode === 'cockpit' ? 1 : 1 - Math.exp(-8 * c.time.dt));
        if (mode === 'hood' || mode === 'cockpit') {
          const s = mode === 'hood' ? car.sockets.hood : car.sockets.cockpit;
          s?.getWorldPosition(cam.position);
          look.set(0, 0, 20).applyQuaternion(state.quaternion).add(cam.position);
        } else look.copy(state.position).setY(state.position.y + 1.1);
        cam.lookAt(look);
      }
      c.focus.copy(cam.position);
    },
  };
  return rig;
}

/* ---------------- input, audio ---------------- */

export function fallbackInput(target: Window): Input {
  const down = new Set<string>();
  const pressed = new Set<string>();
  const kd = (e: KeyboardEvent) => { if (!down.has(e.code)) pressed.add(e.code); down.add(e.code); };
  const ku = (e: KeyboardEvent) => { down.delete(e.code); };
  target.addEventListener('keydown', kd);
  target.addEventListener('keyup', ku);
  const st: InputState = {
    throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, reset: false, camera: false,
    map: false, pause: false, photo: false, perf: false, lookBack: false, lookX: 0, lookY: 0, moveX: 0, moveY: 0, moveZ: 0, device: 'keyboard',
  };
  const any = (...k: string[]) => k.some((c) => down.has(c));
  const edge = (...k: string[]) => k.some((c) => pressed.has(c));
  return {
    gamepad: false,
    poll() {
      st.throttle = any('KeyW', 'ArrowUp') ? 1 : 0;
      st.brake = any('KeyS', 'ArrowDown') ? 1 : 0;
      st.steer = (any('KeyD', 'ArrowRight') ? 1 : 0) - (any('KeyA', 'ArrowLeft') ? 1 : 0);
      st.handbrake = any('Space') ? 1 : 0;
      st.shiftUp = edge('KeyE'); st.shiftDown = edge('KeyQ');
      st.reset = edge('KeyR'); st.camera = edge('KeyC'); st.map = edge('KeyM'); st.pause = edge('Escape');
      st.photo = edge('KeyP'); st.perf = edge('F3'); st.lookBack = any('KeyB');
      pressed.clear();
      return st;
    },
    dispose() { target.removeEventListener('keydown', kd); target.removeEventListener('keyup', ku); },
  };
}

export function fallbackAudio(): AudioSystem {
  return { name: 'audio(fallback)', async resume() {}, suspend() {}, updateAudio() {} };
}

/* ---------------- gameplay, UI ---------------- */

export function fallbackGameplay(): Gameplay {
  return {
    name: 'gameplay(fallback)', gpsRoute: null, active: null,
    progress: { routes: {}, speedTraps: {}, viewpoints: {} },
    updateGameplay() {}, setWaypoint() {}, clearWaypoint() {}, fastTravel() {},
  };
}

/** Bare DOM UI: loading line, a Drive button, a speed readout. */
export function fallbackUI(ctx: GameContext, _deps: UIDeps): UI & GameSystem {
  const root = document.getElementById('ui') ?? document.body;
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:16px;bottom:16px;font:600 16px/1.4 system-ui,sans-serif;color:#fff;text-shadow:0 1px 3px #000;pointer-events:none';
  root.appendChild(el);
  let btn: HTMLButtonElement | null = null;
  return {
    name: 'ui(fallback)', isMenuOpen: false,
    async worldReady() {},
    setLoading(p, step) { el.textContent = `Loading ${Math.round(p * 100)} % · ${step}`; },
    showError(message, retry) { el.textContent = message; if (retry) { const b = document.createElement('button'); b.textContent = 'Retry'; b.onclick = retry; b.style.pointerEvents = 'auto'; el.appendChild(b); } },
    showTitle(onDrive) {
      el.textContent = 'Tarnwald';
      btn = document.createElement('button');
      btn.textContent = 'Drive';
      btn.style.cssText = 'position:fixed;left:50%;top:60%;transform:translateX(-50%);font:600 20px system-ui;padding:12px 32px;pointer-events:auto';
      btn.onclick = () => onDrive();
      root.appendChild(btn);
    },
    hideTitle() { btn?.remove(); btn = null; },
    updateHud(c, state) { el.textContent = `${Math.round(state.speed * 3.6)} km/h · gear ${state.gear}`; },
    openPause() {}, closePause() {}, openMap() {}, closeMap() {}, setPhotoMode() {},
    dispose() { el.remove(); btn?.remove(); },
  };
}

export type { Scene, Texture };

/** No traffic (Task 17a not loaded). */
export function fallbackTraffic(): TrafficSystem {
  return { name: 'traffic', cars: [], setDensity() {}, setRouteClear() {}, collide() {}, setGhost() {}, reset() {} };
}
