/**
 * Vegetation species table and placement rules (Task 9). Pure TypeScript with no three.js import, because
 * the scatter worker (a module worker does not see the page's import map) and the Node tests use it.
 *
 * Every rule reads a sampled environment (`ScatterEnv`): altitude, slope, the world masks (forest density,
 * wetness, macro variation, vegetation allowed), the 8 splat layer weights and the region. The scatter
 * (scatter.ts) walks hash-jittered grids per cell and asks these functions how likely a plant is at a
 * candidate point and which species it should be.
 */

export type SpeciesKind = 'tree' | 'young' | 'shrub' | 'rock' | 'cliff' | 'deadwood' | 'ground';

export interface SpeciesDef {
  /** Catalog model id. */
  id: string;
  kind: SpeciesKind;
  /** Altitude band in metres above the lake: weight 0 below a, ramps to 1 at b, 1 until c, 0 at d. */
  alt: [number, number, number, number];
  /** Uniform random scale range. */
  scale: [number, number];
  /** Radius (m, at scale 1) around the origin used to find the lowest ground under the base (no floating). */
  footprint: number;
  /** Extra depth (m, at scale 1) the base is pushed into the ground. */
  sink: number;
  /** 0 = stays upright (trees), 1 = aligned to the terrain normal (rocks, ground cover). */
  tilt: number;
}

/** Region codes used by the rules (matched from world.json region ids/names, see regionCode). */
export const enum Region {
  None = 0, Vellhaven = 1, Kaltenjoch = 2, Grauspitz = 3, Mirrenwald = 4, Sonnhang = 5,
  Hofstetten = 6, Ilsbach = 7, Lake = 8, Steinbogen = 9,
}

/** Map a world.json region (id or name) to a rule code. Unknown regions get Region.None. */
export function regionCode(idOrName: string): Region {
  const s = idOrName.toLowerCase();
  if (s.includes('vellhaven')) return Region.Vellhaven;
  if (s.includes('kaltenjoch')) return Region.Kaltenjoch;
  if (s.includes('grauspitz')) return Region.Grauspitz;
  if (s.includes('mirrenwald')) return Region.Mirrenwald;
  if (s.includes('sonnhang')) return Region.Sonnhang;
  if (s.includes('hofstetten')) return Region.Hofstetten;
  if (s.includes('ilsbach')) return Region.Ilsbach;
  if (s.includes('steinbogen')) return Region.Steinbogen;
  if (s.includes('lake') || s.includes('vellen') || s.includes('island')) return Region.Lake;
  return Region.None;
}

/**
 * The species. Index in this array = species index in scatter output (shared by worker and main thread).
 * Altitudes are relative to the lake (y = 0): valley floor 0–150 m, pass saddle ~820 m, treeline ~1550 m.
 */
