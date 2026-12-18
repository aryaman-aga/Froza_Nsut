// STUB (integrator): replaced by its owner task (Task 17a). Keep the exported signature.
import type { GameContext, TrafficSystem } from '../core/contracts';
import { fallbackTraffic } from '../app/fallbacks';

export async function createTraffic(ctx: GameContext): Promise<TrafficSystem> {
  void ctx;
  return fallbackTraffic();
}
