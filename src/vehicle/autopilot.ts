// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 10.
import type { Autopilot, World } from '../core/contracts';
import { fallbackAutopilot } from '../app/fallbacks';

/** Path follower used for the title flyover drive, the benchmark, medal tuning and tests. */
export function createAutopilot(world: World): Autopilot {
  return fallbackAutopilot();
}
