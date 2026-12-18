/**
 * Tarnwald: boot sequence and frame loop. Owner: integrator.
 *
 * Every system module is loaded with a dynamic import and created inside attempt(): if a module fails to
 * load, throws during creation, or later throws in update(), the game carries on with a fallback
 * (src/app/fallbacks.ts) and records the failure in window.__tarnwald.failures.
 *
 * Frame order (architecture §7): input -> fixed-step physics -> car.sync -> camera -> system updates
 * (environment first) -> gameplay/HUD/audio -> prerender -> pipeline.render -> resolution.update.
 */
import { PerspectiveCamera, Scene, Vector3 } from 'three';
import { CARS } from './core/cars';
import type {
  AudioSystem, Autopilot, BenchmarkResult, BenchmarkRun, CameraMode, CameraRig, CarVisual, GameContext, GameSystem,
  Gameplay, Input, InputState, LightingPresetId, PresetId, QualityPreset, RenderPipeline, ResolutionController,
  CarId, CarSpec, TrafficDensity, TrafficSystem,
  TarnwaldDebug, UI, UIDeps, VehicleInput, VehicleSim,
} from './core/contracts';
import { createEventBus } from './core/events';
import { createSettingsStore } from './app/settings';
import { createAssetLoader } from './core/assets';
import * as F from './app/fallbacks';
import { DATA_BASE, DEFAULT_SETTINGS, MAX_FRAME_DT, MAX_PHYSICS_STEPS, PARAMS, PHYSICS_DT, TEST_MODE } from './core/config';

const failures: string[] = [];
const frameWaiters: { frame: number; resolve: () => void }[] = [];
let debugCamera: { p: Vector3; t: Vector3 } | null = null;

const debug: TarnwaldDebug = {
  ready: false,
  error: null,
  failures,
  ctx: null,
  setCamera(x, y, z, tx, ty, tz) { debugCamera = { p: new Vector3(x, y, z), t: new Vector3(tx, ty, tz) }; },
  clearCamera() { debugCamera = null; },
  teleport() { /* set after boot */ },
  setMode() { /* set after boot */ },
  stats: () => null,
  waitFrames(n) {
    const ctx = debug.ctx;
    return new Promise((resolve) => frameWaiters.push({ frame: (ctx?.time.frame ?? 0) + n, resolve }));
  },
  scenarios: {},
  async scenario(name) {
    const fn = debug.scenarios[name];
    if (!fn) throw new Error(`unknown scenario "${name}" (have: ${Object.keys(debug.scenarios).join(', ')})`);
    if (debug.ctx) await fn(debug.ctx);
  },
};
(window as unknown as { __tarnwald: TarnwaldDebug }).__tarnwald = debug;

async function attempt<T>(name: string, make: () => Promise<T> | T, fallback: () => Promise<T> | T): Promise<T> {
  try {
    return await make();
  } catch (e) {
    console.error(`[tarnwald] ${name} failed; using a fallback`, e);
    failures.push(name);
    return await fallback();
  }
}

/** Per-system guarded calls: a system that throws is logged once and then skipped. */
const broken = new Set<string>();
function guard(name: string, fn: () => void) {
  if (broken.has(name)) return;
  try {
    fn();
  } catch (e) {
    broken.add(name);
    failures.push(`${name} (runtime)`);
    console.error(`[tarnwald] ${name} threw during a frame; disabled`, e);
  }
}

/** The physics spec for a car, if its spec exists yet (src/vehicle/spec.ts exports CAR_SPECS from Task 18a). */
async function carSpec(id: CarId): Promise<CarSpec | undefined> {
  try {
    const m = (await import('./vehicle/spec')) as { CAR_SPECS?: Partial<Record<CarId, CarSpec>> };
    return m.CAR_SPECS?.[id];
  } catch {
    return undefined;
  }
}

/** What survives a reload when a new version of the published game goes live (the host's claude.hot API). */
interface HotState { x?: number; z?: number; heading?: number }
type HotApi = { ready?: (start: (d: HotState) => void) => void; snapshot?: (get: () => HotState) => void; data?: HotState };
const hot: HotApi | undefined = (window as unknown as { claude?: { hot?: HotApi } }).claude?.hot;

