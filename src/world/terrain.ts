// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 8.
import type { GameContext, GameSystem } from '../core/contracts';
import { fallbackTerrain } from '../app/fallbacks';

export async function createTerrain(ctx: GameContext): Promise<GameSystem> {
  return fallbackTerrain(ctx);
}
