"""Preview renders for the architecture kit (Cycles CPU, small; wrap the build in tools/cpu.sh)."""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import PREVIEWS, render_preview  # noqa: E402


def golden_world(elev=14.0, azim=55.0, sun_strength=4.5, sky_strength=0.8):
    """Golden-hour lighting: a warm sun lamp (azimuth measured from -Y toward +X, i.e. from the model's
    front toward its +X side) and a soft blue sky gradient."""
    sc = bpy.context.scene
    world = sc.world or bpy.data.worlds.new("preview")
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.55, 0.52, 0.48, 1)
    ramp.color_ramp.elements[1].position = 0.6
    ramp.color_ramp.elements[1].color = (0.16, 0.30, 0.62, 1)
    nt.links.new(tc.outputs["Generated"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = sky_strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(ramp.outputs["Color"], bg.inputs[0])
    nt.links.new(bg.outputs[0], out.inputs[0])
    sun = bpy.data.objects.get("PreviewSun")
    if sun is None:
        ld = bpy.data.lights.new("PreviewSun", "SUN")
        sun = bpy.data.objects.new("PreviewSun", ld)
        sc.collection.objects.link(sun)
    sun.data.energy = sun_strength
    sun.data.color = (1.0, 0.78, 0.55)
    sun.data.angle = math.radians(0.8)
    # direction toward the sun
    el, az = math.radians(elev), math.radians(azim)
    d = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    sun.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()


def ground(center, size=160.0, name="ArchGround"):
    if name in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[name])
    bpy.ops.mesh.primitive_plane_add(size=size, location=(center.x, center.y, -0.005))
    g = bpy.context.active_object
    g.name = name
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.6
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (0.035, 0.05, 0.018, 1)
    ramp.color_ramp.elements[1].color = (0.07, 0.085, 0.03, 1)
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.95
    g.data.materials.clear()
    g.data.materials.append(mat)
    return g


def world_bounds(root):
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in root.children_recursive:
        if o.type != "MESH" or "LOD0" not in o.parent.name:
            continue
        for c in o.bound_box:
            p = o.matrix_world @ Vector(c)
            mn = Vector((min(mn.x, p.x), min(mn.y, p.y), min(mn.z, p.z)))
            mx = Vector((max(mx.x, p.x), max(mx.y, p.y), max(mx.z, p.z)))
    return mn, mx


def render_model(root, path, samples=24, view=None, size=(800, 600), exposure=0.0):
    """3/4 view of the front (-Y) and +X... sides; view: None/'front'|'back'|'close'|'lod1'|'far'."""
    golden_world()
    mn, mx = world_bounds(root)
    c = (mn + mx) / 2
    ext = (mx - mn)
    r = max(ext.x, ext.y, ext.z * 0.9)
    az = math.radians(-35 if view != "back" else 150)
    dist = r * (1.55 if view != "close" else 0.85)
    if view == "far":
        dist = r * 6
    tgt = Vector((c.x, c.y, mn.z + ext.z * 0.42))
    loc = tgt + Vector((math.sin(az) * dist, -math.cos(az) * dist, 0)) + Vector((0, 0, max(1.7, ext.z * 0.08)))
    if view == "close":
        tgt = Vector((c.x, mn.y, mn.z + ext.z * 0.35))
        loc = tgt + Vector((math.sin(az) * dist, -math.cos(az) * dist, 0)) + Vector((0, 0, 0.3))
    lod1 = view in ("lod1", "far")
    for o in root.children_recursive:
        if o.type == "MESH":
            is_lod1 = "LOD1" in o.parent.name
            o.hide_render = (is_lod1 != lod1)
    ground(c)
    bpy.context.scene.view_settings.look = "AgX - Medium High Contrast"
    png = Path(str(path).replace(str(PREVIEWS), str(PREVIEWS.parent / "cache" / "previews"))).with_suffix(".png")
    render_preview(png, loc, tgt, size=size, samples=samples, lens=35 if view != "far" else 85, ground=False, exposure=exposure)
    to_jpg(png, path)
    for o in root.children_recursive:
        o.hide_render = False


def to_jpg(png, jpg):
    from PIL import Image
    Path(jpg).parent.mkdir(parents=True, exist_ok=True)
    Image.open(png).convert("RGB").save(jpg, quality=88)
    return jpg


def lineups(roots: dict, all_roots, samples):
    pass
