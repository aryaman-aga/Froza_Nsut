// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 12.
import type { GameContext, GameSystem, UI, UIDeps } from '../core/contracts';
import { fallbackUI } from '../app/fallbacks';

/** DOM UI. At creation only ctx.canvas, settings, events and caps are ready; the rest arrives in worldReady(). */
export async function createUI(ctx: GameContext, deps: UIDeps): Promise<UI & GameSystem> {
  return fallbackUI(ctx, deps);
}