async function boot(resume: HotState = {}) {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const events = createEventBus();
  const settings = createSettingsStore(events);

  const renderer = await attempt('renderer', async () => (await import('./render/renderer')).createRenderer(canvas), () => F.fallbackRenderer(canvas));
  const caps = await attempt('capabilities', async () => (await import('./render/capabilities')).probeCapabilities(renderer, canvas), () => F.fallbackCaps(renderer, canvas));
  type QualityModule = { PRESETS: Record<PresetId, QualityPreset>; choosePreset: (c: GameContext['caps']) => PresetId };
  const quality = await attempt<QualityModule>('quality', () => import('./render/quality'), () => ({ PRESETS: F.FALLBACK_PRESETS, choosePreset: () => 'medium' as PresetId }));

  const scene = new Scene();
  const camera = new PerspectiveCamera(settings.value.fov, Math.max(1, canvas.clientWidth) / Math.max(1, canvas.clientHeight), 0.1, 40000);
  const ctx: GameContext = {
    canvas, renderer, scene, camera, caps, settings, quality: quality.PRESETS.medium,
    assets: null as never, world: null as never, colliders: null as never, env: null as never,
    events, time: { now: 0, dt: 0, frame: 0, simTime: 0 }, focus: new Vector3(), vehicle: F.emptyVehicleState(), mode: 'loading',
  };
  debug.ctx = ctx;

  // Late-bound references for the UI.
  let pipeline: RenderPipeline | null = null;
  let car: CarVisual | null = null;
  let gameplay: Gameplay | null = null;
  let benchmark: { run: BenchmarkRun; done: (r: BenchmarkResult) => void; prevMode: GameContext['mode'] } | null = null;
  const deps: UIDeps = {
    getStats: () => (pipeline ? pipeline.stats() : F.fallbackPipeline(ctx).stats()),
    runBenchmark: () => new Promise<BenchmarkResult>((resolve, reject) => {
      import('./render/benchmark').then((m) => {
        if (!pipeline) return reject(new Error('renderer not ready'));
        const p = pipeline;
        benchmark = { run: m.startBenchmark(ctx, () => p.stats(), 60), done: resolve, prevMode: ctx.mode };
        ctx.mode = 'benchmark';
      }, reject);
    }),
    paints: () => car?.paints ?? [],
    gameplay: () => gameplay,
  };

  const ui: UI & GameSystem = await attempt('ui', async () => (await import('./ui/ui')).createUI(ctx, deps), () => F.fallbackUI(ctx, deps));
  document.getElementById('boot')?.remove(); // the static loading line in index.html; the UI's loading screen takes over
  const step = (p: number, s: string) => { ui.setLoading(p, s); events.emit('loading:progress', { loaded: p, total: 1, step: s }); };
  step(0.02, 'Checking your graphics');

  try {
    // Startup benchmark runs while data downloads.
    const benchP = TEST_MODE
      ? Promise.resolve(caps.isSoftware ? 0.02 : 1)
      : import('./render/benchmark').then((m) => m.runStartupBenchmark(renderer, caps)).catch(() => (caps.isSoftware ? 0.02 : 1));

    let bytes = { loaded: 0, total: 1 };
    const assets = await createAssetLoader({
      base: DATA_BASE, renderer, getQuality: () => ctx.quality,
      onProgress: (loaded, total) => { bytes = { loaded, total }; ui.setLoading(0.05 + 0.75 * (loaded / Math.max(1, total)), 'Loading the valley', bytes); },
    });
    ctx.assets = assets;

    caps.benchmarkScore = await benchP;
    ctx.quality = pickQuality(quality, settings.value.quality, caps);

    step(0.08, 'Loading the valley');
    ctx.world = await attempt('world', async () => (await import('./world/worldData')).loadWorld(assets), () => F.fallbackWorld());
    ctx.colliders = await attempt('colliders', async () => (await import('./world/colliders')).createColliderWorld(16), () => F.fallbackColliders());

    step(0.3, 'Lighting the sky');
    const lighting = (TEST_MODE && (PARAMS.get('lighting') as LightingPresetId | null)) || settings.value.lighting;
    if (lighting !== settings.value.lighting) (settings.value as { lighting: LightingPresetId }).lighting = lighting;
    ctx.env = await attempt('environment', async () => (await import('./render/environment')).createEnvironment(ctx), () => F.fallbackEnvironment(ctx));
    const pipe = await attempt('pipeline', async () => (await import('./render/pipeline')).createPipeline(ctx), () => F.fallbackPipeline(ctx));
    pipeline = pipe;
    debug.stats = () => pipe.stats();

    const systems: GameSystem[] = [ctx.env];
    const sys = async (name: string, make: () => Promise<GameSystem>, label: string, p: number) => {
      step(p, label);
      const s = await attempt(name, make, () => (name === 'terrain' ? F.fallbackTerrain(ctx) : F.nullSystem(`${name}(fallback)`)));
      systems.push(s);
      return s;
    };
    await sys('terrain', async () => (await import('./world/terrain')).createTerrain(ctx), 'Shaping the mountains', 0.4);
    await sys('roads', async () => (await import('./world/roads')).createRoads(ctx), 'Paving the roads', 0.48);
    await sys('water', async () => (await import('./world/water')).createWater(ctx), 'Filling the lake', 0.54);
    await sys('props', async () => (await import('./world/props')).createProps(ctx), 'Building the villages', 0.6);
    await sys('vegetation', async () => (await import('./vegetation/vegetation')).createVegetation(ctx), 'Growing the forest', 0.68);

    step(0.78, 'Preparing the car');
    const sim: VehicleSim = await attempt('vehicle', async () => {
      const m = await import('./vehicle/sim');
      return m.createVehicleSim(ctx.world, ctx.colliders, await carSpec(settings.value.car));
    }, () => F.fallbackSim(ctx.world));
    ctx.vehicle = sim.state;
    sim.setAssists(settings.value.assists);
    sim.setTransmission(settings.value.transmission);
    const resumed = Number.isFinite(resume.x) && Number.isFinite(resume.z) ? { x: resume.x!, z: resume.z!, heading: Number(resume.heading) || 0 } : null;
    const spawn = parseSpawn(PARAMS.get('spawn')) ?? resumed ?? ctx.world.meta.spawn;
    sim.teleport(spawn.x, spawn.z, spawn.heading);
    hot?.snapshot?.(() => {
      const p = sim.state.position;
      const f = new Vector3(0, 0, 1).applyQuaternion(sim.state.quaternion);
      return { x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10, heading: Math.round(Math.atan2(f.x, f.z) * 1000) / 1000 };
    });

    const carVis = await attempt('car', async () => (await import('./car/carVisual')).createCarVisual(ctx, sim.spec), () => F.fallbackCar(ctx, sim.spec));
    car = carVis;
    carVis.setPaint(settings.value.paint);
    const rig: CameraRig = await attempt('camera', async () => (await import('./camera/cameraRig')).createCameraRig(ctx, carVis), () => F.fallbackCamera(ctx, carVis));
    const input: Input = await attempt('input', async () => (await import('./input/input')).createInput(window), () => F.fallbackInput(window));
    const audio: AudioSystem = await attempt('audio', async () => (await import('./audio/audio')).createAudio(ctx), () => F.fallbackAudio());
    const autopilot: Autopilot = await attempt('autopilot', async () => (await import('./vehicle/autopilot')).createAutopilot(ctx.world), () => F.fallbackAutopilot());
    gameplay = await attempt('gameplay', async () => (await import('./gameplay/gameplay')).createGameplay(ctx, sim), () => F.fallbackGameplay());
    const gp = gameplay;
    const resolution: ResolutionController = await attempt('resolution', async () => (await import('./render/resolution')).createResolutionController(ctx, pipe), () => F.fallbackResolution());
    const traffic: TrafficSystem = await attempt('traffic', async () => (await import('./traffic/traffic')).createTraffic(ctx), () => F.fallbackTraffic());
    // Tests run without traffic unless they ask for it (?traffic=light|normal).
    traffic.setDensity(TEST_MODE ? ((PARAMS.get('traffic') as TrafficDensity | null) ?? 'off') : settings.value.traffic);
    for (const s of [carVis, rig, audio, gp, traffic]) systems.push(s);

    step(0.86, 'Drawing the map');
    await attempt('ui.worldReady', () => ui.worldReady(ctx), () => undefined);

    // Size, DPR and fullscreen changes.
    const resize = () => {
      const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight), dpr = window.devicePixelRatio || 1;
      caps.dpr = dpr;
      caps.nativeWidth = Math.round(w * dpr);
      caps.nativeHeight = Math.round(h * dpr);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      pipe.resize(w, h, dpr);
      resolution.reset();
    };
    window.addEventListener('resize', resize);
    document.addEventListener('fullscreenchange', resize);
    const watchDpr = () => {
      const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      mq.addEventListener('change', () => { resize(); watchDpr(); }, { once: true });
    };
    watchDpr();
    resize();
    const fixedScale = Number(PARAMS.get('scale'));
    if (TEST_MODE && fixedScale > 0) pipe.setRenderScale(fixedScale);
    else if (typeof settings.value.resolution === 'number') pipe.setRenderScale(settings.value.resolution);

    // Compile every shader now (no first-use compiles while driving), then warm up a few frames.
    step(0.92, 'Preparing shaders');
    rig.setMode(settings.value.camera);
    rig.updateRig(ctx, sim.state, input.poll());
    carVis.sync(sim.state, 0);
    try { await renderer.compileAsync(scene, camera); } catch (e) { console.warn('[tarnwald] compileAsync failed', e); }
    for (const s of systems) guard(s.name, () => s.update?.(ctx));
    for (const s of systems) guard(s.name, () => s.prerender?.(ctx));
    guard('pipeline', () => pipe.render(ctx));

    // Settings and state reactions.
    const applyAll = () => {
      for (const s of systems) guard(s.name, () => s.applySettings?.(ctx));
      guard('pipeline', () => pipe.applySettings(ctx));
      guard('resolution', () => resolution.applySettings(ctx));
      ui.applySettings?.(ctx);
    };
    events.on('settings:changed', ({ key }) => {
      const v = settings.value;
      if (key === 'quality') {
        ctx.quality = pickQuality(quality, v.quality, caps);
        events.emit('quality:changed', { preset: ctx.quality.id });
        applyAll();
        resolution.reset();
      } else if (key === 'lighting') {
        ctx.env.setLighting(v.lighting).then(() => { events.emit('lighting:changed', { preset: v.lighting }); applyAll(); }, (e) => console.error(e));
      } else if (key === 'assists') sim.setAssists(v.assists);
      else if (key === 'transmission') sim.setTransmission(v.transmission);
      else if (key === 'paint') {
        carVis.setPaint(v.paint);
        if (v.paintByCar[v.car] !== v.paint) settings.set('paintByCar', { ...v.paintByCar, [v.car]: v.paint });
      } else if (key === 'car') swapCar(v.car);
      else if (key === 'traffic') guard('traffic', () => traffic.setDensity(v.traffic));
      else if (key === 'paintByCar' || key === 'ghost' || key === 'showPerf' || key === 'units') { /* read where used */ }
      else if (key === 'camera') rig.setMode(v.camera);
      else if (key === 'resolution') {
        if (typeof v.resolution === 'number') pipe.setRenderScale(v.resolution);
        resolution.applySettings(ctx);
      } else applyAll();
    });
    const setMode = (m: GameContext['mode']) => {
      const prev = ctx.mode;
      if (prev === m) return;
      ctx.mode = m;
      resolution.reset();
      if (m === 'paused') { ui.openPause(); events.emit('state:pause', {}); }
      if (prev === 'paused' && m !== 'paused') ui.closePause();
      if (m === 'map') { ui.openMap(); events.emit('map:open', {}); }
      if (prev === 'map' && m !== 'map') ui.closeMap();
      if (m === 'photo') { rig.setMode('photo'); ui.setPhotoMode(true); events.emit('photo:enter', {}); }
      if (prev === 'photo' && m !== 'photo') { rig.setMode(settings.value.camera); ui.setPhotoMode(false); }
      if (m === 'garage') { rig.setMode('cinematic'); ui.openGarage?.(); }
      if (prev === 'garage' && m !== 'garage') { ui.closeGarage?.(); rig.setMode(settings.value.camera); }
    };
    // Garage: the car stands still while the camera circles it; a car chosen there is swapped in place.
    let swapping: Promise<void> = Promise.resolve();
    const swapCar = (id: CarId) => {
      swapping = swapping.then(async () => {
        const spec = await carSpec(id);
        if (!spec || !sim.setSpec) {
          events.emit('toast', { text: `The ${CARS[id]?.name ?? id} isn't ready yet`, kind: 'warning' });
          return;
        }
        sim.setSpec(spec);
        sim.setAssists(settings.value.assists);
        sim.setTransmission(settings.value.transmission);
        await carVis.setCar?.(spec);
        audio.setCar?.(spec);
        const paint = settings.value.paintByCar[id] ?? DEFAULT_SETTINGS.paint;
        if (paint !== settings.value.paint) settings.set('paint', paint);
        else carVis.setPaint(paint);
        events.emit('car:changed', { id });
      }).catch((e) => console.error('[tarnwald] car swap failed', e));
    };
    events.on('garage:open', () => { if (ctx.mode === 'paused' || ctx.mode === 'drive') setMode('garage'); });
    events.on('garage:close', () => { if (ctx.mode === 'garage') setMode('drive'); });
    // Timed routes stay clear of new traffic while they run (design addendum).
    events.on('challenge:start', ({ id }) => {
      const r = ctx.world.challenges.routes.find((q) => q.id === id);
      guard('traffic', () => traffic.setRouteClear(r ? r.path : null));
    });
    events.on('challenge:finish', () => guard('traffic', () => traffic.setRouteClear(null)));
    events.on('challenge:fail', () => guard('traffic', () => traffic.setRouteClear(null)));
    events.on('state:resume', () => { if (ctx.mode === 'paused') setMode('drive'); });
    events.on('map:close', () => { if (ctx.mode === 'map') setMode('drive'); });
    events.on('photo:exit', () => { if (ctx.mode === 'photo') setMode('drive'); });
    events.on('camera:mode', ({ mode }) => { if (rig.mode !== mode && mode !== 'photo') rig.setMode(mode as CameraMode); });
    events.on('fasttravel', (e) => { sim.teleport(e.x, e.z, e.heading); guard('traffic', () => traffic.reset()); resolution.reset(); if (ctx.mode === 'map') setMode('drive'); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        audio.suspend();
        if (ctx.mode === 'drive') setMode('paused');
      }
    });

    debug.teleport = (x, z, h) => { sim.teleport(x, z, h); guard('traffic', () => traffic.reset()); resolution.reset(); };
    debug.setMode = setMode;
    Object.assign(debug, { sim, car: carVis, rig, systems, autopilot, gameplay: gp, ui, pipeline: pipe, resolution, input, traffic, swapCar });

    // Title or straight to driving (tests).
    const startDrive = () => {
      ui.hideTitle();
      audio.resume().catch(() => undefined);
      rig.setMode(settings.value.camera);
      setMode('drive');
    };
    step(1, 'Ready');
    if (TEST_MODE) {
      const cm = PARAMS.get('camera') as CameraMode | null;
      ctx.mode = 'drive';
      rig.setMode(cm ?? 'chase');
      ui.hideTitle();
    } else {
      ctx.mode = 'title';
      rig.startFlyover();
      ui.showTitle(startDrive);
    }

    // Frame loop.
    const idle: VehicleInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false };
    let last = performance.now();
    let acc = 0;
    let upsideDown = 0, inWater = 0;
    const tmpUp = new Vector3();
    const frame = (now: number) => {
      requestAnimationFrame(frame);
      const frameMs = now - last;
      last = now;
      const dt = Math.min(Math.max(frameMs / 1000, 0), MAX_FRAME_DT);
      ctx.time.now = now / 1000;
      ctx.time.dt = dt;
      ctx.time.frame++;

      const inp: InputState = input.poll();
      handleActions(inp);

      // Physics.
      const stepping = ctx.mode === 'drive' || ctx.mode === 'title' || ctx.mode === 'benchmark';
      if (stepping) {
        const vin = ctx.mode === 'drive' ? inp : idle;
        acc += dt;
        let n = 0;
        while (acc >= PHYSICS_DT && n < MAX_PHYSICS_STEPS) {
          guard('vehicle', () => sim.step(PHYSICS_DT, vin));
          guard('traffic', () => traffic.collide(sim, PHYSICS_DT));
          acc -= PHYSICS_DT;
          ctx.time.simTime += PHYSICS_DT;
          n++;
        }
        if (n === MAX_PHYSICS_STEPS) acc = 0;
        autoReset(dt);
      }

      guard('car', () => carVis.sync(sim.state, dt));
      guard('camera', () => rig.updateRig(ctx, sim.state, inp));
      if (benchmark) {
        const b = benchmark;
        let done = false;
        guard('benchmark', () => { done = b.run.update(ctx, frameMs); });
        if (done || broken.has('benchmark')) {
          benchmark = null;
          ctx.mode = b.prevMode === 'benchmark' ? 'paused' : b.prevMode;
          b.done(b.run.result());
          resolution.reset();
        }
      }
      if (debugCamera) {
        camera.position.copy(debugCamera.p);
        camera.lookAt(debugCamera.t);
        ctx.focus.copy(camera.position);
      }
      camera.updateMatrixWorld();

      guard('traffic', () => traffic.setGhost(settings.value.ghost ? gp.ghost ?? null : null));
      for (const s of systems) if (s.update) guard(s.name, () => s.update!(ctx));
      if (ctx.mode === 'drive') guard('gameplay', () => gp.updateGameplay(ctx, sim.state));
      guard('ui', () => ui.updateHud(ctx, sim.state));
      guard('ui.update', () => ui.update?.(ctx));
      guard('audio', () => audio.updateAudio(ctx, sim.state, inp));
      for (const s of systems) if (s.prerender) guard(`${s.name}.prerender`, () => s.prerender!(ctx));
      guard('pipeline', () => pipe.render(ctx));
      guard('resolution', () => resolution.update(frameMs));

      if (!debug.ready && ctx.time.frame > 2) debug.ready = true;
      for (let i = frameWaiters.length - 1; i >= 0; i--) {
        if (ctx.time.frame >= frameWaiters[i].frame) { frameWaiters[i].resolve(); frameWaiters.splice(i, 1); }
      }
    };

    function handleActions(inp: InputState) {
      if (ctx.mode === 'drive') {
        if (inp.reset) { sim.resetToRoad(); resolution.reset(); }
        if (inp.camera) { rig.cycle(); events.emit('camera:mode', { mode: rig.mode }); }
        if (inp.map) setMode('map');
        else if (inp.pause) setMode('paused');
        else if (inp.photo) setMode('photo');
      } else if (ctx.mode === 'paused') {
        if (inp.pause) setMode('drive');
      } else if (ctx.mode === 'map') {
        if (inp.map || inp.pause) setMode('drive');
      } else if (ctx.mode === 'photo') {
        if (inp.photo || inp.pause) setMode('drive');
      } else if (ctx.mode === 'garage') {
        if (inp.pause) setMode('drive');
      }
      if (inp.perf) settings.set('showPerf', !settings.value.showPerf);
    }

    /** Automatic reset after 3 s upside down or 2 s in water deeper than the car can wade (Review Focus 3). */
    function autoReset(dt: number) {
      if (ctx.mode !== 'drive') return;
      tmpUp.set(0, 1, 0).applyQuaternion(sim.state.quaternion);
      upsideDown = tmpUp.y < 0.25 && sim.state.speed < 3 ? upsideDown + dt : 0;
      inWater = sim.state.inWater ? inWater + dt : 0;
      if (upsideDown > 3 || inWater > 2) {
        sim.resetToRoad();
        upsideDown = inWater = 0;
        events.emit('toast', { text: 'Back on the road', kind: 'info' });
      }
    }

    requestAnimationFrame((t) => { last = t; requestAnimationFrame(frame); });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    debug.error = msg;
    console.error('[tarnwald] boot failed', e);
    ui.showError(`Tarnwald couldn't start: ${msg}`, () => location.reload());
  }
}

function pickQuality(q: { PRESETS: Record<PresetId, QualityPreset>; choosePreset: (c: GameContext['caps']) => PresetId }, setting: PresetId | 'auto', caps: GameContext['caps']): QualityPreset {
  const forced = TEST_MODE ? (PARAMS.get('preset') as PresetId | null) : null;
  const id: PresetId = forced && q.PRESETS[forced] ? forced : setting === 'auto' ? q.choosePreset(caps) : setting;
  return q.PRESETS[id] ?? q.PRESETS.medium;
}

function parseSpawn(s: string | null): { x: number; z: number; heading: number } | null {
  if (!s) return null;
  const [x, z, h] = s.split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(z) ? { x, z, heading: Number.isFinite(h) ? h : 0 } : null;
}

const start = (resume: HotState = {}) => boot(resume ?? {}).catch((e) => {
  debug.error = String(e);
  console.error(e);
});
if (hot?.ready) hot.ready(start);
else start(hot?.data ?? {});
