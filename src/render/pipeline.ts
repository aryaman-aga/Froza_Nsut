// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 7.
import type { GameContext, RenderPipeline } from '../core/contracts';
import { fallbackPipeline } from '../app/fallbacks';

/** Post chain: N8AO, bloom, AgX tone mapping, grade, SMAA, vignette, grain, speed blur. */
export async function createPipeline(ctx: GameContext): Promise<RenderPipeline> {
  return fallbackPipeline(ctx);
}