export const SPECIES: SpeciesDef[] = [
  // Canopy trees.
  { id: 'tree_fir', kind: 'tree', alt: [40, 220, 1380, 1620], scale: [0.72, 1.18], footprint: 0.55, sink: 0.25, tilt: 0 },
  { id: 'tree_pine', kind: 'tree', alt: [120, 380, 1450, 1700], scale: [0.72, 1.15], footprint: 0.45, sink: 0.25, tilt: 0 },
  { id: 'tree_larch', kind: 'tree', alt: [760, 1120, 1560, 1760], scale: [0.7, 1.12], footprint: 0.45, sink: 0.25, tilt: 0 },
  { id: 'tree_beech', kind: 'tree', alt: [-20, 10, 640, 940], scale: [0.7, 1.1], footprint: 0.5, sink: 0.25, tilt: 0 },
  { id: 'tree_birch', kind: 'tree', alt: [-20, 5, 820, 1180], scale: [0.72, 1.15], footprint: 0.3, sink: 0.2, tilt: 0 },
  { id: 'tree_broadleaf_small', kind: 'tree', alt: [-20, 5, 560, 860], scale: [0.75, 1.3], footprint: 0.3, sink: 0.2, tilt: 0 },
  // Young trees and saplings (understory, forest edges, clearings).
  { id: 'tree_fir_young', kind: 'young', alt: [40, 220, 1450, 1680], scale: [0.6, 1.35], footprint: 0.2, sink: 0.1, tilt: 0 },
  { id: 'tree_pine_young', kind: 'young', alt: [120, 380, 1550, 1760], scale: [0.6, 1.35], footprint: 0.2, sink: 0.1, tilt: 0 },
  { id: 'tree_fir_sapling', kind: 'young', alt: [40, 220, 1500, 1720], scale: [0.6, 1.4], footprint: 0.1, sink: 0.05, tilt: 0 },
  { id: 'tree_pine_sapling', kind: 'young', alt: [120, 380, 1650, 1820], scale: [0.6, 1.4], footprint: 0.1, sink: 0.05, tilt: 0 },
  // Shrubs.
  { id: 'shrub_a', kind: 'shrub', alt: [-20, 0, 1250, 1600], scale: [0.7, 1.5], footprint: 0.3, sink: 0.08, tilt: 0.3 },
  { id: 'shrub_b', kind: 'shrub', alt: [-20, 0, 1250, 1600], scale: [0.7, 1.5], footprint: 0.3, sink: 0.08, tilt: 0.3 },
  { id: 'shrub_c', kind: 'shrub', alt: [-20, 0, 1400, 1750], scale: [0.7, 1.5], footprint: 0.3, sink: 0.08, tilt: 0.3 },
  { id: 'shrub_d', kind: 'shrub', alt: [-20, 0, 1400, 1750], scale: [0.7, 1.5], footprint: 0.3, sink: 0.08, tilt: 0.3 },
  // Rocks, cliffs, deadwood.
  { id: 'rock_a', kind: 'rock', alt: [-50, -40, 2500, 2600], scale: [0.6, 1.6], footprint: 0.8, sink: 0.25, tilt: 0.85 },
  { id: 'rock_b', kind: 'rock', alt: [-50, -40, 2500, 2600], scale: [0.6, 1.6], footprint: 0.8, sink: 0.25, tilt: 0.85 },
  { id: 'boulder_a', kind: 'rock', alt: [-50, -40, 2500, 2600], scale: [0.6, 1.5], footprint: 1.2, sink: 0.35, tilt: 0.7 },
  { id: 'rock_moss_a', kind: 'rock', alt: [-50, -40, 1700, 1900], scale: [0.6, 1.4], footprint: 0.6, sink: 0.2, tilt: 0.9 },
  { id: 'rock_moss_b', kind: 'rock', alt: [-50, -40, 1700, 1900], scale: [0.6, 1.4], footprint: 0.6, sink: 0.2, tilt: 0.9 },
  { id: 'rock_moss_c', kind: 'rock', alt: [-50, -40, 1700, 1900], scale: [0.6, 1.4], footprint: 0.8, sink: 0.2, tilt: 0.9 },
  { id: 'cliff_a', kind: 'cliff', alt: [-50, -40, 2500, 2600], scale: [0.8, 1.7], footprint: 3.0, sink: 1.2, tilt: 0 },
  { id: 'cliff_b', kind: 'cliff', alt: [-50, -40, 2500, 2600], scale: [0.8, 1.7], footprint: 3.0, sink: 1.2, tilt: 0 },
  { id: 'deadwood_trunk', kind: 'deadwood', alt: [-20, 40, 1550, 1700], scale: [0.7, 1.3], footprint: 2.5, sink: 0.12, tilt: 1 },
  { id: 'stump_a', kind: 'deadwood', alt: [-20, 40, 1550, 1700], scale: [0.75, 1.3], footprint: 0.35, sink: 0.06, tilt: 0.4 },
  { id: 'stump_b', kind: 'deadwood', alt: [-20, 40, 1550, 1700], scale: [0.75, 1.3], footprint: 0.35, sink: 0.06, tilt: 0.4 },
  // Ground cover (near the camera only).
  { id: 'grass_tuft_a', kind: 'ground', alt: [-20, 0, 1650, 1900], scale: [0.7, 1.35], footprint: 0.15, sink: 0.04, tilt: 0.8 },
  { id: 'grass_tuft_b', kind: 'ground', alt: [-20, 0, 1650, 1900], scale: [0.7, 1.35], footprint: 0.15, sink: 0.04, tilt: 0.8 },
  { id: 'flower_dandelion', kind: 'ground', alt: [-20, 0, 1300, 1600], scale: [0.75, 1.3], footprint: 0.08, sink: 0.02, tilt: 0.6 },
  { id: 'flower_celandine', kind: 'ground', alt: [-20, 0, 1100, 1400], scale: [0.75, 1.3], footprint: 0.08, sink: 0.02, tilt: 0.6 },
  { id: 'fern', kind: 'ground', alt: [-20, 0, 1350, 1600], scale: [0.65, 1.35], footprint: 0.15, sink: 0.04, tilt: 0.5 },
  { id: 'moss_patch', kind: 'ground', alt: [-20, 0, 1700, 2000], scale: [0.7, 1.5], footprint: 0.4, sink: 0.03, tilt: 1 },
  { id: 'branches_dry', kind: 'ground', alt: [-20, 0, 1600, 1800], scale: [0.7, 1.3], footprint: 0.6, sink: 0.03, tilt: 1 },
  { id: 'stone_small', kind: 'ground', alt: [-50, -40, 2500, 2600], scale: [0.6, 1.6], footprint: 0.15, sink: 0.05, tilt: 1 },
];

