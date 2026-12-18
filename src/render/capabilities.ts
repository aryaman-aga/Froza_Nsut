// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 7.
import type { WebGLRenderer } from 'three';
import type { Capabilities } from '../core/contracts';
import { fallbackCaps } from '../app/fallbacks';

/** GPU, native size, refresh rate (measured over ~0.5 s of rAF), extensions, browser. */
export async function probeCapabilities(renderer: WebGLRenderer, canvas: HTMLCanvasElement): Promise<Capabilities> {
  return fallbackCaps(renderer, canvas);
}
