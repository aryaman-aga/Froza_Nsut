// STUB (integrator): replaced by its owner task. The exported signature is the contract (plan: Interfaces). Owner: Task 7.
import type { Capabilities, PresetId, QualityPreset } from '../core/contracts';
import { FALLBACK_PRESETS } from '../app/fallbacks';

export const PRESETS: Record<PresetId, QualityPreset> = FALLBACK_PRESETS;

/** Preset from GPU tier, benchmark score, native pixel count and memory. Software or unknown-weak GPUs -> 'low'. */
export function choosePreset(caps: Capabilities): PresetId {
  return caps.isSoftware ? 'low' : 'medium';
}
