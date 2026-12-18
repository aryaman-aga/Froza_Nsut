import { describe, expect, it, vi, afterEach } from 'vitest';
import { Scene, Vector3 } from 'three';
import type { ChallengeData, GameContext, GameEvents, VehicleSim, World } from '../src/core/contracts';
import { createEventBus } from '../src/core/events';
import { emptyVehicleState, fallbackWorld, FALLBACK_SPEC } from '../src/app/fallbacks';
import {
  gateCrossing, medalFor, RouteRun, SpeedTrapTracker, starsFor, formatTime, formatDelta,
} from '../src/gameplay/challenges';
import { createProgressStore, defaultStorage } from '../src/gameplay/progress';
import { createGameplay } from '../src/gameplay/gameplay';

describe('gate crossing detection (both directions, outside width ignored)', () => {
  const gate = { x: 0, y: 0, z: 0, heading: 0, width: 10 }; // plane z = 0, facing +Z
  it('detects forward and backward crossings with the fraction of the move', () => {
    const out = { t: -1 };
    expect(gateCrossing(0, 0, -1, 0, 0, 3, gate, out)).toBe(1);
    expect(out.t).toBeCloseTo(0.25, 6);
    expect(gateCrossing(2, 0, 1, 2, 0, -1, gate)).toBe(-1);
  });
  it('ignores moves that do not cross, cross outside the width or far above', () => {
    expect(gateCrossing(0, 0, 1, 0, 0, 2, gate)).toBe(0);
    expect(gateCrossing(6, 0, -1, 6, 0, 1, gate)).toBe(0);   // |lateral| 6 > 5
    expect(gateCrossing(-4.9, 0, -1, -4.9, 0, 1, gate)).toBe(1);
    expect(gateCrossing(0, 40, -1, 0, 40, 1, gate)).toBe(0);  // viaduct above the gate
  });
  it('works for any heading', () => {
    const east = { x: 100, y: 5, z: 50, heading: Math.PI / 2, width: 8 }; // facing +X, plane x = 100
    expect(gateCrossing(99, 5, 53, 101, 5, 53, east)).toBe(1);
    expect(gateCrossing(101, 5, 47, 99, 5, 47, east)).toBe(-1);
    expect(gateCrossing(99, 5, 55, 101, 5, 55, east)).toBe(0);
  });
});

describe('medal assignment', () => {
  const m = { gold: 100, silver: 110, bronze: 125 };
  it('assigns by thresholds (inclusive)', () => {
    expect(medalFor(95, m)).toBe('gold');
    expect(medalFor(100, m)).toBe('gold');
    expect(medalFor(105.5, m)).toBe('silver');
    expect(medalFor(120, m)).toBe('bronze');
    expect(medalFor(125.01, m)).toBe(null);
    expect(medalFor(NaN, m)).toBe(null);
  });
  it('formats times and deltas', () => {
    expect(formatTime(83.456)).toBe('1:23.46');
    expect(formatTime(5.04)).toBe('0:05.04');
    expect(formatTime(59.999)).toBe('1:00.00');
    expect(formatDelta(-1.2)).toBe('−1.20');
    expect(formatDelta(0.42)).toBe('+0.42');
  });
  it('a route run times checkpoints and finishes with the interpolated time', () => {
    const route = {
      id: 'r', name: 'Test', path: [[0, 0, 0], [0, 0, 200]] as [number, number, number][],
      checkpoints: [{ x: 0, y: 0, z: 100, heading: 0, width: 12 }, { x: 0, y: 0, z: 200, heading: 0, width: 12 }],
      start: { x: 0, y: 0, z: 0, heading: 0 }, medals: { gold: 9, silver: 10, bronze: 12 }, lengthM: 200,
    };
    const run = new RouteRun(route, [4.5, 9.5], 1);
    let z = 0;
    expect(run.update(0.5, 0, 0, z, 0, 0, z).type).toBe('none');
    expect(run.update(0.6, 0, 0, z, 0, 0, z).type).toBe('go');
    expect(run.time).toBeCloseTo(0.1, 6);
    const events: string[] = [];
    // 20 m/s in 0.1 s steps.
    for (let i = 0; i < 200 && run.phase === 'running'; i++) {
      const ev = run.update(0.1, 0, 0, z, 0, 0, z + 2);
      z += 2;
      if (ev.type !== 'none') events.push(`${ev.type}:${ev.split.toFixed(2)}:${Number.isFinite(ev.delta) ? ev.delta.toFixed(2) : '-'}`);
    }
    expect(events).toEqual(['checkpoint:5.10:0.60', 'finish:10.10:0.60']);
    expect(medalFor(run.time, route.medals)).toBe('bronze');
  });
  it('fails when leaving the route by more than 150 m', () => {
    const route = {
      id: 'r', name: 'Test', path: [[0, 0, 0], [0, 0, 1000]] as [number, number, number][],
      checkpoints: [{ x: 0, y: 0, z: 1000, heading: 0, width: 12 }],
      start: { x: 0, y: 0, z: 0, heading: 0 }, medals: { gold: 9, silver: 10, bronze: 12 }, lengthM: 1000,
    };
    const run = new RouteRun(route, null, 0);
    expect(run.update(0.1, 0, 0, 0, 120, 0, 10).type).toBe('none');
    expect(run.update(0.1, 120, 0, 10, 160, 0, 10).type).toBe('fail');
  });
});

