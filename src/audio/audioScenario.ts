/**
 * Offline full-mix render of a scripted drive, for checks without speakers (debug hook audioRender, and
 * `tools/cpu.sh node tests/audio_browser.mjs --render out.wav`). Owner: Task 13.
 *
 * The same AudioGraph as the game runs on an OfflineAudioContext; a synthetic VehicleState follows a fixed
 * script (idle, full throttle in 1st into the limiter, upshift, lift-off, cornering squeal, gravel and a
 * bump, a crash, cockpit view, a drive-by past a roadside camera, braking with downshifts, idle by a lake)
 * and the per-frame update runs every 1024 samples via suspend()/resume().
 */
import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { Surface, type GameContext, type Settings, type VehicleState, type WheelState } from '../core/contracts';
import { clamp, smoothstep } from '../core/math';
import { AudioGraph, loadEngineWorklet, type FrameContext } from './audio';
import { engineProfile } from './engineProfiles';

export interface ScenarioSection { name: string; t0: number; t1: number }

/** Script sections (s). Times are approximate targets; the render reports levels per section. */
export const SCENARIO: ScenarioSection[] = [
  { name: 'idle', t0: 0, t1: 1.5 },
  { name: 'wot-1st', t0: 1.5, t1: 3.1 },
  { name: 'limiter', t0: 3.1, t1: 3.45 },
  { name: 'wot-2nd', t0: 3.45, t1: 5.4 },
  { name: 'lift-off', t0: 5.4, t1: 6.9 },
  { name: 'corner-squeal', t0: 6.9, t1: 8.7 },
  { name: 'gravel', t0: 8.7, t1: 10.3 },
  { name: 'crash-roll', t0: 10.3, t1: 11.4 },
  { name: 'cockpit-wot', t0: 11.4, t1: 14.2 },
  { name: 'drive-by', t0: 14.2, t1: 16.6 },
  { name: 'braking', t0: 16.6, t1: 19.2 },
  { name: 'idle-lake', t0: 19.2, t1: 21.5 },
];
export const SCENARIO_SECONDS = 21.5;

const RPM_PER_MPS = [0, 476, 330, 245, 190, 153, 125, 104]; // Ravelle gears 1..7 with 3.36 final drive, 0.345 m wheels

function wheel(): WheelState {
  return {
    position: new Vector3(), steerAngle: 0, spinAngle: 0, spinRate: 0, compression: 0.06, suspensionTravel: 0,
    contact: true, surface: Surface.Asphalt, slipRatio: 0, slipAngle: 0, load: 3800, skid: 0,
  };
}

function vehicleState(): VehicleState {
  return {
    position: new Vector3(), quaternion: new Quaternion(), velocity: new Vector3(), angularVelocity: new Vector3(),
    speed: 0, forwardSpeed: 0, rpm: 850, gear: 1, throttle: 0, brake: 0, steer: 0,
    wheels: [wheel(), wheel(), wheel(), wheel()], lateralG: 0, longitudinalG: 0, onGround: true,
    surface: Surface.Asphalt, inWater: false, impact: 0, absActive: false, tcsActive: false, escActive: false, odometer: 0,
  };
}

const lerp = (a: number, b: number, u: number) => a + (b - a) * clamp(u, 0, 1);
const seg = (t: number, t0: number, t1: number) => clamp((t - t0) / (t1 - t0), 0, 1);

