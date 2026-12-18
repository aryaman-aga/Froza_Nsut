// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 12.
import type { GameContext, Gameplay, VehicleSim } from '../core/contracts';
import { fallbackGameplay } from '../app/fallbacks';

/** Challenges, speed traps, viewpoints, GPS routing, fast travel, saved progress. */
export async function createGameplay(ctx: GameContext, sim: VehicleSim): Promise<Gameplay> {
  return fallbackGameplay();
}
