import { describe, expect, it } from 'vitest';
import { Surface, type VehicleState } from '../src/core/contracts';
import { emptyVehicleState } from '../src/app/fallbacks';
import { ENGINE, engineLoadMix, firingFrequency } from '../src/audio/engine';
import { EngineDsp, defaultEngineParams, type EngineDspParams } from '../src/audio/engineDsp';
import { combinedSlip, squealGain, isLoose, tyreLevels, createTyreLevels } from '../src/audio/tyres';
import { createMixGains, mixGains, softClipCurve, volumeToGain } from '../src/audio/mixer';
import { windGain } from '../src/audio/wind';

const SR = 48000;

/** Render `seconds` of the engine DSP into a mono buffer (L + R exhaust + intake + mechanical). */
function render(dsp: EngineDsp, p: EngineDspParams, seconds: number): Float32Array {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const L = new Float32Array(128), R = new Float32Array(128), I = new Float32Array(128), M = new Float32Array(128);
  for (let i = 0; i < n; i += 128) {
    const m = Math.min(128, n - i);
    dsp.process(L, R, I, M, m, p);
    for (let k = 0; k < m; k++) out[i + k] = L[k] + R[k] + I[k] + M[k];
  }
  return out;
}

/** Power of one frequency (Goertzel), normalised by length. */
function goertzel(x: Float32Array, f: number): number {
  const w = (2 * Math.PI * f) / SR, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (x.length - 1));
    const s = x[i] * hann + c * s1 - s2; s2 = s1; s1 = s;
  }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / (x.length * x.length);
}

const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

describe('engine firing frequency follows rpm', () => {
  it('V8 four-stroke: four firings per crank revolution', () => {
    expect(ENGINE.cylinders).toBe(8);
    expect(firingFrequency(6000)).toBeCloseTo(400, 6);
    expect(firingFrequency(ENGINE.idleRpm)).toBeCloseTo(ENGINE.idleRpm / 15, 6);
    expect(firingFrequency(ENGINE.redline)).toBeCloseTo(ENGINE.redline / 60 * 4, 6);
    expect(firingFrequency(0)).toBe(0);
    expect(firingFrequency(-50)).toBe(0);
  });

  it('the DSP fires at rpm/15 per second and its spectrum has a strong line there', () => {
    for (const rpm of [1500, 3000, 6000]) {
      const dsp = new EngineDsp(SR, 7);
      const p = { ...defaultEngineParams(), rpm, load: 1 };
      render(dsp, p, 0.3);
      const before = dsp.firings;
      const x = render(dsp, p, 1.0);
      const f = firingFrequency(rpm);
      expect(Math.abs(dsp.firings - before - f), `firings at ${rpm}`).toBeLessThanOrEqual(1);
      const cyc = rpm / 120; // one engine cycle = two revolutions: the lowest order present
      const line = goertzel(x, f);
      const between = (goertzel(x, f - cyc / 2) + goertzel(x, f + cyc / 2)) / 2;
      expect(line / between, `line ratio at ${rpm}`).toBeGreaterThan(10);
    }
  });

  it('pitch moves with rpm: the 3000 rpm line is gone at 4500 rpm', () => {
    const a = render(new EngineDsp(SR, 3), { ...defaultEngineParams(), rpm: 3000, load: 1 }, 1);
    const b = render(new EngineDsp(SR, 3), { ...defaultEngineParams(), rpm: 4500, load: 1 }, 1);
    expect(goertzel(a, 200) / goertzel(b, 200)).toBeGreaterThan(5);
    expect(goertzel(b, 300) / goertzel(a, 300)).toBeGreaterThan(5);
  });
});

