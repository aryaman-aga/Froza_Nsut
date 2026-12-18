"""Preview renders of built vegetation .blend files (Cycles on common.set_cycles_device, small and cheap).

    .venv/bin/python tools/blender/vegetation/preview.py lods tree_fir [--exposure -3.5]
    .venv/bin/python tools/blender/vegetation/preview.py closeup tree_fir
    .venv/bin/python tools/blender/vegetation/preview.py lineup tree_fir tree_pine ... [--elev 12] [--out name]
    .venv/bin/python tools/blender/vegetation/preview.py patch [--out name] [--seed 3]

Light: physical sky (multiple scattering) with the sun at 15 degrees (golden hour) unless --sun is given.
Run them through tools/cpu.sh.
"""
from __future__ import annotations

import argparse
import math
import random
import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vegtools as vt  # noqa: E402

common = vt.common


def sky(sun_elev=15.0, sun_rot=215.0, strength=1.0):
    sc = bpy.context.scene
    world = bpy.data.worlds.new("sky")
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    s = nt.nodes.new("ShaderNodeTexSky")
    s.sky_type = "MULTIPLE_SCATTERING"
    s.sun_elevation = math.radians(sun_elev)
    s.sun_rotation = math.radians(sun_rot)
    s.sun_size = math.radians(0.545)
    s.sun_intensity = 1.0
    s.air_density = 1.0
    s.aerosol_density = 1.6
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(s.outputs[0], bg.inputs[0])
    nt.links.new(bg.outputs[0], out.inputs[0])


def ground(size=200.0, color=(0.05, 0.045, 0.032), rough=0.95):
    """Forest-floor stand-in: brown litter mottled with darker and greener patches."""
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, 0))
    g = bpy.context.active_object
    g.name = "PrevGround"
    m = bpy.data.materials.new("PrevGround")
    m.use_nodes = True
    nt = m.node_tree
    bs = nt.nodes["Principled BSDF"]
    bs.inputs["Roughness"].default_value = rough
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.35
    noise.inputs["Detail"].default_value = 8.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    el = ramp.color_ramp.elements
    el[0].position, el[0].color = 0.35, (color[0] * 0.55, color[1] * 0.55, color[2] * 0.5, 1)
    el[1].position, el[1].color = 0.7, (*color, 1)
    e2 = el.new(0.52)
    e2.color = (color[0] * 0.75, color[1] * 1.05, color[2] * 0.6, 1)
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bs.inputs["Base Color"])
    g.data.materials.append(m)
    return g


_OBJS: dict[str, list] = {}
_LOADED: dict[tuple, bpy.types.Collection] = {}


def model_collection(model_id: str, lod="LOD0"):
    """Append a built model's .blend once; returns a hidden collection holding its `lod` root (for instancing)."""
    if (model_id, lod) in _LOADED:
        return _LOADED[(model_id, lod)]
    if model_id not in _OBJS:
        path = vt.BLEND_DIR / f"{model_id}.blend"
        with bpy.data.libraries.load(str(path), link=False) as (src, dst):
            dst.objects = list(src.objects)
        _OBJS[model_id] = [o for o in dst.objects if o is not None]
    col = bpy.data.collections.new(f"M_{model_id}_{lod}")
    for ob in _OBJS[model_id]:
        root = ob
        while root.parent is not None:
            root = root.parent
        if root.name.split(".")[0] == lod:
            col.objects.link(ob)
    _LOADED[(model_id, lod)] = col
    return col


def place(model_id: str, loc, rot_z=0.0, scale=1.0, lod="LOD0"):
    col = model_collection(model_id, lod)
    inst = bpy.data.objects.new(f"I_{model_id}", None)
    inst.instance_type = "COLLECTION"
    inst.instance_collection = col
    inst.location = loc
    inst.rotation_euler = (0, 0, rot_z)
    inst.scale = (scale, scale, scale)
    bpy.context.scene.collection.objects.link(inst)
    return inst


def setup_render(exposure: float, samples: int, size):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    common.set_cycles_device(sc)
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 6
    sc.cycles.transparent_max_bounces = 48
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.view_settings.view_transform = "AgX"
    looks = [l.identifier for l in sc.view_settings.bl_rna.properties["look"].enum_items]
    sc.view_settings.look = "AgX - Medium High Contrast" if "AgX - Medium High Contrast" in looks else "None"
    sc.view_settings.exposure = exposure


def camera(loc, target, lens=50.0):
    from mathutils import Vector
    cd = bpy.data.cameras.new("cam")
    cd.lens = lens
    cd.clip_end = 2000
    cam = bpy.data.objects.new("cam", cd)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = Vector(loc)
    cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    return cam


def render(path: Path):
    sc = bpy.context.scene
    sc.render.image_settings.file_format = "PNG"
    sc.render.filepath = str(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)
    return path


def entry(model_id):
    return vt.json.loads(vt.FRAGMENT.read_text())["models"][model_id]


def built(model_id) -> bool:
    try:
        entry(model_id)
    except KeyError:
        return False
    return (vt.BLEND_DIR / f"{model_id}.blend").exists()


