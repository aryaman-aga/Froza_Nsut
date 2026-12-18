/**
 * Ravelle GT V8 engine sound: a physically informed pulse synthesiser. Owner: Task 13.
 *
 * Runs per sample inside an AudioWorklet (engineWorklet.ts) and in Node tests; no DOM, no allocations in
 * process(). Model, in signal order:
 *
 * 1. Crank: a cross-plane V8 four-stroke fires 8 cylinders per 720° cycle, one every 90° of crank, so the
 *    firing frequency is rpm/60 x 4. Firing order 1-8-7-2-6-5-4-3 with odd cylinders on the left bank: each
 *    bank fires at uneven 180/270/180/90° intervals, which is what gives a cross-plane V8 its burble.
 * 2. Exhaust blowdown pulse per firing: a fast-attack/slow-decay pressure pulse spanning a fixed crank angle
 *    (so it narrows as rpm rises). Amplitude follows cylinder pressure: load, per-cylinder spread and
 *    cycle-to-cycle combustion variation (largest at idle: a lumpy idle). Turbulent "rasp" is noise gated
 *    by the pulse. A soft saturator models the steepening of high-amplitude pressure waves (more harmonics
 *    at full load). Ignition cut (shifts, rev limiter) leaves weak pumping pulses and unburnt fuel.
 * 3. Exhaust system per bank: header pipe and main pipe as feedback delay lines (open-end reflections give
 *    quarter-wave resonances at odd multiples of c/4L that stay fixed in Hz, so the timbre changes with rpm
 *    and drones where engine orders cross them), an X-pipe crossover, a muffler (resonant low-pass + boom
 *    chamber) and tailpipe radiation (high-pass). Left/right pipes differ in length.
 * 4. Overrun crackle: random cracks and pops from fuel igniting in the hot exhaust after a lift-off or on
 *    the limiter, injected downstream of the muffler so they stay sharp.
 * 5. Intake: induction pulses (even, through the plenum) exciting airbox and runner resonances, plus
 *    throttle-body hiss that rises with airflow: the "whoosh" when the throttle opens.
 * 6. Mechanical: valvetrain ticks and a faint timing-chain whine (crank order 26), heard in the cabin.
 *
 * 7. Turbo profiles: the turbine smooths the pulses (slower attack, less rasp), a faint whistle rises with
 *    boost, and a lift-off at boost vents through the blow-off valve.
 *
 * The numbers per car are in engineProfiles.ts (the Ravelle GT's cross-plane V8 is the default).
 * Outputs: exhaust left/right, intake (mono), mechanical (mono). Levels: full load at the redline peaks
 * around 0.5 (exhaust), so the mixer has headroom.
 */
import { Biquad, Noise, onePoleCoef, onePoleHz, softSat } from './dsp';
import { RAVELLE_V8, type EngineProfile } from './engineProfiles';

/** Speed of sound in hot exhaust gas (m/s). */
const C_HOT = 480;

export interface EngineDspParams {
  /** Crank speed (rpm). Below ~250 the engine is stalled: no pulses. */
  rpm: number;
  /** On-load amount 0..1 (cylinder pressure: throttle, or idle combustion). */
  load: number;
  /** Overrun amount 0..1 (closed throttle above idle: fuel cut, engine braking). */
  overrun: number;
  /** Ignition cut 0..1: probability that a firing is skipped (1 during a shift cut). */
  cut: number;
  /** Rev limiter active 0..1: stuttering fuel cut at ~15 Hz with cracks. */
  limiter: number;
  /** Overrun crackle intensity 0..1 (decays after a lift-off; set by the caller). */
  crackle: number;
  /** Throttle opening 0..1 for intake roar and hiss. */
  throttle: number;
  /** Doppler/pitch factor (1 = none). */
  pitch: number;
}

