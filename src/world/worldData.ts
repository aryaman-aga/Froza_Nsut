// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 2.
import type { AssetLoader, World } from '../core/contracts';
import { fallbackWorld } from '../app/fallbacks';

/** Load and parse public/data/world/* (architecture §5) into CPU-side query structures. */
export async function loadWorld(assets: AssetLoader): Promise<World> {
  return fallbackWorld();
}
