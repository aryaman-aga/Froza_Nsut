/**
 * Impacts (collisions) and suspension thumps. Owner: Task 13.
 *
 * Impacts come from `state.impact` (N·s this physics step) and, because main.ts hands audio only the last
 * of several physics steps per frame, also from a sudden velocity change between frames (an impact in an
 * earlier sub-step would otherwise be missed). Thumps come from fast suspension compression (kerbs,
 * potholes, landings). Sounds are synthesised once into buffers (several variants) and played as one-shots
 * with random rate and level; at most a few voices at once.
 */
import type { VehicleState } from '../core/contracts';
import { clamp, smoothstep } from '../core/math';
import { oneShot } from './noise';

/** Impact strength 0..1 from an impulse (N·s) for a ~1.5 t car: 1.5e3 N·s (1 m/s) is a tap, 2e4 a hard crash. */
export function impactStrength(impulse: number): number {
  if (!(impulse > 300)) return 0;
  return clamp(Math.log10(impulse / 300) / Math.log10(25000 / 300), 0, 1);
}

/** Thump strength 0..1 from the suspension compression speed (m/s). */
export function thumpStrength(compressionSpeed: number): number {
  return smoothstep(0.35, 2.2, compressionSpeed);
}

function crash(ac: BaseAudioContext, seed: number, big: boolean): AudioBuffer {
  // body thump + crunch (sheet metal, plastic) + a few inharmonic metal rings + debris clatter
  const rings = [347, 613, 1171, 1893, 2741].map((f, i) => f * (0.92 + 0.16 * ((seed * (i + 3) * 0.37) % 1)));
  const rd = [0.18, 0.15, 0.1, 0.07, 0.05].map((d) => d * (big ? 1.6 : 1));
  let lp = 0, lp2 = 0;
  return oneShot(ac, big ? 1.4 : 0.7, (t, _i, r) => {
    const thump = Math.sin(2 * Math.PI * (55 + 30 * Math.exp(-t * 30)) * t) * Math.exp(-t * 18) * 1.2;
    lp += 0.25 * (r.next() - lp);
    const crunch = lp * Math.exp(-t * (big ? 6 : 11)) * (1 + 0.6 * Math.sin(t * 190 + seed)) * 1.4;
    let ring = 0;
    for (let k = 0; k < rings.length; k++) ring += Math.sin(2 * Math.PI * rings[k] * t + k) * Math.exp(-t / rd[k]);
    const debrisOn = t > 0.04 && r.uniform() < (big ? 0.012 : 0.006) * Math.exp(-t * 4);
    lp2 = debrisOn ? r.next() : lp2 * 0.9;
    return thump + crunch + ring * 0.12 * (big ? 1.3 : 0.8) + lp2 * 0.5;
  }, seed, 0.95);
}

function bump(ac: BaseAudioContext, seed: number): AudioBuffer {
  let lp = 0;
  return oneShot(ac, 0.35, (t, _i, r) => {
    lp += 0.12 * (r.next() - lp);
    const body = Math.sin(2 * Math.PI * (70 + 25 * Math.exp(-t * 40)) * t) * Math.exp(-t * 22);
    return body + lp * Math.exp(-t * 30) * 1.5 + Math.sin(2 * Math.PI * 820 * t) * Math.exp(-t * 60) * 0.08;
  }, seed, 0.9);
}

function thump(ac: BaseAudioContext, seed: number): AudioBuffer {
  // suspension bump stop: a dull low thud with a short rattle of the exhaust/heat shields
  let lp = 0;
  const f = 48 + 14 * ((seed * 0.618) % 1);
  return oneShot(ac, 0.28, (t, _i, r) => {
    lp += 0.06 * (r.next() - lp);
    const thud = Math.sin(2 * Math.PI * (f + 30 * Math.exp(-t * 50)) * t) * Math.exp(-t * 26);
    const rattle = (r.uniform() < 0.02 ? r.next() : 0) * Math.exp(-t * 18) * 0.6;
    return thud + lp * Math.exp(-t * 35) * 2 + rattle;
  }, seed, 0.9);
}

export class ImpactVoice {
  private readonly crashes: AudioBuffer[] = [];
  private readonly bumps: AudioBuffer[] = [];
  private readonly thumps: AudioBuffer[] = [];
  private active = 0;
  private seed = 99;
  private readonly lastV = { x: 0, y: 0, z: 0, ok: false };
  private readonly lastP = { x: 0, y: 0, z: 0, ok: false };
  private readonly lastComp = new Float32Array(4);
  private readonly air = new Float32Array(4);
  private readonly cooldown = new Float32Array(4);
  private impactCooldown = 0;

