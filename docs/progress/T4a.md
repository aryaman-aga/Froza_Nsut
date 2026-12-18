# T4a: terrain, road and water textures; skies

## Done
- `tools/assets/textures/texlib.py`: downloads (Poly Haven, same cache layout and User-Agent as `tools/blender/common.py`), EXR/PNG/WebP I/O, wrap-safe filters, seam metric, fragment writer.
- `tools/assets/textures/test_textures.py`: failing tests for the plan's Step 1.
- Source choice (Poly Haven, CC0). ambientCG downloads are blocked here (its zip CDN host is not allowed by the network policy), so every set is Poly Haven.

## Next
- Terrain + road sets, misc textures, skies.

## How to run
```
.venv/bin/python -m pytest tools/assets/textures -q
```

## Known issues
- none yet
