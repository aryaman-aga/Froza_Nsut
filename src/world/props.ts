// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 9.
import type { GameContext, GameSystem } from '../core/contracts';
import { nullSystem } from '../app/fallbacks';

/** Buildings, bridges and road furniture from world.placements (instanced, LOD, colliders registered). */
export async function createProps(ctx: GameContext): Promise<GameSystem> {
  return nullSystem('props(stub)');
}
