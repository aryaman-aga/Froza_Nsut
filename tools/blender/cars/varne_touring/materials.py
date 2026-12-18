"""Materials for the Varne Touring (names are the car contract: architecture §6, plan Task 5 + Task 16).

Principled BSDF only (exports cleanly to glTF PBR). Paint exports as mid grey (the runtime repaints it);
previews may pass another paint colour. Textures are generated here with numpy (tyre tread and sidewall
lettering, brake disc, leather grain) and packed into the .blend.
"""
from __future__ import annotations

import math

import bpy
import numpy as np

PAINT_GREY = (0.34, 0.35, 0.36)

# name: (base colour (linear), metallic, roughness, extras)
SPEC = {
    "Paint": (PAINT_GREY, 0.6, 0.35, {"coat": 1.0, "coat_rough": 0.03}),
    "Glass": ((0.012, 0.016, 0.018), 0.0, 0.02, {"alpha": 0.35}),
    "Lens": ((0.9, 0.9, 0.9), 0.0, 0.02, {"alpha": 0.14}),
    "Chrome": ((0.92, 0.92, 0.93), 1.0, 0.07, {}),
    "Aluminium": ((0.80, 0.80, 0.81), 1.0, 0.24, {}),
    "Trim_Black": ((0.018, 0.018, 0.019), 0.0, 0.42, {}),
    "Trim_Gloss": ((0.006, 0.006, 0.007), 0.0, 0.05, {"coat": 1.0, "coat_rough": 0.02}),
    "Liner": ((0.022, 0.022, 0.022), 0.0, 0.85, {}),
    "Rubber": ((0.028, 0.028, 0.03), 0.0, 0.82, {}),
    "Rubber_Trim": ((0.02, 0.02, 0.021), 0.0, 0.6, {}),
    "Rim": ((0.20, 0.205, 0.21), 0.9, 0.26, {"coat": 1.0, "coat_rough": 0.05}),
    "Rim_Cut": ((0.85, 0.86, 0.87), 1.0, 0.16, {}),
    "Disc": ((0.36, 0.36, 0.37), 1.0, 0.42, {}),
    "Caliper": ((0.045, 0.047, 0.055), 0.3, 0.32, {"coat": 0.8, "coat_rough": 0.08}),
    "HeadlightEmissive": ((0.75, 0.75, 0.76), 0.6, 0.18, {"emit": (1.0, 0.965, 0.92)}),
    "TaillightEmissive": ((0.22, 0.008, 0.008), 0.0, 0.22, {"emit": (1.0, 0.06, 0.03)}),
    "BrakeEmissive": ((0.20, 0.006, 0.006), 0.0, 0.22, {"emit": (1.0, 0.05, 0.02)}),
    "ReverseEmissive": ((0.55, 0.55, 0.56), 0.0, 0.2, {"emit": (1.0, 1.0, 1.0)}),
    "IndicatorEmissive": ((0.42, 0.20, 0.02), 0.0, 0.22, {"emit": (1.0, 0.42, 0.0)}),
    "Reflector": ((0.85, 0.85, 0.86), 1.0, 0.12, {}),
    "LampHousing": ((0.03, 0.03, 0.032), 0.0, 0.3, {}),
    "LampRed": ((0.16, 0.004, 0.004), 0.0, 0.12, {}),
    "Interior_Leather": ((0.18, 0.075, 0.035), 0.0, 0.52, {}),
    "Interior_Leather_Dark": ((0.03, 0.028, 0.027), 0.0, 0.5, {}),
    "Interior_Alcantara": ((0.16, 0.16, 0.155), 0.0, 0.95, {}),
    "Interior_Plastic": ((0.025, 0.025, 0.026), 0.0, 0.55, {}),
    "Interior_Carpet": ((0.018, 0.018, 0.019), 0.0, 0.98, {}),
    "Interior_Aluminium": ((0.62, 0.62, 0.63), 1.0, 0.3, {}),
    "Interior_Screen": ((0.004, 0.004, 0.005), 0.0, 0.08, {}),
    "GaugeScreen": ((0.0, 0.0, 0.0), 0.0, 0.15, {"emit": (1.0, 1.0, 1.0)}),
    "Plate": ((0.75, 0.75, 0.73), 0.0, 0.35, {}),
    "Badge": ((0.9, 0.9, 0.91), 1.0, 0.1, {}),
    "MirrorGlass": ((0.55, 0.58, 0.6), 1.0, 0.03, {}),
    "Exhaust": ((0.55, 0.55, 0.56), 1.0, 0.18, {}),
    "Soot": ((0.01, 0.01, 0.01), 0.0, 0.9, {}),
}