# forest patch mix: id -> (weight, min spacing m)
PATCH_TREES = {
    "tree_fir": (5, 4.0), "tree_pine": (2, 4.5), "tree_larch": (2, 4.5), "tree_beech": (1.5, 6.5),
    "tree_birch": (1.5, 3.5), "tree_broadleaf_small": (1, 3.5), "tree_fir_young": (2.5, 2.5),
    "tree_pine_young": (1, 2.5),
}
PATCH_UNDER = {
    "tree_fir_sapling": (3, 1.0), "tree_pine_sapling": (1, 1.0), "shrub_a": (1, 1.2), "shrub_b": (1.5, 1.5),
    "shrub_c": (1, 1.0), "shrub_d": (1, 1.0), "fern": (5, 0.8), "grass_tuft_a": (5, 0.4), "grass_tuft_b": (5, 0.4),
    "flower_dandelion": (1, 0.3), "flower_celandine": (1, 0.3), "moss_patch": (3, 0.8), "rock_moss_a": (1, 2.0),
    "rock_moss_b": (1, 2.0), "rock_moss_c": (1, 2.0), "stump_a": (0.6, 1.5), "stump_b": (0.6, 1.5),
    "deadwood_trunk": (0.5, 4.0), "branches_dry": (1, 2.0), "stone_small": (1.5, 0.5),
}


def scatter(rng, mix, n, area, taken, min_scale=0.85, max_scale=1.15):
    ids = [k for k in mix if built(k)]
    if not ids:
        return []
    w = [mix[k][0] for k in ids]
    out = []
    tries = 0
    while len(out) < n and tries < n * 60:
        tries += 1
        mid = rng.choices(ids, w)[0]
        x, y = rng.uniform(*area[0]), rng.uniform(*area[1])
        sp = mix[mid][1]
        if any((x - tx) ** 2 + (y - ty) ** 2 < (max(sp, ts) * 0.9) ** 2 for tx, ty, ts in taken):
            continue
        taken.append((x, y, sp))
        out.append((mid, (x, y, 0.0), rng.uniform(0, 2 * math.pi), rng.uniform(min_scale, max_scale)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["lods", "lineup", "patch", "closeup"])
    ap.add_argument("ids", nargs="*")
    ap.add_argument("--exposure", type=float, default=-3.5)
    ap.add_argument("--sun", type=float, default=15.0)
    ap.add_argument("--sun-rot", type=float, default=215.0)
    ap.add_argument("--samples", type=int, default=24)
    ap.add_argument("--size", default="800x500")
    ap.add_argument("--elev", type=float, default=0.0, help="lineup camera elevation (degrees)")
    ap.add_argument("--lod", default="LOD0")
    ap.add_argument("--seed", type=int, default=3)
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    size = tuple(int(x) for x in a.size.split("x"))
    common.reset_scene()
    sky(a.sun, a.sun_rot)
    setup_render(a.exposure, a.samples, size)
    tan_h = 18.0 / 40.0  # 36 mm sensor, 40 mm lens (lineup / patch)
    tan_v = tan_h * size[1] / size[0]
    if a.mode == "lods":
        mid = a.ids[0]
        e = entry(mid)
        H = e["bounds"]["max"][1]
        names = [l["node"] for l in e["lods"]]
        sp = max(H * 0.5, 1.6)
        for i, n in enumerate(names):
            place(mid, (sp * (i - (len(names) - 1) / 2), 0, 0), lod=n)
        ground()
        d = H * 1.35 + sp * len(names) * 0.9
        camera((0, -d, H * 0.38), (0, 0, H * 0.47), lens=50)
        render(vt.PREV_DIR / f"{a.out or mid + '_lods'}.png")
    elif a.mode == "closeup":
        mid = a.ids[0]
        H = entry(mid)["bounds"]["max"][1]
        place(mid, (0, 0, 0), lod=a.lod)
        ground()
        camera((H * 0.25, -H * 0.55, H * 0.35), (0, 0, H * 0.5), lens=35)
        render(vt.PREV_DIR / f"{a.out or mid + '_closeup'}.png")
    elif a.mode == "lineup":
        x, left, right, Hm = 0.0, None, 0.0, 0.0
        prev_w = 0.0
        for mid in a.ids:
            if not built(mid):
                print("skip (not built)", mid)
                continue
            b = entry(mid)["bounds"]
            w = b["max"][0] - b["min"][0]
            if left is None:
                x, left = w / 2, 0.0
            else:
                x += prev_w / 2 + w / 2 + max(0.2, 0.08 * max(w, prev_w))
            place(mid, (x - (b["max"][0] + b["min"][0]) / 2, 0, 0), lod=a.lod)
            right, prev_w = x + w / 2, w
            Hm = max(Hm, b["max"][1])
        ground(size=max(600.0, right * 4))
        cx = (left + right) / 2
        d = max((right - left) / 2 / tan_h * 1.06, Hm / 2 / tan_v * 1.1)
        el = math.radians(a.elev)
        tz = Hm * 0.48
        camera((cx, -d * math.cos(el), tz + d * math.sin(el)), (cx, 0, tz), lens=40)
        render(vt.PREV_DIR / f"{a.out or 'lineup'}.png")
    elif a.mode == "patch":
        rng = random.Random(a.seed)
        taken: list = []
        # the camera stands at the forest edge on a clearing looking north-east into the stand
        area = ((-40.0, 40.0), (6.0, 60.0))
        items = scatter(rng, PATCH_TREES, 70, area, taken)
        items += scatter(rng, PATCH_UNDER, 420, ((-25.0, 25.0), (1.0, 40.0)), taken, 0.8, 1.2)
        for mid, loc, rz, s in items:
            place(mid, loc, rz, s)
        ground(size=400)
        print("patch:", len(items), "instances of", len(_OBJS), "models")
        camera((0.0, -6.0, 1.7), (0.0, 30.0, 5.5), lens=28)
        render(vt.PREV_DIR / f"{a.out or 'forest_patch'}.png")


if __name__ == "__main__":
    main()