  constructor(private readonly ac: BaseAudioContext, private readonly out: AudioNode) {
    for (let i = 0; i < 3; i++) this.crashes.push(crash(ac, 11 + i * 7, i === 2));
    for (let i = 0; i < 3; i++) this.bumps.push(bump(ac, 31 + i * 5));
    for (let i = 0; i < 4; i++) this.thumps.push(thump(ac, 51 + i * 3));
  }

  private rand(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** Play a one-shot (event-driven: allocates nodes only when something is heard). */
  play(buf: AudioBuffer, gain: number, rate: number): void {
    if (gain < 0.01 || this.active >= 6) return;
    const s = this.ac.createBufferSource();
    s.buffer = buf;
    s.playbackRate.value = rate;
    const g = this.ac.createGain();
    g.gain.value = gain;
    s.connect(g); g.connect(this.out);
    this.active++;
    s.onended = () => { this.active--; s.disconnect(); g.disconnect(); };
    s.start();
  }

  /** A collision of strength 0..1 (also used for traffic contacts). */
  hit(strength: number): void {
    if (strength <= 0 || this.impactCooldown > 0) return;
    this.impactCooldown = 0.12;
    const r = this.rand();
    if (strength < 0.35) this.play(this.bumps[Math.floor(r * this.bumps.length)], 0.35 + 0.9 * strength, 0.9 + 0.2 * this.rand());
    else this.play(this.crashes[strength > 0.75 ? 2 : Math.floor(r * 2)], 0.4 + 0.6 * strength, 0.88 + 0.2 * this.rand());
  }

  update(state: VehicleState, dt: number): void {
    if (!(dt > 0)) return;
    this.impactCooldown = Math.max(0, this.impactCooldown - dt);
    // a teleport or reset (position jump) is not a crash
    const pos = state.position;
    if (this.lastP.ok) {
      const jump = Math.hypot(pos.x - this.lastP.x, pos.y - this.lastP.y, pos.z - this.lastP.z);
      if (!(jump <= 4 + 3 * (Number.isFinite(state.speed) ? state.speed : 0) * dt)) this.reset();
    }
    this.lastP.x = pos.x; this.lastP.y = pos.y; this.lastP.z = pos.z; this.lastP.ok = Number.isFinite(pos.x);
    // collisions: reported impulse, or a velocity jump no driving force can produce (> ~3 g within a frame)
    const v = state.velocity;
    let s = impactStrength(Number.isFinite(state.impact) ? state.impact : 0);
    if (this.lastV.ok && this.lastP.ok && Number.isFinite(v.x)) {
      const dvx = v.x - this.lastV.x, dvy = v.y - this.lastV.y, dvz = v.z - this.lastV.z;
      const dv = Math.sqrt(dvx * dvx + dvy * dvy * 0.25 + dvz * dvz); // vertical jumps are mostly landings
      if (dv / dt > 30 && dt < 0.1) s = Math.max(s, impactStrength(dv * 1550));
    }
    this.lastV.x = v.x; this.lastV.y = v.y; this.lastV.z = v.z; this.lastV.ok = Number.isFinite(v.x);
    if (s > 0) this.hit(s);
    // suspension thumps per wheel (and landings after > 0.15 s in the air)
    for (let i = 0; i < 4; i++) {
      const w = state.wheels[i];
      this.cooldown[i] = Math.max(0, this.cooldown[i] - dt);
      const c = Number.isFinite(w.compression) ? w.compression : 0;
      const speed = (c - this.lastComp[i]) / dt;
      this.lastComp[i] = c;
      let k = w.contact ? thumpStrength(speed) : 0;
      if (w.contact && this.air[i] > 0.15) k = Math.max(k, 0.3 + 0.5 * smoothstep(0.15, 1, this.air[i]));
      this.air[i] = w.contact ? 0 : this.air[i] + dt;
      if (k > 0 && this.cooldown[i] <= 0) {
        this.cooldown[i] = 0.09;
        this.play(this.thumps[Math.floor(this.rand() * this.thumps.length)], 0.25 + 0.75 * k, 0.9 + 0.25 * this.rand());
      }
    }
  }

  /** Forget motion history (teleport, reset), so the jump isn't heard as a crash. */
  reset(): void {
    this.lastV.ok = false;
    this.lastP.ok = false;
    this.lastComp.fill(0);
    this.cooldown.fill(0.3);
    this.air.fill(0);
  }
}
