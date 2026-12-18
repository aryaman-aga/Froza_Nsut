// STUB (integrator): replaced by its owner task (Task 17b). Keep the exported signature.
import type { GameContext, TrafficVisuals } from '../core/contracts';

export async function createTrafficVisuals(ctx: GameContext): Promise<TrafficVisuals> {
  void ctx;
  return { sync() {}, applySettings() {}, stats: { cars: 0, drawCalls: 0, triangles: 0 }, dispose() {} };
}
