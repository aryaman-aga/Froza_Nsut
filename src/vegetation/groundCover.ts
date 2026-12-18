/**
 * Ground cover rules (Task 9): grass tufts, flowers, ferns, moss, dry branches, small stones.
 * Scattered per 32 m cell (scatter.ts GROUND_LAYERS) within quality.groundCoverDistance of the camera;
 * drawn with mesh LODs only (no impostors), no shadows for the small foliage, and thinned out with distance
 * per instance (each plant gets its own far limit), so the edge of the cover is a soft gradient, not a ring.
 */
import type { ModelEntry, QualityPreset } from '../core/contracts';

export interface GroundBands {
  /** End distance of each mesh LOD (m). */
  ends: number[];
  /** Fraction of the far limit that varies per instance (0 = hard edge). */
  thin: number;
  /** Cast shadows (only the bigger, solid pieces). */
  castShadow: boolean;
}

/** Ground species that may cast shadows (solid, larger than a hand). */
const SHADOW_IDS = new Set(['branches_dry', 'fern']);

export function groundBands(id: string, entry: ModelEntry | undefined, q: QualityPreset): GroundBands {
  const gcd = Math.max(10, q.groundCoverDistance);
  const lods = entry?.lods?.length ? entry.lods.map((l) => l.maxDistance) : [gcd];
  const last = lods[lods.length - 1] || gcd;
  // Manifest distances are authored for the medium radius (60 m): scale them to this preset's radius.
  const k = gcd / Math.max(1, last);
  const ends = lods.map((d, i) => (i === lods.length - 1 ? gcd : Math.min(gcd * 0.9, d * k)));
  return { ends, thin: 0.45, castShadow: SHADOW_IDS.has(id) && q.shadowDistance > 0 };
}