export const SPECIES_INDEX: Record<string, number> = Object.fromEntries(SPECIES.map((s, i) => [s.id, i]));
const S = SPECIES_INDEX;

/** Layer order of the splat maps (architecture §5.3). */
export const L_GRASS = 0, L_FOREST = 1, L_ROCK = 2, L_SCREE = 3, L_SNOW = 4, L_DIRT = 5, L_BEACH = 6, L_FIELD = 7;

/** Environment at a candidate point (filled by scatter.ts; allocation-free reuse). */
export interface ScatterEnv {
  x: number; z: number;
  /** Terrain height (m). */
  h: number;
  /** Terrain normal (unit). */
  nx: number; ny: number; nz: number;
  /** Slope angle (radians). */
  slope: number;
  /** masks.png channels 0..1. */
  forest: number; wet: number; variation: number; allowed: number;
  /** Splat layer weights 0..1 (meta.layers order). */
  w: Float32Array;
  region: Region;
}

export function createEnv(): ScatterEnv {
  return { x: 0, z: 0, h: 0, nx: 0, ny: 1, nz: 0, slope: 0, forest: 0, wet: 0, variation: 0.5, allowed: 1, w: new Float32Array(8), region: Region.None };
}

export const band = (x: number, a: number, b: number, c: number, d: number) =>
  x <= a || x >= d ? 0 : x < b ? (x - a) / (b - a) : x <= c ? 1 : (d - x) / (d - c);
export const sstep = (e0: number, e1: number, x: number) => {
  const t = x <= e0 ? 0 : x >= e1 ? 1 : (x - e0) / (e1 - e0);
  return t * t * (3 - 2 * t);
};
const altW = (i: number, h: number) => { const a = SPECIES[i].alt; return band(h, a[0], a[1], a[2], a[3]); };
const DEG = Math.PI / 180;

/** Region multipliers for canopy species: fir, pine, larch, beech, birch, broadleaf. */
const REGION_TREES: Record<number, [number, number, number, number, number, number]> = {
  [Region.None]: [1, 1, 1, 1, 1, 1],
  [Region.Mirrenwald]: [2.4, 1.1, 0.6, 0.22, 0.3, 0.08],
  [Region.Vellhaven]: [0.45, 0.35, 0.3, 1.9, 1.9, 2.6],
  [Region.Hofstetten]: [0.7, 0.5, 0.45, 1.6, 1.4, 1.9],
  [Region.Sonnhang]: [0.8, 0.6, 1.7, 0.8, 1.1, 1.0],
  [Region.Kaltenjoch]: [1.25, 1.15, 1.5, 0.55, 0.7, 0.35],
  [Region.Grauspitz]: [0.9, 1.35, 1.9, 0.25, 0.4, 0.15],
  [Region.Ilsbach]: [1.0, 0.8, 0.5, 1.6, 1.4, 0.8],
  [Region.Lake]: [0.8, 1.3, 0.4, 1.1, 1.6, 1.1],
  [Region.Steinbogen]: [1, 1, 1, 1, 1, 1],
};
const CANOPY = [S.tree_fir, S.tree_pine, S.tree_larch, S.tree_beech, S.tree_birch, S.tree_broadleaf_small];

