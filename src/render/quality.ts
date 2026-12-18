/**
 * Graphics presets and the automatic preset choice (plan Task 7, design §7.4).
 *
 * choosePreset: software → low. Otherwise the loading-time benchmark score (1.0 ≈ M1 Pro class at its native
 * resolution) is scaled by native pixels relative to 3456×2234 (MacBook Pro 16"), mapped to a preset, and capped
 * by the GPU tier (tier 1 → medium, tier 2 → high, tier 3 → ultra). Never ultra below tier 3.
 * Owner: Task 7.
 */
import type { Capabilities, PresetId, QualityPreset } from '../core/contracts';

export const PRESETS: Record<PresetId, QualityPreset> = {
  ultra: {
    id: 'ultra', shadowMapSize: 4096, shadowCascades: 4, shadowDistance: 500,
    vegetationDensity: 1, treeMeshDistance: 220, treeImpostorDistance: 2500, groundCoverDistance: 90, propDistance: 700,
    terrainBaseSpacing: 0.5, terrainLodScale: 1.5, textureMaxSize: 4096, anisotropy: 16,
    ao: true, bloom: true, smaa: true, waterReflectionScale: 0.6, carProbeSize: 256, maxRenderScale: 1,
  },
  high: {
    id: 'high', shadowMapSize: 3072, shadowCascades: 4, shadowDistance: 400,
    vegetationDensity: 0.85, treeMeshDistance: 190, treeImpostorDistance: 2000, groundCoverDistance: 75, propDistance: 550,
    terrainBaseSpacing: 1, terrainLodScale: 1.25, textureMaxSize: 2048, anisotropy: 16,
    ao: true, bloom: true, smaa: true, waterReflectionScale: 0.5, carProbeSize: 256, maxRenderScale: 1,
  },
  medium: {
    id: 'medium', shadowMapSize: 2048, shadowCascades: 3, shadowDistance: 300,
    vegetationDensity: 0.7, treeMeshDistance: 160, treeImpostorDistance: 1500, groundCoverDistance: 60, propDistance: 400,
    terrainBaseSpacing: 1, terrainLodScale: 1, textureMaxSize: 2048, anisotropy: 8,
    ao: true, bloom: true, smaa: true, waterReflectionScale: 0.4, carProbeSize: 128, maxRenderScale: 1,
  },
  low: {
    id: 'low', shadowMapSize: 1024, shadowCascades: 2, shadowDistance: 180,
    vegetationDensity: 0.45, treeMeshDistance: 110, treeImpostorDistance: 900, groundCoverDistance: 35, propDistance: 250,
    terrainBaseSpacing: 2, terrainLodScale: 0.75, textureMaxSize: 1024, anisotropy: 4,
    ao: false, bloom: false, smaa: true, waterReflectionScale: 0, carProbeSize: 0, maxRenderScale: 0.85,
  },
};

/** Native pixels of the reference display (MacBook Pro 16"). */
export const REFERENCE_PIXELS = 3456 * 2234;
/**
 * Effective score (benchmark score × reference pixels / native pixels) a preset needs to hold 60 fps with dynamic
 * resolution. Also used by the resolution controller for the starting render scale.
 * Calibrated on an M2 (8-core GPU) driving the five test places with vsync (19 Dec): it scores ≈ 0.38 at
 * 1280×720 (effective 3.2), where medium holds 60, and ≈ 0.63 at 1920×1080 (effective 2.4), where medium falls to
 * 30-40 fps in the forest and gorge even at the 0.7071 scale floor (the terrain's fragment shader dominates), so
 * medium needs ≈ 2.8. high and ultra cost 1.6× and 1.4× the preset below (uncapped frame times at 1280×720).
 */
export const PRESET_COST: Record<PresetId, number> = { ultra: 6.2, high: 4.4, medium: 2.8, low: 0.28 };
/** Score assumed per tier when no benchmark ran. */
const TIER_SCORE = [0.02, 0.45, 1.1, 2.6];
const ORDER: PresetId[] = ['low', 'medium', 'high', 'ultra'];
const TIER_CAP: PresetId[] = ['low', 'medium', 'high', 'ultra'];

/** Benchmark score scaled to the native pixel count (higher = more headroom). */
export function effectiveScore(caps: Capabilities): number {
  const score = caps.benchmarkScore !== undefined && Number.isFinite(caps.benchmarkScore) && caps.benchmarkScore > 0
    ? caps.benchmarkScore : TIER_SCORE[caps.tier] ?? 0.45;
  const px = Math.max(1, (caps.nativeWidth || 1920) * (caps.nativeHeight || 1080));
  return score * REFERENCE_PIXELS / px;
}

/** Preset from GPU tier, benchmark score, native pixel count and memory. Software or unknown-weak GPUs -> 'low'. */
export function choosePreset(caps: Capabilities): PresetId {
  if (caps.isSoftware || caps.tier === 0) return 'low';
  const eff = effectiveScore(caps);
  let i = eff >= PRESET_COST.ultra ? 3 : eff >= PRESET_COST.high ? 2 : eff >= PRESET_COST.medium ? 1 : 0;
  i = Math.min(i, ORDER.indexOf(TIER_CAP[caps.tier] ?? 'medium'));
  // Little memory (≤ 4 GB reported) can't hold the high presets' shadow maps and textures.
  if (caps.deviceMemoryGB > 0 && caps.deviceMemoryGB <= 4) i = Math.min(i, 1);
  return ORDER[Math.max(0, i)];
}