describe('speed trap records max and stars', () => {
  const trap = { id: 's1', name: 'Hofstetten straight', x: 0, y: 0, z: 0, heading: 0, radius: 10, stars: [140, 180, 220] as [number, number, number] };
  it('records the max speed while inside and reports on exit', () => {
    const t = new SpeedTrapTracker(trap);
    const speeds = [40, 52, 61, 58];
    let x = -30, done = false;
    for (const v of [30, ...speeds, 50]) {
      const nx = x + 7;
      done = t.update(x, 0, nx, 0, 0, v);
      x = nx;
      if (done) break;
    }
    // Moves: -30→-23 (out), -23→-16, -16→-9 (in, 40... see below), ... until it leaves.
    expect(done).toBe(true);
    expect(t.resultKmh).toBe(Math.round(61 * 3.6));
    expect(t.resultStars).toBe(3);
  });
  it('counts a pass that jumps over the zone within one frame', () => {
    const t = new SpeedTrapTracker(trap);
    expect(t.update(-25, 0, 25, 0, 0, 45)).toBe(true);
    expect(t.resultKmh).toBe(162);
    expect(t.resultStars).toBe(1);
  });
  it('ignores passes far below (different height) and computes stars', () => {
    const t = new SpeedTrapTracker(trap);
    expect(t.update(-25, 0, 25, -60, 0, 60)).toBe(false);
    expect(starsFor(139, trap.stars)).toBe(0);
    expect(starsFor(180, trap.stars)).toBe(2);
  });
});

describe('progress store survives blocked storage', () => {
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

  it('works in memory when localStorage throws on every call', () => {
    const throwing = {
      getItem: () => { throw new DOMException('blocked', 'SecurityError'); },
      setItem: () => { throw new DOMException('full', 'QuotaExceededError'); },
    };
    const p = createProgressStore(throwing);
    expect(p.data.routes).toEqual({});
    const r1 = p.recordRoute('r1', 100, 'silver', [50]);
    expect(r1).toEqual({ best: 100, isBest: true, previous: null });
    const r2 = p.recordRoute('r1', 95, 'gold', [47]);
    expect(r2.isBest).toBe(true);
    expect(p.recordRoute('r1', 120, null, [60]).isBest).toBe(false);
    expect(p.data.routes.r1).toEqual({ best: 95, medal: 'gold' });
    expect(p.data.splits.r1).toEqual([47]);
    expect(p.recordSpeedTrap('s1', 180, 2).isBest).toBe(true);
    expect(p.discoverViewpoint('v1')).toBe(true);
    expect(p.discoverViewpoint('v1')).toBe(false);
    expect(p.persistent).toBe(false);
  });

  it('works when touching window.localStorage itself throws', () => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
    expect(defaultStorage()).toBe(null);
    const p = createProgressStore();
    p.recordSpeedTrap('s1', 200, 2);
    expect(p.data.speedTraps.s1).toEqual({ best: 200, stars: 2 });
  });

  it('persists and reloads through working storage, ignoring corrupt data', () => {
    const mem = new Map<string, string>();
    const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
    const a = createProgressStore(st, 'k');
    a.recordRoute('r1', 88.5, 'gold', [40, 88.5], { dt: 0.5, xz: [0, 0, 1, 1] });
    a.discoverViewpoint('v2');
    const b = createProgressStore(st, 'k');
    expect(b.data.routes.r1.best).toBe(88.5);
    expect(b.data.viewpoints.v2).toBe(true);
    expect(b.ghost('r1')?.xz.length).toBe(4);
    mem.set('k', '{not json');
    expect(createProgressStore(st, 'k').data.routes).toEqual({});
  });
});