/** Hard exclusions shared by all plants (water handled by the scatter). */
function ground(e: ScatterEnv): number {
  const w = e.w;
  // Not on snow, beach pebbles, bare tracks or field interiors; sparse on bare rock.
  return (1 - sstep(0.35, 0.7, w[L_SNOW])) * (1 - sstep(0.4, 0.8, w[L_BEACH])) * (1 - sstep(0.55, 0.9, w[L_DIRT]));
}

/**
 * Probability (0..1) of a canopy tree at a candidate of the canopy grid (~5 m spacing), before quality density.
 * Forest mask drives closed forest; open meadows get rare solitary trees; field edges get hedgerow trees.
 */
export function canopyProbability(e: ScatterEnv): number {
  if (e.allowed < 0.5) return 0;
  const w = e.w;
  const g = ground(e);
  if (g <= 0) return 0;
  const F = e.forest;
  const forest = F > 0.04 ? Math.pow(sstep(0.04, 0.85, F), 0.8) * 0.96 : 0;
  // Solitary trees on meadows near the village and farms, fewer high up.
  const meadowRate = e.region === Region.Vellhaven || e.region === Region.Hofstetten ? 0.018
    : e.region === Region.Sonnhang ? 0.011 : 0.006;
  const meadow = (1 - F) * w[L_GRASS] * meadowRate * (1 - sstep(1200, 1600, e.h));
  // Hedgerow trees on field edges (field weight in the transition band).
  const wf = w[L_FIELD];
  const hedge = 4 * wf * (1 - wf) * (e.region === Region.Hofstetten ? 0.06 : 0.025);
  const inField = 1 - sstep(0.55, 0.85, wf);
  // Steep bare rock: only a few pines on ledges.
  const rocky = 1 - 0.85 * sstep(0.45, 0.85, w[L_ROCK]) * sstep(38 * DEG, 50 * DEG, e.slope);
  return Math.max(forest * inField, meadow * inField, hedge) * g * rocky;
}

/** Canopy species weights (6 entries in CANOPY order) for this environment. Returns the total. */
export function canopyWeights(e: ScatterEnv, out: Float32Array): number {
  const w = e.w, F = e.forest, h = e.h;
  const rock = w[L_ROCK] + w[L_SCREE];
  const steep = sstep(18 * DEG, 38 * DEG, e.slope);
  const edge = 4 * F * (1 - F);
  const v = e.variation;
  const reg = REGION_TREES[e.region] ?? REGION_TREES[Region.None];
  // Spruce/fir: the montane default, likes moisture and closed forest.
  out[0] = altW(S.tree_fir, h) * (0.55 + 0.9 * F) * (0.8 + 0.6 * e.wet) * (0.7 + 0.6 * sstep(0.25, 0.6, v)) * reg[0];
  // Pine: dry, rocky, steep ground; patches where macro variation is low.
  out[1] = altW(S.tree_pine, h) * (0.2 + 1.3 * rock + 0.7 * steep) * (1 - 0.55 * e.wet) * (0.55 + 0.9 * (1 - sstep(0.2, 0.55, v))) * reg[1];
  // Larch: treeline and open high slopes.
  out[2] = altW(S.tree_larch, h) * (0.5 + 0.9 * (1 - F) + 0.4 * steep) * reg[2];
  // Beech: low slopes in stands (macro variation high), not on steep rock.
  out[3] = altW(S.tree_beech, h) * (0.25 + 1.4 * sstep(0.45, 0.78, v)) * (1 - 0.65 * steep) * (1 - 0.6 * rock) * reg[3];
  // Birch: edges, wet ground, pioneer on open ground.
  out[4] = altW(S.tree_birch, h) * (0.12 + 0.8 * edge + 0.7 * e.wet + 0.25 * (1 - F)) * reg[4];
  // Small broadleaf: open ground near settlements and fields.
  out[5] = altW(S.tree_broadleaf_small, h) * (0.06 + 0.8 * (1 - F)) * (1 - 0.5 * steep) * reg[5];
  return out[0] + out[1] + out[2] + out[3] + out[4] + out[5];
}

