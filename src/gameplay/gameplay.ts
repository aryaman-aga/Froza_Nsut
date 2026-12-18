/**
 * Gameplay (Task 12): timed routes, speed traps, viewpoints, GPS routing, fast travel, saved progress,
 * region tracking and the world markers. Owner: Task 12.
 *
 * Mode transitions belong to main.ts; this module only emits events:
 *  - 'fasttravel' (main teleports the car and closes the map), 'region:enter', 'challenge:*', 'speedtrap',
 *    'viewpoint:discover', 'toast'.
 *  - It listens to 'waypoint:set' (from the UI's map) and 'fasttravel' (to cancel a run / reset trackers).
 * "R during a challenge returns to the last checkpoint": main calls sim.resetToRoad() for R and for the
 * automatic resets, so createGameplay wraps that method (proposed contract: a Gameplay.handleReset hook).
 */
import type { CarSpec, GameContext, Gameplay, GameSystem, Region, VehicleSim, VehicleState } from '../core/contracts';
import {
  COUNTDOWN_S, RouteRun, SpeedTrapTracker, START_RADIUS, medalFor, viewpointReached,
  type FastTravelDef, type RouteDef, type ViewpointDef,
} from './challenges';
import { createRoadGraph, emptyRoadPoint, GpsNavigator, type RoadGraph } from './routing';
import { createProgressStore, type Ghost, type ProgressStore, type StorageLike } from './progress';
import { createMarkers, type MarkerSpec, type Markers } from './markers';

export interface FastTravelPoint {
  id: string;
  name: string;
  x: number;
  z: number;
  heading: number;
  unlocked: boolean;
  kind: 'travel' | 'viewpoint';
}

/** What the HUD shows for the running route (one object, updated in place). */
export interface ActiveRun {
  id: string;
  name: string;
  time: number;
  checkpoint: number;
  total: number;
  next: { x: number; y: number; z: number } | null;
  /** Seconds left in the 3-2-1 countdown (0 once running). */
  countdown: number;
  phase: 'countdown' | 'running';
  medals: { gold: number; silver: number; bronze: number };
  best: number | null;
  /** Last checkpoint split and its delta vs the best run (NaN if none), and when it happened (run time). */
  lastSplit: number;
  lastDelta: number;
  lastSplitAt: number;
}

export interface FinishResult {
  id: string; name: string; time: number; medal: 'gold' | 'silver' | 'bronze' | null;
  best: number; previous: number | null; isBest: boolean; medals: { gold: number; silver: number; bronze: number };
}

/** Task 12's richer gameplay object (the UI checks `ext === 'tarnwald-gameplay-1'`). */
export interface GameplayExt extends Gameplay {
  readonly ext: 'tarnwald-gameplay-1';
  readonly active: ActiveRun | null;
  readonly carSpec: CarSpec;
  /** Route whose start zone the car is in (start prompt), or null. */
  readonly prompt: RouteDef | null;
  readonly waypoint: { x: number; z: number } | null;
  /** Metres left along the GPS route, and the polyline index nearest the car. */
  readonly gpsRemaining: number;
  readonly gpsIndex: number;
  readonly lastFinish: FinishResult | null;
  /** False when progress can't be saved (storage blocked): the UI says so once. */
  readonly persistent: boolean;
  readonly graph: RoadGraph;
  routes(): RouteDef[];
  fastTravelPoints(): FastTravelPoint[];
  /** Teleport to a route's start and run the countdown. */
  startRoute(id: string): void;
  cancelRoute(reason?: string): void;
  /** Ghost of the best run at the current run time; false if none. */
  ghostPosition(out: { x: number; z: number }): boolean;
  /** Route ids that have a ghost saved. */
  hasGhost(id: string): boolean;
}

export interface GameplayOptions {
  /** Storage override (tests). Default: localStorage, guarded. */
  storage?: StorageLike | null;
  /** Countdown length (tests). */
  countdown?: number;
  /** Skip creating scene markers (tests without a scene). */
  markers?: boolean;
}

const GHOST_DT = 0.5;
const REGION_CHECK_S = 0.25;
const GPS_CHECK_S = 0.2;
const TELEPORT_JUMP_M = 30;