/** Driver/physics script: sets throttle, gear, speed, rpm, surface and slip for time t. */
function script(t: number, s: VehicleState, w: { lakeZ: number; camMode: 'chase' | 'cockpit' | 'roadside'; roadsideZ: number }): void {
  let thr = 0, brake = 0, steer = 0, gear = 1, speed = 0, rpm = 850, surface = Surface.Asphalt;
  let slipF = 0, slipR = 0, ratioR = 0, impact = 0;
  w.camMode = 'chase';
  if (t < 1.5) {
    rpm = 850 + 15 * Math.sin(t * 7);
  } else if (t < 3.1) {
    const u = seg(t, 1.5, 3.1);
    thr = 1; speed = 14 * Math.pow(u, 1.2); rpm = 1400 + 6000 * Math.pow(u, 0.8); ratioR = 0.06 * (1 - u);
  } else if (t < 3.45) {
    thr = 1; speed = lerp(14, 15, seg(t, 3.1, 3.45)); rpm = 7390 + 10 * Math.sin(t * 90);
  } else if (t < 5.4) {
    const u = seg(t, 3.45, 5.4);
    thr = 1; gear = 2; speed = lerp(15.6, 29.5, u); rpm = Math.min(7400, speed * RPM_PER_MPS[2]);
  } else if (t < 6.9) {
    gear = 2; speed = lerp(29.5, 25.2, seg(t, 5.4, 6.9)); rpm = speed * RPM_PER_MPS[2];
  } else if (t < 8.7) {
    const u = seg(t, 6.9, 8.7);
    gear = 3; thr = 0.45; speed = lerp(25.2, 23.8, u); rpm = speed * RPM_PER_MPS[3]; steer = 0.35;
    const k = smoothstep(0, 0.25, u) * (1 - smoothstep(0.85, 1, u));
    slipF = 0.16 * k; slipR = 0.22 * k;
  } else if (t < 10.3) {
    gear = 3; thr = 0.55; speed = 24; rpm = speed * RPM_PER_MPS[3]; surface = Surface.Gravel; ratioR = 0.1; slipR = 0.05;
  } else if (t < 11.4) {
    const u = seg(t, 10.3, 11.4);
    gear = 2; speed = lerp(7, 4, u); rpm = Math.max(900, speed * RPM_PER_MPS[2]); surface = Surface.Gravel;
    if (t - 10.3 < 0.03) impact = 16000;
  } else if (t < 14.2) {
    const u = seg(t, 11.4, 14.2);
    w.camMode = 'cockpit'; gear = 3; thr = 1; speed = lerp(9, 26.5, u); rpm = speed * RPM_PER_MPS[3];
  } else if (t < 16.6) {
    const u = seg(t, 14.2, 16.6);
    w.camMode = 'roadside'; gear = 3; thr = 1; speed = lerp(26.5, 30, u); rpm = Math.min(7400, speed * RPM_PER_MPS[3]);
  } else if (t < 19.2) {
    const u = seg(t, 16.6, 19.2);
    brake = 0.7; speed = 30 * (1 - u);
    gear = u < 0.3 ? 3 : u < 0.6 ? 2 : 1;
    rpm = Math.max(900, speed * RPM_PER_MPS[gear]);
    if (w.lakeZ === Infinity) w.lakeZ = s.position.z + 10;
  } else {
    rpm = 850 + 15 * Math.sin(t * 7); gear = 0;
  }
  s.throttle = thr; s.brake = brake; s.steer = steer; s.gear = gear; s.rpm = rpm; s.surface = surface;
  s.speed = speed; s.forwardSpeed = speed; s.impact = impact;
  for (let i = 0; i < 4; i++) {
    const wh = s.wheels[i];
    const rear = i >= 2;
    wh.surface = surface;
    wh.slipAngle = rear ? slipR : slipF;
    wh.slipRatio = rear ? ratioR : 0;
    wh.spinRate = (speed * (1 + wh.slipRatio)) / 0.345;
    wh.load = 3800 * (i % 2 === 0 ? 1 + 0.5 * steer : 1 - 0.5 * steer);
    wh.contact = true;
    // a bump on the gravel: front wheels at 9.5 s, rears one wheelbase later
    const tb = 9.5 + (rear ? 2.62 / 24 : 0);
    wh.compression = 0.06 + (t > tb && t < tb + 0.12 ? 0.07 * Math.sin(((t - tb) / 0.12) * Math.PI) : 0);
  }
}

function settingsFor(ctx: Pick<GameContext, 'settings'>): FrameContext['settings'] {
  const value: Settings = { ...ctx.settings.value, volume: { master: 0.8, engine: 0.9, effects: 0.8, ambience: 0.6, ui: 0.6 } };
  return { value } as unknown as FrameContext['settings'];
}

export interface ScenarioResult {
  sampleRate: number;
  seconds: number;
  engine: string;
  peak: number;
  rms: number;
  sections: { name: string; rms: number; peak: number }[];
  /** 16-bit stereo PCM WAV, base64. */
  wav: string;
}