/** Canopy species index chosen by weights (r in [0,1)). -1 if every weight is 0. */
export function pickCanopy(e: ScatterEnv, r: number, tmp: Float32Array): number {
  const total = canopyWeights(e, tmp);
  if (total <= 1e-6) return -1;
  let t = r * total;
  for (let i = 0; i < 6; i++) { t -= tmp[i]; if (t < 0) return CANOPY[i]; }
  return CANOPY[5];
}

/** Probability and choice for the understory grid (~3.2 m): young trees, saplings and shrubs. */
export function understoryProbability(e: ScatterEnv): number {
  if (e.allowed < 0.5) return 0;
  const g = ground(e);
  if (g <= 0) return 0;
  const F = e.forest, w = e.w;
  const edge = 4 * F * (1 - F);
  // Inside closed forest: a few young trees; at edges and in clearings: more young trees and shrubs.
  const p = 0.05 * F + 0.3 * edge + 0.02 * w[L_GRASS] * (1 - F) + 0.06 * e.wet * (1 - F);
  const inField = 1 - sstep(0.4, 0.75, w[L_FIELD]);
  const bareRock = 1 - 0.8 * sstep(0.5, 0.9, w[L_ROCK]);
  return p * g * inField * bareRock * (1 - sstep(1650, 1850, e.h));
}

export function pickUnderstory(e: ScatterEnv, r: number): number {
  const F = e.forest, h = e.h;
  const fir = altW(S.tree_fir_young, h) * (0.4 + 0.8 * F) * (e.region === Region.Mirrenwald ? 2 : 1);
  const pine = altW(S.tree_pine_young, h) * (0.25 + 0.9 * (e.w[L_ROCK] + e.w[L_SCREE]) + 0.3 * (1 - e.wet));
  const firS = altW(S.tree_fir_sapling, h) * (0.3 + 0.5 * F);
  const pineS = altW(S.tree_pine_sapling, h) * (0.2 + 0.6 * (e.w[L_ROCK] + e.w[L_SCREE]));
  const shrub = (0.5 + 1.2 * (1 - F) + 0.6 * e.wet) * band(h, -20, 0, 1300, 1700);
  const total = fir + pine + firS + pineS + shrub;
  if (total <= 1e-6) return -1;
  let t = r * total;
  if ((t -= fir) < 0) return S.tree_fir_young;
  if ((t -= pine) < 0) return S.tree_pine_young;
  if ((t -= firS) < 0) return S.tree_fir_sapling;
  if ((t -= pineS) < 0) return S.tree_pine_sapling;
  // Shrub variant: a/b lower and wetter, c/d higher and drier.
  const f = t / shrub;
  const split = 1 - 0.7 * sstep(500, 1100, h); // share of a/b
  if (f < split) return f < split * 0.5 ? S.shrub_a : S.shrub_b;
  return f < split + (1 - split) * 0.5 ? S.shrub_c : S.shrub_d;
}

/** Rocks and boulders grid (~9 m). */
export function rockProbability(e: ScatterEnv): number {
  if (e.allowed < 0.5) return 0;
  const w = e.w;
  const rock = w[L_ROCK], scree = w[L_SCREE];
  return Math.min(0.6, 0.32 * scree + 0.22 * rock + 0.05 * sstep(25 * DEG, 40 * DEG, e.slope) + 0.035 * e.forest + 0.03 * w[L_BEACH]) * (1 - 0.7 * w[L_FIELD]);
}

export function pickRock(e: ScatterEnv, r: number): number {
  const F = e.forest;
  const moss = F * (0.6 + 0.8 * e.wet) * band(e.h, -50, -40, 1500, 1800);
  const bare = 0.4 + e.w[L_ROCK] + e.w[L_SCREE] + 0.4 * (1 - F);
  const t = r * (moss + bare);
  if (t < moss) { const f = t / moss; return f < 0.38 ? S.rock_moss_a : f < 0.72 ? S.rock_moss_b : S.rock_moss_c; }
  const f = (t - moss) / bare;
  return f < 0.42 ? S.rock_a : f < 0.84 ? S.rock_b : S.boulder_a;
}

/** Cliff outcrops on steep rock (~20 m grid). */
export function cliffProbability(e: ScatterEnv): number {
  if (e.allowed < 0.5) return 0;
  return 0.75 * sstep(40 * DEG, 55 * DEG, e.slope) * sstep(0.35, 0.7, e.w[L_ROCK] + 0.5 * e.w[L_SCREE]);
}

