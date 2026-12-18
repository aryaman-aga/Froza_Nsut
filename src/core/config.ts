/**
 * Global constants. Owner: integrator.
 */
import type { Settings } from './contracts';

/** Fixed physics rate (Hz) and limits per rendered frame. */
export const PHYSICS_HZ = 240;
export const PHYSICS_DT = 1 / PHYSICS_HZ;
export const MAX_PHYSICS_STEPS = 8;
/** Frame dt is clamped to this (s): tab switches and hitches never explode the simulation. */
export const MAX_FRAME_DT = 0.1;

/** Game data root, relative to the page (Vite copies public/data to dist/data). */
export const DATA_BASE = 'data/';

/** Dynamic-resolution floor (per axis): 50 % of native pixels. Manual scale may go to MANUAL_MIN_SCALE. */
export const AUTO_MIN_SCALE = Math.SQRT1_2;
export const MANUAL_MIN_SCALE = 0.5;

/** localStorage keys (versioned). */
export const STORAGE_SETTINGS = 'tarnwald.settings.v1';
export const STORAGE_PROGRESS = 'tarnwald.progress.v1';

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto',
  resolution: 'auto',
  targetFps: 'auto',
  showPerf: false,
  lighting: 'golden',
  units: 'kmh',
  assists: { abs: true, tcs: true, esc: true, steering: true },
  transmission: 'auto',
  volume: { master: 0.8, engine: 0.9, effects: 0.8, ambience: 0.6, ui: 0.6 },
  paint: 'alpine_white',
  camera: 'chase',
  fov: 62,
  invertLookY: false,
  car: 'ravelle_gt',
  paintByCar: {},
  traffic: 'normal',
  ghost: true,
};

/** Query-string flags (headless tests and debugging). */
export const PARAMS = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
/** ?test: skip the title, the benchmark and audio; deterministic start. */
export const TEST_MODE = PARAMS.has('test');