export function defaultEngineParams(): EngineDspParams {
  return { rpm: 850, load: 0.3, overrun: 0, cut: 0, limiter: 0, crackle: 0, throttle: 0, pitch: 1 };
}

const PULSE_NORM = 2.06; // 1 / peak of e^-t/td - e^-t/ta for td/ta ~ 4.2

export class EngineDsp {
  /** Combustion events so far (tests and debugging). */
  firings = 0;
  readonly profile: EngineProfile;
  private readonly sr: number;
  private readonly noise: Noise;
  private readonly rng: Noise;
  // crank
  private slotPos = 0;     // fraction of the current firing slot (8 slots per 720° cycle)
  private slot = 0;        // next firing slot
  private limiterPhase = 0;
  // exhaust pulse shapers per bank (attack/decay one-poles) and the sub-sample carry into the next sample
  private readonly pa = new Float64Array(2);
  private readonly pd = new Float64Array(2);
  private readonly carry = new Float64Array(2);
  private readonly raspHp = new Float64Array(2);
  // waveguides: header per bank, main pipe per side
  private readonly hdr: Float32Array[];
  private readonly pipe: Float32Array[];
  private readonly hdrLen: Int32Array;
  private readonly pipeLen: Int32Array;
  private readonly hdrLp = new Float64Array(2);
  private readonly pipeLp = new Float64Array(2);
  private readonly hOut = new Float64Array(2);
  private w = 0;
  private readonly mask: number;
  // muffler and tailpipe per side
  private readonly mufLp: Biquad[];
  private readonly mufBoom: Biquad[];
  private readonly tailHp: Biquad[];
  // crackle per side
  private readonly crA = new Float64Array(2);
  private readonly crD = new Float64Array(2);
  private readonly crPend = new Float64Array(2);
  private readonly crTauD = new Float64Array(2);
  private readonly crLp = new Float64Array(2);
  private crackleDebt = 0;
  // intake
  private ia = 0; private id = 0; private iCarry = 0;
  private readonly airbox: Biquad;
  private readonly runner: Biquad;
  private readonly hiss: Biquad;
  private readonly intakeHp: Biquad;
  // mechanical
  private tick = 0;
  private readonly tickHp: Biquad;
  private whinePhase = 0;
  // controls smoothed per sample (no zipper noise between blocks)
  private sLoad = 0.3;
  private sThrottle = 0;
  private sOverrun = 0;
  // turbo
  private boost = 0;
  private whistlePhase = 0;
  private blowOff = 0;
  private readonly blowOffBp: Biquad;

  constructor(sampleRate: number, seed = 1, profile: EngineProfile = RAVELLE_V8) {
    const P = profile;
    this.profile = P;
    this.sr = sampleRate;
    this.noise = new Noise(seed * 7919 + 17);
    this.rng = new Noise(seed * 104729 + 3);
    const maxDelay = Math.ceil(((2 * Math.max(P.pipeLen[0], P.pipeLen[1], P.headerLen[0], P.headerLen[1])) / C_HOT) * sampleRate) + 4;
    let size = 1; while (size < maxDelay) size <<= 1;
    this.mask = size - 1;
    this.hdr = [new Float32Array(size), new Float32Array(size)];
    this.pipe = [new Float32Array(size), new Float32Array(size)];
    this.hdrLen = Int32Array.from(P.headerLen, (l) => Math.max(1, Math.round(((2 * l) / C_HOT) * sampleRate)));
    this.pipeLen = Int32Array.from(P.pipeLen, (l) => Math.max(1, Math.round(((2 * l) / C_HOT) * sampleRate)));
    this.mufLp = [new Biquad().lowpass(sampleRate, P.mufflerHz[0], P.mufflerQ), new Biquad().lowpass(sampleRate, P.mufflerHz[1], P.mufflerQ * 1.05)];
    this.mufBoom = [new Biquad().peaking(sampleRate, P.boomHz * 0.97, 1.4, P.boomDb), new Biquad().peaking(sampleRate, P.boomHz * 1.03, 1.4, P.boomDb)];
    this.tailHp = [new Biquad().highpass(sampleRate, P.tailHz, 0.7), new Biquad().highpass(sampleRate, P.tailHz, 0.7)];
    this.airbox = new Biquad().bandpass(sampleRate, P.airboxHz, 1.6);
    this.runner = new Biquad().bandpass(sampleRate, P.runnerHz, 2.4);
    this.hiss = new Biquad().bandpass(sampleRate, P.hissHz, 0.9);
    this.intakeHp = new Biquad().highpass(sampleRate, 40, 0.7);
    this.tickHp = new Biquad().highpass(sampleRate, 3800, 0.7);
    this.blowOffBp = new Biquad().bandpass(sampleRate, 2400, 1.2);
    this.crTauD[0] = this.crTauD[1] = 0.001;
  }

