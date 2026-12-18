// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 13.
import type { Input } from '../core/contracts';
import { fallbackInput } from '../app/fallbacks';

/** Keyboard + gamepad with smoothing (keyboard steering rate-limited and speed-sensitive via setSpeed()). */
export function createInput(target: Window): Input {
  return fallbackInput(target);
}
