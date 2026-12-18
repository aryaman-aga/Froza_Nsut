/**
 * Ambience heard at the camera: a wind bed (stronger up high), wind in the trees where the forest mask is
 * dense, lake water lapping on the shore and a river's babble nearby. Owner: Task 13.
 * World queries run every 0.5 s (a few dozen samples), never per frame.
 */
import type { GameContext } from '../core/contracts';
import { clamp, smoothstep } from '../core/math';
import { loop, type NoiseBank } from './noise';

type P = { p: AudioParam; v: number };
const param = (p: AudioParam): P => ({ p, v: p.value });
function set(x: P, v: number, t: number, tc: number): void {
  if (Math.abs(v - x.v) < 1e-4) return;
  x.v = v;
  x.p.setTargetAtTime(v, t, tc);
}

const RING = 8;
const COS = Float32Array.from({ length: RING }, (_, i) => Math.cos((i / RING) * Math.PI * 2));
const SIN = Float32Array.from({ length: RING }, (_, i) => Math.sin((i / RING) * Math.PI * 2));

/** Lake proximity 0..1 at (x, z) for a listener at height y: water within ~60 m and close to its level. */
export function lakeProximity(world: GameContext['world'], x: number, y: number, z: number): number {
  const lakes = world.meta.lakes;
  let best = 0;
  for (let l = 0; l < lakes.length; l++) {
    const b = lakes[l].bounds;
    if (x < b[0] - 120 || x > b[2] + 120 || z < b[1] - 120 || z > b[3] + 120) continue;
    const hk = 1 - smoothstep(3, 45, y - lakes[l].level);
    if (hk <= 0) continue;
    if (world.waterDepthAt(x, z) > 0.05) best = Math.max(best, hk);
    for (let r = 0; r < 2; r++) {
      const rad = r === 0 ? 18 : 50, w = r === 0 ? 0.85 : 0.45;
      for (let i = 0; i < RING; i++) {
        if (world.waterDepthAt(x + COS[i] * rad, z + SIN[i] * rad) > 0.05) { best = Math.max(best, w * hk); break; }
      }
    }
  }
  return best;
}

/** River proximity 0..1: distance to the river polyline (with its width) and height above its surface. */
export function riverProximity(world: GameContext['world'], x: number, y: number, z: number): number {
  const rivers = world.meta.rivers;
  let best = 0;
  for (let k = 0; k < rivers.length; k++) {
    const pts = rivers[k].points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? clamp(((x - a[0]) * dx + (z - a[2]) * dz) / len2, 0, 1) : 0;
      const px = a[0] + dx * t, pz = a[2] + dz * t, py = a[1] + (b[1] - a[1]) * t, w = a[3] + (b[3] - a[3]) * t;
      const d = Math.hypot(x - px, z - pz);
      const p = (1 - smoothstep(w * 0.5, w * 0.5 + 70, d)) * (1 - smoothstep(4, 60, y - py));
      if (p > best) best = p;
    }
  }
  return best;
}

export class AmbienceVoice {
  private readonly windG: P;
  private readonly windLp: P;
  private readonly treesG: P;
  private readonly lapG: P;
  private readonly lapBase: P;
  private readonly riverG: P;
  private timer = 0;
  private lake = 0;
  private river = 0;
  private forest = 0;
  private altitude = 0;
  private gust = 0;
  private gustTimer = 0;
  private nextWave = 0;
  private seed = 4242;
  private readonly mask = new Float32Array(4);

  constructor(private readonly ac: BaseAudioContext, bank: NoiseBank, out: AudioNode) {
    {
      const src = loop(ac, bank.brown, 71);
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 0.5;
      const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 35;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(hp); hp.connect(lp); lp.connect(g); g.connect(out);
      this.windG = param(g.gain); this.windLp = param(lp.frequency);
    }
    {
      // wind through conifers: a soft broadband "shhh" that swells with gusts
      const src = loop(ac, bank.pink, 73);
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 0.45;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(bp); bp.connect(g); g.connect(out);
      this.treesG = param(g.gain);
    }
    {
      // lapping: water sloshing against stones, as irregular swells over a faint continuous wash
      const src = loop(ac, bank.pink, 79);
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 480; bp.Q.value = 0.8;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1600;
      const swell = ac.createGain(); swell.gain.value = 0;
      const base = ac.createGain(); base.gain.value = 0;
      const sum = ac.createGain();
      src.connect(bp); bp.connect(lp); lp.connect(swell); lp.connect(base); swell.connect(sum); base.connect(sum); sum.connect(out);
      this.lapG = param(swell.gain); this.lapBase = param(base.gain);
    }
    {
      // river babble: two noise bands with a quick wobble
      const src = loop(ac, bank.white, 83);
      const b1 = ac.createBiquadFilter(); b1.type = 'bandpass'; b1.frequency.value = 650; b1.Q.value = 0.9;
      const b2 = ac.createBiquadFilter(); b2.type = 'bandpass'; b2.frequency.value = 1900; b2.Q.value = 1.4;
      const am = ac.createGain(); am.gain.value = 0.7;
      const lfo = ac.createOscillator(); lfo.frequency.value = 4.3;
      const depth = ac.createGain(); depth.gain.value = 0.25;
      lfo.connect(depth); depth.connect(am.gain); lfo.start();
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(b1); src.connect(b2); b1.connect(am); b2.connect(am); am.connect(g); g.connect(out);
      this.riverG = param(g.gain);
    }
  }

  private rand(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** Reads only the camera and the world, so the live frame and the offline scenario can both drive it. */
  update(ctx: Pick<GameContext, 'camera' | 'world'>, dt: number): void {
    const cam = ctx.camera.position;
    const t = this.ac.currentTime;
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.5;
      const w = ctx.world;
      try {
        this.lake = lakeProximity(w, cam.x, cam.y, cam.z);
        this.river = riverProximity(w, cam.x, cam.y, cam.z);
        w.maskAt(cam.x, cam.z, this.mask);
        const ground = w.heightAt(cam.x, cam.z);
        this.forest = clamp(this.mask[0], 0, 1) * (1 - smoothstep(15, 80, cam.y - ground));
      } catch {
        this.lake = this.river = this.forest = 0; // world not ready: wind only
      }
      this.altitude = smoothstep(250, 1100, cam.y);
    }
    // gusts: a new random strength every 2-5 s, approached slowly
    this.gustTimer -= dt;
    if (this.gustTimer <= 0) { this.gustTimer = 2 + 3 * this.rand(); this.gust = this.rand(); }
    const wind = (0.1 + 0.22 * this.altitude) * (0.6 + 0.6 * this.gust);
    set(this.windG, wind, t, 1.2);
    set(this.windLp, 280 + 380 * this.gust + 300 * this.altitude, t, 1.5);
    set(this.treesG, 0.12 * this.forest * (0.25 + this.gust), t, 1.0);
    set(this.lapBase, 0.05 * this.lake, t, 0.8);
    set(this.riverG, 0.22 * this.river, t, 0.8);
    // a wave reaches the shore every 1-3 s
    if (this.lake > 0.02 && t >= this.nextWave) {
      const peak = this.lake * (0.12 + 0.12 * this.rand());
      this.lapG.p.setTargetAtTime(peak, t, 0.12);
      this.lapG.p.setTargetAtTime(0, t + 0.3 + 0.3 * this.rand(), 0.35);
      this.lapG.v = -1; // scheduled by hand; force the next set()
      this.nextWave = t + 1 + 2 * this.rand();
    } else if (this.lake <= 0.02) {
      set(this.lapG, 0, t, 0.5);
    }
  }
}
