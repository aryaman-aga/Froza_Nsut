"""Materials for the road-furniture kit (Task 6b), built so Blender's glTF exporter writes clean PBR:

* albedo (sRGB) -> Base Color, optionally multiplied by a constant tint (exported as baseColorFactor)
* ARM (AO, roughness, metal) through Separate Color -> Roughness/Metallic and the
  "glTF Material Output" group's Occlusion socket, so the exporter keeps it as ONE texture
* OpenGL normal map through a Normal Map node

Material names are prefixed `RK_` (the runtime may look materials up by name; dedup keeps unique names).
"""
from __future__ import annotations

from pathlib import Path

import bpy

_images: dict[str, object] = {}


def image(path: Path | str, color: bool):
    key = f"{path}|{color}"
    if key in _images:
        return _images[key]
    img = bpy.data.images.load(str(path), check_existing=False)
    img.colorspace_settings.name = "sRGB" if color else "Non-Color"
    _images[key] = img
    return img


def _gltf_output_group():
    ng = bpy.data.node_groups.get("glTF Material Output")
    if ng:
        return ng
    ng = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
    ng.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    ng.interface.new_socket(name="Thickness", in_out="INPUT", socket_type="NodeSocketFloat")
    ng.nodes.new("NodeGroupInput")
    return ng


def pbr(name: str, maps: dict | None = None, tint=(1.0, 1.0, 1.0), roughness: float = 0.5, metallic: float = 0.0,
        normal_strength: float = 1.0, alpha: float | None = None, emission=None, emission_strength: float = 0.0,
        specular_ior_level: float | None = None, double_sided: bool = False, use_arm: bool = True):
    """Create (or return) a Principled material. maps = {"albedo": path, "normal": path, "arm": path}."""
    full = f"RK_{name}"
    if full in bpy.data.materials:
        return bpy.data.materials[full]
    m = bpy.data.materials.new(full)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (300, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    tint4 = (*tint, 1.0)
    maps = maps or {}
    if "albedo" in maps:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = image(maps["albedo"], True)
        tex.location = (-500, 250)
        if any(abs(t - 1.0) > 1e-4 for t in tint):
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            mix.inputs[7].default_value = tint4      # B (colour)
            nt.links.new(tex.outputs["Color"], mix.inputs[6])   # A (colour)
            mix.location = (-150, 250)
            nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        else:
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = tint4
    if "arm" in maps and use_arm:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = image(maps["arm"], False)
        tex.location = (-500, -50)
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-200, -50)
        nt.links.new(tex.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        grp = nt.nodes.new("ShaderNodeGroup")
        grp.node_tree = _gltf_output_group()
        grp.location = (300, -400)
        nt.links.new(sep.outputs["Red"], grp.inputs["Occlusion"])
    if "normal" in maps:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = image(maps["normal"], False)
        tex.location = (-500, -350)
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_strength
        nm.location = (-150, -350)
        nt.links.new(tex.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    if alpha is not None:
        bsdf.inputs["Alpha"].default_value = alpha
        try:
            m.surface_render_method = "BLENDED"
        except Exception:
            pass
        try:
            m.blend_method = "BLEND"
        except Exception:
            pass
    if emission is not None:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if specular_ior_level is not None:
        bsdf.inputs["Specular IOR Level"].default_value = specular_ior_level
    m.use_backface_culling = not double_sided
    return m


def kit_materials(tex: dict, sign_maps: dict) -> dict:
    """All kit materials. tex = textures.all_sets(), sign_maps = signs.build_atlas()."""
    M = {}
    M["galv"] = pbr("Galvanized", tex["galv"], roughness=0.6, metallic=0.92)
    M["signs"] = pbr("SignAtlas", sign_maps, roughness=0.42)
    M["stone"] = pbr("StoneWall", tex["stone"], normal_strength=1.0)
    M["wood"] = pbr("WeatheredWood", tex["wood"], tint=(0.92, 0.90, 0.88))
    M["wood_dark"] = pbr("TreatedWood", tex["wood"], tint=(0.48, 0.36, 0.26))        # creosoted pole
    M["concrete"] = pbr("Concrete", tex["concrete"], tint=(0.85, 0.85, 0.84))
    M["bark"] = pbr("Bark", tex["bark"], tint=(0.78, 0.74, 0.70))
    M["logend"] = pbr("LogEnd", tex["logend"])
    M["hay_side"] = pbr("HaySide", tex["hay_side"])
    M["hay_end"] = pbr("HayEnd", tex["hay_end"])
    M["paint_dark"] = pbr("PaintAnthracite", tex["paint"], tint=(0.075, 0.08, 0.085))
    M["paint_green"] = pbr("PaintGreen", tex["paint"], tint=(0.035, 0.12, 0.07))
    M["paint_yellow"] = pbr("PaintYellow", tex["paint"], tint=(0.85, 0.55, 0.02))
    M["paint_grey"] = pbr("PaintGrey", tex["paint"], tint=(0.30, 0.31, 0.32))
    M["glass"] = pbr("Glass", None, tint=(0.62, 0.66, 0.66), roughness=0.05, alpha=0.28, double_sided=True)
    M["lamp_glass"] = pbr("LampGlass", None, tint=(0.80, 0.78, 0.72), roughness=0.35)
    M["porcelain"] = pbr("Porcelain", None, tint=(0.36, 0.22, 0.12), roughness=0.15)
    M["rubber"] = pbr("Rubber", None, tint=(0.03, 0.03, 0.03), roughness=0.8)
    M["steel_dark"] = pbr("DarkSteel", tex["paint"], tint=(0.18, 0.18, 0.18), roughness=0.5)
    return M