def _principled(m):
    return next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")


def make_material(name, base, metallic, rough, ex):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    p = _principled(m)
    p.inputs["Base Color"].default_value = (*base, 1.0)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = rough
    if "coat" in ex:
        p.inputs["Coat Weight"].default_value = ex["coat"]
        p.inputs["Coat Roughness"].default_value = ex.get("coat_rough", 0.03)
    if "emit" in ex:
        p.inputs["Emission Color"].default_value = (*ex["emit"], 1.0)
        p.inputs["Emission Strength"].default_value = 1.0
    if "alpha" in ex:
        p.inputs["Alpha"].default_value = ex["alpha"]
        try:
            m.surface_render_method = "BLENDED"
        except (AttributeError, TypeError):
            m.blend_method = "BLEND"
    m.diffuse_color = (*base, ex.get("alpha", 1.0))
    return m


def make_materials(paint=None):
    M = {}
    for name, (base, met, rough, ex) in SPEC.items():
        if name == "Paint" and paint is not None:
            base = paint
        M[name] = make_material(name, base, met, rough, ex)
    add_textures(M)
    return M


# ----------------------------------------------------------------------------------------------
# Generated textures
# ----------------------------------------------------------------------------------------------

def image_from_array(name, A, colorspace="Non-Color"):
    """A: (h, w, 3|4) float 0..1, row 0 = top. Packed into the .blend."""
    h, w = A.shape[:2]
    if A.shape[2] == 3:
        A = np.concatenate([A, np.ones((h, w, 1))], axis=2)
    img = bpy.data.images.get(name)
    if img:
        bpy.data.images.remove(img)
    img = bpy.data.images.new(name, w, h, alpha=False, float_buffer=False)
    img.colorspace_settings.name = colorspace
    img.pixels.foreach_set(np.ascontiguousarray(A[::-1]).astype(np.float32).ravel())
    img.file_format = "PNG"
    img.pack()
    return img


def normal_from_height(H, strength):
    """Height (h, w) -> tangent-space normal map (OpenGL: +G = +v up). Rows top->bottom."""
    gy, gx = np.gradient(H)
    nx = -gx * strength
    ny = gy * strength  # rows grow downward = -v
    nz = np.ones_like(H)
    l = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / l * 0.5 + 0.5, ny / l * 0.5 + 0.5, nz / l * 0.5 + 0.5], -1)


def _dejavu(name):
    """A DejaVu font file from tools/blender/common.py, downloaded once into assets-src/cache/fonts/."""
    import sys
    from pathlib import Path
    blender_tools = str(Path(__file__).resolve().parents[2])
    if blender_tools not in sys.path:
        sys.path.insert(0, blender_tools)
    from common import dejavu_font
    return str(dejavu_font(name))


def _text_mask(text, w, h, font_px, x0=0, y0=0, size=None, font=None):
    from PIL import Image, ImageDraw, ImageFont
    if font is None:
        font = _dejavu("DejaVuSans-Bold.ttf")
    img = Image.new("L", size or (w, h), 0)
    d = ImageDraw.Draw(img)
    try:
        f = ImageFont.truetype(font, font_px)
    except OSError:
        f = ImageFont.load_default()
    d.text((x0, y0), text, fill=255, font=f)
    return np.asarray(img, float) / 255.0