/** Render the scripted drive offline through the full mix. */
export async function renderScenario(ctx: Pick<GameContext, 'settings'>, seconds = SCENARIO_SECONDS, carId = 'ravelle_gt'): Promise<ScenarioResult> {
  const sr = 48000;
  const len = Math.ceil(seconds * sr);
  const ac = new OfflineAudioContext({ numberOfChannels: 2, length: len, sampleRate: sr });
  const worklet = await loadEngineWorklet(ac);
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 5000);
  const state = vehicleState();
  const w = { lakeZ: Infinity, camMode: 'chase' as 'chase' | 'cockpit' | 'roadside', roadsideZ: 0 };
  // a stand-in world: flat ground, a forest mask of 0.5, a lake right of the road near the end
  const world = {
    meta: { lakes: [{ bounds: [-1e5, -1e5, 1e5, 1e5], level: 0 }], rivers: [] },
    heightAt: () => 0,
    maskAt: (_x: number, _z: number, out: Float32Array) => { out[0] = 0.5; out[1] = out[2] = out[3] = 0; return out; },
    waterDepthAt: (x: number, z: number) => (x < -14 && z > w.lakeZ ? 2 : 0),
  } as unknown as GameContext['world'];
  const fc: FrameContext = { camera, settings: settingsFor(ctx), mode: 'drive', world };
  const graph = new AudioGraph(ac, worklet, engineProfile(carId), null, null, fc);

  const step = 1024 / sr;
  let lastT = 0;
  const frame = (t: number) => {
    const dt = t - lastT;
    lastT = t;
    script(t, state, w);
    state.position.z += state.speed * dt;
    state.velocity.set(0, 0, state.speed);
    state.odometer += state.speed * dt;
    for (let i = 0; i < 4; i++) state.wheels[i].position.set(i % 2 === 0 ? 0.82 : -0.82, 0.345, state.position.z + (i < 2 ? 1.31 : -1.31));
    const p = state.position;
    if (w.camMode === 'cockpit') {
      camera.position.set(p.x + 0.37, p.y + 1.1, p.z - 0.35);
      camera.lookAt(p.x + 0.37, p.y + 1.0, p.z + 10);
    } else if (w.camMode === 'roadside') {
      if (w.roadsideZ === 0) w.roadsideZ = p.z + 34;
      camera.position.set(p.x - 9, 1.6, w.roadsideZ);
      camera.lookAt(p.x, 0.8, p.z);
    } else {
      camera.position.set(p.x, p.y + 1.9, p.z - 6.2);
      camera.lookAt(p.x, p.y + 1.0, p.z + 2);
    }
    camera.updateMatrixWorld(true);
    graph.frame(fc, state, dt);
  };
  const n = Math.floor((len - 1) / 1024);
  for (let k = 1; k <= n; k++) {
    const t = k * step;
    ac.suspend(t).then(() => { frame(t); return ac.resume(); }).catch(() => undefined);
  }
  frame(0);
  const buf = await ac.startRendering();
  graph.dispose();

  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  let peak = 0, sum = 0;
  for (let i = 0; i < L.length; i++) {
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    sum += L[i] * L[i] + R[i] * R[i];
  }
  const sections = SCENARIO.filter((x) => x.t0 < seconds).map((x) => {
    const a = Math.floor(x.t0 * sr), b = Math.min(L.length, Math.floor(x.t1 * sr));
    let p = 0, q = 0;
    for (let i = a; i < b; i++) { p = Math.max(p, Math.abs(L[i]), Math.abs(R[i])); q += L[i] * L[i] + R[i] * R[i]; }
    return { name: x.name, rms: Math.sqrt(q / Math.max(1, 2 * (b - a))), peak: p };
  });
  return { sampleRate: sr, seconds, engine: graph.engine.mode, peak, rms: Math.sqrt(sum / (2 * L.length)), sections, wav: wavBase64(L, R, sr) };
}

function wavBase64(L: Float32Array, R: Float32Array, sr: number): string {
  const n = L.length;
  const bytes = new Uint8Array(44 + n * 4);
  const dv = new DataView(bytes.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true); dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) {
    dv.setInt16(44 + i * 4, Math.round(clamp(L[i], -1, 1) * 32767), true);
    dv.setInt16(46 + i * 4, Math.round(clamp(R[i], -1, 1) * 32767), true);
  }
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  return btoa(s);
}