describe('on-load/off-load crossfade by throttle', () => {
  it('equal-power crossfade, monotonic in throttle', () => {
    const full = engineLoadMix(1, 4000), closed = engineLoadMix(0, 4000), half = engineLoadMix(0.5, 4000);
    expect(full.on).toBeCloseTo(1, 6); expect(full.off).toBeCloseTo(0, 6);
    expect(closed.on).toBeCloseTo(0, 6); expect(closed.off).toBeCloseTo(1, 6);
    expect(half.on * half.on + half.off * half.off).toBeCloseTo(1, 6);
    let prevOn = -1, prevOff = 2;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const m = engineLoadMix(t, 4000);
      expect(m.on).toBeGreaterThanOrEqual(prevOn); expect(m.off).toBeLessThanOrEqual(prevOff);
      prevOn = m.on; prevOff = m.off;
    }
  });

  it('closed throttle at idle is idle combustion, not overrun; above idle it is overrun', () => {
    const idle = engineLoadMix(0, ENGINE.idleRpm);
    expect(idle.overrun).toBe(0);
    expect(idle.on).toBeGreaterThan(0.2); // idle still burns fuel
    expect(engineLoadMix(0, 4000).overrun).toBeCloseTo(1, 3);
    expect(engineLoadMix(1, 4000).overrun).toBe(0);
  });

  it('on-load is clearly louder than overrun at the same rpm', () => {
    const on = render(new EngineDsp(SR, 5), { ...defaultEngineParams(), rpm: 4000, load: 1, overrun: 0 }, 1);
    const off = render(new EngineDsp(SR, 5), { ...defaultEngineParams(), rpm: 4000, load: 0, overrun: 1 }, 1);
    expect(rms(on) / rms(off)).toBeGreaterThan(2); // > 6 dB
    expect(rms(off)).toBeGreaterThan(0);           // overrun is quieter, not silent
  });

  it('stays finite and bounded through sweeps, cuts and crackle', () => {
    const dsp = new EngineDsp(SR, 11);
    const p = defaultEngineParams();
    const L = new Float32Array(128), R = new Float32Array(128), I = new Float32Array(128), M = new Float32Array(128);
    let peak = 0;
    for (let b = 0; b < 2000; b++) {
      const t = b / 2000;
      p.rpm = 9000 * Math.abs(Math.sin(t * 7)); p.load = (b >> 6) & 1; p.overrun = 1 - p.load;
      p.cut = (b >> 4) % 3 === 0 ? 1 : 0; p.crackle = (b >> 5) & 1; p.limiter = (b >> 7) & 1;
      dsp.process(L, R, I, M, 128, p);
      for (let k = 0; k < 128; k++) {
        const v = Math.max(Math.abs(L[k]), Math.abs(R[k]), Math.abs(I[k]), Math.abs(M[k]));
        expect(Number.isFinite(v)).toBe(true);
        peak = Math.max(peak, v);
      }
    }
    expect(peak).toBeLessThan(2);
    expect(peak).toBeGreaterThan(0.01);
  });

  it('ignition cut silences firing; stalled engine (rpm 0) goes quiet', () => {
    const dsp = new EngineDsp(SR, 2);
    const p = { ...defaultEngineParams(), rpm: 5000, load: 1, cut: 1 };
    render(dsp, p, 0.2);
    const before = dsp.firings;
    render(dsp, p, 0.2);
    expect(dsp.firings).toBe(before);
    const q = { ...defaultEngineParams(), rpm: 0, load: 0 };
    render(dsp, q, 1.0);
    expect(rms(render(dsp, q, 0.2))).toBeLessThan(1e-3);
  });
});

describe('tyre squeal gain rises with slip and is silent on gravel', () => {
  it('rises with slip on hard surfaces', () => {
    for (const s of [Surface.Asphalt, Surface.AsphaltOld, Surface.Cobble, Surface.Rock]) {
      expect(squealGain(0, s)).toBe(0);
      expect(squealGain(0.5, s)).toBe(0); // well inside the grip limit: silent
      let prev = 0;
      for (let slip = 0; slip <= 3; slip += 0.05) {
        const g = squealGain(slip, s);
        expect(g).toBeGreaterThanOrEqual(prev);
        expect(g).toBeLessThanOrEqual(1);
        prev = g;
      }
      expect(squealGain(2, s)).toBeGreaterThan(0.6);
    }
  });

  it('is silent on loose and soft surfaces, which crunch instead', () => {
    for (const s of [Surface.Gravel, Surface.Dirt, Surface.Grass, Surface.ForestFloor, Surface.Scree, Surface.Snow, Surface.Beach, Surface.Field, Surface.Water]) {
      expect(isLoose(s)).toBe(true);
      for (const slip of [0, 1, 2, 5]) expect(squealGain(slip, s)).toBe(0);
    }
    expect(isLoose(Surface.Asphalt)).toBe(false);
  });

  it('combined slip grows with both slip ratio and slip angle', () => {
    expect(combinedSlip(0, 0)).toBe(0);
    expect(combinedSlip(0.12, 0)).toBeCloseTo(1, 1);
    expect(combinedSlip(0, 0.14)).toBeCloseTo(1, 1);
    expect(combinedSlip(0.12, 0.14)).toBeGreaterThan(combinedSlip(0.12, 0));
    expect(combinedSlip(-0.3, 0)).toBe(combinedSlip(0.3, 0));
  });

  it('from a vehicle state: sliding on asphalt squeals, the same slide on gravel only crunches', () => {
    const st: VehicleState = emptyVehicleState();
    st.speed = 20; st.forwardSpeed = 20;
    for (const w of st.wheels) { w.contact = true; w.load = 3800; w.slipAngle = 0.35; w.slipRatio = 0.05; w.surface = Surface.Asphalt; }
    const out = createTyreLevels();
    tyreLevels(st, out);
    expect(out.squeal).toBeGreaterThan(0.5);
    expect(out.loose).toBe(0);
    for (const w of st.wheels) w.surface = Surface.Gravel;
    tyreLevels(st, out);
    expect(out.squeal).toBe(0);
    expect(out.loose).toBeGreaterThan(0.3);
    for (const w of st.wheels) w.contact = false; // airborne: nothing
    tyreLevels(st, out);
    expect(out.squeal).toBe(0);
    expect(out.loose).toBe(0);
    expect(out.roll).toBe(0);
  });
});