/** Deadwood and stumps (~9 m grid): forests, logging clearings in Mirrenwald. */
export function deadwoodProbability(e: ScatterEnv): number {
  if (e.allowed < 0.5) return 0;
  const F = e.forest;
  const clearing = e.region === Region.Mirrenwald ? 0.16 * 4 * F * (1 - F) : 0.02 * 4 * F * (1 - F);
  return (0.045 * sstep(0.35, 0.8, F) + clearing) * ground(e) * (1 - sstep(0.5, 0.9, e.w[L_ROCK]));
}

export function pickDeadwood(e: ScatterEnv, r: number): number {
  const stumpBias = e.region === Region.Mirrenwald ? 0.75 : 0.55;
  return r < stumpBias ? (r < stumpBias / 2 ? S.stump_a : S.stump_b) : S.deadwood_trunk;
}

/** Ground cover grid (~1.1 m, near the camera): probability of any plant/stone at a candidate. */
export function groundProbability(e: ScatterEnv): number {
  if (e.allowed < 0.35) return 0;
  const w = e.w, F = e.forest;
  const grass = (w[L_GRASS] + 0.55 * w[L_FIELD]) * (1 - 0.6 * F);
  const floor = w[L_FOREST] * (0.35 + 0.5 * F);
  const stones = 0.5 * w[L_SCREE] + 0.25 * w[L_ROCK] + 0.25 * w[L_BEACH] + 0.15 * w[L_DIRT];
  return Math.min(0.85, 0.55 * grass + 0.42 * floor + 0.3 * stones) * (1 - sstep(0.4, 0.8, w[L_SNOW]));
}

export function pickGround(e: ScatterEnv, r: number): number {
  const w = e.w, F = e.forest;
  const grassW = (w[L_GRASS] + 0.55 * w[L_FIELD]) * (1 - 0.6 * F);
  const meadow = e.region === Region.Sonnhang ? 1 : e.region === Region.Hofstetten || e.region === Region.Vellhaven ? 0.45 : 0.25;
  const dandelion = grassW * 0.16 * meadow * (1 - 0.6 * e.wet) * band(e.h, -20, 0, 1300, 1600);
  const celandine = (grassW * 0.25 + w[L_FOREST] * 0.15) * e.wet * 0.5 * (0.4 + 4 * F * (1 - F)) * band(e.h, -20, 0, 1100, 1400);
  const tufts = grassW * 0.9;
  const fern = w[L_FOREST] * (0.25 + 0.6 * e.wet) * (0.3 + F) * band(e.h, -20, 0, 1350, 1600);
  const moss = w[L_FOREST] * (0.12 + 0.35 * e.wet) * (0.4 + F);
  const branches = w[L_FOREST] * 0.18 * F;
  const stones = 0.6 * w[L_SCREE] + 0.35 * w[L_ROCK] + 0.4 * w[L_BEACH] + 0.25 * w[L_DIRT] + 0.03;
  const total = dandelion + celandine + tufts + fern + moss + branches + stones;
  let t = r * total;
  if (t < tufts) return t < tufts * 0.5 ? S.grass_tuft_a : S.grass_tuft_b;
  t -= tufts;
  if ((t -= dandelion) < 0) return S.flower_dandelion;
  if ((t -= celandine) < 0) return S.flower_celandine;
  if ((t -= fern) < 0) return S.fern;
  if ((t -= moss) < 0) return S.moss_patch;
  if ((t -= branches) < 0) return S.branches_dry;
  return S.stone_small;
}

/**
 * Scale multiplier from the environment: smaller trees near the treeline and on poor rocky ground,
 * taller in dense, moist forest.
 */
export function sizeFactor(kind: SpeciesKind, e: ScatterEnv): number {
  if (kind !== 'tree' && kind !== 'young') return 1;
  const treeline = 1 - 0.38 * sstep(1250, 1650, e.h);
  const poor = 1 - 0.18 * sstep(0.3, 0.8, e.w[L_ROCK] + e.w[L_SCREE]);
  const rich = 0.9 + 0.16 * e.forest;
  return treeline * poor * rich;
}