/* ---------------- integration: createGameplay on a synthetic world ---------------- */

function testWorld(challenges: ChallengeData): World {
  const w = fallbackWorld();
  return { ...w, challenges, regionAt: (x: number) => (x < 0 ? { id: 'west', name: 'Mirrenwald', polygon: [] } : null) };
}

function mockCtx(world: World) {
  const events = createEventBus();
  const ctx = {
    world, events, scene: new Scene(), env: { patchMaterial() {}, uniforms: {} },
    time: { now: 0, dt: 1 / 60, frame: 0, simTime: 0 }, vehicle: emptyVehicleState(), mode: 'drive',
    settings: { value: {} }, focus: new Vector3(),
  } as unknown as GameContext;
  const state = ctx.vehicle;
  const sim = {
    state, spec: FALLBACK_SPEC,
    teleport: vi.fn((x: number, z: number) => { state.position.set(x, 0, z); state.speed = 0; }),
    resetToRoad: vi.fn(), setAssists() {}, setTransmission() {}, step() {},
  } as unknown as VehicleSim;
  return { ctx, sim, state, events };
}

function record<K extends keyof GameEvents>(events: ReturnType<typeof createEventBus>, type: K) {
  const got: GameEvents[K][] = [];
  events.on(type, (e) => got.push(e));
  return got;
}