def tyre_normal(w=2048, h=512):
    """Tyre UV: u around the tyre (0..1), v across the profile: 0..0.34 outer sidewall (bead -> shoulder),
    0.34..0.66 tread, 0.66..1 inner sidewall. Rows top = v 1."""
    H = np.zeros((h, w))
    v = 1 - (np.arange(h) + 0.5) / h
    u = (np.arange(w) + 0.5) / w
    U, Vv = np.meshgrid(u, v)
    tread = (Vv > 0.34) & (Vv < 0.66)
    tv = (Vv - 0.34) / 0.32          # 0..1 across the tread
    # Four circumferential grooves.
    for c in (0.2, 0.41, 0.59, 0.8):
        H -= tread * np.exp(-((tv - c) / 0.018) ** 6) * 1.0
    # Lateral sipes/blocks on the shoulders and diagonal sipes in the centre ribs.
    nblk = 72
    ph = (U * nblk) % 1.0
    shoulder = tread & ((tv < 0.17) | (tv > 0.83))
    H -= shoulder * (np.abs(ph - 0.5) < 0.06) * 0.7
    diag = ((U * nblk + tv * 1.6) % 1.0)
    mid = tread & (((tv > 0.24) & (tv < 0.37)) | ((tv > 0.63) & (tv < 0.76)))
    H -= mid * (np.abs(diag - 0.5) < 0.035) * 0.5
    # Sidewall: rim protector rib, fine radial lines, lettering on the outer side.
    side_o = Vv < 0.34
    H += side_o * np.exp(-((Vv - 0.06) / 0.015) ** 2) * 0.6
    H += (Vv > 0.66) * np.exp(-((Vv - 0.94) / 0.015) ** 2) * 0.6
    H += side_o * (Vv > 0.1) * (Vv < 0.3) * 0.03 * np.sin(U * 2 * math.pi * 900)
    band_lo, band_hi = int((1 - 0.27) * h), int((1 - 0.13) * h)
    bh = band_hi - band_lo
    for k, (txt, frac) in enumerate((("TARNA  ALPIN SPORT", 0.06), ("245/40 R19 98Y", 0.33), ("TARNA  ALPIN SPORT", 0.56), ("245/40 R19 98Y", 0.83))):
        font_px = int(bh * (0.78 if k % 2 == 0 else 0.5))
        mask = _text_mask(txt, w, bh, font_px, x0=int(frac * w), y0=int((bh - font_px) * 0.4), size=(w, bh))
        H[band_lo:band_hi] += mask * 0.8
    # Soften (box blur) so the normal map has smooth edges.
    from scipy.ndimage import gaussian_filter
    H = gaussian_filter(H, 1.0)
    return normal_from_height(H, 3.0)


def disc_albedo(n=512):
    """Brake disc face (planar UV over the disc square): cross-drilled holes, worn ring, darker hat."""
    y, x = np.mgrid[0:n, 0:n]
    cx = (x + 0.5) / n * 2 - 1
    cy = (y + 0.5) / n * 2 - 1
    r = np.sqrt(cx * cx + cy * cy)
    a = np.arctan2(cy, cx)
    col = np.ones((n, n, 3)) * 0.42
    ring = (r > 0.56) & (r < 0.99)
    rng = np.random.default_rng(7)
    streak = 0.04 * np.sin(r * 600 + rng.normal(0, 1, (n, n)) * 0.5)
    col += (ring * streak)[..., None]
    col *= np.where(ring, 1.0, 0.75)[..., None]
    # Cross-drilled holes: 3 rows on spirals, 24 around.
    for k in range(24):
        for j, rr in enumerate((0.66, 0.78, 0.90)):
            ang = 2 * math.pi * k / 24 + j * 0.09
            hx, hy = rr * math.cos(ang), rr * math.sin(ang)
            d = np.sqrt((cx - hx) ** 2 + (cy - hy) ** 2)
            col[d < 0.028] = 0.03
    col[r > 0.995] = 0.2
    return np.clip(col, 0, 1)


def leather_normal(n=512):
    from scipy.ndimage import gaussian_filter
    rng = np.random.default_rng(3)
    H = gaussian_filter(rng.normal(0, 1, (n, n)), 1.2)
    H += 0.6 * gaussian_filter(rng.normal(0, 1, (n, n)), 4.0)
    # Stitch rows (every 1/8 of the tile): short dashes.
    for k in range(8):
        row = int((k + 0.5) / 8 * n)
        for s in range(0, n, 16):
            H[row - 2:row + 2, s:s + 9] += 2.5
        H[row - 6:row + 6, :] -= 0.6
    H = gaussian_filter(H, 0.8)
    return normal_from_height(H, 0.6)


def _tex_node(m, img, label):
    nt = m.node_tree
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = img
    t.label = label
    t.interpolation = "Linear"
    return t


def add_normal_map(m, img, strength=1.0):
    nt = m.node_tree
    p = _principled(m)
    t = _tex_node(m, img, "normal")
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = strength
    nt.links.new(t.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], p.inputs["Normal"])


def add_base_map(m, img):
    nt = m.node_tree
    p = _principled(m)
    t = _tex_node(m, img, "base")
    nt.links.new(t.outputs["Color"], p.inputs["Base Color"])


def add_textures(M):
    tn = image_from_array("tyre_normal", tyre_normal())
    add_normal_map(M["Rubber"], tn, 1.0)
    dc = image_from_array("disc_base", disc_albedo(), colorspace="sRGB")
    add_base_map(M["Disc"], dc)
    ln = image_from_array("leather_normal", leather_normal())
    add_normal_map(M["Interior_Leather"], ln, 0.6)
