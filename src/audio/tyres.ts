/**
 * Tyres and surfaces: squeal from combined slip on hard surfaces, rolling roar, cobble buzz, gravel crunch,
 * dirt rumble, grass swish and water splash. Pure level mapping (tested) + a Web Audio voice. Owner: Task 13.
 *
 * Squeal is the stick-slip vibration of tread blocks once the tyre slides past its grip peak: a narrow
 * noisy tone around 1 kHz with a harmonic, wobbling in pitch and level. Loose surfaces don't squeal: the
 * tyre ploughs and throws stones instead, so sliding there turns into more crunch.
 */
import { Surface, type VehicleState } from '../core/contracts';
import { clamp, smoothstep } from '../core/math';
import { loop, type NoiseBank } from './noise';

/** Slip at the grip peak (normalisation of combinedSlip: 1 = at the limit). */
export const PEAK_SLIP_RATIO = 0.12;
export const PEAK_SLIP_ANGLE = 0.14; // rad (~8°)
/** Nominal static wheel load (N): a quarter of the Ravelle GT's weight. */
const NOMINAL_LOAD = 3800;

/** Loose or soft surfaces: no squeal. */
export function isLoose(s: Surface): boolean {
  return !(s === Surface.Asphalt || s === Surface.AsphaltOld || s === Surface.Cobble || s === Surface.Rock);
}

/** Combined slip normalised so 1 = the grip peak (friction-ellipse style). */
export function combinedSlip(slipRatio: number, slipAngle: number): number {
  const a = (Number.isFinite(slipRatio) ? slipRatio : 0) / PEAK_SLIP_RATIO;
  const b = (Number.isFinite(slipAngle) ? slipAngle : 0) / PEAK_SLIP_ANGLE;
  return Math.sqrt(a * a + b * b);
}

const SQUEAL_SURFACE: Partial<Record<Surface, number>> = {
  [Surface.Asphalt]: 1, [Surface.AsphaltOld]: 0.9, [Surface.Cobble]: 0.7, [Surface.Rock]: 0.75,
};

/** Squeal level 0..1 from normalised slip: silent inside the grip limit, rising past it; 0 on loose ground. */
export function squealGain(slip: number, surface: Surface): number {
  const k = SQUEAL_SURFACE[surface];
  if (!k || !(slip > 0)) return 0;
  return k * smoothstep(0.75, 1.8, slip);
}

export interface TyreLevels {
  /** Overall squeal 0..1 and per side (left = +X side: FL, RL). */
  squeal: number;
  squealL: number;
  squealR: number;
  /** Squeal pitch factor (~0.9..1.2): rises with slip. */
  squealPitch: number;
  /** Rolling roar on hard surfaces, cobble buzz (0..1). */
  roll: number;
  cobble: number;
  /** Loose surfaces (0..1): gravel crunch, dirt rumble, soft swish (grass/forest/field/snow/sand), splash. */
  gravel: number;
  dirt: number;
  soft: number;
  splash: number;
  /** Sum of the loose layers (clamped). */
  loose: number;
  /** Ground speed (m/s). */
  speed: number;
}

export function createTyreLevels(): TyreLevels {
  return { squeal: 0, squealL: 0, squealR: 0, squealPitch: 1, roll: 0, cobble: 0, gravel: 0, dirt: 0, soft: 0, splash: 0, loose: 0, speed: 0 };
}