/** Challenges, speed traps, viewpoints, GPS routing, fast travel, saved progress. */
export async function createGameplay(ctx: GameContext, sim: VehicleSim, opts: GameplayOptions = {}): Promise<GameplayExt & GameSystem> {
  const world = ctx.world;
  const events = ctx.events;
  const ch = world.challenges ?? { version: 1, routes: [], speedTraps: [], viewpoints: [], fastTravel: [] };
  const routes: RouteDef[] = (ch.routes ?? []).filter((r) => r && r.checkpoints?.length && r.start);
  const traps = (ch.speedTraps ?? []).filter((t) => t && Array.isArray(t.stars));
  const viewpoints: ViewpointDef[] = ch.viewpoints ?? [];
  const travel: FastTravelDef[] = ch.fastTravel ?? [];
  const store: ProgressStore = createProgressStore(opts.storage === undefined ? undefined : opts.storage);
  const graph = createRoadGraph(world.roads?.roads ?? [], world.roads?.nodes ?? []);
  const nav = new GpsNavigator(graph);
  const trackers = traps.map((t) => new SpeedTrapTracker(t));
  const countdownLen = opts.countdown ?? COUNTDOWN_S;
  let markers: Markers | null = null;
  if (opts.markers !== false && ctx.scene) {
    try { markers = createMarkers(ctx); } catch (e) { console.warn('[gameplay] markers unavailable', e); }
  }

  // ---- state ------------------------------------------------------------------------------------
  let run: RouteRun | null = null;
  let runDef: RouteDef | null = null;
  let pendingStart: RouteDef | null = null;
  let teleported = true;
  let gpsRoute: Float32Array | null = null;
  let waypoint: { x: number; z: number } | null = null;
  let prompt: RouteDef | null = null;
  /** Start zone to ignore until the car has left it (after a finish, fail or cancel there). */
  let suppressedStart: string | null = null;
  let lastFinish: FinishResult | null = null;
  let regionTimer = 0, gpsTimer = 0;
  let regionCandidate: Region | null = null, regionSince = 0, regionId: string | null = null;
  const regionShownAt = new Map<string, number>();
  let clock = 0;
  const prev = { x: 0, y: 0, z: 0 };
  let ghostRec: number[] = [];
  let ghostNext = 0;
  let markersDirty = true;
  const active: ActiveRun = {
    id: '', name: '', time: 0, checkpoint: 0, total: 0, next: null, countdown: 0, phase: 'countdown',
    medals: { gold: 0, silver: 0, bronze: 0 }, best: null, lastSplit: NaN, lastDelta: NaN, lastSplitAt: -1,
  };
  const nextPos = { x: 0, y: 0, z: 0 };

  // ---- helpers ----------------------------------------------------------------------------------
  const pos = (s: VehicleState) => s.position;

  function roadHeading(x: number, z: number): { x: number; z: number; heading: number } | null {
    const p = graph.project(x, z, 300, emptyRoadPoint());
    if (!p) return null;
    const a = { x: 0, y: 0, z: 0 }, b = { x: 0, y: 0, z: 0 };
    graph.pointAt(p.road, Math.max(0, p.s - 2), a);
    graph.pointAt(p.road, p.s + 2, b);
    return { x: p.x, z: p.z, heading: Math.atan2(b.x - a.x, b.z - a.z) };
  }

  function fastTravelPoints(): FastTravelPoint[] {
    const found = store.data.viewpoints;
    const out: FastTravelPoint[] = [];
    for (const f of travel) {
      const near = viewpoints.find((v) => v.id === f.id || v.name === f.name || Math.hypot(v.x - f.x, v.z - f.z) < 250);
      const unlocked = !!f.alwaysUnlocked || !!found[f.id] || (near ? !!found[near.id] : false);
      out.push({ id: f.id, name: f.name, x: f.x, z: f.z, heading: f.heading ?? 0, unlocked, kind: f.alwaysUnlocked ? 'travel' : near ? 'viewpoint' : 'travel' });
    }
    // Viewpoints without a fast-travel entry are fast-travel points themselves once discovered.
    for (const v of viewpoints) {
      if (travel.some((f) => f.id === v.id || f.name === v.name || Math.hypot(v.x - f.x, v.z - f.z) < 250)) continue;
      const r = roadHeading(v.x, v.z);
      const h = r ?? { x: v.x, z: v.z, heading: Math.atan2((v.lookAt?.[0] ?? v.x) - v.x, (v.lookAt?.[2] ?? v.z + 1) - v.z) };
      out.push({ id: v.id, name: v.name, x: h.x, z: h.z, heading: h.heading, unlocked: !!found[v.id], kind: 'viewpoint' });
    }
    return out;
  }

  function rebuildMarkers() {
    markersDirty = false;
    if (!markers) return;
    const list: MarkerSpec[] = [];
    if (run && runDef) {
      const cp = runDef.checkpoints[run.next];
      if (cp) {
        const last = run.next === runDef.checkpoints.length - 1;
        const rx = Math.cos(cp.heading), rz = -Math.sin(cp.heading); // right vector (−tz, tx)
        const hw = cp.width * 0.5 + 0.6;
        for (const sgn of [-1, 1]) list.push({ kind: last ? 'finish' : 'gate', x: cp.x + rx * hw * sgn, y: cp.y, z: cp.z + rz * hw * sgn, radius: 0 });
      }
    } else {
      for (const r of routes) list.push({ kind: 'route', x: r.start.x, y: r.start.y, z: r.start.z, radius: START_RADIUS });
      for (const v of viewpoints) if (!store.data.viewpoints[v.id]) list.push({ kind: 'viewpoint', x: v.x, y: v.y, z: v.z, radius: Math.min(v.radius || 25, 30) });
    }
    for (const t of traps) list.push({ kind: 'trap', x: t.x, y: t.y, z: t.z, radius: t.radius, dim: !!run });
    if (waypoint) list.push({ kind: 'waypoint', x: waypoint.x, y: world.heightAt(waypoint.x, waypoint.z), z: waypoint.z, radius: 0 });
    markers.set(list);
  }

  function setWaypointInternal(x: number, z: number) {
    const p = pos(ctx.vehicle ?? sim.state);
    waypoint = { x, z };
    const r = nav.setTarget(x, z, p.x, p.z, clock);
    gpsRoute = r.points;
    markersDirty = true;
  }
  function clearWaypointInternal() {
    nav.clear();
    waypoint = null;
    gpsRoute = null;
    markersDirty = true;
  }

  function endRun() {
    if (runDef) suppressedStart = runDef.id;
    run = null;
    runDef = null;
    markersDirty = true;
  }

  function cancelRoute(reason = 'Challenge cancelled') {
    if (!run || !runDef) { pendingStart = null; return; }
    events.emit('challenge:fail', { id: runDef.id, reason });
    endRun();
  }

  function beginCountdown(r: RouteDef) {
    run = new RouteRun(r, store.data.splits[r.id] ?? null, countdownLen);
    runDef = r;
    active.id = r.id; active.name = r.name; active.total = r.checkpoints.length; active.checkpoint = 0;
    active.medals = r.medals; active.best = store.data.routes[r.id]?.best ?? null;
    active.lastSplit = NaN; active.lastDelta = NaN; active.lastSplitAt = -1;
    ghostRec = [];
    ghostNext = 0;
    prompt = null;
    suppressedStart = r.id;
    markersDirty = true;
    events.emit('challenge:start', { kind: 'route', id: r.id, name: r.name });
  }

  function startRoute(id: string) {
    const r = routes.find((q) => q.id === id);
    if (!r) return;
    if (run) cancelRoute('Restarted');
    pendingStart = r;
    events.emit('fasttravel', { id: r.id, x: r.start.x, z: r.start.z, heading: r.start.heading });
  }

  function finishRun(time: number) {
    if (!run || !runDef) return;
    const r = runDef;
    const medal = medalFor(time, r.medals);
    const ghost: Ghost | null = ghostRec.length >= 4 ? { dt: GHOST_DT, xz: ghostRec } : null;
    const res = store.recordRoute(r.id, time, medal, run.splits, ghost);
    lastFinish = { id: r.id, name: r.name, time, medal, best: res.best, previous: res.previous, isBest: res.isBest, medals: r.medals };
    events.emit('challenge:finish', { id: r.id, name: r.name, time, medal, best: res.best, isBest: res.isBest });
    endRun();
  }

  // R during a run goes back to the last checkpoint (also used by main's automatic resets).
  try {
    const original = sim.resetToRoad.bind(sim);
    (sim as { resetToRoad: () => void }).resetToRoad = () => {
      if (run && runDef) {
        const p = run.resetPose();
        sim.teleport(p.x, p.z, p.heading);
        teleported = true;
        events.emit('toast', { text: run.lastCheckpoint >= 0 ? 'Back to the last checkpoint' : 'Back to the start', kind: 'info' });
      } else original();
    };
  } catch (e) {
    console.warn('[gameplay] could not hook resetToRoad', e);
  }

  const offs = [
    events.on('waypoint:set', (e) => { if (e) setWaypointInternal(e.x, e.z); else clearWaypointInternal(); }),
    events.on('fasttravel', (e) => {
      teleported = true;
      if (pendingStart && e.id === pendingStart.id) return;
      pendingStart = null;
      if (run) cancelRoute('Cancelled by fast travel');
    }),
  ];

  // ---- the system -------------------------------------------------------------------------------
  const gp: GameplayExt & GameSystem = {
    name: 'gameplay',
    ext: 'tarnwald-gameplay-1',
    get gpsRoute() { return gpsRoute; },
    get active() {
      if (!run || !runDef) return null;
      return active;
    },
    get progress() { return store.data; },
    get carSpec() { return sim.spec; },
    get prompt() { return prompt; },
    get waypoint() { return waypoint; },
    get gpsRemaining() { return nav.remaining; },
    get gpsIndex() { return nav.index; },
    get lastFinish() { return lastFinish; },
    get persistent() { return store.persistent; },
    graph,
    routes: () => routes,
    fastTravelPoints,
    startRoute,
    cancelRoute,
    setWaypoint: setWaypointInternal,
    clearWaypoint: clearWaypointInternal,
    fastTravel(id: string) {
      const p = fastTravelPoints().find((f) => f.id === id);
      if (!p || !p.unlocked) {
        if (p) events.emit('toast', { text: `Discover ${p.name} to travel there`, kind: 'info' });
        return;
      }
      if (run) cancelRoute('Cancelled by fast travel');
      events.emit('fasttravel', { id: p.id, x: p.x, z: p.z, heading: p.heading });
    },
    ghostPosition(out) {
      if (!run || !runDef || run.phase !== 'running') return false;
      const g = store.ghost(runDef.id);
      if (!g || g.xz.length < 4) return false;
      const n = g.xz.length >> 1;
      const f = run.time / g.dt;
      const i = Math.min(n - 1, Math.floor(f));
      const j = Math.min(n - 1, i + 1);
      const t = Math.min(1, f - i);
      out.x = g.xz[i * 2] + (g.xz[j * 2] - g.xz[i * 2]) * t;
      out.z = g.xz[i * 2 + 1] + (g.xz[j * 2 + 1] - g.xz[i * 2 + 1]) * t;
      return true;
    },
    hasGhost: (id: string) => !!store.ghost(id),

    update(c: GameContext) {
      markers?.update(c);
      if (markersDirty) rebuildMarkers();
    },

    updateGameplay(c: GameContext, state: VehicleState) {
      const dt = c.time.dt;
      clock += dt;
      const p = state.position;
      const x = p.x, y = p.y, z = p.z;
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;

      // Teleports (fast travel, resets, debug): never count the jump as a gate crossing or a radar pass.
      if (teleported || Math.hypot(x - prev.x, z - prev.z) > TELEPORT_JUMP_M) {
        teleported = false;
        prev.x = x; prev.y = y; prev.z = z;
        for (const t of trackers) t.reset();
        if (pendingStart) { const r = pendingStart; pendingStart = null; beginCountdown(r); }
        regionTimer = REGION_CHECK_S; // re-check the region right away
      }

      // Timed route.
      if (run && runDef) {
        if (run.phase === 'countdown') {
          // Hold the car on the start line until "go".
          const s = runDef.start;
          if (Math.hypot(x - s.x, z - s.z) > 1.0 || state.speed > 1.5) { sim.teleport(s.x, s.z, s.heading); prev.x = s.x; prev.z = s.z; }
        }
        const ev = run.update(dt, prev.x, prev.y, prev.z, x, y, z);
        active.time = run.time;
        active.countdown = run.countdown;
        active.phase = run.phase === 'countdown' ? 'countdown' : 'running';
        active.checkpoint = run.next;
        if (run.phase === 'running') {
          // Ghost samples every GHOST_DT seconds of run time.
          while (run.time >= ghostNext) { ghostRec.push(Math.round(x * 10) / 10, Math.round(z * 10) / 10); ghostNext += GHOST_DT; }
        }
        if (ev.type === 'checkpoint') {
          active.lastSplit = ev.split; active.lastDelta = ev.delta; active.lastSplitAt = run.time;
          events.emit('challenge:checkpoint', { id: runDef.id, index: ev.index, total: runDef.checkpoints.length, split: ev.split, ...(Number.isFinite(ev.delta) ? { delta: ev.delta } : {}) });
          markersDirty = true;
        } else if (ev.type === 'finish') {
          active.lastSplit = ev.split; active.lastDelta = ev.delta; active.lastSplitAt = run.time;
          finishRun(ev.split);
        } else if (ev.type === 'fail') {
          events.emit('challenge:fail', { id: runDef.id, reason: ev.reason });
          endRun();
        }
        const cp = runDef?.checkpoints[run?.next ?? -1];
        if (cp) { nextPos.x = cp.x; nextPos.y = cp.y; nextPos.z = cp.z; active.next = nextPos; } else active.next = null;
      }

      // Start prompts (no run in progress).
      if (!run) {
        let inZone: RouteDef | null = null;
        for (const r of routes) {
          if (Math.hypot(x - r.start.x, z - r.start.z) <= START_RADIUS && Math.abs(y - r.start.y) < 8) { inZone = r; break; }
        }
        if (suppressedStart && (!inZone || inZone.id !== suppressedStart)) {
          const s = routes.find((r) => r.id === suppressedStart);
          if (!s || Math.hypot(x - s.start.x, z - s.start.z) > START_RADIUS + 15) suppressedStart = null;
        }
        prompt = inZone && inZone.id !== suppressedStart ? inZone : null;
      } else prompt = null;

      // Speed traps.
      for (let i = 0; i < trackers.length; i++) {
        const t = trackers[i];
        if (t.update(prev.x, prev.z, x, y, z, state.speed)) {
          const res = store.recordSpeedTrap(t.trap.id, t.resultKmh, t.resultStars);
          events.emit('speedtrap', { id: t.trap.id, name: t.trap.name, kmh: t.resultKmh, stars: t.resultStars, best: res.best, isBest: res.isBest });
        }
      }

      // Viewpoints.
      for (const v of viewpoints) {
        if (store.data.viewpoints[v.id]) continue;
        if (viewpointReached(v, x, y, z, state.speed) && store.discoverViewpoint(v.id)) {
          events.emit('viewpoint:discover', { id: v.id, name: v.name });
          markersDirty = true;
        }
      }

      // Regions (debounced: stable for 0.8 s, same name not repeated within 30 s).
      regionTimer += dt;
      if (regionTimer >= REGION_CHECK_S) {
        regionTimer = 0;
        const r = world.regionAt(x, z);
        if ((r?.id ?? null) !== (regionCandidate?.id ?? null)) { regionCandidate = r; regionSince = clock; }
        if (regionCandidate && regionCandidate.id !== regionId && clock - regionSince >= 0.8) {
          regionId = regionCandidate.id;
          const last = regionShownAt.get(regionId) ?? -Infinity;
          if (clock - last > 30) {
            regionShownAt.set(regionId, clock);
            events.emit('region:enter', { id: regionCandidate.id, name: regionCandidate.name });
          }
        } else if (!regionCandidate && clock - regionSince >= 0.8) regionId = null;
      }

      // GPS.
      gpsTimer += dt;
      if (waypoint && gpsTimer >= GPS_CHECK_S) {
        gpsTimer = 0;
        const st = nav.update(x, z, clock);
        if (st === 'rerouted') gpsRoute = nav.route?.points ?? null;
        else if (st === 'arrived') {
          clearWaypointInternal();
          events.emit('toast', { text: 'You have arrived', kind: 'success' });
        }
      }

      prev.x = x; prev.y = y; prev.z = z;
    },

    dispose() {
      for (const off of offs) off();
      markers?.dispose();
    },
  };
  return gp;
}

export { formatTime, formatDelta, medalFor, starsFor } from './challenges';
