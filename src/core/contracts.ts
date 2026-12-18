/**
 * Shared contracts between Tarnwald's runtime modules.
 * Owner: integrator. Builders read this; they don't edit it (propose changes in their report).
 * See docs/architecture.md for conventions (units, axes, model space, data formats).
 */
import type {
  WebGLRenderer, Scene, PerspectiveCamera, Vector3, Quaternion, Material, DirectionalLight,
  Texture, Object3D, Group, IUniform, Color,
} from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

/* ------------------------------------------------------------------ */
/* Settings, quality, capabilities                                     */
/* ------------------------------------------------------------------ */

export type PresetId = 'ultra' | 'high' | 'medium' | 'low';
export type LightingPresetId = 'golden' | 'midday' | 'overcast';
export type CameraMode = 'chase' | 'far' | 'hood' | 'cockpit' | 'cinematic' | 'photo';
export type Units = 'kmh' | 'mph';
/** The five cars (design addendum 2026-12-18; facts in src/core/cars.ts). */
export type CarId = 'ravelle_gt' | 'pica_sprint' | 'varne_touring' | 'gams_4x4' | 'alcina_1600';
export type Drivetrain = 'rwd' | 'fwd' | 'awd';
export type TrafficDensity = 'off' | 'light' | 'normal';

/** Per-preset knobs. Every system reads what it needs from ctx.quality. Defined in src/render/quality.ts. */
export interface QualityPreset {
  id: PresetId;
  /** Shadow map size per cascade, number of cascades and max shadow distance (m). */
  shadowMapSize: number;
  shadowCascades: number;
  shadowDistance: number;
  /** Multiplier on vegetation scatter density (0..1) and distances (m). */
  vegetationDensity: number;
  treeMeshDistance: number;      // full-mesh trees up to here (LOD0+LOD1)
  treeImpostorDistance: number;  // impostors up to here; beyond: canopy shading only
  groundCoverDistance: number;   // grass/ferns/flowers radius around the camera
  propDistance: number;          // small props (posts, signs) culled beyond
  /** Terrain detail: base vertex spacing near the camera (m) and LOD distance scale. */
  terrainBaseSpacing: number;
  terrainLodScale: number;
  /** Max texture dimension loaded/created (px) and anisotropic filtering level. */
  textureMaxSize: number;
  anisotropy: number;
  /** Post-processing. */
  ao: boolean;
  bloom: boolean;
  smaa: boolean;
  /** Water planar reflection resolution as a fraction of the render resolution (0 = off, sky only). */
  waterReflectionScale: number;
  /** Car local reflection probe (cube) on/off and its face size. */
  carProbeSize: number;
  /** Upper bound of the dynamic-resolution scale (fraction of native pixels per axis) for this preset. */
  maxRenderScale: number;
}

export interface Capabilities {
  /** Unmasked renderer string if available (e.g. "ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, ...)"). */
  gpu: string;
  /** 0 = software/very weak, 1 = integrated/entry, 2 = mid/high laptop, 3 = high-end. */
  tier: 0 | 1 | 2 | 3;
  isSoftware: boolean;
  /** Native canvas pixels at the current size (CSS size × devicePixelRatio). */
  nativeWidth: number;
  nativeHeight: number;
  dpr: number;
  /** Measured display refresh rate (Hz), e.g. 60, 120, 144. */
  refreshHz: number;
  maxTextureSize: number;
  colorBufferFloat: boolean;
  floatLinear: boolean;
  clipControl: boolean;
  timerQuery: boolean;
  deviceMemoryGB: number;
  cores: number;
  browser: 'chrome' | 'edge' | 'safari' | 'firefox' | 'other';
  /** Relative GPU throughput from the loading-time benchmark (1.0 ≈ M1 Pro class), if run. */
  benchmarkScore?: number;
}

export interface AssistSettings { abs: boolean; tcs: boolean; esc: boolean; steering: boolean }

