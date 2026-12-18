/**
 * Car lights: emissive levels for the head (daytime running + low beam), tail (running), brake and reverse
 * lamps from the vehicle state. Levels are display-referred (1 ≈ a white surface after exposure) and scaled by
 * 2^-exposure of the current sky, so lamps look equally bright under every lighting preset and bloom.
 * LEDs: a 25 ms rise/fall. Owner: Task 11.
 */
import { Color, type Material, type MeshStandardMaterial } from 'three';
import type { VehicleState } from '../core/contracts';

export type LampKind = 'head' | 'tail' | 'brake' | 'reverse';

/** Display-referred brightness when on. */
export const LAMP_LEVEL: Record<LampKind, number> = { head: 9, tail: 1.4, brake: 7, reverse: 5 };
const DEFAULT_COLOR: Record<LampKind, number> = { head: 0xfff6ec, tail: 0xff1a0d, brake: 0xff140a, reverse: 0xffffff };

export const LAMP_MATERIALS: Record<string, LampKind> = {
  HeadlightEmissive: 'head',
  TaillightEmissive: 'tail',
  BrakeEmissive: 'brake',
  ReverseEmissive: 'reverse',
};

interface Lamp { mat: MeshStandardMaterial; kind: LampKind; level: number }

export class CarLights {
  private lamps: Lamp[] = [];
  private exposureScale = 1;
  private readonly on: Record<LampKind, number> = { head: 1, tail: 1, brake: 0, reverse: 0 };

  /** Register a lamp material (by its glTF name). Returns true if it is one. */
  add(material: Material): boolean {
    const kind = LAMP_MATERIALS[material.name];
    const m = material as MeshStandardMaterial;
    if (!kind || !m.emissive) return false;
    if (this.lamps.some((l) => l.mat === m)) return true;
    // Normalise the emissive colour (max component 1); fall back to a lamp colour if the model left it black.
    const c = m.emissive;
    const mx = Math.max(c.r, c.g, c.b);
    if (mx <= 1e-4) c.setHex(DEFAULT_COLOR[kind]);
    else c.multiplyScalar(1 / mx);
    m.toneMapped = true;
    this.lamps.push({ mat: m, kind, level: kind === 'head' || kind === 'tail' ? 1 : 0 });
    this.apply();
    return true;
  }

  get count() { return this.lamps.length; }

  /** Sky exposure (stops) of the lighting preset; lamps are scaled by 2^-exposure. */
  setExposure(exposure: number) {
    this.exposureScale = Number.isFinite(exposure) ? Math.pow(2, -exposure) : 1;
    this.apply();
  }

  update(state: VehicleState, dt: number) {
    this.on.head = 1;
    this.on.tail = 1;
    this.on.brake = state.brake > 0.05 ? 1 : 0;
    this.on.reverse = state.gear === -1 ? 1 : 0;
    const k = dt > 0 ? 1 - Math.exp(-dt / 0.025) : 1;
    for (const l of this.lamps) l.level += (this.on[l.kind] - l.level) * k;
    this.apply();
  }

  private apply() {
    for (const l of this.lamps) {
      // Brake lamps share the tail lamp's housing on many cars: a dim floor keeps them lit like a tail lamp.
      const floor = l.kind === 'brake' ? LAMP_LEVEL.tail * 0.6 : l.kind === 'reverse' ? 0.02 : 0;
      l.mat.emissiveIntensity = Math.max(floor, LAMP_LEVEL[l.kind] * l.level) * this.exposureScale;
    }
  }
}

/** Colour helper for fallback geometry. */
export const lampColor = (kind: LampKind) => new Color(DEFAULT_COLOR[kind]);
