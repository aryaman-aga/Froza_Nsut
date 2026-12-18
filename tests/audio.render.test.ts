/**
 * Offline renders of the engine synthesiser for listening/inspection (not a pass/fail test).
 * Skipped unless AUDIO_RENDER=1:
 *   AUDIO_RENDER=1 npx vitest run tests/audio.render.test.ts
 * Writes 48 kHz stereo WAVs to tools/test/out/audio/ (git-ignored). Make spectrograms with
 * tests/audio_spectrogram.py.
 */
import { describe, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EngineDsp, defaultEngineParams, type EngineDspParams } from '../src/audio/engineDsp';
import { ENGINE_PROFILES, type EngineProfile } from '../src/audio/engineProfiles';

const SR = 48000;
const OUT = join(__dirname, '..', 'tools', 'test', 'out', 'audio');

function wav(path: string, l: Float32Array, r: Float32Array): void {
  const n = l.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l[i])) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r[i])) * 32767), 46 + i * 4);
  }
  writeFileSync(path, buf);
}

/** Render with a control function called every 128-sample block (t in s). Exterior mix: exhaust + some intake. */
function render(profile: EngineProfile, seconds: number, ctl: (t: number, p: EngineDspParams) => void, gain = 1.6): { l: Float32Array; r: Float32Array; peak: number } {
  const dsp = new EngineDsp(SR, 3, profile);
  const p = defaultEngineParams();
  const n = Math.round(seconds * SR);
  const l = new Float32Array(n), r = new Float32Array(n);
  const L = new Float32Array(128), R = new Float32Array(128), I = new Float32Array(128), M = new Float32Array(128);
  let peak = 0;
  for (let i = 0; i < n; i += 128) {
    ctl(i / SR, p);
    const m = Math.min(128, n - i);
    dsp.process(L, R, I, M, m, p);
    for (let k = 0; k < m; k++) {
      const a = (L[k] + 0.35 * I[k] + 0.3 * M[k]) * gain, b = (R[k] + 0.35 * I[k] + 0.3 * M[k]) * gain;
      l[i + k] = a; r[i + k] = b;
      peak = Math.max(peak, Math.abs(a), Math.abs(b));
    }
  }
  return { l, r, peak };
}

const smooth = (a: number, b: number, x: number) => a + (b - a) * Math.min(1, Math.max(0, x));

describe.skipIf(!process.env.AUDIO_RENDER)('engine renders', () => {
  it('writes the scenarios', () => {
    mkdirSync(OUT, { recursive: true });
    const report: string[] = [];
    for (const [id, prof] of Object.entries(ENGINE_PROFILES)) {
      const idle = prof.idleRpm, red = prof.redline;
      // 0-2 s idle; 2-6 s full-load rev sweep to the redline; 6-7 s limiter; 7-9.5 s lift-off overrun with crackle
      const sweep = render(prof, 9.5, (t, p) => {
        if (t < 2) { p.rpm = idle + 15 * Math.sin(t * 9); p.load = 0.3; p.throttle = 0; p.overrun = 0; p.crackle = 0; p.limiter = 0; }
        else if (t < 6) { p.rpm = smooth(idle, red, (t - 2) / 4); p.load = 1; p.throttle = 1; p.overrun = 0; }
        else if (t < 7) { p.rpm = red - 40 + 60 * Math.sin(t * 90); p.limiter = 1; }
        else { p.limiter = 0; p.load = 0; p.throttle = 0; p.overrun = 1; p.rpm = smooth(red - 400, idle + 300, (t - 7) / 2.5); p.crackle = Math.max(0, 1 - (t - 7) * 0.7); }
      });
      wav(join(OUT, `${id}_sweep.wav`), sweep.l, sweep.r);
      report.push(`${id} sweep peak ${sweep.peak.toFixed(3)}`);
      // gears: 1st..3rd at full load with shift cuts (ratios of the Ravelle box)
      const ratios = [3.4, 2.36, 1.75, 1.36];
      const pulls = render(prof, 8, (t, p) => {
        const g = Math.min(3, Math.floor(t / 2.2));
        const tg = t - g * 2.2;
        const start = g === 0 ? 2200 : red * 0.94 * ratios[g] / ratios[g - 1];
        p.rpm = tg < 0.09 && g > 0 ? red * 0.94 - (red * 0.94 - start) * (tg / 0.09) : smooth(start, red * 0.94, (tg - 0.09) / 2.1);
        p.cut = tg < 0.09 && g > 0 ? 1 : 0;
        p.crackle = tg < 0.25 && g > 0 ? 0.35 : 0;
        p.load = p.cut ? 0 : 1; p.throttle = p.load; p.overrun = 0; p.limiter = 0;
      });
      wav(join(OUT, `${id}_gears.wav`), pulls.l, pulls.r);
      report.push(`${id} gears peak ${pulls.peak.toFixed(3)}`);
      // cruise: 2600 rpm, light load
      const cruise = render(prof, 3, (_t, p) => { p.rpm = 2600; p.load = 0.25; p.throttle = 0.2; p.overrun = 0; p.cut = 0; p.crackle = 0; p.limiter = 0; });
      wav(join(OUT, `${id}_cruise.wav`), cruise.l, cruise.r);
      report.push(`${id} cruise peak ${cruise.peak.toFixed(3)}`);
    }
    writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n');
    console.log(report.join('\n'));
  });
});
