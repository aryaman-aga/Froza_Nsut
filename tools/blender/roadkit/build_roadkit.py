"""Build the road-furniture and props kit (Task 6b): public/data/models/roadkit.glb.png + manifest fragment.

    .venv/bin/python tools/blender/roadkit/build_roadkit.py                  # full kit: export, optimise, manifest
    .venv/bin/python tools/blender/roadkit/build_roadkit.py --only guardrail_4m,parapet_4m --preview lineup
    .venv/bin/python tools/blender/roadkit/build_roadkit.py --preview guardrail_curve,lineup --samples 32

Wrap it in tools/cpu.sh when rendering previews (Cycles CPU). Outputs:
  public/data/models/roadkit.glb.png       kit: one root-level node per catalog id (LOD0, LOD1 children)
  public/data/manifests/roadkit.json       ModelEntry per id (file, node, category, lods, colliders, bounds, castShadow)
  assets-src/blend/roadkit/roadkit.blend   the assembled kit (texture paths relative to assets-src/cache)
  assets-src/previews/roadkit/*.png        preview renders

With --only, the subset is built for previews and NOT exported unless --export is given (the kit file must
always hold every id).
"""
from __future__ import annotations

import argparse
import json
import re
import struct
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

import bpy  # noqa: E402

import common  # noqa: E402
from common import BLEND, EXPORT, MODELS_OUT, PREVIEWS, ROOT  # noqa: E402

import kit  # noqa: E402
import materials  # noqa: E402
import signs  # noqa: E402
import textures  # noqa: E402

KIT_FILE = "models/roadkit.glb.png"
FRAGMENT = ROOT / "public" / "data" / "manifests" / "roadkit.json"
CATALOG = json.loads((ROOT / "tools" / "assets" / "catalog.json").read_text())["models"]
PREVIEW_DIR = PREVIEWS / "roadkit"


def load_items():
    import items_road  # noqa: F401  (registers items)
    for mod in ("items_street", "items_farm"):
        try:
            __import__(mod)
        except ModuleNotFoundError as e:
            if e.name != mod:
                raise
    return kit.REGISTRY


def build_items(ids, M):
    """Create root empties (one per id) with LOD0/LOD1 children holding the meshes. Returns info per id."""
    info = {}
    x = 0.0
    for id_ in ids:
        it = kit.REGISTRY[id_]
        x += it.width / 2
        root = common.empty(id_, location=(x, 0.0, 0.0))
        x += it.width / 2 + 0.5
        lods = {}
        for lod in (0, 1):
            le = common.empty(f"LOD{lod}", parent=root)
            mb = it.fn(M, lod)
            mb.build(parent=le)
            lods[lod] = mb
        # bounds of LOD0 in game model space: (x, y, z) = (bx, bz, -by)
        vs = lods[0].verts
        mn = [min(v[0] for v in vs), min(v[2] for v in vs), min(-v[1] for v in vs)]
        mx = [max(v[0] for v in vs), max(v[2] for v in vs), max(-v[1] for v in vs)]
        info[id_] = {"root": root, "tris": (lods[0].tris, lods[1].tris), "bounds": (mn, mx),
                     "materials": sorted({m.name for m in lods[0].materials})}
    return info


def fix_lod_names(glb: Path) -> None:
    """Blender object names are unique ('LOD0.001'); the contract wants plain 'LOD0' under each kit root."""
    data = bytearray(glb.read_bytes())
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    assert magic == b"glTF"
    jlen, jtype = struct.unpack_from("<I4s", data, 12)
    assert jtype == b"JSON"
    js = json.loads(bytes(data[20:20 + jlen]))
    for n in js.get("nodes", []):
        name = n.get("name", "")
        m = re.fullmatch(r"(LOD\d+)\.\d{3}", name)
        if m:
            n["name"] = m.group(1)
    jb = json.dumps(js, separators=(",", ":")).encode()
    jb += b" " * ((4 - len(jb) % 4) % 4)
    rest = bytes(data[20 + jlen:])
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(jb) + len(rest)) + struct.pack("<I4s", len(jb), b"JSON") + jb + rest
    glb.write_bytes(out)


def manifest_entry(id_, it, inf):
    mn, mx = inf["bounds"]
    return {
        "file": KIT_FILE,
        "node": id_,
        "category": CATALOG[id_]["category"],
        "lods": [{"node": "LOD0", "maxDistance": 60}, {"node": "LOD1", "maxDistance": it.lod1}],
        "colliders": it.colliders,
        "bounds": {"min": [round(v, 3) for v in mn], "max": [round(v, 3) for v in mx]},
        "castShadow": it.shadow,
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--preview", default="")
    ap.add_argument("--export", action="store_true")
    ap.add_argument("--no-export", action="store_true")
    ap.add_argument("--samples", type=int, default=32)
    a = ap.parse_args(argv)
    t0 = time.time()
    common.reset_scene()
    reg = load_items()
    T6B = [k for k, v in CATALOG.items() if v.get("by") == "T6b"]
    ids = [s for s in a.only.split(",") if s] if a.only else [k for k in T6B if k in reg]
    missing = [k for k in T6B if k not in reg]
    for k in ids:
        if k not in reg:
            raise SystemExit(f"unknown or unbuilt id: {k}")
    tex = textures.all_sets()
    atlas = signs.build_atlas()
    M = materials.kit_materials(tex, atlas)
    info = build_items(ids, M)
    for id_, inf in info.items():
        print(f"{id_:26s} LOD0 {inf['tris'][0]:6d}  LOD1 {inf['tris'][1]:5d}  mats {','.join(inf['materials'])}")
    if missing:
        print(f"not implemented yet ({len(missing)}): {', '.join(missing)}")

    export = (a.export or not a.only) and not a.no_export
    if export:
        roots = [info[i]["root"] for i in ids]
        raw = EXPORT / "roadkit.glb"
        common.export_glb(raw, roots)
        fix_lod_names(raw)
        stats = common.optimize(raw, MODELS_OUT / "roadkit.glb.png", max_texture=2048, quality=88)
        print(f"kit: {stats['bytes'] / 1048576:.2f} MiB container, {stats['triangles']} triangles, "
              f"{len(stats['textures'])} textures")
        frag = {"models": {i: manifest_entry(i, reg[i], info[i]) for i in ids}}
        FRAGMENT.parent.mkdir(parents=True, exist_ok=True)
        FRAGMENT.write_text(json.dumps(frag, indent=1) + "\n")
        print(f"wrote {FRAGMENT.relative_to(ROOT)} ({len(ids)} models)")
        BLEND.joinpath("roadkit").mkdir(parents=True, exist_ok=True)
        bpy.context.preferences.filepaths.save_version = 0
        common.save_blend(BLEND / "roadkit" / "roadkit.blend")
        try:  # texture paths relative to the .blend (they live in assets-src/cache, rebuilt by this script)
            bpy.ops.file.make_paths_relative()
            bpy.ops.wm.save_mainfile(compress=True)
        except Exception as e:
            print(f"warning: could not make paths relative: {e}")

    if a.preview:
        import previews
        for name in a.preview.split(","):
            previews.render(name, info, M, samples=a.samples)
    print(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1:])
