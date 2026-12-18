/**
 * Traffic detail levels: which LOD a car uses at a distance (with hysteresis), the quality scale on the
 * LOD distances, and the draw-call/triangle model of the traffic renderer (budgets in the plan's Global
 * Constraints: ≤ 60 draw calls and ≤ 600k triangles at normal density on ultra).
 * Owner: Task 17b.
 */
import type { PresetId } from '../core/contracts';

/** LOD distances of every `<id>_traffic` model (manifest `lods`, plan Tasks 16a-d). */
export const TRAFFIC_LOD_DISTANCES: readonly number[] = [35, 110, 350, 1500];
/** Triangle budgets per LOD (check_car.mjs). */
export const TRAFFIC_LOD_TRIANGLES: readonly number[] = [30000, 8000, 2000, 400];
/** A level is kept until the distance passes its limit by this fraction (going back to a finer level happens at the limit). */
export const LOD_HYSTERESIS = 0.1;
/** Distance multiplier per preset. */
export const QUALITY_LOD_SCALE: Readonly<Record<PresetId, number>> = { ultra: 1.0, high: 0.9, medium: 0.75, low: 0.6 };

export type TrafficLod = 0 | 1 | 2 | 3 | -1;

export function lodScaleFor(id: PresetId | string | undefined): number {
  return QUALITY_LOD_SCALE[id as PresetId] ?? QUALITY_LOD_SCALE.medium;
}

/**
 * Detail level for a car `distance` metres from the camera, given the level it had last frame (`previous`,
 * -1 = hidden or new) and the quality scale. Coarser levels are taken once the distance exceeds the current
 * level's limit by 10 %; finer levels as soon as the distance is inside their limit. Beyond the last limit
 * (+10 % while visible) the car is hidden (-1). `limits` defaults to the manifest distances.
 */
export function pickLod(distance: number, previous: number, scale: number, limits: readonly number[] = TRAFFIC_LOD_DISTANCES): TrafficLod {
  if (!(distance >= 0) || !Number.isFinite(distance)) return -1;
  const s = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const n = limits.length;
  let natural = -1;
  for (let i = 0; i < n; i++) {
    if (distance <= limits[i] * s) { natural = i; break; }
  }
  const prev = previous >= 0 && previous < n ? previous : n; // hidden ranks after the coarsest level
  const nat = natural >= 0 ? natural : n;
  if (nat <= prev) return natural as TrafficLod; // same or finer: switch at the limit itself
  // Coarser: keep the previous level inside its hysteresis band.
  if (distance <= limits[prev] * s * (1 + LOD_HYSTERESIS)) return prev as TrafficLod;
  return natural as TrafficLod;
}

/** Draw calls per car-type batch at each LOD: LOD0 = opaque + glass, LOD1-3 = one merged opaque batch. */
export const DRAWS_PER_LOD: readonly number[] = [2, 1, 1, 1];

export interface TrafficCounts {
  /** Cars per LOD (0..3) for each car type present (key = car id). */
  types: Record<string, readonly number[]>;
  /** Cars with a contact shadow (one instanced draw for all of them). */
  shadows?: number;
  /** The ghost car is shown (one draw). */
  ghost?: boolean;
  /** Triangles of the ghost model (default the LOD0 budget). */
  ghostTriangles?: number;
}

/**
 * Draw calls and triangles the traffic renderer submits for these counts (main pass). Every car type is
 * instanced per LOD (one batch for each type and level in use), so draw calls grow with the number of car
 * types near the camera, not with the number of cars. Triangle counts default to the LOD budgets.
 */
export function trafficBudget(
  counts: TrafficCounts,
  trianglesPerLod: readonly number[] = TRAFFIC_LOD_TRIANGLES,
  drawsPerLod: readonly number[] = DRAWS_PER_LOD,
): { drawCalls: number; triangles: number } {
  let drawCalls = 0, triangles = 0;
  for (const key of Object.keys(counts.types)) {
    const per = counts.types[key];
    for (let l = 0; l < 4; l++) {
      const n = per[l] ?? 0;
      if (n <= 0) continue;
      drawCalls += drawsPerLod[l] ?? 1;
      triangles += n * (trianglesPerLod[l] ?? 0);
    }
  }
  if ((counts.shadows ?? 0) > 0) { drawCalls += 1; triangles += 2 * (counts.shadows ?? 0); }
  if (counts.ghost) { drawCalls += 1; triangles += counts.ghostTriangles ?? trianglesPerLod[0]; }
  return { drawCalls, triangles };
}
