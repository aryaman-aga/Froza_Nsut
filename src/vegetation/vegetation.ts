// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 9.
import type { GameContext, GameSystem } from '../core/contracts';
import { nullSystem } from '../app/fallbacks';

/** Streamed scatter of trees, shrubs, ground cover and rocks; LOD cross-fade; runtime-baked impostors; colliders. */
export async function createVegetation(ctx: GameContext): Promise<GameSystem> {
  return nullSystem('vegetation(stub)');
}
