"""Preview renders of the Ravelle GT (Cycles on common.set_cycles_device, Poly Haven HDRI world).

    tools/cpu.sh .venv/bin/python tools/blender/car/preview.py [--views front34,rear34,side,top,cockpit,...]
        [--size 800x450] [--samples 24] [--hdri studio_small_09|alps_field] [--paint r,g,b] [--tag name]

Opens assets-src/blend/car/ravelle_gt.blend, adds the HDRI world and a floor, renders each view to
assets-src/previews/car/<tag><view>.jpg.
"""
from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import common  # noqa: E402

ROOT = common.ROOT
BLEND = ROOT / "assets-src" / "blend" / "car" / "ravelle_gt.blend"
OUT = ROOT / "assets-src" / "previews" / "car"

# Views: name -> (camera location, target, lens) in GAME coords (x left, y up, z forward).
VIEWS = {
    "front34": ((4.6, 1.25, 6.2), (0.0, 0.52, 0.15), 50),
    "rear34": ((-4.4, 1.55, -6.0), (0.0, 0.58, -0.2), 50),
    "side": ((9.4, 0.72, 0.03), (0.0, 0.62, 0.03), 50),
    "top": ((0.0, 11.0, 0.03), (0.0, 0.0, 0.03), 50),
    "front": ((0.0, 0.85, 9.0), (0.0, 0.62, 0.0), 60),
    "rear": ((0.0, 0.95, -9.0), (0.0, 0.62, 0.0), 60),
    "wheel": ((2.3, 0.55, 2.45), (0.86, 0.36, 1.31), 50),
    "detail_front": ((2.2, 1.0, 3.6), (0.4, 0.55, 1.9), 50),
    "detail_rear": ((-2.0, 1.2, -3.8), (-0.3, 0.7, -2.0), 50),
    "low_front": ((3.2, 0.35, 5.2), (0.0, 0.55, 0.6), 35),
    "cockpit": ((0.37, 1.06, -0.30), (0.33, 0.92, 2.0), 22),
    "interior": ((1.45, 1.35, -0.35), (0.2, 0.7, 0.0), 24),
    "badge_front": ((0.45, 0.68, 3.5), (0.0, 0.53, 2.3), 85),
    "badge_rear": ((-0.35, 0.85, -3.4), (0.0, 0.72, -2.2), 85),
    "sidewall": ((1.75, 0.62, 1.31), (0.9, 0.62, 1.31), 70),
    "seats": ((-0.30, 1.12, 0.45), (0.25, 0.62, -0.45), 24),
    "chase": ((0.0, 2.1, -6.8), (0.0, 0.75, 0.0), 40),
}


def g2b(p):
    return Vector((p[0], -p[2], p[1]))


def setup_world(hdri: str, strength: float, rot_deg: float):
    path = common.polyhaven_hdri(hdri, res="2k", fmt="hdr")
    sc = bpy.context.scene
    w = bpy.data.worlds.new("PreviewWorld")
    sc.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Rotation"].default_value = (0, 0, math.radians(rot_deg))
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(str(path), check_existing=True)
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(tc.outputs["Generated"], mp.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], env.inputs["Vector"])
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def setup_floor(color=(0.16, 0.16, 0.165)):
    bpy.ops.mesh.primitive_circle_add(vertices=64, radius=30, fill_type="NGON", location=(0, 0, 0))
    g = bpy.context.active_object
    g.name = "PreviewFloor"
    m = bpy.data.materials.new("PreviewFloor")
    m.use_nodes = True
    p = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Roughness"].default_value = 0.55
    g.data.materials.append(m)


def set_paint(rgb):
    m = bpy.data.materials.get("Paint")
    if not m:
        return
    p = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    p.inputs["Base Color"].default_value = (*rgb, 1)


def lamps_off(names):
    for n in names:
        m = bpy.data.materials.get(n)
        if m:
            p = next(x for x in m.node_tree.nodes if x.type == "BSDF_PRINCIPLED")
            p.inputs["Emission Strength"].default_value = 0.0


def render(view, size, samples, tag, floor=True):
    loc, tgt, lens = VIEWS[view]
    sc = bpy.context.scene
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = lens
    cam_data.clip_start = 0.02
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    sc.collection.objects.link(cam)
    cam.location = g2b(loc)
    d = g2b(tgt) - g2b(loc)
    if view == "top":
        cam.rotation_euler = (0.0, 0.0, math.radians(90))
    else:
        cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam
    sc.render.engine = "CYCLES"
    common.set_cycles_device(sc)
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 8
    sc.cycles.transparent_max_bounces = 8
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.resolution_percentage = 100
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.look = "AgX - Medium High Contrast"
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 90
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{tag}{view}.jpg"
    sc.render.filepath = str(path)
    floor_ob = bpy.data.objects.get("PreviewFloor")
    if floor_ob:
        floor_ob.hide_render = (view in ("cockpit", "top")) or not floor
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)
    print(f"preview {path}", flush=True)
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--views", default="front34,rear34,side,top")
    ap.add_argument("--size", default="800x450")
    ap.add_argument("--samples", type=int, default=24)
    ap.add_argument("--hdri", default="studio_small_09")
    ap.add_argument("--strength", type=float, default=1.0)
    ap.add_argument("--rot", type=float, default=0.0)
    ap.add_argument("--paint", default="0.06,0.13,0.26")
    ap.add_argument("--tag", default="")
    ap.add_argument("--blend", default=str(BLEND))
    args = ap.parse_args()
    bpy.ops.wm.open_mainfile(filepath=args.blend)
    setup_world(args.hdri, args.strength, args.rot)
    setup_floor()
    if args.paint:
        set_paint(tuple(float(v) for v in args.paint.split(",")))
    lamps_off(("ReverseEmissive", "BrakeEmissive"))   # previews show the cruising state: tail and head lamps on
    w, h = (int(v) for v in args.size.split("x"))
    for v in args.views.split(","):
        render(v, (w, h), args.samples, args.tag)


if __name__ == "__main__":
    main()
