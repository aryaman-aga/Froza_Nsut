/**
 * Shared noise buffers and one-shot buffer synthesis helpers for Web Audio. Owner: Task 13.
 * Buffers are generated once per AudioContext (a few hundred ms of CPU at start-up, nothing per frame).
 */
import { Noise } from './dsp';

export interface NoiseBank {
  white: AudioBuffer;
  pink: AudioBuffer;
  brown: AudioBuffer;
  /** Gravel: dense random grains of crushed stone and pinging pebbles. */
  gravel: AudioBuffer;
}

function fill(ac: BaseAudioContext, seconds: number, channels: number, gen: (out: Float32Array, ch: number) => void): AudioBuffer {
  const len = Math.max(1, Math.round(seconds * ac.sampleRate));
  const buf = ac.createBuffer(channels, len, ac.sampleRate);
  for (let c = 0; c < channels; c++) {
    const data = new Float32Array(len);
    gen(data, c);
    buf.copyToChannel(data, c);
  }
  return buf;
}

/** Normalise to a peak and fade the loop seam (short crossfade between the end and the start). */
function seamless(x: Float32Array, peak: number, fade: number): void {
  const n = x.length, f = Math.min(fade, n >> 2);
  for (let i = 0; i < f; i++) {
    const t = i / f;
    x[i] = x[i] * t + x[n - f + i] * (1 - t);
  }
  let m = 0;
  for (let i = 0; i < n - f; i++) m = Math.max(m, Math.abs(x[i]));
  const g = m > 0 ? peak / m : 0;
  for (let i = 0; i < n; i++) x[i] *= g;
}

export function createNoiseBank(ac: BaseAudioContext, seed = 1): NoiseBank {
  const sr = ac.sampleRate;
  const white = fill(ac, 3, 2, (o, c) => { const r = new Noise(seed * 31 + c * 7 + 1); for (let i = 0; i < o.length; i++) o[i] = r.next() * 0.5; seamless(o, 0.5, 256); });
  const pink = fill(ac, 4, 2, (o, c) => {
    const r = new Noise(seed * 37 + c * 11 + 2);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < o.length; i++) { // Paul Kellet's refined pink filter
      const w = r.next();
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      o[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
    }
    seamless(o, 0.5, 2048);
  });
  const brown = fill(ac, 4, 2, (o, c) => {
    const r = new Noise(seed * 41 + c * 13 + 3);
    let y = 0;
    for (let i = 0; i < o.length; i++) { y = (y + 0.02 * r.next()) * 0.998; o[i] = y; }
    // remove the slow drift
    let m = 0; for (let i = 0; i < o.length; i++) m += o[i]; m /= o.length;
    for (let i = 0; i < o.length; i++) o[i] -= m;
    seamless(o, 0.5, 4096);
  });
  const gravel = fill(ac, 3, 2, (o, c) => {
    const r = new Noise(seed * 43 + c * 17 + 4);
    // crushed-stone grains: short decaying noise bursts at random times, heavy-tailed amplitudes
    const grains = Math.round(o.length / sr * 520);
    for (let g = 0; g < grains; g++) {
      const t0 = Math.floor(r.uniform() * o.length);
      const amp = Math.pow(r.uniform(), 2.6) * (r.uniform() < 0.5 ? -1 : 1);
      const len = Math.floor(sr * (0.0006 + 0.004 * r.uniform()));
      const ring = r.uniform() < 0.07; // a pebble hitting the wheel arch: short bright ring
      const f = ring ? 2200 + 3500 * r.uniform() : 0;
      let lp = 0;
      const lpC = 0.25 + 0.6 * r.uniform();
      for (let k = 0; k < len * (ring ? 4 : 1); k++) {
        const i = (t0 + k) % o.length;
        const env = Math.exp(-k / (len * (ring ? 1.2 : 0.35)));
        const src = ring ? Math.sin((2 * Math.PI * f * k) / sr) : r.next();
        lp += lpC * (src - lp);
        o[i] += amp * env * (ring ? src * 0.5 : lp);
      }
    }
    // a low rumble bed under the grains (stones under the tyre)
    let y = 0;
    for (let i = 0; i < o.length; i++) { y += 0.03 * (r.next() - y); o[i] += y * 0.6; }
    seamless(o, 0.55, 1024);
  });
  return { white, pink, brown, gravel };
}

/** A looping buffer source started at a random offset (so layers sharing a buffer don't correlate). */
export function loop(ac: BaseAudioContext, buffer: AudioBuffer, offsetSeed: number): AudioBufferSourceNode {
  const s = ac.createBufferSource();
  s.buffer = buffer;
  s.loop = true;
  const off = ((offsetSeed * 0.6180339887) % 1) * buffer.duration;
  s.start(0, off);
  return s;
}

/** Render a mono one-shot buffer from a sample generator. */
export function oneShot(ac: BaseAudioContext, seconds: number, gen: (t: number, i: number, r: Noise) => number, seed = 1, peak = 0.9): AudioBuffer {
  const sr = ac.sampleRate;
  const n = Math.max(1, Math.round(seconds * sr));
  const data = new Float32Array(n);
  const r = new Noise(seed);
  for (let i = 0; i < n; i++) data[i] = gen(i / sr, i, r);
  let m = 0;
  for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(data[i]));
  const g = m > 0 ? peak / m : 0;
  // 2 ms fade-out so nothing clicks at the end
  const f = Math.min(n, Math.round(0.002 * sr));
  for (let i = 0; i < n; i++) data[i] *= g * (i >= n - f ? (n - i) / f : 1);
  const buf = ac.createBuffer(1, n, sr);
  buf.copyToChannel(data, 0);
  return buf;
}
