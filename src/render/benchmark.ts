/**
 * Benchmarks (plan Task 7).
 *  - runStartupBenchmark: ~1 s offscreen render of a synthetic heavy scene (instanced PBR spheres, a 2048² shadow
 *    map, a HalfFloat target) at native resolution, each frame timed to a
 *    1-pixel readback (gl.finish doesn't block on ANGLE Metal). The score is pixel throughput
 *    relative to an M1 Pro (1.0); quality.ts scales it back by native pixels.
 *  - startBenchmark: a fixed camera flight built from world data, split in three equal parts: over Lake Vellen toward
 *    Vellhaven, along the Kaltenjoch pass road at 2 m, along the forest road at 2 m. Records frame time and scale.
 * Owner: Task 7.
 */
import {
  Color, DirectionalLight, HalfFloatType, HemisphereLight, InstancedMesh, Matrix4, Mesh, MeshPhysicalMaterial,
  PerspectiveCamera, PlaneGeometry, PointLight, Scene, SphereGeometry, Vector3, WebGLRenderTarget, type WebGLRenderer,
} from 'three';
import type { BenchmarkResult, BenchmarkRun, Capabilities, GameContext, RenderStats, World } from '../core/contracts';

/**
 * Pixels per millisecond of the synthetic scene on an M1 Pro (16-core GPU). Calibrated on an M2 (8-core GPU),
 * which measured 0.24-0.25 × 1e6 px/ms at 1920×1080 and 0.54-0.58 × 1e6 at 3456×2234 (part of the frame is a fixed
 * cost, so big screens score higher; that matches the game, which is also partly vertex-bound). With this constant
 * the M2 scores ≈ 0.65 at 3456×2234, about its shader throughput relative to an M1 Pro.
 */
export const REF_THROUGHPUT = 0.85e6;
const BENCH_MS = 1000;
const MAX_FRAMES = 40;
const BATCH = 4;

/** Score from measured frame times (ms) at w×h: median pixel throughput / REF_THROUGHPUT. Exported for tests. */
export function scoreFromTimes(times: number[], w: number, h: number): number {
  if (!times.length) return 1;
  const s = [...times].sort((a, b) => a - b);
  const med = Math.max(0.05, s[Math.floor(s.length / 2)]);
  return (w * h) / med / REF_THROUGHPUT;
}

