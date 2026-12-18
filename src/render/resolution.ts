// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 7.
import type { GameContext, RenderPipeline, ResolutionController } from '../core/contracts';
import { fallbackResolution } from '../app/fallbacks';

/** Dynamic resolution between AUTO_MIN_SCALE and quality.maxRenderScale, targeting the refresh rate. */
export function createResolutionController(ctx: GameContext, pipeline: RenderPipeline): ResolutionController {
  return fallbackResolution();
}
