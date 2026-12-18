# T4a: terrain, road and water textures; skies

## Done
- **Terrain layers** (`tools/assets/textures/terrain_textures.py`): grass `forrest_ground_01`, forest `forrest_ground_03`
  (needle litter), rock `rock_boulder_dry`, scree `rocks_ground_01`, snow `snow_02` (twig marks in-painted),
  dirt `dry_mud_field_001`, beach `ganges_river_pebbles`, field `grass_ground` (mown hay meadow: alpine farmland
  is grassland). All Poly Haven CC0.
- **Road surfaces** (`road_textures.py`): asphalt `asphalt_pit_lane`, asphalt_old `tarred_gravel` (chip seal),
  cobble `cobblestone_floor_08`, gravel `stadium_limestone_gravel_floor`, dirt `rocky_trail_02`.
- Shared processing in `pbrset.py`: low-frequency lighting flattened (luminance divided by a wrap blur), linear
  albedo calibrated (grass 0.085, forest 0.065, rock 0.19, scree 0.17, snow 0.78, dirt 0.11, beach 0.16,
  field 0.09, asphalt 0.065, asphalt_old 0.085, cobble 0.15, gravel 0.20, dirt road 0.13), height in albedo
  alpha (1..255, high-passed), normal-map tilt removed at mid/low frequencies (kills tile-lattice lines),
  roughness clamped to plausible ranges, metalness 0. Previews: `assets-src/previews/textures/{terrain,road}/`
  (`*_3x3.jpg` tiled albedo, `*_ground.jpg` ray-cast view from a car's eye height with a low sun, and
  `*_ground_sheet.jpg` contact sheets).
- **Misc** (`misc_textures.py`): `water_normal_a/b` (Phillips spectrum, 8 m and 2.5 m patches, different winds,
  lossless), `noise` (R/G value noise 8/16 cells, B void-and-cluster blue noise, A Worley F1; lossless),
  `cloud_shadow` (soft cover in R, lossless). Preview `assets-src/previews/textures/misc/misc_sheet.jpg`.
- **Skies** (`skies.py`): golden `table_mountain_1_puresky` (sun 12.8 deg, heading -45 = SW), midday
  `kloofendal_48d_partly_cloudy_puresky` (47.9 deg, heading -12), overcast `kloofendal_overcast_puresky`
  (glow at 21.9 deg, heading -30, sun ~1 % of the light). Sun found, a disc of 7 deg (10 deg overcast)
  in-painted with a harmonic fill; its energy -> `sun.illuminance`; lower hemisphere replaced by sunlit
  ground (the pure-sky files mirror the sky there, second sun included). Previews `assets-src/previews/sky/`.
- Fragment `public/data/manifests/textures.json`; tests `test_textures.py` (9 pass).

## Next (polish, if time)
- Snow normal map still shows some repeating dents at 10-30 m under a low sun (runtime anti-tiling needed).
- Size: ~61 MiB of terrain/road/misc WebP + 5.7 MiB skies. q 88 normals would save ~14 % at equal error.

## How to run
```
tools/cpu.sh .venv/bin/python tools/assets/textures/terrain_textures.py [--only grass,rock]
tools/cpu.sh .venv/bin/python tools/assets/textures/road_textures.py [--only asphalt]
tools/cpu.sh .venv/bin/python tools/assets/textures/misc_textures.py
tools/cpu.sh .venv/bin/python tools/assets/textures/skies.py [--only golden]   # downloads 3 x ~280 MB EXR once
.venv/bin/python -m pytest tools/assets/textures -q
node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs
```
Downloads are cached in `assets-src/cache/polyhaven/` (git-ignored). ambientCG downloads are blocked by the
network policy here (its zip host isn't allowed), so every set is Poly Haven.

## Known issues / notes for consumers
- Albedo alpha is height: decode with `premultiplyAlpha: 'none'` (ImageBitmap) and no colour-space conversion,
  or RGB gets scaled by alpha. Alpha is never 0 (1..255). Same for `noise.webp` (A = cellular).
- Normal maps are lossy WebP (plan: q 92). WebP lossy is always 4:2:0 chroma, which costs normal detail:
  ~9.5 deg mean error at mip 0, ~2.5 deg at mip 2 (8-bit quantisation alone is 0.2 deg).
- Snow albedo uses q 92 (plan q 88): at q 88 its very smooth surface gets block noise that reads as a seam.
