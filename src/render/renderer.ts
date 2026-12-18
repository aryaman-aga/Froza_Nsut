// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 7.
import type { WebGLRenderer } from 'three';
import { fallbackRenderer } from '../app/fallbacks';

/** WebGL 2 renderer configured for the game (no tone mapping here: the post pipeline does it). */
export function createRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
  return fallbackRenderer(canvas);
}
