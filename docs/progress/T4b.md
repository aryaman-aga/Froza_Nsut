# T4b — Vegetation and rock models (progress)

## How to run
```
tools/cpu.sh .venv/bin/python tools/blender/vegetation/build_vegetation.py [--only id,id]   # build (one process per id)
node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T4b         # verify
tools/cpu.sh .venv/bin/python tools/blender/vegetation/preview.py lods tree_fir --exposure -3.5   # previews
```
Outputs: `public/data/models/<id>.glb.png`, `public/data/manifests/vegetation.json`,
`assets-src/blend/vegetation/<id>.blend`, previews in `assets-src/previews/vegetation/`.
Logs of the last build per id: `assets-src/cache/vegetation/logs/<id>.log` (git-ignored).

## Files
- `tools/blender/vegetation/build_vegetation.py` — entry (`--only`, `--list`), runs each id in its own process.
- `gltf_np.py` — numpy glTF reader (Poly Haven trees are 0.4–7 M triangles; never imported into Blender).
- `vegtools.py` — shared: numpy→Blender meshes, materials, atlas template baking (Cycles ortho, colour + normal
  passes), crossed cards, crown AO, export/optimise, manifest fragment writer.
- `conifers.py` — tree_fir, tree_pine, tree_*_young, tree_*_sapling (Poly Haven scans → baked needle-spray cards).
- `preview.py` — preview renders from the saved .blend files.

## Done
- Conifers pipeline (fir built and checked: LOD0 42k / LOD1 8.7k / LOD2 2.4k tris, 3.9 MiB).

## Next
- Ground cover, shrubs, rocks, cliffs, stumps/deadwood; procedural birch/larch/beech; broadleaf; lineups.

## Known issues
- ambientCG downloads are blocked by the network proxy (acg-download host) → bark/leaf textures come from Poly Haven.
