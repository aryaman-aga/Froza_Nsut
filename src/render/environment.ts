// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 7.
import type { Environment, GameContext } from '../core/contracts';
import { fallbackEnvironment } from '../app/fallbacks';

/** Sky, IBL, sun with cascaded shadows, atmosphere; patchMaterial(). Loads ctx.settings.value.lighting. */
export async function createEnvironment(ctx: GameContext): Promise<Environment> {
  return fallbackEnvironment(ctx);
}
