"""Named materials of the Ravelle GT (plan Task 5). Principled BSDF only, so the glTF exporter maps them
to plain glTF PBR (+ clearcoat / emissive strength). Texture maps are attached by `attach_maps`."""
from __future__ import annotations

from pathlib import Path

import bpy

# Linear RGB.
PAINT_GREY = (0.22, 0.22, 0.22)


def _principled(name):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    return m, nt, p


def _set(p, **kw):
    names = {
        "base": "Base Color", "metallic": "Metallic", "roughness": "Roughness", "alpha": "Alpha",
        "coat": "Coat Weight", "coat_rough": "Coat Roughness", "emit": "Emission Color", "emit_strength": "Emission Strength",
        "spec": "Specular IOR Level", "ior": "IOR", "sheen": "Sheen Weight", "sheen_rough": "Sheen Roughness",
    }
    for k, v in kw.items():
        sock = p.inputs[names[k]]
        if isinstance(v, tuple) and len(v) == 3:
            v = (*v, 1.0)
        sock.default_value = v


def _blend(m):
    m.surface_render_method = "BLENDED"
    try:
        m.blend_method = "BLEND"
    except Exception:
        pass
    m.use_backface_culling = False


def make_materials(paint=PAINT_GREY):
    M = {}

    m, nt, p = _principled("Paint")
    _set(p, base=paint, metallic=0.6, roughness=0.35, coat=1.0, coat_rough=0.03)
    M["Paint"] = m

    m, nt, p = _principled("Glass")
    _set(p, base=(0.012, 0.015, 0.017), metallic=0.0, roughness=0.02, alpha=0.35, ior=1.52)
    _blend(m)
    M["Glass"] = m

    m, nt, p = _principled("Lens")
    _set(p, base=(0.85, 0.87, 0.9), metallic=0.0, roughness=0.02, alpha=0.12, ior=1.49)
    _blend(m)
    M["Lens"] = m

    m, nt, p = _principled("Chrome")
    _set(p, base=(0.92, 0.92, 0.93), metallic=1.0, roughness=0.06)
    M["Chrome"] = m

    m, nt, p = _principled("Trim_Black")
    _set(p, base=(0.012, 0.012, 0.013), metallic=0.0, roughness=0.32)
    M["Trim_Black"] = m

    m, nt, p = _principled("Rubber")
    _set(p, base=(0.028, 0.028, 0.029), metallic=0.0, roughness=0.82, spec=0.4)
    M["Rubber"] = m

    m, nt, p = _principled("Rim")
    _set(p, base=(0.42, 0.42, 0.43), metallic=1.0, roughness=0.28)
    M["Rim"] = m

    m, nt, p = _principled("Disc")
    _set(p, base=(0.38, 0.37, 0.36), metallic=1.0, roughness=0.42)
    M["Disc"] = m

    m, nt, p = _principled("Caliper")
    _set(p, base=(0.42, 0.018, 0.012), metallic=0.0, roughness=0.3, coat=0.6, coat_rough=0.1)
    M["Caliper"] = m

    for name, base, emit in (
        ("HeadlightEmissive", (0.75, 0.76, 0.78), (1.0, 0.97, 0.92)),
        ("TaillightEmissive", (0.25, 0.004, 0.004), (1.0, 0.03, 0.02)),
        ("BrakeEmissive", (0.25, 0.004, 0.004), (1.0, 0.01, 0.01)),
        ("ReverseEmissive", (0.16, 0.16, 0.17), (1.0, 1.0, 1.0)),   # clear lens over a dark reflector when off
    ):
        m, nt, p = _principled(name)
        _set(p, base=base, metallic=0.0, roughness=0.25, emit=emit, emit_strength=1.0)
        M[name] = m

    m, nt, p = _principled("Interior_Leather")
    _set(p, base=(0.16, 0.065, 0.03), metallic=0.0, roughness=0.55, sheen=0.1)
    M["Interior_Leather"] = m

    m, nt, p = _principled("Interior_Alcantara")
    _set(p, base=(0.028, 0.028, 0.03), metallic=0.0, roughness=0.95, sheen=0.2, sheen_rough=0.5)
    M["Interior_Alcantara"] = m

    m, nt, p = _principled("Interior_Carbon")
    _set(p, base=(0.03, 0.03, 0.032), metallic=0.0, roughness=0.2)
    M["Interior_Carbon"] = m

    m, nt, p = _principled("Interior_Plastic")
    _set(p, base=(0.022, 0.022, 0.024), metallic=0.0, roughness=0.6)
    M["Interior_Plastic"] = m

    m, nt, p = _principled("GaugeScreen")
    _set(p, base=(0.0, 0.0, 0.0), metallic=0.0, roughness=0.15, emit=(1.0, 1.0, 1.0), emit_strength=1.0)
    M["GaugeScreen"] = m
    return M


def image_node(nt, path: Path, non_color=False, name=None):
    img = bpy.data.images.load(str(path), check_existing=True)
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = img
    if name:
        n.name = name
    return n


def attach_maps(mat, albedo=None, normal=None, arm=None, emissive=None, normal_strength=1.0, alpha_from_albedo=False):
    """Wire image textures into the material's Principled BSDF so the glTF exporter writes
    baseColorTexture / normalTexture / metallicRoughnessTexture (+ occlusion) / emissiveTexture."""
    nt = mat.node_tree
    p = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    links = nt.links
    if albedo:
        n = image_node(nt, albedo)
        links.new(n.outputs["Color"], p.inputs["Base Color"])
        if alpha_from_albedo:
            links.new(n.outputs["Alpha"], p.inputs["Alpha"])
    if arm:
        n = image_node(nt, arm, non_color=True)
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        links.new(n.outputs["Color"], sep.inputs["Color"])
        links.new(sep.outputs["Green"], p.inputs["Roughness"])
        links.new(sep.outputs["Blue"], p.inputs["Metallic"])
    if normal:
        n = image_node(nt, normal, non_color=True)
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_strength
        links.new(n.outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], p.inputs["Normal"])
    if emissive:
        n = image_node(nt, emissive)
        links.new(n.outputs["Color"], p.inputs["Emission Color"])
    return mat
