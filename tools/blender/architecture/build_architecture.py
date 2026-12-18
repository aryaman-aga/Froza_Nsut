"""Build the Tarnwald architecture kit (Task 6a): 29 catalog models in one kit file.

    .venv/bin/python tools/blender/architecture/build_architecture.py              # build + export the kit
    .venv/bin/python tools/blender/architecture/build_architecture.py --only house_alpine_a --preview
    options:
      --only id,id   build just these (no kit export unless --export); for quick iteration
      --preview      render a 3/4 preview of each built model to assets-src/previews/architecture/<id>.png
      --lineup       render the village lineup / viaduct previews
      --no-export    skip GLB export, optimisation and manifest
      --samples N    Cycles samples for previews (default 24)

Outputs: public/data/models/architecture.glb.png (container PNG, see optimize_glb.mjs),
public/data/manifests/architecture.json (ModelEntry per id, node = id, LOD0/LOD1 children),
assets-src/blend/architecture/architecture.blend, previews under assets-src/previews/architecture/.
Wrap in tools/cpu.sh: the previews are Cycles renders.
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

from common import BLEND, EXPORT, MODELS_OUT, PREVIEWS, ROOT, empty, optimize, reset_scene, save_blend  # noqa: E402
from geom import MB, Weather  # noqa: E402
from materials import get_materials  # noqa: E402
import registry  # noqa: E402

KIT = "architecture"
OUT_PNG = MODELS_OUT / f"{KIT}.glb.png"
FRAGMENT = ROOT / "public" / "data" / "manifests" / f"{KIT}.json"
PREV = PREVIEWS / KIT


def to_gltf_box(mn, mx):
    """Blender AABB -> (size, centre) in glTF model space (x, z, -y)."""
    size = [mx[0] - mn[0], mx[2] - mn[2], mx[1] - mn[1]]
    off = [(mn[0] + mx[0]) / 2, (mn[2] + mx[2]) / 2, -(mn[1] + mx[1]) / 2]
    return [round(v, 3) for v in size], [round(v, 3) + 0.0 for v in off]


def mesh_bounds(objs):
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        for v in o.data.vertices:
            p = v.co
            mn = Vector((min(mn.x, p.x), min(mn.y, p.y), min(mn.z, p.z)))
            mx = Vector((max(mx.x, p.x), max(mx.y, p.y), max(mx.z, p.z)))
    return mn, mx


def build_model(mid: str, spec: dict, mats: dict, slot: int):
    cols = 6
    gx, gy = (slot % cols) * 70.0, (slot // cols) * 70.0
    root = empty(mid, location=(gx, gy, 0))
    objs = {}
    tris = {}
    for lod in (0, 1):
        e = empty(f"{mid}__LOD{lod}", parent=root)
        mb = MB(Weather(seed=slot * 13 + 5))
        spec["build"](mb, lod)
        ob = mb.build(f"{mid}__LOD{lod}_mesh", mats, parent=e)
        objs[lod] = ob
        tris[lod] = mb.tris()
    return root, objs, tris


def manifest_entry(mid, spec, objs):
    mn, mx = mesh_bounds([objs[0]])
    lods = spec.get("lods", (120, 1200))
    cols = []
    for (bmn, bmx) in spec["colliders"]:
        size, off = to_gltf_box(bmn, bmx)
        cols.append({"type": "box", "size": size, "offset": off})
    return {
        "file": f"models/{KIT}.glb.png",
        "node": mid,
        "category": spec["category"],
        "lods": [{"node": "LOD0", "maxDistance": lods[0]}, {"node": "LOD1", "maxDistance": lods[1]}],
        "colliders": cols,
        "bounds": {"min": [round(mn.x, 3), round(mn.z, 3), round(-mx.y, 3)], "max": [round(mx.x, 3), round(mx.z, 3), round(-mn.y, 3)]},
        "castShadow": True,
    }


def export_kit(roots, raw: Path):
    raw.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for r in roots:
        for o in [r, *r.children_recursive]:
            o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=str(raw), export_format="GLB", use_selection=True, export_apply=True, export_yup=True,
        export_texcoords=True, export_normals=True, export_tangents=False, export_materials="EXPORT",
        export_vertex_color="MATERIAL", export_image_format="AUTO", export_extras=False,
        export_cameras=False, export_lights=False, export_animations=False)
    fixed = raw.with_name(raw.stem + "_named.glb")
    r = subprocess.run(["node", str(HERE / "fix_names.mjs"), str(raw), str(fixed)], check=True, capture_output=True, text=True, cwd=ROOT)
    print("fix_names", r.stdout.strip())
    stats = optimize(fixed, OUT_PNG, max_texture=2048, quality=85)
    return stats


def preview(mid, root, roots, samples, suffix="", view=None):
    from preview import render_model
    for r in roots:
        hide = r is not root
        for o in [r, *r.children_recursive]:
            o.hide_render = hide
    path = PREV / f"{mid}{suffix}.jpg"
    render_model(root, path, samples=samples, view=view)
    for r in roots:
        for o in [r, *r.children_recursive]:
            o.hide_render = False
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--lineup", action="store_true")
    ap.add_argument("--no-export", action="store_true")
    ap.add_argument("--export", action="store_true")
    ap.add_argument("--samples", type=int, default=24)
    ap.add_argument("--views", default="")
    args = ap.parse_args()
    t0 = time.time()
    reset_scene()
    mats = get_materials()
    specs = registry.all_specs()
    only = [s for s in args.only.split(",") if s]
    ids = only or list(specs)
    missing = [i for i in ids if i not in specs]
    if missing:
        print("not implemented yet:", missing)
        ids = [i for i in ids if i in specs]
    roots, entries, report = [], {}, {}
    for slot, mid in enumerate(ids):
        root, objs, tris = build_model(mid, specs[mid], mats, slot)
        roots.append(root)
        entries[mid] = manifest_entry(mid, specs[mid], objs)
        report[mid] = tris
        print(f"{mid:22s} LOD0 {tris[0]:6d}  LOD1 {tris[1]:5d}  ({100 * tris[1] / max(tris[0], 1):.0f}%)")
    do_export = (not args.no_export) and (not only or args.export)
    if do_export:
        stats = export_kit(roots, EXPORT / f"{KIT}.glb")
        print(json.dumps({k: stats[k] for k in ("out", "bytes", "glbBytes", "triangles")}))
        print("textures:", [(t["name"], t["size"], t["bytes"]) for t in stats["textures"]])
        FRAGMENT.parent.mkdir(parents=True, exist_ok=True)
        frag = {"models": entries}
        FRAGMENT.write_text(json.dumps(frag, indent=1) + "\n")
        print("wrote", FRAGMENT)
    if not only or args.export:
        save_blend(BLEND / KIT / f"{KIT}.blend")
        bpy.ops.file.make_paths_relative()
        save_blend(BLEND / KIT / f"{KIT}.blend")
    if args.preview:
        for mid, root in zip(ids, roots):
            views = [v for v in args.views.split(",") if v] or [None]
            for v in views:
                p = preview(mid, root, roots, args.samples, suffix=f"_{v}" if v else "", view=v)
                print("preview", p)
    if args.lineup:
        from preview import lineups
        lineups(dict(zip(ids, roots)), roots, args.samples)
    print(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
