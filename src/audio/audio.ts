// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 13.
import type { AudioSystem, GameContext } from '../core/contracts';
import { fallbackAudio } from '../app/fallbacks';

/** Web Audio synthesis: engine, tyres, surfaces, wind, impacts, ambience, UI sounds. */
export async function createAudio(ctx: GameContext): Promise<AudioSystem> {
  return fallbackAudio();
}