  /** Fill `n` samples of each output. Params are block-rate; changes are smoothed inside. */
  process(outL: Float32Array, outR: Float32Array, outI: Float32Array, outM: Float32Array, n: number, p: EngineDspParams): void {
    const P = this.profile;
    const sr = this.sr;
    const cyl = P.cylinders;
    const rpm = Math.max(0, Math.min(12000, (Number.isFinite(p.rpm) ? p.rpm : 0) * (p.pitch > 0 ? p.pitch : 1)));
    const running = rpm > 250;
    const rpmC = Math.max(rpm, 400);
    const rpmN = rpm / P.redline;
    // the blowdown pulse spans a fixed crank angle, so its time constants scale with 1/rpm
    const cA = onePoleCoef(P.pulseAttack / rpmC, sr), cD = onePoleCoef(P.pulseDecay / rpmC, sr);
    const ciA = onePoleCoef(2.2 / rpmC, sr), ciD = onePoleCoef(8.0 / rpmC, sr);
    const dSlot = running ? (rpm / 120 / sr) * cyl : 0;
    const smooth = onePoleHz(30, sr);
    const tLoad = clamp01(p.load), tThr = clamp01(p.throttle), tOver = clamp01(p.overrun);
    const cutP = clamp01(p.cut), limiter = p.limiter > 0.5;
    const crackleRate = running ? clamp01(p.crackle) * (6 + 34 * rpmN) + (limiter ? 22 : 0) + 2 * tOver * rpmN : 0;
    const lossH = onePoleHz(3200, sr), lossP = onePoleHz(1700, sr);
    const raspHpC = onePoleHz(900, sr);
    const crLpC = onePoleHz(4200, sr);
    // exterior level rises ~9-10 dB from 2000 rpm to the redline at full load (pulse energy alone stays flat)
    const loud = 0.25 + Math.pow(Math.min(1.15, rpmN), 1.5);
    const whineInc = ((rpm / 60) * P.whineOrder) / sr;
    const hr0 = P.headerReflect, pr0 = P.pipeReflect, xp = P.xpipe;
    const outGain = P.gain;
    const turbo = P.turbo;
    const spool = onePoleCoef(0.55, sr), despool = onePoleCoef(0.25, sr);
    const mask = this.mask;
    const noise = this.noise, rng = this.rng;

    for (let i = 0; i < n; i++) {
      this.sLoad += smooth * (tLoad - this.sLoad);
      this.sThrottle += smooth * (tThr - this.sThrottle);
      this.sOverrun += smooth * (tOver - this.sOverrun);
      const load = this.sLoad, thr = this.sThrottle, over = this.sOverrun;

      // --- crank and firing events: delayed one sample and split over two samples for sub-sample timing
      let ex0 = this.carry[0], ex1 = this.carry[1];
      let inEx = this.iCarry;
      this.carry[0] = this.carry[1] = 0;
      this.iCarry = 0;
      if (running) {
        this.slotPos += dSlot;
        if (limiter) this.limiterPhase += 15 / sr;
        while (this.slotPos >= 1) {
          this.slotPos -= 1;
          const frac = dSlot > 0 ? Math.min(1, this.slotPos / dSlot) : 0; // samples since the event
          const k = this.slot;
          this.slot = k + 1 >= cyl ? 0 : k + 1;
          const limiterCut = limiter && this.limiterPhase % 1 < 0.55;
          const skipped = limiterCut ? rng.uniform() < 0.92 : cutP > 0 && rng.uniform() < cutP;
          let amp = 0.07 * loud; // pumping pulse: the valves open with or without combustion
          if (!skipped) {
            const jitter = 0.035 + P.jitter * (1 - load) * (1 - Math.min(1, rpmN * 2.2));
            const g = rng.uniform() + rng.uniform() - 1; // triangular, ±1
            amp += (0.06 + 0.94 * load) * (1 - 0.5 * over) * P.cylGain[k] * (1 + jitter * 2.2 * g) * loud;
            this.firings++;
          } else if (limiterCut || cutP > 0.5) {
            this.crackleDebt += 0.12; // unburnt mixture reaches the hot exhaust
          }
          if (P.banks[k] === 0) { ex0 += amp * frac; this.carry[0] += amp * (1 - frac); }
          else { ex1 += amp * frac; this.carry[1] += amp * (1 - frac); }
          const ia = (0.18 + 0.82 * thr) * loud * (0.6 + 0.4 * load);
          inEx += ia * frac; this.iCarry += ia * (1 - frac);
          this.tick += (0.5 + 0.5 * rng.uniform()) * P.tick;
        }
      }

      // --- crackle events (Poisson) and unburnt-fuel debt
      if (crackleRate > 0 && rng.uniform() < crackleRate / sr) this.crackleDebt += 0.6;
      if (this.crackleDebt >= 1) {
        this.crackleDebt -= 1;
        const side = rng.uniform() < 0.5 ? 0 : 1;
        const big = rng.uniform() < 0.25;
        this.crPend[side] += (big ? 1.5 : 0.7) * (0.5 + rng.uniform()) * (0.5 + 0.5 * loud);
        this.crTauD[side] = big ? 0.0022 + 0.002 * rng.uniform() : 0.0004 + 0.0006 * rng.uniform();
      } else if (this.crackleDebt > 0) {
        this.crackleDebt = Math.max(0, this.crackleDebt - 0.25 / sr);
      }

      // --- per bank: blowdown pulse, turbulent rasp, wave steepening, header pipe
      const rasAmt = (0.22 + 0.75 * load * Math.min(1, rpmN * 1.4)) * P.rasp;
      const drive = 1 + P.drive * load * rpmN;
      for (let b = 0; b < 2; b++) {
        const x = b === 0 ? ex0 : ex1;
        this.pa[b] += cA * (x / cA - this.pa[b]);
        this.pd[b] += cD * (x / cD - this.pd[b]);
        const pulse = (this.pd[b] - this.pa[b]) * PULSE_NORM;
        const wn = noise.next();
        this.raspHp[b] += raspHpC * (wn - this.raspHp[b]);
        const rasp = pulse * (wn - this.raspHp[b]) * rasAmt;
        const s = softSat((pulse + rasp) * drive) / drive;
        const buf = this.hdr[b];
        this.hdrLp[b] += lossH * (buf[(this.w - this.hdrLen[b]) & mask] - this.hdrLp[b]);
        const y = s + hr0 * this.hdrLp[b];
        buf[this.w] = y;
        this.hOut[b] = y;
      }

      // --- X-pipe crossover, main pipes, muffler, crackle, tailpipe
      const h0 = this.hOut[0], h1 = this.hOut[1];
      let outLeft = 0, outRight = 0;
      for (let s = 0; s < 2; s++) {
        const x = s === 0 ? h0 * (1 - xp) + h1 * xp : h1 * (1 - xp) + h0 * xp;
        const buf = this.pipe[s];
        this.pipeLp[s] += lossP * (buf[(this.w - this.pipeLen[s]) & mask] - this.pipeLp[s]);
        const y = x + pr0 * this.pipeLp[s];
        buf[this.w] = y;
        let v = this.mufBoom[s].tick(this.mufLp[s].tick(y));
        // crackle: near-instant attack, short decay, noisy and bright
        const cx = this.crPend[s];
        this.crPend[s] = 0;
        const cDc = 1 - Math.exp(-1 / (this.crTauD[s] * sr));
        this.crA[s] += 0.6 * (cx / 0.6 - this.crA[s]);
        this.crD[s] += cDc * (cx / cDc - this.crD[s]);
        const burst = (this.crD[s] - this.crA[s]) * (0.55 + 0.9 * noise.next());
        this.crLp[s] += crLpC * (burst - this.crLp[s]);
        v += this.crLp[s] * 0.9;
        v = this.tailHp[s].tick(v);
        if (s === 0) outLeft = v; else outRight = v;
      }
      this.w = (this.w + 1) & mask;

      // --- intake: induction pulses through the airbox and runners, plus throttle hiss
      this.ia += ciA * (inEx / ciA - this.ia);
      this.id += ciD * (inEx / ciD - this.id);
      const ip = (this.id - this.ia) * 2.2;
      const airflow = thr * (0.25 + 0.75 * rpmN);
      const hissN = this.hiss.tick(noise.next()) * airflow * airflow * 0.9 * P.hissGain;
      let intake = this.intakeHp.tick(this.airbox.tick(ip) * 1.4 + this.runner.tick(ip) * 0.8 + hissN) * P.intakeGain;

      // --- turbo: spool toward the boost the throttle asks for; whistle; blow-off on a lift at boost
      if (turbo) {
        const target = running ? thr * smooth01(rpmN * 1.6 - 0.25) : 0;
        const prevBoost = this.boost;
        this.boost += (target > this.boost ? spool : despool) * (target - this.boost);
        if (thr < 0.15 && prevBoost > 0.35 && this.blowOff < 0.2) this.blowOff = prevBoost * turbo.blowOff;
        this.whistlePhase += (turbo.whistleHz * (0.35 + 0.65 * this.boost)) / sr;
        if (this.whistlePhase >= 1) this.whistlePhase -= Math.floor(this.whistlePhase);
        intake += Math.sin(2 * Math.PI * this.whistlePhase) * turbo.gain * this.boost * this.boost;
        if (this.blowOff > 1e-4) {
          const flutter = 0.65 + 0.35 * Math.sin(2 * Math.PI * this.whistlePhase * 0.004);
          intake += this.blowOffBp.tick(noise.next()) * this.blowOff * flutter * 0.5;
          this.blowOff *= 1 - 3.5 / sr;
        }
      }

      // --- mechanical: valvetrain ticks and a faint timing-drive whine (louder on overrun, nothing masks it)
      const tk = this.tick;
      this.tick *= 0.93;
      const tickS = this.tickHp.tick(noise.next() * tk) * 0.05;
      this.whinePhase += whineInc;
      if (this.whinePhase >= 1) this.whinePhase -= Math.floor(this.whinePhase);
      const whine = running ? Math.sin(2 * Math.PI * this.whinePhase) * (0.003 + 0.002 * over) * rpmN * P.whine * (0.8 + 0.4 * tk) : 0;

      outL[i] = (outLeft * 0.78 + outRight * 0.22) * outGain;
      outR[i] = (outRight * 0.78 + outLeft * 0.22) * outGain;
      outI[i] = intake * outGain * 0.55;
      outM[i] = (tickS + whine) * outGain * 4;
    }
  }
}

function smooth01(x: number): number { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); }

function clamp01(v: number): number { return v > 0 ? (v < 1 ? v : 1) : 0; }