describe('mix respects volumes', () => {
  const vol = { master: 0.8, engine: 0.9, effects: 0.8, ambience: 0.6, ui: 0.6 };

  it('volume taper: 0 is silent, 1 is unity, monotonic, robust to junk', () => {
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(1)).toBe(1);
    expect(volumeToGain(2)).toBe(1);
    expect(volumeToGain(-1)).toBe(0);
    expect(volumeToGain(Number.NaN)).toBe(0);
    let prev = 0;
    for (let v = 0; v <= 1; v += 0.01) { const g = volumeToGain(v); expect(g).toBeGreaterThanOrEqual(prev); prev = g; }
  });

  it('each bus is master x its own slider', () => {
    const g = mixGains(vol, 'drive', createMixGains());
    expect(g.engine).toBeCloseTo(volumeToGain(0.8) * volumeToGain(0.9), 9);
    expect(g.effects).toBeCloseTo(volumeToGain(0.8) * volumeToGain(0.8), 9);
    expect(g.ambience).toBeCloseTo(volumeToGain(0.8) * volumeToGain(0.6), 9);
    expect(g.ui).toBeCloseTo(volumeToGain(0.8) * volumeToGain(0.6), 9);
  });

  it('master 0 silences everything; one slider at 0 silences only its bus', () => {
    const z = mixGains({ ...vol, master: 0 }, 'drive', createMixGains());
    expect(z.engine + z.effects + z.ambience + z.ui).toBe(0);
    const e = mixGains({ ...vol, engine: 0 }, 'drive', createMixGains());
    expect(e.engine).toBe(0);
    expect(e.effects).toBeGreaterThan(0); expect(e.ambience).toBeGreaterThan(0); expect(e.ui).toBeGreaterThan(0);
  });

  it('menus and photo mode silence the car but keep UI sounds', () => {
    for (const mode of ['paused', 'map', 'photo', 'title', 'loading'] as const) {
      const g = mixGains(vol, mode, createMixGains());
      expect(g.engine, mode).toBe(0);
      expect(g.effects, mode).toBe(0);
      expect(g.ui, mode).toBeCloseTo(volumeToGain(0.8) * volumeToGain(0.6), 9);
    }
    const p = mixGains(vol, 'paused', createMixGains());
    expect(p.ambience).toBeLessThan(mixGains(vol, 'drive', createMixGains()).ambience);
    expect(mixGains(vol, 'photo', createMixGains()).ambience).toBeGreaterThan(0);
  });

  it('the output stage can never exceed full scale', () => {
    const c = softClipCurve(4097);
    let max = 0;
    for (let i = 0; i < c.length; i++) { max = Math.max(max, Math.abs(c[i])); if (i) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1]); }
    expect(max).toBeLessThan(1);
    // transparent at moderate levels: input 0.5 (curve index for x = 0.5 on a [-2, 2] domain) stays ~0.5
    const idx = Math.round(((0.5 + 2) / 4) * (c.length - 1));
    expect(c[idx]).toBeCloseTo(0.5, 2);
  });

  it('wind rises with the square of speed and saturates', () => {
    expect(windGain(0)).toBe(0);
    expect(windGain(20) / windGain(10)).toBeCloseTo(4, 1);
    expect(windGain(500)).toBeLessThanOrEqual(1);
  });
});
