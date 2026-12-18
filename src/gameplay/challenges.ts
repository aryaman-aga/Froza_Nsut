/**
 * Challenge rules (Task 12): checkpoint gates, medals, speed traps, viewpoints and the timed-route state
 * machine. Pure logic, allocation-free in the per-frame paths, unit-tested in tests/gameplay.test.ts.
 */
import type { ChallengeData } from '../core/contracts';
import { closestOnPolyline } from './routing';

export type RouteDef = ChallengeData['routes'][number];
export type SpeedTrapDef = ChallengeData['speedTraps'][number];
export type ViewpointDef = ChallengeData['viewpoints'][number];
export type FastTravelDef = ChallengeData['fastTravel'][number];
export type Medal = 'gold' | 'silver' | 'bronze' | null;

export interface Gate { x: number; y: number; z: number; heading: number; width: number }

/** Vertical tolerance (m) for gates and zones: roads on a viaduct never trigger the river road below. */
export const GATE_Y_TOLERANCE = 9;
/** Leaving the route polyline by more than this fails the challenge. */
export const OFF_ROUTE_FAIL_M = 150;
/** Viewpoints discover below this speed (m/s): 40 km/h. */
export const VIEWPOINT_MAX_SPEED = 40 / 3.6;
/** Countdown length (s): 3-2-1 then go. */
export const COUNTDOWN_S = 3;
/** Radius (m) of a route's start zone. */
export const START_RADIUS = 9;

/**
 * Crossing of a gate's plane by the move p0 -> p1.
 * The plane passes through the gate centre, perpendicular to its heading (direction (sin h, cos h)).
 * Returns +1 when crossed along the heading, -1 when crossed against it, 0 when not crossed or crossed
 * outside the gate's width (|lateral| > width/2) or height tolerance. `out.t` = fraction of the move.
 */
export function gateCrossing(
  x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, g: Gate, out?: { t: number },
): number {
  const dx = Math.sin(g.heading), dz = Math.cos(g.heading);
  const f0 = (x0 - g.x) * dx + (z0 - g.z) * dz;
  const f1 = (x1 - g.x) * dx + (z1 - g.z) * dz;
  let dir = 0;
  if (f0 < 0 && f1 >= 0) dir = 1;
  else if (f0 > 0 && f1 <= 0) dir = -1;
  else return 0;
  const t = f0 / (f0 - f1);
  const qx = x0 + (x1 - x0) * t, qy = y0 + (y1 - y0) * t, qz = z0 + (z1 - z0) * t;
  // Right vector R = (-tz, 0, tx) for tangent (tx, tz) = (dx, dz).
  const lateral = (qx - g.x) * -dz + (qz - g.z) * dx;
  if (Math.abs(lateral) > g.width * 0.5) return 0;
  if (Math.abs(qy - g.y) > GATE_Y_TOLERANCE) return 0;
  if (out) out.t = t;
  return dir;
}

export function medalFor(time: number, medals: { gold: number; silver: number; bronze: number }): Medal {
  if (!(time > 0) || !Number.isFinite(time)) return null;
  if (time <= medals.gold) return 'gold';
  if (time <= medals.silver) return 'silver';
  if (time <= medals.bronze) return 'bronze';
  return null;
}

export const MEDAL_RANK: Record<string, number> = { gold: 3, silver: 2, bronze: 1 };
export function betterMedal(a: string | null, b: string | null): string | null {
  return (MEDAL_RANK[a ?? ''] ?? 0) >= (MEDAL_RANK[b ?? ''] ?? 0) ? a : b;
}

/** Stars (0-3) for a speed in km/h against ascending thresholds. */
export function starsFor(kmh: number, thresholds: readonly number[]): number {
  let n = 0;
  for (const t of thresholds) if (kmh >= t) n++;
  return n;
}

/** Shortest xz distance from point (px, pz) to segment a-b. */
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

/**
 * Radar zone: records the highest speed while the car is inside the circle (radius around the trap).
 * A move that passes through the circle within one frame counts too (fast cars, slow frames).
 */
export class SpeedTrapTracker {
  inside = false;
  maxSpeed = 0;
  /** Last completed pass, valid when update() returned true. */
  resultKmh = 0;
  resultStars = 0;

  constructor(readonly trap: SpeedTrapDef) {}

  /** Feed the frame's move and the car's speed (m/s). Returns true when a pass completed (result* set). */
  update(x0: number, z0: number, x1: number, y1: number, z1: number, speed: number): boolean {
    const t = this.trap;
    const nearY = Math.abs(y1 - t.y) <= GATE_Y_TOLERANCE + 3;
    const nowInside = nearY && Math.hypot(x1 - t.x, z1 - t.z) <= t.radius;
    const touched = nowInside || (nearY && segDist(t.x, t.z, x0, z0, x1, z1) <= t.radius);
    if (touched) {
      if (speed > this.maxSpeed) this.maxSpeed = speed;
      this.inside = true;
    }
    if (this.inside && !nowInside) {
      this.inside = false;
      this.resultKmh = Math.round(this.maxSpeed * 3.6);
      this.resultStars = starsFor(this.resultKmh, t.stars);
      this.maxSpeed = 0;
      return true;
    }
    return false;
  }

  /** Forget a pass in progress (teleports). */
  reset() { this.inside = false; this.maxSpeed = 0; }
}

