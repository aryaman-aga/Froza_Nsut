/**
 * Small allocation-free DSP building blocks shared by the engine worklet and tests. Owner: Task 13.
 * No DOM or Web Audio types here: this file is imported inside an AudioWorkletGlobalScope.
 */

/** Biquad filter (RBJ cookbook), transposed direct form II. */
export class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private z1 = 0; private z2 = 0;

  lowpass(sr: number, f: number, q: number): this { return this.design(0, sr, f, q, 0); }
  highpass(sr: number, f: number, q: number): this { return this.design(1, sr, f, q, 0); }
  bandpass(sr: number, f: number, q: number): this { return this.design(2, sr, f, q, 0); }
  peaking(sr: number, f: number, q: number, gainDb: number): this { return this.design(3, sr, f, q, gainDb); }

  private design(kind: number, sr: number, f: number, q: number, gainDb: number): this {
    const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr;
    const cw = Math.cos(w), sw = Math.sin(w);
    const alpha = sw / (2 * q);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (kind === 0) { b1 = 1 - cw; b0 = b1 / 2; b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
    else if (kind === 1) { b1 = -(1 + cw); b0 = (1 + cw) / 2; b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
    else if (kind === 2) { b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
    else {
      const A = Math.pow(10, gainDb / 40);
      b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }

  tick(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  reset(): void { this.z1 = this.z2 = 0; }
}

/** One-pole coefficient for a time constant (s). */
export const onePoleCoef = (tau: number, sr: number) => 1 - Math.exp(-1 / Math.max(1e-6, tau * sr));
/** One-pole coefficient for a cutoff frequency (Hz). */
export const onePoleHz = (f: number, sr: number) => 1 - Math.exp((-2 * Math.PI * f) / sr);

/** Fast odd soft saturation: ~x for small x, bounded by ±1 (rational tanh approximation). */
export function softSat(x: number): number {
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** xorshift32 white noise in [-1, 1). */
export class Noise {
  private s: number;
  constructor(seed = 1) { this.s = (seed >>> 0) || 0x9e3779b9; }
  next(): number {
    let s = this.s;
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    this.s = s;
    return s / 2147483648 - 1;
  }
  /** Uniform [0, 1). */
  uniform(): number { return (this.next() + 1) * 0.5; }
}