/** Levels from the vehicle state (per wheel: contact, surface, slip, load, spin). Allocation-free. */
export function tyreLevels(state: VehicleState, out: TyreLevels, wheelRadius = 0.345): TyreLevels {
  const v = Number.isFinite(state.speed) ? Math.abs(state.speed) : 0;
  let sqL = 0, sqR = 0, slipMax = 0, roll = 0, cobble = 0, gravel = 0, dirt = 0, soft = 0, splash = 0;
  for (let i = 0; i < 4; i++) {
    const w = state.wheels[i];
    if (!w || !w.contact) continue;
    const slip = combinedSlip(w.slipRatio, w.slipAngle);
    const wheelV = Math.abs((Number.isFinite(w.spinRate) ? w.spinRate : 0) * wheelRadius);
    const sa = Number.isFinite(w.slipAngle) ? w.slipAngle : 0;
    const slideV = Math.hypot(wheelV - v * Math.cos(sa), v * Math.sin(sa));
    const loadK = clamp(Math.sqrt(Math.max(0, Number.isFinite(w.load) ? w.load : NOMINAL_LOAD) / NOMINAL_LOAD), 0, 1.25);
    const surf = w.surface;
    // squeal from slip, or from the physics' own skid estimate, needs sliding speed
    const skid = Number.isFinite(w.skid) ? clamp(w.skid, 0, 1) : 0;
    const sq = Math.max(squealGain(slip, surf), isLoose(surf) ? 0 : skid * (SQUEAL_SURFACE[surf] ?? 0)) * smoothstep(0.4, 3.5, Math.max(slideV, v * skid)) * loadK;
    if (i === 0 || i === 2) sqL += sq * sq; else sqR += sq * sq;
    if (sq > 0) slipMax = Math.max(slipMax, slip);
    const rollK = smoothstep(0.3, 30, v) * 0.25 * (0.6 + 0.4 * loadK);
    const slideK = smoothstep(0.5, 2.5, slip) * smoothstep(0.3, 6, slideV);
    switch (surf) {
      case Surface.Asphalt: case Surface.AsphaltOld: case Surface.Rock: roll += rollK; break;
      case Surface.Cobble: roll += rollK * 0.7; cobble += rollK * 1.2; break;
      case Surface.Gravel: case Surface.Scree: gravel += rollK * 1.4 + slideK * 0.25; break;
      case Surface.Dirt: case Surface.Field: dirt += rollK * 1.3 + slideK * 0.2; break;
      case Surface.Grass: case Surface.ForestFloor: case Surface.Snow: case Surface.Beach: soft += rollK * 1.2 + slideK * 0.2; break;
      case Surface.Water: splash += smoothstep(0.3, 8, v) * 0.3; break;
      default: roll += rollK;
    }
  }
  out.squealL = Math.min(1, Math.sqrt(sqL));
  out.squealR = Math.min(1, Math.sqrt(sqR));
  out.squeal = Math.min(1, Math.sqrt((sqL + sqR) / 2));
  out.squealPitch = 0.92 + 0.22 * smoothstep(1, 3, slipMax);
  out.roll = Math.min(1, roll);
  out.cobble = Math.min(1, cobble);
  out.gravel = Math.min(1, gravel);
  out.dirt = Math.min(1, dirt);
  out.soft = Math.min(1, soft);
  out.splash = Math.min(1, splash + (state.inWater ? 0.6 * smoothstep(0.5, 6, v) : 0));
  out.loose = Math.min(1, out.gravel + out.dirt + out.soft + out.splash);
  out.speed = v;
  return out;
}

/* ------------------------------------------------------------------ */
/* Web Audio voice                                                      */
/* ------------------------------------------------------------------ */

type P = { p: AudioParam; v: number };
const param = (p: AudioParam): P => ({ p, v: p.value });
function set(x: P, v: number, t: number, tc: number): void {
  if (Math.abs(v - x.v) < 1e-4) return;
  x.v = v;
  x.p.setTargetAtTime(v, t, tc);
}

/** Tyre and surface sounds into `out` (exterior effects bus). */
export class TyreVoice {
  private readonly sqGain: P[] = [];
  private readonly sqFreq: P[] = [];
  private readonly sqFreq2: P[] = [];
  private readonly sqTone: P[] = [];
  private readonly rollGain: P;
  private readonly rollLp: P;
  private readonly cobbleGain: P;
  private readonly cobbleRate: P;
  private readonly gravelGain: P;
  private readonly gravelRate: P;
  private readonly dirtGain: P;
  private readonly softGain: P;
  private readonly splashGain: P;
  private wander = 0;
  private wanderV = 0;
  private seed = 1;

