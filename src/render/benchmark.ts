// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 7.
import type { WebGLRenderer } from 'three';
import type { BenchmarkRun, Capabilities, GameContext, RenderStats } from '../core/contracts';
import { fallbackBenchmarkResult } from '../app/fallbacks';

/** ~1 s synthetic GPU test during loading. Returns a relative score (1.0 ≈ M1 Pro class at native resolution). */
export async function runStartupBenchmark(renderer: WebGLRenderer, caps: Capabilities): Promise<number> {
  return caps.isSoftware ? 0.02 : 1;
}

/** The benchmark from settings: a fixed camera flight over the lake and along a road for `seconds`. */
export function startBenchmark(ctx: GameContext, getStats: () => RenderStats, seconds = 60): BenchmarkRun {
  let t = 0;
  return {
    update(c, frameMs) { t += frameMs / 1000; return t >= Math.min(seconds, 1); },
    result() { return fallbackBenchmarkResult(ctx); },
  };
}
