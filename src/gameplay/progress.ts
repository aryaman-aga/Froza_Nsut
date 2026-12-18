/**
 * Saved progress (Task 12): best times, medals, splits, speed-trap records, discovered viewpoints and
 * ghost lines. Stored in localStorage under STORAGE_PROGRESS; every storage access is guarded, so when
 * storage is blocked, full or throws, progress lives in memory for the session (Review Focus 5).
 */
import { STORAGE_PROGRESS } from '../core/config';
import { betterMedal } from './challenges';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ProgressData {
  version: 1;
  routes: Record<string, { best: number | null; medal: string | null }>;
  speedTraps: Record<string, { best: number | null; stars: number }>;
  viewpoints: Record<string, boolean>;
  /** Checkpoint splits of the best run per route. */
  splits: Record<string, number[]>;
}

/** Ghost of the best run: positions sampled every dt seconds, xz pairs rounded to 0.1 m. */
export interface Ghost { dt: number; xz: number[] }

export interface ProgressStore {
  readonly data: ProgressData;
  /** False when nothing can be written (storage blocked or failing): progress lasts for this session only. */
  readonly persistent: boolean;
  recordRoute(id: string, time: number, medal: string | null, splits: number[], ghost?: Ghost | null): { best: number; isBest: boolean; previous: number | null };
  recordSpeedTrap(id: string, kmh: number, stars: number): { best: number; isBest: boolean; previous: number | null };
  /** True if the viewpoint was newly discovered. */
  discoverViewpoint(id: string): boolean;
  ghost(id: string): Ghost | null;
  save(): void;
}

/** localStorage if it can be reached (reading the property itself may throw in locked-down browsers). */
export function defaultStorage(): StorageLike | null {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    return s && typeof s.getItem === 'function' ? s : null;
  } catch {
    return null;
  }
}

const empty = (): ProgressData => ({ version: 1, routes: {}, speedTraps: {}, viewpoints: {}, splits: {} });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Validate whatever was stored (older or hand-edited data must not break the game). */
function sanitize(raw: unknown): ProgressData {
  const d = empty();
  if (!isObj(raw)) return d;
  if (isObj(raw.routes)) for (const [k, v] of Object.entries(raw.routes)) {
    if (isObj(v)) d.routes[k] = { best: num(v.best), medal: typeof v.medal === 'string' ? v.medal : null };
  }
  if (isObj(raw.speedTraps)) for (const [k, v] of Object.entries(raw.speedTraps)) {
    if (isObj(v)) d.speedTraps[k] = { best: num(v.best), stars: Math.max(0, Math.min(3, num(v.stars) ?? 0)) };
  }
  if (isObj(raw.viewpoints)) for (const [k, v] of Object.entries(raw.viewpoints)) if (v === true) d.viewpoints[k] = true;
  if (isObj(raw.splits)) for (const [k, v] of Object.entries(raw.splits)) {
    if (Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x))) d.splits[k] = v as number[];
  }
  return d;
}

export function createProgressStore(storage: StorageLike | null = defaultStorage(), key = STORAGE_PROGRESS): ProgressStore {
  const ghostKey = `${key}.ghosts`;
  let persistent = !!storage;
  let data = empty();
  let ghosts: Record<string, Ghost> = {};
  const read = (k: string): unknown => {
    if (!storage) return null;
    try {
      const s = storage.getItem(k);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  };
  data = sanitize(read(key));
  const g = read(ghostKey);
  if (isObj(g)) for (const [k, v] of Object.entries(g)) {
    if (isObj(v) && typeof v.dt === 'number' && Array.isArray(v.xz)) ghosts[k] = { dt: v.dt, xz: v.xz as number[] };
  }

  const write = (k: string, value: unknown): boolean => {
    if (!storage) return false;
    try {
      storage.setItem(k, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  };
  let ghostsDirty = false;

  const store: ProgressStore = {
    get data() { return data; },
    get persistent() { return persistent; },
    recordRoute(id, time, medal, splits, ghost) {
      const cur = data.routes[id] ?? { best: null, medal: null };
      const previous = cur.best;
      const isBest = previous === null || time < previous;
      data.routes[id] = { best: isBest ? time : previous, medal: betterMedal(cur.medal, medal) };
      if (isBest) {
        data.splits[id] = splits.slice();
        if (ghost) { ghosts[id] = ghost; ghostsDirty = true; }
      }
      store.save();
      return { best: data.routes[id].best!, isBest, previous };
    },
    recordSpeedTrap(id, kmh, stars) {
      const cur = data.speedTraps[id] ?? { best: null, stars: 0 };
      const previous = cur.best;
      const isBest = previous === null || kmh > previous;
      data.speedTraps[id] = { best: isBest ? kmh : previous, stars: Math.max(cur.stars, stars) };
      store.save();
      return { best: data.speedTraps[id].best!, isBest, previous };
    },
    discoverViewpoint(id) {
      if (data.viewpoints[id]) return false;
      data.viewpoints[id] = true;
      store.save();
      return true;
    },
    ghost(id) { return ghosts[id] ?? null; },
    save() {
      const ok = write(key, data);
      // Ghosts are optional extras: if they don't fit, drop them rather than the progress itself.
      if (ok && ghostsDirty) { if (write(ghostKey, ghosts)) ghostsDirty = false; }
      persistent = ok;
    },
  };
  return store;
}