/** ~1 s synthetic GPU test during loading. Returns a relative score (1.0 ≈ M1 Pro class at native resolution). */
export async function runStartupBenchmark(renderer: WebGLRenderer, caps: Capabilities): Promise<number> {
  if (caps.isSoftware) return 0.02;
  const w = Math.max(640, Math.min(3840, caps.nativeWidth || 1920));
  const h = Math.max(360, Math.min(2400, caps.nativeHeight || 1080));
  const rt = new WebGLRenderTarget(w, h, { type: HalfFloatType, depthBuffer: true });
  const scene = new Scene();
  scene.background = new Color(0x8899aa);
  const camera = new PerspectiveCamera(55, w / h, 0.5, 600);
  camera.position.set(0, 14, 40);
  camera.lookAt(0, 0, -30);
  const sphere = new SphereGeometry(1, 24, 12);
  const mat = new MeshPhysicalMaterial({ color: 0xb0a090, roughness: 0.45, metalness: 0.1, clearcoat: 0.6, clearcoatRoughness: 0.2, sheen: 0.5 });
  const N = 40;
  const inst = new InstancedMesh(sphere, mat, N * N);
  const m = new Matrix4();
  for (let i = 0, k = 0; i < N; i++) for (let j = 0; j < N; j++, k++) {
    const sc = 0.8 + ((i * 7 + j * 13) % 5) * 0.15;
    inst.setMatrixAt(k, m.makeScale(sc, sc, sc).setPosition((i - N / 2) * 3, sc, (j - N / 2) * 3 - 20));
  }
  inst.castShadow = inst.receiveShadow = true;
  const ground = new Mesh(new PlaneGeometry(400, 400), new MeshPhysicalMaterial({ color: 0x556644, roughness: 0.9, clearcoat: 0.3 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  const sun = new DirectionalLight(0xffffff, 3);
  sun.position.set(30, 60, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -80; sc.right = sc.top = 80; sc.near = 1; sc.far = 200;
  scene.add(inst, ground, sun, new HemisphereLight(0xbfd4ff, 0x404030, 1));
  for (let i = 0; i < 6; i++) {
    const l = new PointLight(0xffeedd, 40, 60);
    l.position.set(Math.cos(i) * 30, 4, Math.sin(i) * 30 - 20);
    scene.add(l);
  }

  const prev = renderer.getRenderTarget();
  const times: number[] = [];
  // gl.finish() doesn't block on every backend (ANGLE Metal returns at once); a 1-pixel readback does.
  const px = new Uint16Array(4);
  const sync = () => renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, px);
  try {
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera); // compile + warm up
    sync();
    const start = performance.now();
    while (performance.now() - start < BENCH_MS && times.length < MAX_FRAMES) {
      await new Promise((r) => setTimeout(r, 0)); // keep the loading screen responsive
      renderer.setRenderTarget(rt);
      sync(); // drain whatever else is queued (loading screen) so it isn't timed
      const t0 = performance.now();
      for (let k = 0; k < BATCH; k++) { inst.rotation.y += 0.01; renderer.render(scene, camera); }
      sync();
      times.push((performance.now() - t0) / BATCH);
    }
  } finally {
    renderer.setRenderTarget(prev);
    rt.dispose(); sphere.dispose(); mat.dispose(); ground.geometry.dispose(); (ground.material as MeshPhysicalMaterial).dispose();
    sun.shadow.map?.dispose();
    inst.dispose();
  }
  const score = scoreFromTimes(times, w, h);
  console.info(`[benchmark] startup: ${times.length} frames at ${w}×${h}, score ${score.toFixed(2)}`);
  return Number.isFinite(score) && score > 0 ? Math.min(score, 10) : 1;
}

/* ---------------- settings benchmark: camera flight ---------------- */

type Pose = (u: number, pos: Vector3, look: Vector3) => void;
const pt = { x: 0, y: 0, z: 0, tx: 0, tz: 1, bank: 0 };

function roadSegment(world: World, match: RegExp, pickHighest: boolean, length: number): Pose | null {
  const roads = world.roads.roads.filter((r) => match.test(r.name) && r.length > 50);
  if (!roads.length) return null;
  let road = roads[0], sStart = 0;
  if (pickHighest) {
    let best = -Infinity;
    for (const r of roads) for (let i = 0; i < r.s.length; i++) {
      const y = r.samples[i * 4 + 1];
      if (y > best) { best = y; road = r; sStart = r.s[i] - length; }
    }
  } else {
    for (const r of roads) if (r.length > road.length) road = r;
    sStart = road.length / 2 - length / 2;
  }
  sStart = Math.max(0, Math.min(sStart, road.length - length));
  const len = Math.min(length, road.length);
  const id = road.id;
  const net = world.roads;
  return (u, pos, look) => {
    const s = sStart + u * len;
    net.pointAt(id, Math.min(road.length, s + 25), pt);
    look.set(pt.x, pt.y + 1.6, pt.z);
    net.pointAt(id, s, pt);
    pos.set(pt.x, pt.y + 2, pt.z);
  };
}

function lakeFlight(world: World): Pose {
  const sp = world.meta.spawn;
  const lake = world.meta.lakes[0];
  const level = lake ? lake.level : world.heightAt(sp.x, sp.z);
  const x0 = lake ? (lake.bounds[0] + lake.bounds[2]) / 2 + 600 : sp.x + 1200;
  const z0 = lake ? lake.bounds[3] - 150 : sp.z + 1200;
  const x1 = sp.x, z1 = sp.z;
  return (u, pos, look) => {
    const e = u * u * (3 - 2 * u);
    const x = x0 + (x1 - x0) * e * 0.85, z = z0 + (z1 - z0) * e * 0.85;
    pos.set(x, Math.max(level + 30 - 15 * e, world.heightAt(x, z) + 8), z);
    look.set(x1, level + 20, z1);
  };
}

/** The benchmark from settings: a fixed camera flight over the lake and along a road for `seconds`. */
export function startBenchmark(ctx: GameContext, getStats: () => RenderStats, seconds = 60): BenchmarkRun {
  const w = ctx.world;
  const parts: Pose[] = [lakeFlight(w)];
  const pass = roadSegment(w, /pass/i, true, 700);
  const forest = roadSegment(w, /forest|wald/i, false, 500) ?? roadSegment(w, /./, false, 500);
  if (pass) parts.push(pass);
  if (forest) parts.push(forest);
  const cap = Math.ceil(seconds * 250) + 16;
  const frameMs = new Float32Array(cap), scales = new Float32Array(cap), rw = new Float32Array(cap), rh = new Float32Array(cap);
  let n = 0, t = 0, warm = 3;
  const pos = new Vector3(), look = new Vector3();
  const pose = (time: number) => {
    const k = Math.min(parts.length - 1, Math.floor((time / seconds) * parts.length));
    const u = Math.min(1, (time / seconds) * parts.length - k);
    parts[k](u, pos, look);
    ctx.camera.position.copy(pos);
    ctx.camera.lookAt(look);
    ctx.camera.updateMatrixWorld();
    ctx.focus.copy(pos);
  };
  return {
    update(c, ms) {
      if (warm > 0) { warm--; pose(0); return false; } // the first frames carry the mode switch
      t += Math.min(ms, 250) / 1000;
      if (n < cap) {
        const st = getStats();
        frameMs[n] = ms; scales[n] = st.scale; rw[n] = st.renderWidth; rh[n] = st.renderHeight; n++;
      }
      if (t >= seconds) return true;
      pose(t);
      void c;
      return false;
    },
    result(): BenchmarkResult {
      let sum = 0, ss = 0, sw = 0, sh = 0;
      for (let i = 0; i < n; i++) { sum += frameMs[i]; ss += scales[i]; sw += rw[i]; sh += rh[i]; }
      const sorted = Array.from(frameMs.subarray(0, n)).sort((a, b) => a - b);
      const p99 = n ? sorted[Math.min(n - 1, Math.floor(n * 0.99))] : 0;
      const d = Math.max(1, n);
      return {
        seconds: sum / 1000, frames: n, avgFps: sum > 0 ? (n * 1000) / sum : 0, low1Fps: p99 > 0 ? 1000 / p99 : 0,
        avgScale: ss / d, renderWidth: Math.round(sw / d), renderHeight: Math.round(sh / d),
        preset: ctx.quality.id, gpu: ctx.caps.gpu,
      };
    },
  };
}
