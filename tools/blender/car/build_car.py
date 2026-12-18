"""Build the Ravelle GT (plan Task 5) in headless Blender.

    tools/cpu.sh .venv/bin/python tools/blender/car/build_car.py [--no-export] [--paint r,g,b]

Writes:
    assets-src/blend/car/ravelle_gt.blend             (editable source, textures packed)
    assets-src/cache/export/ravelle_gt.glb            (raw export)
    public/data/models/ravelle_gt.glb.png             (optimised container)
    public/data/manifests/car.json                    (manifest fragment)
then runs tools/blender/car/check_car.mjs. Previews: tools/blender/car/preview.py.

Model space (architecture §1/§6): Blender -Y forward / Z up, exported as glTF front +Z, +X = car's left.
Every animated node is an empty pivot with identity rotation; meshes are its children; no negative scales.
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
from mathutils import Matrix, Vector  # noqa: E402

import common  # noqa: E402
from geom import empty_at, gv, parent_keep, transfer_normals, SmoothRef, apply_all  # noqa: E402
import materials as mats  # noqa: E402
import body as bodymod  # noqa: E402
import wheels as wheelmod  # noqa: E402

ROOT = common.ROOT
BLEND_OUT = ROOT / "assets-src" / "blend" / "car" / "ravelle_gt.blend"
GLB_OUT = ROOT / "assets-src" / "cache" / "export" / "ravelle_gt.glb"
PNG_OUT = ROOT / "public" / "data" / "models" / "ravelle_gt.glb.png"
MANIFEST = ROOT / "public" / "data" / "manifests" / "car.json"

T0 = time.time()


def log(msg):
    print(f"[car {time.time() - T0:6.1f}s] {msg}", flush=True)


def optional(modname):
    try:
        return __import__(modname)
    except ModuleNotFoundError:
        return None


def build(args):
    common.reset_scene()
    paint = tuple(float(v) for v in args.paint.split(",")) if args.paint else mats.PAINT_GREY
    M = mats.make_materials(paint)
    texmod = optional("textures")
    if texmod:
        texmod.apply_textures(M, log)

    # --- Body, glass --------------------------------------------------------------------------
    detmod = optional("details")
    res = bodymod.build_body(M, log, details=(lambda b, refs: detmod.cut_details(b, refs, M, log)) if detmod else None)
    body, glass = res["body"], res["glass"]
    refs = [SmoothRef(r) for r in res["refs"]]
    n = transfer_normals(body, refs, {"Paint"}, max_dist=0.003)
    log(f"smooth normals transferred to {n} loops")
    body.name = "Body"
    body.data.name = "Body"
    glass.name = "Glass"
    glass.data.name = "Glass"
    ref_objs = res["refs"]

    # --- Wheels ----------------------------------------------------------------------------------
    wheelmod.build_wheels(M, log=log)

    # --- Lights, details, interior (modules added in later milestones) ----------------------------
    lightmod = optional("lights")
    if lightmod:
        lightmod.build_lights(M, ref_objs, log)
    else:
        placeholder_lights(M)
    if detmod and hasattr(detmod, "build_details"):
        detmod.build_details(M, ref_objs, log)
    for r in ref_objs:
        me = r.data
        bpy.data.objects.remove(r)
        bpy.data.meshes.remove(me)
    intmod = optional("interior")
    if intmod:
        intmod.build_interior(M, log)
    else:
        placeholder_interior(M)
    badgemod = optional("badge")
    if badgemod:
        badgemod.build_badges(M, log)

    # --- Camera sockets ----------------------------------------------------------------------------
    for name, p in (("CAM_Cockpit", (0.37, 1.06, -0.30)), ("CAM_Hood", (0.0, 1.12, 0.55)), ("CAM_Bumper", (0.0, 0.45, 2.30))):
        empty_at(name, gv(*p), size=0.05)
    log("sockets placed")
    merge_children(("Trim", "Interior", "SteeringWheel"), keep={"GaugeScreen"})


def merge_children(parents, keep=()):
    """Join the many small static meshes under each parent into one object (one glTF mesh, one primitive per
    material): ~100 objects -> a few dozen draw calls. Contract nodes listed in `keep` stay separate."""
    from geom import join
    for pn in parents:
        par = bpy.data.objects.get(pn)
        if par is None:
            continue
        kids = [o for o in par.children if o.type == "MESH" and o.name not in keep and not o.children]
        if len(kids) < 2:
            continue
        ob = join(kids, f"{pn}Mesh")
        ob.data.name = f"{pn}Mesh"
        if ob.data.uv_layers:                       # join can leave no UV layer flagged for rendering
            ob.data.uv_layers.active = ob.data.uv_layers[0]
            ob.data.uv_layers[0].active_render = True
        log(f"merged {len(kids)} meshes under {pn} into {ob.name} ({len(ob.data.materials)} materials)")


def placeholder_lights(M):
    import numpy as np
    from geom import mesh_from_arrays, new_object
    for name, mat, z, y, w in (("Headlights", "HeadlightEmissive", 2.05, 0.66, 0.25), ("Taillights", "TaillightEmissive", -2.20, 0.82, 0.5),
                               ("BrakeLights", "BrakeEmissive", -2.18, 0.86, 0.12), ("ReverseLights", "ReverseEmissive", -2.15, 0.35, 0.06)):
        e = empty_at(name, gv(0, 0, 0))
        for side in (1, -1):
            x = side * 0.55
            V = [(x - w / 2, y - 0.02, z), (x + w / 2, y - 0.02, z), (x + w / 2, y + 0.02, z), (x - w / 2, y + 0.02, z)]
            f = [(0, 1, 2, 3)] if z > 0 else [(3, 2, 1, 0)]
            me = mesh_from_arrays(f"{name}_{side}", np.array(V), f)
            o = new_object(f"{name}_{side}", me, materials=[M[mat]])
            parent_keep(o, e)


def placeholder_interior(M):
    import numpy as np
    from geom import mesh_from_arrays, new_object, prism
    e = empty_at("Interior", gv(0, 0, 0))
    seat = prism("SeatL", [(0.17, -0.75), (0.17, -0.25), (0.57, -0.25), (0.57, -0.75)], "y", 0.25, 0.5)
    seat.data.materials.append(M["Interior_Leather"])
    parent_keep(seat, e)
    dash = prism("Dash", [(-0.78, 0.25), (-0.78, 0.55), (0.78, 0.55), (0.78, 0.25)], "y", 0.55, 0.88)
    dash.data.materials.append(M["Interior_Plastic"])
    parent_keep(dash, e)
    sw = Matrix.Translation(gv(0.37, 0.86, 0.16)) @ Matrix.Rotation(math.radians(22), 4, "X")
    swe = empty_at("SteeringWheel", gv(0.37, 0.86, 0.16))
    swe.matrix_world = sw
    ring = prism("SteeringRim", [(0.18 * math.cos(a), 0.18 * math.sin(a)) for a in [i * math.pi / 16 for i in range(32)]], "z", -0.01, 0.01)
    ring.data.materials.append(M["Interior_Leather"])
    ring.matrix_world = sw
    parent_keep(ring, swe)
    gs = mesh_from_arrays("GaugeScreen", np.array([(0.22, 0.90, 0.36), (0.52, 0.90, 0.36), (0.52, 1.0, 0.40), (0.22, 1.0, 0.40)]),
                          [(0, 1, 2, 3)][::-1], uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
    o = new_object("GaugeScreen", gs, materials=[M["GaugeScreen"]])
    parent_keep(o, e)


def export(args):
    BLEND_OUT.parent.mkdir(parents=True, exist_ok=True)
    try:
        bpy.ops.file.pack_all()
    except Exception as e:  # nothing to pack
        log(f"pack_all: {e}")
    common.save_blend(BLEND_OUT)
    log(f"saved {BLEND_OUT.relative_to(ROOT)}")
    roots = [o for o in bpy.context.scene.objects if o.parent is None and not o.name.startswith(("REF_", "Preview"))]
    common.export_glb(GLB_OUT, roots)
    log(f"exported {GLB_OUT.relative_to(ROOT)} ({GLB_OUT.stat().st_size / 1e6:.1f} MB)")
    r = subprocess.run(["node", str(HERE / "post_export.mjs"), str(GLB_OUT), str(GLB_OUT)], cwd=ROOT, capture_output=True, text=True)
    if r.returncode:
        log("post_export failed: " + r.stderr[-2000:])
        raise SystemExit(1)
    log(r.stdout.strip().splitlines()[-1] if r.stdout.strip() else "post_export ok")
    stats = common.optimize(GLB_OUT, PNG_OUT, max_texture=2048, quality=88)
    log(f"optimised: {stats['bytes'] / 1e6:.2f} MB container, {stats['triangles']} triangles, {len(stats['textures'])} textures")
    frag = {
        "models": {
            "ravelle_gt": {
                "file": "models/ravelle_gt.glb.png",
                "category": "car",
                "colliders": [{"type": "box", "size": [1.95, 1.25, 4.55], "offset": [0, 0.625, 0]}],
                "bounds": {"min": [-0.975, 0.0, -2.24], "max": [0.975, 1.25, 2.31]},
                "castShadow": True,
            }
        }
    }
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(frag, indent=1) + "\n")
    r = subprocess.run(["node", str(HERE / "check_car.mjs")], cwd=ROOT, capture_output=True, text=True)
    print(r.stdout[-4000:], flush=True)
    return r.returncode


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-export", action="store_true")
    ap.add_argument("--paint", default=None, help="linear r,g,b for a preview paint (the export keeps mid grey)")
    args = ap.parse_args()
    build(args)
    if args.no_export:
        common.save_blend(BLEND_OUT)
        return 0
    return export(args)


if __name__ == "__main__":
    sys.exit(main() or 0)
