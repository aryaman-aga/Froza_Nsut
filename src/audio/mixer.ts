/**
 * Mixer: buses for engine, effects, ambience and UI (volumes from settings), the car perspective chain
 * (cabin low-pass and boom in the cockpit, distance and pan for detached cameras) and a master stage that
 * can't clip: glue compressor -> limiter -> soft clipper (bounded below full scale). Owner: Task 13.
 */
import type { GameContext, Settings } from '../core/contracts';
import { clamp } from '../core/math';

/** Slider (0..1) to gain: a square-law taper (0.5 -> -12 dB), robust to junk values. */
export function volumeToGain(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 1) return 1;
  return v * v;
}

export interface MixGains { engine: number; effects: number; ambience: number; ui: number }
export function createMixGains(): MixGains { return { engine: 0, effects: 0, ambience: 0, ui: 0 }; }

/** Mode multipliers: the car is silent while the game is paused, in menus, the map, the garage and photo mode. */
function modeFactors(mode: GameContext['mode'] | string): { car: number; amb: number } {
  switch (mode) {
    case 'drive': case 'benchmark': return CAR_ON;
    case 'photo': return PHOTO;
    case 'paused': case 'map': case 'garage': return MENU;
    default: return TITLE; // title, loading
  }
}
const CAR_ON = { car: 1, amb: 1 }, PHOTO = { car: 0, amb: 1 }, MENU = { car: 0, amb: 0.35 }, TITLE = { car: 0, amb: 0.5 };

/** Per-bus gains: master x bus slider x mode. */
export function mixGains(volume: Settings['volume'], mode: GameContext['mode'] | string, out: MixGains): MixGains {
  const m = volumeToGain(volume.master);
  const f = modeFactors(mode);
  out.engine = m * volumeToGain(volume.engine) * f.car;
  out.effects = m * volumeToGain(volume.effects) * f.car;
  out.ambience = m * volumeToGain(volume.ambience) * f.amb;
  out.ui = m * volumeToGain(volume.ui);
  return out;
}

/** Soft-clip transfer for a WaveShaper fed at half gain: covers signal -2..2, linear to ±0.6, ceiling 0.98. */
export function softClipCurve(n = 4097): Float32Array<ArrayBuffer> {
  const c = new Float32Array(n);
  const T = 0.6, C = 0.98;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 4 - 2;
    const a = Math.abs(x);
    const y = a <= T ? a : T + (C - T) * Math.tanh((a - T) / (C - T));
    c[i] = x < 0 ? -y : y;
  }
  return c;
}

type P = { p: AudioParam; v: number };
const param = (p: AudioParam): P => ({ p, v: p.value });
function set(x: P, v: number, t: number, tc: number): void {
  if (Math.abs(v - x.v) < 1e-5) return;
  x.v = v;
  x.p.setTargetAtTime(v, t, tc);
}

export class Mixer {
  /** Inputs: engine voices, exterior effects (tyres, wind, impacts), cabin-only effects, ambience, UI. */
  readonly engineIn: GainNode;
  readonly effectsIn: GainNode;
  readonly interiorIn: GainNode;
  readonly ambienceIn: GainNode;
  readonly uiIn: GainNode;
  /** Post-limiter tap for checks (peak/RMS). */
  readonly analyser: AnalyserNode;
  readonly output: AudioNode;
  private readonly busEngine: P;
  private readonly busEffects: P;
  private readonly busInterior: P;
  private readonly busAmbience: P;
  private readonly busUi: P;
  private readonly cabinLp: P;
  private readonly cabinBoom: P;
  private readonly airLp: P;
  private readonly dist: P;
  private readonly pan: P;
  private readonly ambLp: P;
  private readonly master: P;

