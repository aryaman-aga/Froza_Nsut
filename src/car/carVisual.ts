// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 11.
import type { CarSpec, CarVisual, GameContext } from '../core/contracts';
import { fallbackCar } from '../app/fallbacks';

export async function createCarVisual(ctx: GameContext, spec: CarSpec): Promise<CarVisual> {
  return fallbackCar(ctx, spec);
}
