"""Task 4b entry: build vegetation and rock models (headless Blender via the bpy module).

    tools/cpu.sh .venv/bin/python tools/blender/vegetation/build_vegetation.py              # all 33 ids
    tools/cpu.sh .venv/bin/python tools/blender/vegetation/build_vegetation.py --only tree_fir,fern
    .venv/bin/python tools/blender/vegetation/build_vegetation.py --list

Each id is built in its own Python process (the Poly Haven tree scans are millions of triangles; a fresh
process returns all memory). Per id it writes:
    public/data/models/<id>.glb.png          optimised GLB in a container PNG (LOD0/LOD1[/LOD2] root nodes)
    assets-src/blend/vegetation/<id>.blend   the Blender scene it was exported from
    public/data/manifests/vegetation.json    its ModelEntry (merged into public/data/manifest.json)
Then run:  node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T4b
Previews:  tools/blender/vegetation/preview.py (lods / closeup / lineup / patch)
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CATALOG = json.loads((ROOT / "tools" / "assets" / "catalog.json").read_text())["models"]
OURS = [k for k, v in CATALOG.items() if v.get("by") == "T4b"]

# id -> module that builds it
FAMILY = {
    **{k: "conifers" for k in ("tree_fir_sapling", "tree_pine_sapling")},
    **{k: "spruce" for k in ("tree_fir", "tree_pine", "tree_fir_young", "tree_pine_young", "tree_larch")},
    **{k: "broadleaf" for k in ("tree_birch", "tree_beech", "tree_broadleaf_small", "tree_maple_autumn", "tree_cherry")},
    **{k: "plants" for k in ("shrub_a", "shrub_b", "shrub_c", "shrub_d", "fern", "grass_tuft_a", "grass_tuft_b",
                             "flower_dandelion", "flower_celandine", "moss_patch")},
    **{k: "rocks" for k in ("deadwood_trunk", "branches_dry", "stump_a", "stump_b", "rock_moss_a", "rock_moss_b", "rock_moss_c",
                            "boulder_a", "rock_a", "rock_b", "cliff_a", "cliff_b", "stone_small")},
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="", help="comma-separated ids (default: all T4b ids)")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--one", default="", help=argparse.SUPPRESS)
    a = ap.parse_args()
    if a.one:  # child process: build a single id
        sys.path.insert(0, str(HERE))
        mod = __import__(FAMILY[a.one])
        mod.build(a.one)
        return
    ids = [s for s in a.only.split(",") if s] or OURS
    missing = [i for i in ids if i not in FAMILY]
    if a.list or missing:
        for i in OURS:
            print(i, FAMILY.get(i, "?"))
        if missing:
            sys.exit(f"unknown ids: {missing}")
        return
    failed = []
    for i in ids:
        t = time.time()
        log = ROOT / "assets-src" / "cache" / "vegetation" / "logs" / f"{i}.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        with open(log, "w") as f:
            rc = subprocess.call([sys.executable, str(Path(__file__).resolve()), "--one", i], stdout=f, stderr=subprocess.STDOUT, cwd=ROOT)
        print(f"{i}: {'ok' if rc == 0 else 'FAILED (see ' + str(log) + ')'} in {time.time() - t:.0f} s", flush=True)
        if rc:
            failed.append(i)
    if failed:
        sys.exit(f"failed: {failed}")


if __name__ == "__main__":
    main()
