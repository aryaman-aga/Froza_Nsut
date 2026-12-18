// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 2.
import type { ColliderWorld } from '../core/contracts';
import { fallbackColliders } from '../app/fallbacks';

/** Uniform-grid collider world (cell size in m). */
export function createColliderWorld(cellSize = 16): ColliderWorld {
  return fallbackColliders();
}