  constructor(private readonly ac: BaseAudioContext, bank: NoiseBank, out: AudioNode) {
    // Squeal, one voice per side: noise through two narrow band-passes (fundamental + harmonic) and a
    // vibrato triangle tone, panned left/right.
    for (let side = 0; side < 2; side++) {
      const src = loop(ac, bank.white, 11 + side * 5);
      const bp1 = ac.createBiquadFilter(); bp1.type = 'bandpass'; bp1.frequency.value = 1100; bp1.Q.value = 9;
      const bp2 = ac.createBiquadFilter(); bp2.type = 'bandpass'; bp2.frequency.value = 2250; bp2.Q.value = 7;
      const g2 = ac.createGain(); g2.gain.value = 0.45;
      const tone = ac.createOscillator(); tone.type = 'triangle'; tone.frequency.value = 1100;
      const vib = ac.createOscillator(); vib.frequency.value = 6.3 + side * 1.1;
      const vibDepth = ac.createGain(); vibDepth.gain.value = 22;
      vib.connect(vibDepth); vibDepth.connect(tone.frequency); vibDepth.connect(bp1.frequency);
      const toneGain = ac.createGain(); toneGain.gain.value = 0.0;
      const sum = ac.createGain(); sum.gain.value = 0;
      const pan = ac.createStereoPanner(); pan.pan.value = side === 0 ? -0.35 : 0.35;
      src.connect(bp1); src.connect(bp2); bp1.connect(sum); bp2.connect(g2); g2.connect(sum);
      tone.connect(toneGain); toneGain.connect(sum);
      sum.connect(pan); pan.connect(out);
      tone.start(); vib.start();
      this.sqGain.push(param(sum.gain));
      this.sqFreq.push(param(bp1.frequency));
      this.sqFreq2.push(param(bp2.frequency));
      this.sqTone.push(param(tone.frequency));
      this.sqTone.push(param(toneGain.gain));
    }
    // Rolling roar: pink noise, low-passed higher with speed, with a tyre-cavity bump near 900 Hz.
    {
      const src = loop(ac, bank.pink, 23);
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400; lp.Q.value = 0.5;
      const pk = ac.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 900; pk.Q.value = 1.2; pk.gain.value = 5;
      const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 60;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(hp); hp.connect(lp); lp.connect(pk); pk.connect(g); g.connect(out);
      this.rollGain = param(g.gain); this.rollLp = param(lp.frequency);
    }
    // Cobbles: band-passed noise amplitude-modulated at the stone rate (speed / stone pitch).
    {
      const src = loop(ac, bank.pink, 29);
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 220; bp.Q.value = 0.9;
      const am = ac.createGain(); am.gain.value = 0.5;
      const lfo = ac.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = 40;
      const depth = ac.createGain(); depth.gain.value = 0.5;
      lfo.connect(depth); depth.connect(am.gain);
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(bp); bp.connect(am); am.connect(g); g.connect(out);
      lfo.start();
      this.cobbleGain = param(g.gain); this.cobbleRate = param(lfo.frequency);
    }
    // Gravel: the granular crunch buffer, played faster (denser, brighter) with speed.
    {
      const src = loop(ac, bank.gravel, 31);
      const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 120;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(hp); hp.connect(g); g.connect(out);
      this.gravelGain = param(g.gain); this.gravelRate = param(src.playbackRate);
    }
    // Dirt: soft low rumble with some grit.
    {
      const src = loop(ac, bank.brown, 37);
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 0.7;
      const grit = loop(ac, bank.gravel, 41);
      const gritLp = ac.createBiquadFilter(); gritLp.type = 'lowpass'; gritLp.frequency.value = 1800;
      const gritG = ac.createGain(); gritG.gain.value = 0.25;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(lp); lp.connect(g); grit.connect(gritLp); gritLp.connect(gritG); gritG.connect(g); g.connect(out);
      this.dirtGain = param(g.gain);
    }
    // Soft ground (grass, forest floor, snow, sand): a brushing swish over a dull thump bed.
    {
      const src = loop(ac, bank.pink, 43);
      const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 6500;
      const bed = loop(ac, bank.brown, 47);
      const bedLp = ac.createBiquadFilter(); bedLp.type = 'lowpass'; bedLp.frequency.value = 180;
      const bedG = ac.createGain(); bedG.gain.value = 1.2;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(hp); hp.connect(lp); lp.connect(g); bed.connect(bedLp); bedLp.connect(bedG); bedG.connect(g); g.connect(out);
      this.softGain = param(g.gain);
    }
    // Water splash: broadband hiss with a sloshy band.
    {
      const src = loop(ac, bank.white, 53);
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.6;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(bp); bp.connect(g); g.connect(out);
      this.splashGain = param(g.gain);
    }
  }

  update(l: TyreLevels, dt: number): void {
    const t = this.ac.currentTime;
    // pitch wander: a smoothed random walk (squeal never holds a steady note)
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    const r = this.seed / 4294967296 - 0.5;
    this.wanderV += (r * 6 - this.wanderV * 2.5) * Math.min(dt, 0.1);
    this.wander = clamp(this.wander + this.wanderV * Math.min(dt, 0.1), -0.08, 0.08);
    const f0 = 1080 * l.squealPitch * (1 + this.wander) * (0.96 + 0.08 * smoothstep(5, 40, l.speed));
    for (let side = 0; side < 2; side++) {
      const lv = side === 0 ? l.squealL : l.squealR;
      const f = f0 * (side === 0 ? 1 : 1.035);
      set(this.sqGain[side], 0.55 * lv, t, 0.04);
      set(this.sqFreq[side], f, t, 0.05);
      set(this.sqFreq2[side], f * 2.05, t, 0.05);
      set(this.sqTone[side * 2], f, t, 0.05);
      set(this.sqTone[side * 2 + 1], 0.06 * smoothstep(0.2, 0.8, lv), t, 0.05);
    }
    set(this.rollGain, 0.75 * l.roll, t, 0.08);
    set(this.rollLp, 350 + 32 * l.speed, t, 0.1);
    set(this.cobbleGain, 0.9 * l.cobble, t, 0.06);
    set(this.cobbleRate, clamp(l.speed / 0.14, 2, 400), t, 0.05);
    set(this.gravelGain, 0.85 * l.gravel, t, 0.06);
    set(this.gravelRate, clamp(0.45 + l.speed / 22, 0.45, 2.4), t, 0.08);
    set(this.dirtGain, 0.9 * l.dirt, t, 0.06);
    set(this.softGain, 0.55 * l.soft, t, 0.06);
    set(this.splashGain, 0.8 * l.splash, t, 0.05);
  }
}