  constructor(private readonly ac: BaseAudioContext, destination: AudioNode = ac.destination) {
    const g = (v = 1) => { const n = ac.createGain(); n.gain.value = v; return n; };
    this.engineIn = g(); this.effectsIn = g(); this.interiorIn = g(); this.ambienceIn = g(); this.uiIn = g();
    const eng = g(0), fx = g(0), inter = g(0), amb = g(0), ui = g(0);
    this.engineIn.connect(eng); this.effectsIn.connect(fx); this.interiorIn.connect(inter);
    this.ambienceIn.connect(amb); this.uiIn.connect(ui);

    // car perspective: cabin filter + boom, air absorption, distance, pan
    const carSum = g();
    eng.connect(carSum); fx.connect(carSum);
    const cabin = ac.createBiquadFilter(); cabin.type = 'lowpass'; cabin.frequency.value = 18000; cabin.Q.value = 0.5;
    const boom = ac.createBiquadFilter(); boom.type = 'lowshelf'; boom.frequency.value = 140; boom.gain.value = 0;
    const air = ac.createBiquadFilter(); air.type = 'lowpass'; air.frequency.value = 18000; air.Q.value = 0.5;
    const dist = g(1);
    const pan = ac.createStereoPanner();
    carSum.connect(cabin); cabin.connect(boom); boom.connect(air); air.connect(dist); dist.connect(pan);

    // ambience is muffled inside the cabin too
    const ambLp = ac.createBiquadFilter(); ambLp.type = 'lowpass'; ambLp.frequency.value = 18000; ambLp.Q.value = 0.5;
    amb.connect(ambLp);

    // master: fade gain -> glue compressor -> limiter -> soft clipper (can't exceed 0.98)
    const masterIn = g();
    pan.connect(masterIn); inter.connect(masterIn); ambLp.connect(masterIn); ui.connect(masterIn);
    const master = g(1);
    // +12 dB trim: sources are built with headroom (engine redline peaks ~0.2); the compressor's automatic
    // make-up (~+7 dB) lifts quiet passages, the limiter and the clipper catch the loudest crashes.
    const trim = g(4);
    const glue = ac.createDynamicsCompressor();
    glue.threshold.value = -20; glue.knee.value = 12; glue.ratio.value = 2.5; glue.attack.value = 0.01; glue.release.value = 0.3;
    const limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.0015; limiter.release.value = 0.12;
    const pre = g(0.5);
    const clip = ac.createWaveShaper(); clip.curve = softClipCurve(); clip.oversample = '2x';
    masterIn.connect(master); master.connect(trim); trim.connect(glue); glue.connect(limiter); limiter.connect(pre); pre.connect(clip);
    clip.connect(destination);
    this.analyser = ac.createAnalyser(); this.analyser.fftSize = 2048;
    clip.connect(this.analyser);
    this.output = clip;

    this.busEngine = param(eng.gain); this.busEffects = param(fx.gain); this.busInterior = param(inter.gain);
    this.busAmbience = param(amb.gain); this.busUi = param(ui.gain);
    this.cabinLp = param(cabin.frequency); this.cabinBoom = param(boom.gain); this.airLp = param(air.frequency);
    this.dist = param(dist.gain); this.pan = param(pan.pan); this.ambLp = param(ambLp.frequency);
    this.master = param(master.gain);
  }

  /** Bus gains (from mixGains); `tc` is the smoothing time constant (s). */
  setMix(m: MixGains, tc = 0.08): void {
    const t = this.ac.currentTime;
    set(this.busEngine, m.engine, t, tc);
    set(this.busEffects, m.effects, t, tc);
    set(this.busInterior, m.effects, t, tc);
    set(this.busAmbience, m.ambience, t, tc);
    set(this.busUi, m.ui, t, 0.02);
  }

  /**
   * Listening position: inside 0..1 (cockpit), distance from the car (m), pan -1..1 (car to the left/right).
   * In the cabin the body blocks the highs (~ -12 dB above 1 kHz) and the cabin booms below ~140 Hz.
   */
  setPerspective(inside: number, distance: number, pan: number): void {
    const t = this.ac.currentTime;
    const i = clamp(inside, 0, 1);
    set(this.cabinLp, 18000 * Math.pow(1100 / 18000, i), t, 0.05);
    set(this.cabinBoom, 5 * i, t, 0.05);
    set(this.ambLp, 18000 * Math.pow(700 / 18000, i), t, 0.05);
    const d = Math.max(0, distance);
    const ref = 7;
    set(this.dist, d <= ref ? 1 : Math.max(0.02, ref / d), t, 0.05);
    set(this.airLp, clamp(18000 * Math.pow(0.5, Math.max(0, d - 25) / 60), 2500, 18000), t, 0.08);
    set(this.pan, clamp(pan, -0.85, 0.85) * (1 - i), t, 0.05);
  }

  /** Overall fade (0..1), e.g. before suspending the context. */
  fade(v: number, tc = 0.05): void {
    set(this.master, v, this.ac.currentTime, tc);
  }
}