export interface Settings {
  quality: PresetId | 'auto';
  /** 'auto' = dynamic resolution; a number = fixed render scale (0.5..1, fraction of native per axis). */
  resolution: 'auto' | number;
  targetFps: 'auto' | 60 | 120 | 144;
  showPerf: boolean;
  lighting: LightingPresetId;
  units: Units;
  assists: AssistSettings;
  transmission: 'auto' | 'manual';
  volume: { master: number; engine: number; effects: number; ambience: number; ui: number };
  paint: string;
  camera: CameraMode;
  fov: number;              // chase-camera base vertical FOV (degrees)
  invertLookY: boolean;
  /** The car being driven (garage). `paint` is this car's paint; `paintByCar` remembers each car's choice. */
  car: CarId;
  paintByCar: Partial<Record<CarId, string>>;
  traffic: TrafficDensity;
  /** Show the best-run ghost car on timed routes. */
  ghost: boolean;
}

export interface SettingsStore {
  readonly value: Readonly<Settings>;
  set<K extends keyof Settings>(key: K, v: Settings[K]): void;
  /** Persist to localStorage (wrapped in try/catch; storage may be unavailable). */
  save(): void;
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

export interface GameEvents {
  'region:enter': { id: string; name: string };
  'challenge:start': { kind: 'route'; id: string; name: string };
  'challenge:checkpoint': { id: string; index: number; total: number; split: number; delta?: number };
  'challenge:finish': { id: string; name: string; time: number; medal: 'gold' | 'silver' | 'bronze' | null; best: number | null; isBest: boolean };
  'challenge:fail': { id: string; reason: string };
  'speedtrap': { id: string; name: string; kmh: number; stars: number; best: number | null; isBest: boolean };
  'viewpoint:discover': { id: string; name: string };
  'toast': { text: string; kind?: 'info' | 'success' | 'warning' };
  'settings:changed': { key: keyof Settings };
  'quality:changed': { preset: PresetId };
  'lighting:changed': { preset: LightingPresetId };
  'state:pause': {};
  'state:resume': {};
  'camera:mode': { mode: CameraMode };
  'map:open': {};
  'map:close': {};
  'photo:enter': {};
  'photo:exit': {};
  'waypoint:set': { x: number; z: number } | null;
  'fasttravel': { id: string; x: number; z: number; heading: number };
  'loading:progress': { loaded: number; total: number; step: string };
  /** The player's car hit a traffic car (impulse in N·s at world x, z). */
  'traffic:contact': { impulse: number; x: number; z: number };
  'garage:open': {};
  'garage:close': {};
  /** The driven car changed (after the garage swap finished). */
  'car:changed': { id: CarId };
}

export interface EventBus {
  on<K extends keyof GameEvents>(type: K, fn: (e: GameEvents[K]) => void): () => void;
  emit<K extends keyof GameEvents>(type: K, e: GameEvents[K]): void;
}

/* ------------------------------------------------------------------ */
/* Assets                                                              */
/* ------------------------------------------------------------------ */

export interface ColliderSpec {
  type: 'cylinder' | 'box';
  radius?: number;            // cylinder
  height?: number;            // cylinder/box height (box: size[1])
  size?: [number, number, number]; // box (w, h, d) in model space
  offset?: [number, number, number];
}

export interface ModelEntry {
  file: string;
  /** If set, the model is this named root-level node inside `file` (kits share materials and textures). */
  node?: string;
  category: 'tree' | 'shrub' | 'groundcover' | 'rock' | 'building' | 'prop' | 'bridge' | 'car' | 'boat';
  lods?: { node: string; maxDistance: number }[];
  impostor?: { albedo: string; normal: string; grid: number; frame: number; radius: number; center: [number, number, number] };
  colliders?: ColliderSpec[];
  bounds?: { min: [number, number, number]; max: [number, number, number] };
  castShadow?: boolean;
  wind?: number;
}

export interface PbrTextureSet { albedo: string; normal: string; arm: string; tile: number }

export interface SkyEntry {
  background: string;
  radiance: string;
  sun: { direction: [number, number, number]; color: [number, number, number]; illuminance: number; exposure: number };
}

export interface Manifest {
  version: number;
  models: Record<string, ModelEntry>;
  terrainLayers: Record<string, PbrTextureSet>;
  roadSurfaces: Record<string, PbrTextureSet>;
  textures: Record<string, string>;
  sky: Partial<Record<LightingPresetId, SkyEntry>>;
  files: Record<string, { bytes: number }>;
  /** Every catalog id (built or not) with its nominal size [w, h, d]: the runtime draws a placeholder box for unbuilt ids. */
  catalog?: Record<string, { size: [number, number, number]; category: ModelEntry['category'] }>;
}

export interface DataImage {
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
  bitDepth: 8 | 16;
  data: Uint8Array | Uint16Array;
  text: Record<string, string>;
}

export interface AssetLoader {
  readonly manifest: Manifest;
  /** URL for a path relative to public/data (e.g. "world/height.png"). */
  url(path: string): string;
  json<T = unknown>(path: string): Promise<T>;
  bytes(path: string): Promise<Uint8Array>;
  /** Exact decode of a data PNG (heightmaps, masks). */
  dataImage(path: string): Promise<DataImage>;
  /** Payload of a container PNG. */
  container(path: string): Promise<Uint8Array>;
  /** Colour/normal texture from .webp/.jpg/.png via createImageBitmap. Respects quality.textureMaxSize. */
  texture(path: string, opts?: { srgb?: boolean; repeat?: boolean; flipY?: boolean; anisotropy?: number }): Promise<Texture>;
  /** Image bitmap (for texture arrays). */
  bitmap(path: string, maxSize?: number): Promise<ImageBitmap>;
  /** GLB model by manifest id (container PNG -> GLTFLoader.parse with meshopt). Cached; returns a shared GLTF. */
  gltf(id: string): Promise<GLTF>;
  /** True if the manifest lists the model/path. */
  has(idOrPath: string): boolean;
  /** Progress over everything requested so far. */
  readonly progress: { loaded: number; total: number };
}

/* ------------------------------------------------------------------ */
/* World (CPU-side data and queries)                                   */
/* ------------------------------------------------------------------ */

export const enum Surface {
  Asphalt = 0, AsphaltOld = 1, Cobble = 2, Gravel = 3, Dirt = 4,
  Grass = 5, ForestFloor = 6, Rock = 7, Scree = 8, Snow = 9, Beach = 10, Field = 11, Water = 12,
}

export type RoadKind = 'asphalt' | 'asphalt_old' | 'cobble' | 'gravel' | 'dirt';

export interface RoadData {
  id: number;
  name: string;
  kind: RoadKind;
  width: number;
  shoulder: number;
  markings: 'none' | 'edges' | 'center_dashed+edges' | 'center_solid+edges';
  /** Flat array of samples: x, y, z, bank (4 numbers per sample). */
  samples: Float32Array;
  /** Cumulative arc length per sample. */
  s: Float32Array;
  length: number;
  bridges: [number, number][];
  barriers: { left: [number, number, string][]; right: [number, number, string][] };
  startNode: number;
  endNode: number;
}

export interface RoadNode { id: number; x: number; y: number; z: number; roads: number[] }

export interface RoadHit {
  road: number;          // road id, -1 if none within search radius
  index: number;         // segment index (between sample index and index+1)
  s: number;             // arc length
  u: number;             // lateral offset (+ right)
  y: number;             // surface height at (s, u)
  bank: number;
  tangentX: number;
  tangentZ: number;
  distance: number;      // |u| distance from centreline
  onRoad: boolean;       // |u| <= width/2 + shoulder
  onBridge: boolean;
  kind: RoadKind | null;
}

export interface RoadNetwork {
  readonly roads: RoadData[];
  readonly nodes: RoadNode[];
  /** Nearest road point within maxDistance (default 60 m). `hint` (from a previous hit) speeds up repeated queries. */
  nearest(x: number, z: number, out: RoadHit, maxDistance?: number, hint?: RoadHit): RoadHit;
  /** Position/tangent at arc length s along road id. */
  pointAt(road: number, s: number, out: { x: number; y: number; z: number; tx: number; tz: number; bank: number }): void;
}

export interface GroundSample {
  height: number;
  nx: number; ny: number; nz: number;
  surface: Surface;
  onRoad: boolean;
  onBridge: boolean;
  /** Water surface height above ground at this point if > 0 (lake/river), else 0. */
  waterDepth: number;
}

export interface Region { id: string; name: string; polygon: [number, number][] }

export interface WorldMeta {
  version: number;
  name: string;
  core: { min: number; size: number; res: number; file: string; hMin: number; hMax: number };
  far: { min: number; size: number; res: number; file: string; hMin: number; hMax: number };
  boundary: number;
  waterLevel: number;
  lakes: { name: string; level: number; bounds: [number, number, number, number] }[];
  rivers: { name: string; points: [number, number, number, number][] }[];
  maps: { res: number; splat0: string; splat1: string; masks: string };
  layers: string[];
  regions: Region[];
  spawn: { x: number; z: number; heading: number };
  roads: string;
  placements: string;
  challenges: string;
  mapImage: string;
}

export interface Placement { asset: string; x: number; y: number; z: number; rotY: number; scale: number; variant?: number }
export interface OrientedPlacement { asset: string; p: [number, number, number]; q: [number, number, number, number]; scale: number }

export interface ChallengeData {
  version: number;
  routes: {
    id: string; name: string; path: [number, number, number][];
    checkpoints: { x: number; y: number; z: number; heading: number; width: number }[];
    start: { x: number; y: number; z: number; heading: number };
    medals: { gold: number; silver: number; bronze: number };
    lengthM: number;
  }[];
  speedTraps: { id: string; name: string; x: number; y: number; z: number; heading: number; radius: number; stars: [number, number, number] }[];
  viewpoints: { id: string; name: string; x: number; y: number; z: number; lookAt: [number, number, number]; radius: number }[];
  fastTravel: { id: string; name: string; x: number; y: number; z: number; heading: number; alwaysUnlocked?: boolean }[];
}

export interface World {
  readonly meta: WorldMeta;
  /** Core heightmap in metres (res×res, row-major, row = z index). */
  readonly heights: Float32Array;
  /** Far heightmap in metres. */
  readonly farHeights: Float32Array;
  /** Raw map images (2048², RGBA8): splat0, splat1, masks. */
  readonly splat0: Uint8Array;
  readonly splat1: Uint8Array;
  readonly masks: Uint8Array;
  readonly roads: RoadNetwork;
  readonly placements: { items: Placement[]; oriented: OrientedPlacement[] };
  readonly challenges: ChallengeData;

  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out: Vector3): Vector3;
  /** Bilinear layer weights (0..1, 8 entries in meta.layers order). */
  layerWeightsAt(x: number, z: number, out: Float32Array): Float32Array;
  /** masks.png channels at (x, z), 0..1: forest, wetness, variation, allowed. */
  maskAt(x: number, z: number, out: Float32Array): Float32Array;
  surfaceAt(x: number, z: number): Surface;
  /** Water depth (m) above terrain at (x, z) if inside a lake/river, else 0. */
  waterDepthAt(x: number, z: number): number;
  /** Highest walkable surface at or below yRef + 0.5 (road decks or terrain). */
  groundAt(x: number, z: number, yRef: number, out: GroundSample, hint?: RoadHit): GroundSample;
  regionAt(x: number, z: number): Region | null;
  /** True if inside the soft boundary. */
  inBounds(x: number, z: number): boolean;
}

