"""Named materials of the Pica Sprint (contract: plan Task 5 list + IndicatorEmissive).

Principled BSDF only, so the glTF exporter writes plain glTF PBR (+ KHR_materials_clearcoat,
KHR_materials_emissive_strength). Alpha-blended materials use the BLENDED render method, which the
exporter maps to alphaMode BLEND. Colours are linear RGB.
"""
from __future__ import annotations

from pathlib import Path

import bpy

PAINT_BASE = (0.18, 0.18, 0.185)          # mid grey: the runtime repaints Body/Paint
PREVIEW_PAINTS = {
    "red": (0.42, 0.012, 0.010),
    "blue": (0.010, 0.060, 0.32),
    "yellow": (0.78, 0.42, 0.012),
    "white": (0.80, 0.80, 0.78),
    "grey": PAINT_BASE,
}

_NAMES = {
    "base": "Base Color", "metallic": "Metallic", "roughness": "Roughness", "alpha": "Alpha",
    "coat": "Coat Weight", "coat_rough": "Coat Roughness", "emit": "Emission Color",
    "emit_strength": "Emission Strength", "spec": "Specular IOR Level", "ior": "IOR",
    "sheen": "Sheen Weight", "sheen_rough": "Sheen Roughness", "aniso": "Anisotropic",
}


def principled(name, **kw):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    p = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    for k, v in kw.items():
        if isinstance(v, tuple) and len(v) == 3:
            v = (*v, 1.0)
        p.inputs[_NAMES[k]].default_value = v
    return m


def bsdf(m):
    return next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")


def blended(m):
    m.surface_render_method = "BLENDED"
    try:
        m.blend_method = "BLEND"
    except Exception:
        pass
    m.use_backface_culling = False
    return m


def make_materials(paint=PAINT_BASE):
    M = {}
    M["Paint"] = principled("Paint", base=paint, metallic=0.6, roughness=0.35, coat=1.0, coat_rough=0.03)
    M["Glass"] = blended(principled("Glass", base=(0.010, 0.013, 0.014), metallic=0.0, roughness=0.02,
                                    alpha=0.35, ior=1.52))
    M["Lens"] = blended(principled("Lens", base=(0.9, 0.92, 0.94), metallic=0.0, roughness=0.02,
                                   alpha=0.10, ior=1.49))
    M["Chrome"] = principled("Chrome", base=(0.93, 0.93, 0.94), metallic=1.0, roughness=0.05)
    M["Trim_Black"] = principled("Trim_Black", base=(0.010, 0.010, 0.011), metallic=0.0, roughness=0.12,
                                 coat=0.5, coat_rough=0.05)                       # piano black
    M["Trim_Matte"] = principled("Trim_Matte", base=(0.020, 0.020, 0.021), metallic=0.0, roughness=0.72)
    M["Rubber"] = principled("Rubber", base=(0.026, 0.026, 0.027), metallic=0.0, roughness=0.86, spec=0.35)
    M["Rim"] = principled("Rim", base=(0.050, 0.052, 0.056), metallic=0.85, roughness=0.32,
                          coat=0.6, coat_rough=0.08)                              # gloss gunmetal
    M["Disc"] = principled("Disc", base=(0.42, 0.41, 0.40), metallic=1.0, roughness=0.42)
    M["Caliper"] = principled("Caliper", base=(0.55, 0.020, 0.012), metallic=0.0, roughness=0.32,
                              coat=0.7, coat_rough=0.08)
    for name, base, emit in (
        ("HeadlightEmissive", (0.80, 0.82, 0.85), (1.0, 0.98, 0.94)),
        ("TaillightEmissive", (0.30, 0.006, 0.006), (1.0, 0.035, 0.02)),
        ("BrakeEmissive", (0.30, 0.004, 0.004), (1.0, 0.012, 0.008)),
        ("ReverseEmissive", (0.75, 0.75, 0.76), (1.0, 1.0, 1.0)),
        ("IndicatorEmissive", (0.55, 0.22, 0.010), (1.0, 0.42, 0.02)),
    ):
        M[name] = principled(name, base=base, metallic=0.0, roughness=0.18, emit=emit, emit_strength=1.0)
    M["Interior_Leather"] = principled("Interior_Leather", base=(0.030, 0.030, 0.032), metallic=0.0,
                                       roughness=0.55, sheen=0.08)
    M["Interior_Alcantara"] = principled("Interior_Alcantara", base=(0.050, 0.050, 0.054), metallic=0.0,
                                         roughness=0.95, sheen=0.5, sheen_rough=0.45)
    M["Interior_Carbon"] = principled("Interior_Carbon", base=(0.022, 0.022, 0.024), metallic=0.0,
                                      roughness=0.25, coat=0.8, coat_rough=0.05)
    M["Interior_Plastic"] = principled("Interior_Plastic", base=(0.030, 0.030, 0.032), metallic=0.0,
                                       roughness=0.62)
    M["Interior_Accent"] = principled("Interior_Accent", base=(0.45, 0.012, 0.010), metallic=0.0,
                                      roughness=0.5)                              # red stitching / belts
    M["GaugeScreen"] = principled("GaugeScreen", base=(0.0, 0.0, 0.0), metallic=0.0, roughness=0.12,
                                  emit=(1.0, 1.0, 1.0), emit_strength=1.0)
    return M


def set_paint(rgb):
    m = bpy.data.materials.get("Paint")
    if m:
        bsdf(m).inputs["Base Color"].default_value = (*rgb, 1.0)


def image_node(nt, path: Path, non_color=False):
    img = bpy.data.images.load(str(path), check_existing=True)
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = img
    return n


def attach_maps(mat, albedo=None, normal=None, arm=None, emissive=None, normal_strength=1.0):
    """Wire textures into the Principled BSDF (exporter: baseColor / normal / metallicRoughness+occlusion /
    emissive textures)."""
    nt = mat.node_tree
    p = bsdf(mat)
    L = nt.links
    if albedo:
        n = image_node(nt, albedo)
        L.new(n.outputs["Color"], p.inputs["Base Color"])
    if arm:
        n = image_node(nt, arm, non_color=True)
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        L.new(n.outputs["Color"], sep.inputs["Color"])
        L.new(sep.outputs["Green"], p.inputs["Roughness"])
        L.new(sep.outputs["Blue"], p.inputs["Metallic"])
    if normal:
        n = image_node(nt, normal, non_color=True)
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_strength
        L.new(n.outputs["Color"], nm.inputs["Color"])
        L.new(nm.outputs["Normal"], p.inputs["Normal"])
    if emissive:
        n = image_node(nt, emissive)
        L.new(n.outputs["Color"], p.inputs["Emission Color"])
    return mat