/** True when the car is close enough and slow enough to discover the viewpoint. */
export function viewpointReached(v: ViewpointDef, x: number, y: number, z: number, speed: number): boolean {
  return speed <= VIEWPOINT_MAX_SPEED && Math.hypot(x - v.x, z - v.z) <= (v.radius || 25) && Math.abs(y - v.y) < 40;
}

export type RunPhase = 'countdown' | 'running' | 'finished' | 'failed';

export interface RunEvent {
  type: 'none' | 'go' | 'checkpoint' | 'finish' | 'fail';
  index: number;
  split: number;
  delta: number;      // vs the best run's split (NaN if none)
  reason: string;
}

/**
 * One attempt at a timed route: countdown, then checkpoints in order (crossing each gate's plane within its
 * width, either direction), the last checkpoint is the finish. The run fails when the car strays more than
 * OFF_ROUTE_FAIL_M from the route path. Times are interpolated to the exact gate crossing.
 */
export class RouteRun {
  phase: RunPhase = 'countdown';
  countdown = COUNTDOWN_S;
  time = 0;
  next = 0;
  splits: number[] = [];
  /** Checkpoint the car can be returned to (-1 = the start). */
  lastCheckpoint = -1;
  readonly path: Float32Array;
  private pathIndex = 0;
  private hit = { index: 0, t: 0, dist: 0 };
  private cross = { t: 0 };
  private ev: RunEvent = { type: 'none', index: -1, split: 0, delta: NaN, reason: '' };

  constructor(readonly route: RouteDef, readonly bestSplits: number[] | null = null, countdown = COUNTDOWN_S) {
    this.countdown = countdown;
    const p = route.path ?? [];
    this.path = new Float32Array(p.length * 2);
    for (let i = 0; i < p.length; i++) { this.path[i * 2] = p[i][0]; this.path[i * 2 + 1] = p[i][2]; }
    if (countdown <= 0) this.phase = 'running';
  }

  get total() { return this.route.checkpoints.length; }

  /** Distance from (x, z) to the route path (windowed search around the last position). */
  distanceToPath(x: number, z: number): number {
    const n = this.path.length >> 1;
    if (n < 2) return 0;
    closestOnPolyline(this.path, x, z, this.pathIndex - 16, this.pathIndex + 96, this.hit);
    if (this.hit.dist > OFF_ROUTE_FAIL_M * 0.5) closestOnPolyline(this.path, x, z, 0, n, this.hit);
    this.pathIndex = this.hit.index;
    return this.hit.dist;
  }

  /** Advance by dt (s) with the car moving p0 -> p1. Returns a shared event object (type 'none' if nothing happened). */
  update(dt: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): RunEvent {
    const ev = this.ev;
    ev.type = 'none'; ev.index = -1; ev.delta = NaN; ev.reason = '';
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      if (this.countdown <= 0) {
        this.time = -this.countdown; // overshoot counts as driving time
        this.countdown = 0;
        this.phase = 'running';
        ev.type = 'go';
      }
      return ev;
    }
    if (this.phase !== 'running') return ev;
    const t0 = this.time;
    this.time += dt;
    const cp = this.route.checkpoints[this.next];
    if (cp && gateCrossing(x0, y0, z0, x1, y1, z1, cp, this.cross) !== 0) {
      const split = t0 + dt * this.cross.t;
      this.splits.push(split);
      this.lastCheckpoint = this.next;
      ev.index = this.next;
      ev.split = split;
      const b = this.bestSplits?.[this.next];
      ev.delta = b !== undefined && Number.isFinite(b) ? split - b : NaN;
      this.next++;
      if (this.next >= this.total) {
        this.phase = 'finished';
        this.time = split;
        ev.type = 'finish';
      } else ev.type = 'checkpoint';
      return ev;
    }
    if (this.distanceToPath(x1, z1) > OFF_ROUTE_FAIL_M) {
      this.phase = 'failed';
      ev.type = 'fail';
      ev.reason = 'You left the route';
    }
    return ev;
  }

  /** Pose to return the car to (R during a run): the last checkpoint passed, else the start. */
  resetPose(): { x: number; z: number; heading: number } {
    if (this.lastCheckpoint >= 0) {
      const c = this.route.checkpoints[this.lastCheckpoint];
      return { x: c.x, z: c.z, heading: c.heading };
    }
    return { x: this.route.start.x, z: this.route.start.z, heading: this.route.start.heading };
  }
}

/** Format seconds as m:ss.cc (or m:ss.c with decimals = 1). */
export function formatTime(t: number, decimals: 1 | 2 | 3 = 2): string {
  if (!Number.isFinite(t)) return '–:––';
  const neg = t < 0;
  t = Math.abs(t);
  const scale = decimals === 1 ? 10 : decimals === 2 ? 100 : 1000;
  const total = Math.round(t * scale);
  const m = Math.floor(total / (60 * scale));
  const s = Math.floor(total / scale) % 60;
  const f = total % scale;
  return `${neg ? '−' : ''}${m}:${s < 10 ? '0' : ''}${s}.${String(f).padStart(decimals, '0')}`;
}

/** Signed split delta like "+0.42" / "−1.20" (true minus sign). */
export function formatDelta(d: number): string {
  if (!Number.isFinite(d)) return '';
  const a = Math.abs(d);
  const txt = a >= 60 ? formatTime(a, 2) : a.toFixed(2);
  return `${d < 0 ? '−' : '+'}${txt}`;
}