/* ------------------------------------------------------------------ */
/* Colliders                                                            */
/* ------------------------------------------------------------------ */

export type Collider =
  | { kind: 'circle'; x: number; z: number; r: number; y0: number; y1: number }
  | { kind: 'box'; x: number; z: number; hx: number; hz: number; rot: number; y0: number; y1: number }
  | { kind: 'segment'; x0: number; z0: number; x1: number; z1: number; r: number; y0: number; y1: number };

export interface ColliderWorld {
  add(c: Collider): number;
  remove(id: number): void;
  /** Calls fn for each collider whose footprint may intersect the circle (x, z, radius). */
  query(x: number, z: number, radius: number, fn: (c: Collider, id: number) => void): void;
  readonly count: number;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

export interface PatchOptions {
  fog?: boolean;            // aerial perspective + height fog (default true)
  shadows?: boolean;        // cascaded shadow receive (default true)
  terrainShadow?: boolean;  // large-scale mountain shadow (default true)
}

export interface Environment extends GameSystem {
  readonly sunLight: DirectionalLight;
  /** Unit vector pointing towards the sun. */
  readonly sunDirection: Vector3;
  readonly sunColor: Color;
  /** Shared uniforms for custom shaders (vegetation wind, water time, etc.). */
  readonly uniforms: {
    uTime: IUniform<number>;
    uWind: IUniform<Vector3>;     // xz = direction × strength, y = gustiness
    uSunDir: IUniform<Vector3>;
    uSunColor: IUniform<Color>;
    uCameraPos: IUniform<Vector3>;
  };
  /** Equirect-derived PMREM environment map (also set as scene.environment). */
  readonly envMap: Texture | null;
  /** Make a material match the world (CSM shadows, aerial perspective, terrain shadow). Idempotent; chains existing onBeforeCompile. */
  patchMaterial(material: Material, opts?: PatchOptions): void;
  /** GLSL snippet + uniforms for custom ShaderMaterials that want the same fog: see render/atmosphere.ts. */
  readonly fogGlsl: { pars: string; apply: string; uniforms: Record<string, IUniform> };
  setLighting(preset: LightingPresetId): Promise<void>;
}

export interface RenderStats {
  fps: number;
  frameMs: number;
  low1Ms: number;           // 99th percentile frame time over the last ~2 s
  renderWidth: number;
  renderHeight: number;
  nativeWidth: number;
  nativeHeight: number;
  scale: number;
  drawCalls: number;
  triangles: number;
  textures: number;
  geometries: number;
  gpu: string;
  preset: PresetId;
}

export interface ResolutionController {
  /** Feed the last frame's duration (ms, from requestAnimationFrame timestamps). Adjusts the pipeline's render scale. */
  update(frameMs: number): void;
  /** Current per-axis scale. */
  readonly scale: number;
  /** Target frame time in ms (from settings.targetFps / caps.refreshHz). */
  readonly targetMs: number;
  /** Forget history (after resize, preset change, teleport, pause). */
  reset(): void;
  applySettings(ctx: GameContext): void;
}

export interface BenchmarkResult {
  seconds: number;
  frames: number;
  avgFps: number;
  low1Fps: number;          // 1 % low
  avgScale: number;         // average per-axis render scale held
  renderWidth: number;      // average render resolution
  renderHeight: number;
  preset: PresetId;
  gpu: string;
}

/** A running benchmark (from settings). main.ts calls update() every frame until it returns true. */
export interface BenchmarkRun {
  /** Sets the camera pose for this frame and records frameMs; returns true when finished. */
  update(ctx: GameContext, frameMs: number): boolean;
  result(): BenchmarkResult;
}

export interface RenderPipeline {
  render(ctx: GameContext): void;
  /** Fraction of native pixels per axis (0.5..1). */
  setRenderScale(scale: number): void;
  readonly renderScale: number;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  stats(): RenderStats;
  applySettings(ctx: GameContext): void;
}

/* ------------------------------------------------------------------ */
/* Systems and context                                                  */
/* ------------------------------------------------------------------ */

export interface GameTime { now: number; dt: number; frame: number; simTime: number }

export interface GameContext {
  canvas: HTMLCanvasElement;
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  caps: Capabilities;
  settings: SettingsStore;
  quality: QualityPreset;
  assets: AssetLoader;
  world: World;
  colliders: ColliderWorld;
  env: Environment;
  events: EventBus;
  time: GameTime;
  /** Streaming centre (usually the camera position). */
  focus: Vector3;
  /** Latest vehicle state (read-only for non-physics systems). */
  vehicle: VehicleState;
  /** App state. */
  mode: 'loading' | 'title' | 'drive' | 'paused' | 'map' | 'photo' | 'benchmark' | 'garage';
}

export interface GameSystem {
  readonly name: string;
  /** Before the main render (e.g. water reflections). */
  prerender?(ctx: GameContext): void;
  /** Once per rendered frame. */
  update?(ctx: GameContext): void;
  /** Settings/quality/lighting changed. */
  applySettings?(ctx: GameContext): void;
  dispose?(): void;
}

/* ------------------------------------------------------------------ */
/* Vehicle                                                              */
/* ------------------------------------------------------------------ */

export interface VehicleInput {
  throttle: number;   // 0..1
  brake: number;      // 0..1
  steer: number;      // -1..1, + = right
  handbrake: number;  // 0..1
  shiftUp: boolean;   // edge-triggered
  shiftDown: boolean; // edge-triggered
}

export interface WheelState {
  /** World-space wheel centre. */
  position: Vector3;
  steerAngle: number;   // radians, + = right
  spinAngle: number;    // radians, accumulated
  spinRate: number;     // rad/s
  compression: number;  // m (0 = fully extended)
  suspensionTravel: number; // m, current length offset used for visuals (+ = wheel moves up)
  contact: boolean;
  surface: Surface;
  slipRatio: number;
  slipAngle: number;    // radians
  load: number;         // N
  skid: number;         // 0..1 visual/audio skid intensity
}

export interface VehicleState {
  /** Body origin (model origin: ground-level centre between axles at rest) in world space. */
  position: Vector3;
  quaternion: Quaternion;
  velocity: Vector3;
  angularVelocity: Vector3;
  speed: number;            // m/s (magnitude)
  forwardSpeed: number;     // m/s along body +Z
  rpm: number;
  gear: number;             // -1 = reverse, 0 = neutral, 1..7
  throttle: number;         // applied 0..1 (after assists)
  brake: number;            // applied 0..1
  steer: number;            // applied -1..1
  wheels: [WheelState, WheelState, WheelState, WheelState]; // FL, FR, RL, RR
  lateralG: number;
  longitudinalG: number;
  onGround: boolean;
  surface: Surface;         // dominant contact surface
  inWater: boolean;
  /** Collision impulse magnitude this step (N·s), 0 if none. */
  impact: number;
  /** Assist activity flags this step. */
  absActive: boolean;
  tcsActive: boolean;
  escActive: boolean;
  /** Distance driven (m) since start. */
  odometer: number;
}

export interface Autopilot {
  /** Steering/throttle/brake to follow `path` (flat x,y,z triples or [x,y,z][]) at up to `maxSpeed` m/s. */
  drive(state: VehicleState, path: Float32Array | [number, number, number][], maxSpeed?: number): VehicleInput;
  /** Arc-length progress (m) along the current path. */
  readonly progress: number;
  reset(): void;
}

export interface CarSpec {
  name: string;
  mass: number;
  wheelbase: number;
  trackFront: number;
  trackRear: number;
  cgHeight: number;
  wheelRadius: number;
  /** Wheel centre positions in model space at rest, FL, FR, RL, RR. */
  wheelPositions: [number, number, number][];
  maxSteer: number;      // radians
  redline: number;
  idleRpm: number;
  gears: number[];       // forward ratios
  reverseRatio: number;
  finalDrive: number;
  /** Which car this is (default 'ravelle_gt'), its drive layout (default 'rwd') and, for 'awd', the front torque share 0..1. */
  id?: CarId;
  drivetrain?: Drivetrain;
  frontTorqueShare?: number;
}

export interface VehicleSim {
  readonly state: VehicleState;
  readonly spec: CarSpec;
  /** Advance by dt (normally 1/240). */
  step(dt: number, input: VehicleInput): void;
  teleport(x: number, z: number, heading: number): void;
  resetToRoad(): void;
  setAssists(a: AssistSettings): void;
  setTransmission(mode: 'auto' | 'manual'): void;
  /** Car-to-car contact: instantaneous impulse (N·s, world space) at a world point. (Task 18a) */
  applyImpulse?(impulse: Vector3, point: Vector3): void;
  /** Contact separation: move the body by (dx, dz) metres, keeping its velocity. (Task 18a) */
  translate?(dx: number, dz: number): void;
  /** Switch to another car in place: keeps position and heading, stops the car, `spec` changes. (Task 18a) */
  setSpec?(spec: CarSpec): void;
}

/* ------------------------------------------------------------------ */
/* Input                                                                */
/* ------------------------------------------------------------------ */

export interface InputState extends VehicleInput {
  /** Edge-triggered actions (true for exactly one poll after the press). */
  reset: boolean;
  camera: boolean;
  map: boolean;
  pause: boolean;
  photo: boolean;
  perf: boolean;
  lookBack: boolean;     // held
  /** Camera look deltas (mouse drag / right stick), radians-ish units per poll. */
  lookX: number;
  lookY: number;
  /** Photo/free camera movement (-1..1). */
  moveX: number;
  moveY: number;
  moveZ: number;
  device: 'keyboard' | 'gamepad';
}

export interface Input {
  poll(): InputState;
  /** Whether a gamepad is connected. */
  readonly gamepad: boolean;
  dispose(): void;
}

/* ------------------------------------------------------------------ */
/* Car visual, camera, audio, gameplay, UI                              */
/* ------------------------------------------------------------------ */

export interface CarVisual extends GameSystem {
  readonly object: Group;
  readonly sockets: { cockpit: Object3D | null; hood: Object3D | null; bumper: Object3D | null };
  sync(state: VehicleState, dt: number): void;
  setPaint(id: string): void;
  readonly paints: { id: string; name: string; color: string }[];
  /** Load and show another car's model in this same object (sockets update; the camera keeps following). (Task 18b) */
  setCar?(spec: CarSpec): Promise<void>;
}

export interface CameraRig extends GameSystem {
  mode: CameraMode;
  setMode(mode: CameraMode): void;
  cycle(): void;
  /** Called every frame after car.sync. */
  updateRig(ctx: GameContext, state: VehicleState, input: InputState): void;
  /** Title-screen flyover path (no car focus). */
  startFlyover(): void;
}

export interface AudioSystem extends GameSystem {
  /** Must be called from a user gesture. */
  resume(): Promise<void>;
  suspend(): void;
  updateAudio(ctx: GameContext, state: VehicleState, input: InputState): void;
  /** Engine sound profile for another car. (Task 18a) */
  setCar?(spec: CarSpec): void;
}

export interface Gameplay extends GameSystem {
  /** Called every frame while driving. */
  updateGameplay(ctx: GameContext, state: VehicleState): void;
  /** GPS route polyline from the car to the waypoint (world xz pairs), or null. */
  readonly gpsRoute: Float32Array | null;
  setWaypoint(x: number, z: number): void;
  clearWaypoint(): void;
  fastTravel(id: string): void;
  readonly progress: {
    routes: Record<string, { best: number | null; medal: string | null; car?: CarId }>;
    speedTraps: Record<string, { best: number | null; stars: number }>;
    viewpoints: Record<string, boolean>;
  };
  /** The active route challenge (for HUD), if any. */
  readonly active: { id: string; name: string; time: number; checkpoint: number; total: number; next: { x: number; y: number; z: number } | null } | null;
  /** The best-run ghost for the active route at the current time, or null. (Task 18b) */
  readonly ghost?: TrafficCarView | null;
}

export interface UIDeps {
  /** Render statistics for the performance overlay. */
  getStats: () => RenderStats;
  /** Run the 60-second benchmark (from settings). Resolves with the result; UI shows it. */
  runBenchmark: () => Promise<BenchmarkResult>;
  /** Paint choices for the settings menu (from the car visual), filled once the car has loaded. */
  paints: () => { id: string; name: string; color: string }[];
  /** Gameplay (null until loaded or if it failed). */
  gameplay: () => Gameplay | null;
}

export interface UI {
  /** Called once when world, gameplay and car are loaded (map image, minimap, region labels). */
  worldReady(ctx: GameContext): Promise<void>;
  setLoading(progress: number, step: string, bytes?: { loaded: number; total: number }): void;
  showError(message: string, retry?: () => void): void;
  showTitle(onDrive: () => void): void;
  hideTitle(): void;
  /** Called every frame while driving. */
  updateHud(ctx: GameContext, state: VehicleState): void;
  openPause(): void;
  closePause(): void;
  openMap(): void;
  closeMap(): void;
  setPhotoMode(on: boolean): void;
  /** Garage panel (car choice and paint) while the camera circles the car. (Task 18b) */
  openGarage?(): void;
  closeGarage?(): void;
  readonly isMenuOpen: boolean;
  dispose(): void;
}

/* ------------------------------------------------------------------ */
/* Cars and traffic (design addendum 2026-12-18)                       */
/* ------------------------------------------------------------------ */

/** Fixed facts about a car (src/core/cars.ts, data in cars.json). */
export interface CarInfo {
  id: CarId;
  name: string;
  /** Garage description, e.g. "Hot hatchback". */
  kind: string;
  drivetrain: Drivetrain;
  /** Body size without mirrors (m), wheel layout (m), mass (kg), peak power (kW), engine cylinders. */
  length: number; width: number; height: number;
  wheelbase: number; trackFront: number; trackRear: number; wheelRadius: number;
  mass: number; powerKw: number; cylinders: number;
  /** Manifest ids of the drivable model and the traffic model (null: never in traffic). */
  model: string;
  trafficModel: string | null;
  /** Share of traffic (0 = never). */
  trafficWeight: number;
}

/** One traffic car as drawn this frame. Pooled: read during the frame, don't keep references. */
export interface TrafficCarView {
  id: number;
  car: CarId;
  /** Paint colour, sRGB hex (0xrrggbb). */
  paint: number;
  /** Model origin (ground, between the axles) and orientation. */
  position: Vector3;
  quaternion: Quaternion;
  speed: number;          // m/s along the car's +Z
  steer: number;          // front wheel angle (rad), + = turning right
  wheelSpin: number;      // accumulated wheel rotation (rad), + = rolling forward
  brake: boolean;
  indicator: -1 | 0 | 1;  // -1 left, 0 off, 1 right
  hazard: boolean;
  headlights: boolean;
  parked: boolean;
}

/** src/traffic/traffic.ts: createTraffic(ctx) (Task 17a). */
export interface TrafficSystem extends GameSystem {
  /** Cars currently simulated (moving and parked). */
  readonly cars: readonly TrafficCarView[];
  setDensity(d: TrafficDensity): void;
  /** While a timed route runs: no traffic spawns on or turns onto roads within 25 m of `path`; cars already on it ahead of the player leave once out of sight. null ends it. */
  setRouteClear(path: [number, number, number][] | null): void;
  /** Contacts between the player's car and traffic. main.ts calls this after every physics step. */
  collide(sim: VehicleSim, dt: number): void;
  /** Show the see-through ghost car at this pose, or hide it (null). */
  setGhost(view: TrafficCarView | null): void;
  /** Remove moving traffic and repopulate around the player (after fast travel or a teleport). */
  reset(): void;
}

/** src/traffic/visuals.ts: createTrafficVisuals(ctx) (Task 17b), used by the traffic system. */
export interface TrafficVisuals {
  /** Draw these cars and the ghost this frame (detail levels by distance to ctx.camera, wheels, lights). */
  sync(ctx: GameContext, cars: readonly TrafficCarView[], ghost: TrafficCarView | null): void;
  applySettings(ctx: GameContext): void;
  /** Draw calls and triangles submitted by traffic last frame (performance overlay and budgets). */
  readonly stats: { cars: number; drawCalls: number; triangles: number };
  dispose(): void;
}

/** window.__tarnwald (debug and headless-test hooks; builders may add fields, never remove). */
export interface TarnwaldDebug {
  ready: boolean;
  error: string | null;
  /** Names of systems that failed to load and run on fallbacks. */
  failures: string[];
  ctx: GameContext | null;
  /** Freeze the camera at a pose (until clearCamera). */
  setCamera(x: number, y: number, z: number, tx: number, ty: number, tz: number): void;
  clearCamera(): void;
  teleport(x: number, z: number, heading: number): void;
  setMode(mode: GameContext['mode']): void;
  stats(): RenderStats | null;
  /** Resolves after n more frames have been rendered. */
  waitFrames(n: number): Promise<void>;
  scenarios: Record<string, (ctx: GameContext) => void | Promise<void>>;
  scenario(name: string): Promise<void>;
  [key: string]: unknown;
}