describe('viewpoint discovery unlocks fast travel', () => {
  const challenges: ChallengeData = {
    version: 1, routes: [], speedTraps: [],
    viewpoints: [
      { id: 'v1', name: 'Seeblick', x: 500, y: 0, z: 0, lookAt: [500, 0, 500], radius: 25 },
      { id: 'v2', name: 'Grauspitz summit', x: -800, y: 0, z: 0, lookAt: [0, 0, 0], radius: 25 },
    ],
    fastTravel: [
      { id: 'harbor', name: 'Vellhaven harbour', x: 0, y: 0, z: 0, heading: 0, alwaysUnlocked: true },
      { id: 'ft_seeblick', name: 'Seeblick lookout', x: 520, y: 0, z: 30, heading: 1 },
    ],
  };

  it('discovers below 40 km/h inside the radius and unlocks the matching fast-travel point', async () => {
    const { ctx, sim, state, events } = mockCtx(testWorld(challenges));
    const gp = await createGameplay(ctx, sim, { storage: null });
    const discovered = record(events, 'viewpoint:discover');
    const travels = record(events, 'fasttravel');
    const unlocked = () => gp.fastTravelPoints().filter((p) => p.unlocked).map((p) => p.id).sort();
    expect(unlocked()).toEqual(['harbor']);

    // Locked: fast travel does nothing.
    gp.fastTravel('ft_seeblick');
    expect(travels.length).toBe(0);

    // Too fast through the viewpoint: not discovered.
    state.position.set(495, 0, 5); state.speed = 30;
    gp.updateGameplay(ctx, state);
    gp.updateGameplay(ctx, state);
    expect(discovered.length).toBe(0);

    // Slow inside the radius: discovered once, saved, fast travel unlocked.
    state.speed = 8;
    gp.updateGameplay(ctx, state);
    gp.updateGameplay(ctx, state);
    expect(discovered).toEqual([{ id: 'v1', name: 'Seeblick' }]);
    expect(gp.progress.viewpoints.v1).toBe(true);
    expect(unlocked()).toEqual(['ft_seeblick', 'harbor']);

    gp.fastTravel('ft_seeblick');
    expect(travels).toEqual([{ id: 'ft_seeblick', x: 520, z: 30, heading: 1 }]);

    // A viewpoint without its own fast-travel entry becomes a point once discovered.
    expect(gp.fastTravelPoints().find((p) => p.id === 'v2')?.unlocked).toBe(false);
    state.position.set(-790, 0, 3); state.speed = 2;
    gp.updateGameplay(ctx, state);
    gp.updateGameplay(ctx, state);
    expect(gp.fastTravelPoints().find((p) => p.id === 'v2')?.unlocked).toBe(true);
    gp.dispose?.();
  });

  it('runs a route end to end: countdown, checkpoints, finish, medal and best time', async () => {
    const route = {
      id: 'r1', name: 'Lakeshore sprint', path: [[0, 0, 0], [0, 0, 400]] as [number, number, number][],
      checkpoints: [{ x: 0, y: 0, z: 200, heading: 0, width: 12 }, { x: 0, y: 0, z: 400, heading: 0, width: 12 }],
      start: { x: 0, y: 0, z: 0, heading: 0 }, medals: { gold: 10.5, silver: 12, bronze: 15 }, lengthM: 400,
    };
    const { ctx, sim, state, events } = mockCtx(testWorld({ ...challenges, routes: [route] }));
    const gp = await createGameplay(ctx, sim, { storage: null, countdown: 0.5 });
    const finishes = record(events, 'challenge:finish');
    const checkpoints = record(events, 'challenge:checkpoint');
    // Drive into the start zone: prompt appears.
    state.position.set(0, 0, 3); state.speed = 3;
    gp.updateGameplay(ctx, state);
    expect(gp.prompt?.id).toBe('r1');
    gp.startRoute('r1'); // emits fasttravel; main would teleport: emulate it
    sim.teleport(0, 0, 0);
    ctx.time.dt = 0.1;
    for (let i = 0; i < 10; i++) gp.updateGameplay(ctx, state);
    expect(gp.active?.phase).toBe('running');
    // 40 m/s along +Z.
    for (let i = 0; i < 200 && gp.active; i++) { state.position.z += 4; state.speed = 40; gp.updateGameplay(ctx, state); }
    expect(checkpoints.length).toBe(1);
    expect(finishes.length).toBe(1);
    expect(finishes[0].medal).toBe('gold');
    expect(finishes[0].isBest).toBe(true);
    expect(gp.progress.routes.r1.best).toBeCloseTo(finishes[0].time, 6);
    expect(gp.active).toBe(null);
    gp.dispose?.();
  });

  it('R during a run returns to the last checkpoint', async () => {
    const route = {
      id: 'r1', name: 'Sprint', path: [[0, 0, 0], [0, 0, 400]] as [number, number, number][],
      checkpoints: [{ x: 0, y: 0, z: 100, heading: 0, width: 12 }, { x: 0, y: 0, z: 400, heading: 0, width: 12 }],
      start: { x: 0, y: 0, z: 0, heading: 0 }, medals: { gold: 10, silver: 12, bronze: 15 }, lengthM: 400,
    };
    const { ctx, sim, state } = mockCtx(testWorld({ ...challenges, routes: [route] }));
    const teleport = sim.teleport as unknown as ReturnType<typeof vi.fn>;
    const gp = await createGameplay(ctx, sim, { storage: null, countdown: 0 });
    gp.startRoute('r1');
    sim.teleport(0, 0, 0);
    gp.updateGameplay(ctx, state);
    for (let i = 0; i < 40; i++) { state.position.z += 4; gp.updateGameplay(ctx, state); }
    teleport.mockClear();
    sim.resetToRoad();
    expect(teleport).toHaveBeenCalledWith(0, 100, 0);
    gp.dispose?.();
  });
});
