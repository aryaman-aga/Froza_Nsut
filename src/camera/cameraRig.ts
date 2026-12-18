// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 11.
import type { CameraRig, CarVisual, GameContext } from '../core/contracts';
import { fallbackCamera } from '../app/fallbacks';

export function createCameraRig(ctx: GameContext, car: CarVisual): CameraRig {
  return fallbackCamera(ctx, car);
}
