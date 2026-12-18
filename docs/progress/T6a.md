# T6a: Architecture kit (Blender) — progress

## Done
- Shared materials (`tools/blender/architecture/materials.py`): Plaster, Timber, TimberWeathered, Stone, StoneBlock,
  RoofShingle, RoofSlate, Concrete, Copper (photo scans from Poly Haven, processed in `textures.py`: 1024², low-frequency
  lighting flattened, albedo calibrated), Details (2048² opaque atlas: windows with lace curtains, doors, shutters, signs,
  clock...) and DetailsMask (1024×2048 alpha MASK: sawn balustrades, geraniums, railing, slats) painted in `atlas.py`;
  plain Metal/MetalDark/Hull/Canvas/Water/Rope. Every material multiplies COLOR_0 (corner colours: per-building tint,
  shutter paint, ground grime, world-space mottling, rain streaks under sills).
- Generic building generator `building.py` (storey bands, plinth, openings with reveals/sills/shutters/flower boxes,
  balconies, thick gable roof with purlins, rafters, snow guard, gutters/downpipes, chimneys; LOD1 = same massing with flat
  textured windows/shutters, no beams/flowers).
- `house_alpine_a` (LOD0 ~3.5k tris, LOD1 ~0.4k), export pipeline (Blender glTF -> `fix_names.mjs` renames `<id>__LOD0` to
  `LOD0` -> `optimize_glb.mjs` -> `public/data/models/architecture.glb.png`), manifest fragment
  `public/data/manifests/architecture.json`.

## Next
- Remaining 28 ids (houses b-d, town houses, church, hotel, cafe, boathouses, farm, chapel, hut, harbour, boats, fountain,
  wall, bridges), lineup + viaduct previews, final check.

## How to run
    tools/cpu.sh .venv/bin/python tools/blender/architecture/build_architecture.py            # all ids + export + manifest
    tools/cpu.sh .venv/bin/python tools/blender/architecture/build_architecture.py --only house_alpine_a --preview --views front,close,lod1
    node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T6a
Textures are rebuilt into `assets-src/cache/architecture/tex/` on first run (downloads from Poly Haven).

## Known issues
- `.blend` references textures in the git-ignored cache (relative paths); run the build once to recreate them.
