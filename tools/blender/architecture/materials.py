"""Kit-wide shared materials (one set for all 29 models, so the kit file carries each texture once and a
runtime that merges or instances by material gets few draw calls).

Every textured material multiplies its albedo by the corner colour attribute "Col" (glTF COLOR_0): that
is how one plaster texture becomes white, cream or ochre and how weathering is painted per building.
ARM textures are wired R -> occlusion (glTF Material Output group), G -> roughness, B -> metallic, so the
Blender exporter writes one ORM image for both slots.
"""
from __future__ import annotations

import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from textures import TEX, build_all as build_photos  # noqa: E402
import atlas  # noqa: E402

# material name -> texture set name in the cache
TEXTURED = {
    "Plaster": "plaster",
    "Timber": "timber",
    "TimberWeathered": "timber_weathered",
    "Stone": "stone",
    "StoneBlock": "stone_block",
    "RoofShingle": "roof_shingle",
    "RoofSlate": "roof_slate",
    "Concrete": "concrete",
    "Copper": "copper",
    "Details": "details",
    "DetailsMask": "mask",
}

# factor-only materials: base colour (linear), roughness, metallic
PLAIN = {
    "Metal": ((0.42, 0.43, 0.44), 0.42, 1.0),        # galvanised steel
    "MetalDark": ((0.025, 0.026, 0.028), 0.5, 0.6),  # black painted steel, iron fittings
    "Hull": ((0.78, 0.78, 0.76), 0.22, 0.0),         # white gelcoat
    "Canvas": ((0.02, 0.035, 0.09), 0.85, 0.0),      # navy sail cover
    "Water": ((0.015, 0.025, 0.025), 0.04, 0.0),     # fountain basin water
    "Rope": ((0.45, 0.42, 0.36), 0.9, 0.0),
}

_CACHE: dict = {}


def _group():
    g = bpy.data.node_groups.get("glTF Material Output")
    if g is None:
        g = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        g.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return g


def _image(path: Path, colorspace: str):
    key = str(path)
    for im in bpy.data.images:
        if im.filepath == key:
            return im
    im = bpy.data.images.load(key)
    im.colorspace_settings.name = colorspace
    return im


def _textured(name: str, tex: str) -> bpy.types.Material:
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links
    bsdf = N["Principled BSDF"]
    ta = N.new("ShaderNodeTexImage")
    ta.image = _image(TEX / f"{tex}_albedo.png", "sRGB")
    vc = N.new("ShaderNodeVertexColor")
    vc.layer_name = "Col"
    mix = N.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    L.new(ta.outputs["Color"], mix.inputs[6])
    L.new(vc.outputs["Color"], mix.inputs[7])
    L.new(mix.outputs[2], bsdf.inputs["Base Color"])
    tn = N.new("ShaderNodeTexImage")
    tn.image = _image(TEX / f"{tex}_normal.png", "Non-Color")
    nm = N.new("ShaderNodeNormalMap")
    L.new(tn.outputs["Color"], nm.inputs["Color"])
    L.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    tr = N.new("ShaderNodeTexImage")
    tr.image = _image(TEX / f"{tex}_arm.png", "Non-Color")
    sep = N.new("ShaderNodeSeparateColor")
    L.new(tr.outputs["Color"], sep.inputs["Color"])
    L.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    L.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    gn = N.new("ShaderNodeGroup")
    gn.node_tree = _group()
    L.new(sep.outputs["Red"], gn.inputs["Occlusion"])
    m.use_backface_culling = True
    if name == "DetailsMask":
        # alpha test: the exporter writes alphaMode MASK (cutoff 0.5) for alpha fed through Round
        rnd = N.new("ShaderNodeMath")
        rnd.operation = "ROUND"
        L.new(ta.outputs["Alpha"], rnd.inputs[0])
        L.new(rnd.outputs[0], bsdf.inputs["Alpha"])
        m.use_backface_culling = False
        try:
            m.surface_render_method = "DITHERED"
        except Exception:
            pass
    return m


def _plain(name, col, rough, metal) -> bpy.types.Material:
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*col, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    # vertex colour tint for plain materials too (boats' hull stripes, etc.)
    N, L = m.node_tree.nodes, m.node_tree.links
    vc = N.new("ShaderNodeVertexColor")
    vc.layer_name = "Col"
    mix = N.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.inputs[6].default_value = (*col, 1.0)
    L.new(vc.outputs["Color"], mix.inputs[7])
    L.new(mix.outputs[2], bsdf.inputs["Base Color"])
    m.use_backface_culling = True
    return m


def ensure_textures(force=False):
    build_photos(force)
    atlas.build_all(force)


def get_materials() -> dict:
    """name -> bpy material (created once per Blender session/scene reset)."""
    if _CACHE and all(m.name in bpy.data.materials for m in _CACHE.values()):
        return _CACHE
    _CACHE.clear()
    ensure_textures()
    for name, tex in TEXTURED.items():
        _CACHE[name] = _textured(name, tex)
    for name, (c, r, mt) in PLAIN.items():
        _CACHE[name] = _plain(name, c, r, mt)
    return _CACHE
