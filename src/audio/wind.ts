/**
 * Wind from the car's own speed: exterior rush (broadband, brighter with speed) and, in the cabin, the
 * A-pillar/mirror whistle and seal hiss. Level ∝ speed² (plan). Owner: Task 13.
 */
import { clamp, smoothstep } from '../core/math';
import { loop, type NoiseBank } from './noise';

/** Speed (m/s) at which wind reaches full level (~290 km/h). */
export const WIND_REF_SPEED = 80;

/** Wind level 0..1 ∝ speed², saturating at WIND_REF_SPEED. */
export function windGain(speed: number): number {
  if (!(speed > 0)) return 0;
  const x = speed / WIND_REF_SPEED;
  return Math.min(1, x * x);
}

type P = { p: AudioParam; v: number };
const param = (p: AudioParam): P => ({ p, v: p.value });
function set(x: P, v: number, t: number, tc: number): void {
  if (Math.abs(v - x.v) < 1e-4) return;
  x.v = v;
  x.p.setTargetAtTime(v, t, tc);
}

export class WindVoice {
  private readonly extGain: P;
  private readonly extLp: P;
  private readonly intGain: P;
  private readonly whistle: P;
  private gust = 0;
  private gustT = 0;
  private seed = 7;

  /** `exterior` goes through the car perspective chain; `interior` is heard only inside the cabin. */
  constructor(private readonly ac: BaseAudioContext, bank: NoiseBank, exterior: AudioNode, interior: AudioNode) {
    {
      const src = loop(ac, bank.pink, 61);
      const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; lp.Q.value = 0.6;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(hp); hp.connect(lp); lp.connect(g); g.connect(exterior);
      this.extGain = param(g.gain); this.extLp = param(lp.frequency);
    }
    {
      const src = loop(ac, bank.pink, 67);
      const bp1 = ac.createBiquadFilter(); bp1.type = 'bandpass'; bp1.frequency.value = 1350; bp1.Q.value = 5;
      const bp2 = ac.createBiquadFilter(); bp2.type = 'bandpass'; bp2.frequency.value = 2900; bp2.Q.value = 7;
      const whistleG = ac.createGain(); whistleG.gain.value = 0;
      const hiss = ac.createBiquadFilter(); hiss.type = 'lowpass'; hiss.frequency.value = 900;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(bp1); src.connect(bp2); bp1.connect(whistleG); bp2.connect(whistleG); whistleG.connect(g);
      src.connect(hiss); hiss.connect(g);
      g.connect(interior);
      this.intGain = param(g.gain); this.whistle = param(whistleG.gain);
    }
  }

  /** speed: m/s; inside: 0 (camera outside) .. 1 (cockpit). */
  update(speed: number, inside: number, dt: number): void {
    const t = this.ac.currentTime;
    // slow gusts: a new random target every ~1.5 s, approached smoothly
    this.gustT -= dt;
    if (this.gustT <= 0) {
      this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
      this.gust = (this.seed / 4294967296) * 0.35;
      this.gustT = 0.8 + 1.6 * ((this.seed >>> 8) / 16777216);
    }
    const w = windGain(speed) * (1 + this.gust * smoothstep(8, 30, speed));
    set(this.extGain, 0.9 * w * (1 - 0.85 * inside), t, 0.25);
    set(this.extLp, clamp(320 + speed * 24, 320, 4200), t, 0.25);
    set(this.intGain, 0.5 * w * inside, t, 0.25);
    set(this.whistle, 0.6 * smoothstep(20, 50, speed), t, 0.4);
  }
}
