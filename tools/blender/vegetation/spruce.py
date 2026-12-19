"""Our own procedural conifers (spruce/fir/pine shapes), grown in Blender from Poly Haven CC0 twig and bark textures.

The Poly Haven conifer scans are sparse once their needles become cards; real alpine forest reads as dense, dark
cones with branches nearly to the ground. So the tree is grown here instead:

  1. Branch spray texture: the scan's twig sprites (found as connected pieces of its twig alpha) are stamped along
     a stem, alternating sides, into one dense 2:1 branch spray (colour + alpha).
  2. Tree: a tapered bark trunk and whorls of branches from the crown base to the top. Each branch carries a
     curved card (3 segments, tip curls up) in its own plane and a crossed card rolled ~90 deg, so the crown has
     volume from the side as well as from above. Branch length follows a cone (pine: rounder, higher crown).
  3. Vertex colour = crown ambient occlusion (inside and low = darker); normals blend the card normal with the
     crown cone normal, so the crown shades as one soft volume; _WIND per vertex (height, along-branch, phase).
  4. LOD1 = one straight segment per card; LOD2 = three crossed billboards with a Cycles render of LOD0
     (albedo x AO, transparent film), so far forests cost ~150 triangles a tree.
"""
from __future__ import annotations

import math
import sys
import time
from pathlib import Path

import bpy
import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vegtools as vt  # noqa: E402

common = vt.common

# H: height (m); base: crown base / H; radius: crown radius at its base / H; whorl: spacing (m); per: branches per
# whorl; pitch: branch pitch (deg) at the crown base and at the top; curl: tip curl (deg); shape: exponent of the
# branch-length profile (1 = straight cone, <1 = rounder); trunk: trunk radius at 1 m (m).
SPECS = {
    "tree_fir": dict(src="fir_tree_01", H=21.0, base=0.10, radius=0.20, whorl=0.30, per=(5, 7), pitch=(-28, 38),
                     curl=26, shape=0.92, trunk=0.24, wind=0.8, albedo=(0.050, 0.088, 0.040), seed=11),
    "tree_pine": dict(src="pine_tree_01", H=20.0, base=0.42, radius=0.22, whorl=0.42, per=(4, 6), pitch=(-8, 40),
                      curl=34, shape=0.55, trunk=0.26, wind=0.8, albedo=(0.058, 0.090, 0.040), seed=23),
    # Larch in autumn: open, lighter crown, golden needles (recoloured by luminance).
    "tree_larch": dict(src="fir_tree_01", H=20.0, base=0.22, radius=0.16, whorl=0.42, per=(4, 5), pitch=(-12, 30),
                       curl=30, shape=0.85, trunk=0.22, wind=0.9, albedo=(0.30, 0.17, 0.035), seed=19,
                       tint=(1.0, 0.62, 0.12)),
    "tree_fir_young": dict(src="fir_tree_01", H=7.0, base=0.03, radius=0.27, whorl=0.24, per=(4, 6), pitch=(-15, 40),
                           curl=24, shape=0.95, trunk=0.08, wind=0.8, albedo=(0.055, 0.095, 0.042), seed=31),
    "tree_pine_young": dict(src="pine_tree_01", H=6.5, base=0.12, radius=0.28, whorl=0.3, per=(4, 6), pitch=(-5, 42),
                            curl=30, shape=0.7, trunk=0.08, wind=0.8, albedo=(0.06, 0.095, 0.042), seed=37),
}

TEX = 1024          # spray texture width (height = TEX / 2)


# ----------------------------------------------------------------------------------------------
# Branch spray texture
# ----------------------------------------------------------------------------------------------

def srgb_to_lin(c):
    c = np.asarray(c, np.float64)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(c):
    c = np.clip(np.asarray(c, np.float64), 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def twig_sprites(src: str) -> list[Image.Image]:
    """RGBA twig sprites (tip up) cut from a Poly Haven conifer's twig texture."""
    maps = common.polyhaven_texture(src, "2k", maps=("twig_diff", "twig_alpha"), fmt="png")
    d = Image.open(maps["twig_diff"]).convert("RGB")
    a = np.asarray(Image.open(maps["twig_alpha"]).convert("L")) > 127
    rgb = np.asarray(d).astype(np.float64) / 255
    lab, n = ndimage.label(ndimage.binary_dilation(a, iterations=6))
    out = []
    for sl in ndimage.find_objects(lab):
        h, w = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
        m = a[sl]
        if h < 120 or w < 60 or sl[1].start < 8 or sl[0].stop > a.shape[0] - 8:
            continue                                  # crumbs, bark strip on the edge
        fill = m.mean()
        col = rgb[sl][m].mean(0)
        if fill < 0.08 or fill > 0.75 or col[1] < col[0] * 1.02:
            continue                                  # solid quads (bark, stems) or non-green pieces
        im = np.concatenate([rgb[sl] * 255, m[..., None] * 255.0], 2).astype(np.uint8)
        out.append(Image.fromarray(im, "RGBA"))
    out.sort(key=lambda im: -im.size[1])
    vt.log(f"{src}: {len(out)} twig sprites, heights {[im.size[1] for im in out]}")
    assert len(out) >= 2, "no twig sprites found"
    return out


def stamp(canvas: Image.Image, sprite: Image.Image, base_xy, angle_deg: float, height_px: float, gain: float):
    """Paste a tip-up sprite so its base (bottom centre) sits at base_xy and its tip points at angle_deg
    (screen angle, counter-clockwise from +x)."""
    s = height_px / sprite.size[1]
    sp = sprite.resize((max(2, int(sprite.size[0] * s)), max(2, int(sprite.size[1] * s))), Image.LANCZOS)
    if gain != 1.0:
        arr = np.asarray(sp).astype(np.float64)
        arr[..., :3] = np.clip(arr[..., :3] * gain, 0, 255)
        sp = Image.fromarray(arr.astype(np.uint8), "RGBA")
    rot = angle_deg - 90.0
    w, h = sp.size
    r = sp.rotate(rot, resample=Image.BICUBIC, expand=True)
    # base point relative to the sprite centre, rotated counter-clockwise on screen (y down)
    bx, by = 0.0, h / 2.0
    t = math.radians(rot)
    rx = bx * math.cos(t) + by * math.sin(t)
    ry = -bx * math.sin(t) + by * math.cos(t)
    cx, cy = r.size[0] / 2 + rx, r.size[1] / 2 + ry
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    layer.paste(r, (int(round(base_xy[0] - cx)), int(round(base_xy[1] - cy))), r)
    canvas.alpha_composite(layer)


def make_spray(model_id: str, spec: dict) -> Path:
    """Dense 2:1 branch spray: stem along +x through the middle row, base at u=0, tip at u=1."""
    out = vt.VCACHE / "tex" / f"{model_id}_spray.png"
    rng = np.random.default_rng(spec["seed"])
    spr = twig_sprites(spec["src"])
    big = spr[: max(2, len(spr) // 2 + 1)]
    W, H = TEX, TEX // 2
    cv = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    y0 = H / 2
    from PIL import ImageDraw
    dr = ImageDraw.Draw(cv)
    for i in range(40):                               # the stem, tapering
        x0, x1 = 10 + i * (W - 60) / 40, 10 + (i + 1) * (W - 60) / 40
        dr.line([(x0, y0), (x1, y0)], fill=(74, 58, 42, 255), width=max(2, int(9 - i * 0.18)))
    # back layer: long side twigs at ~55 deg, alternating; front layer: shorter twigs at ~30 deg (fills gaps)
    for layer, (n, ang, hmax, hmin) in enumerate(((16, 56, 0.62, 0.34), (22, 32, 0.44, 0.24))):
        for i in range(n):
            t = 0.03 + 0.9 * (i + rng.uniform(-0.3, 0.3)) / n
            side = 1 if (i + layer) % 2 else -1
            a = side * (ang + rng.uniform(-12, 12))
            hp = (hmax - (hmax - hmin) * t) * H * rng.uniform(0.85, 1.1)
            sp = big[rng.integers(len(big))] if layer == 0 else spr[rng.integers(len(spr))]
            stamp(cv, sp, (10 + t * (W - 60), y0 + rng.uniform(-3, 3)), a, hp, rng.uniform(0.82, 1.08))
    stamp(cv, big[0], (W * 0.80, y0), rng.uniform(-6, 6), H * 0.42, 1.0)   # leader twig at the tip
    arr = np.asarray(cv).astype(np.float64) / 255
    a = (arr[..., 3] > 0.5).astype(np.float64)
    rgb = srgb_to_lin(arr[..., :3])
    # calibrate mean albedo of the needles
    m = a > 0
    if spec.get("tint"):                              # recolour by luminance, with a little per-texel hue spread
        lum = rgb @ np.array([0.2126, 0.7152, 0.0722])
        jit = 1.0 + 0.25 * (ndimage.gaussian_filter(rng.random(lum.shape), 6) - 0.5) * 4
        rgb = lum[..., None] * np.asarray(spec["tint"]) * np.stack([jit, np.ones_like(jit), 2 - jit], -1)
    gain = np.asarray(spec["albedo"]) / np.maximum(rgb[m].mean(0), 1e-4)
    rgb = np.clip(rgb * gain, 0, 1)
    # bleed colour into transparent texels so mipmaps do not fringe dark
    rgb = vt._pushpull(rgb, a)
    img = np.concatenate([lin_to_srgb(rgb) * 255, a[..., None] * 255], 2).astype(np.uint8)
    out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(img, "RGBA").save(out)
    vt.log(f"spray {out.name}: coverage {a.mean():.2f}, gain {np.round(gain, 2)}")
    return out


# ----------------------------------------------------------------------------------------------
# Tree geometry (glTF space: +Y up, metres)
# ----------------------------------------------------------------------------------------------

def trunk_radius(spec, y):
    H = spec["H"]
    r1 = spec["trunk"]
    flare = 1.0 + 0.45 * np.exp(-np.maximum(y, 0) / 0.6)
    return np.maximum(r1 * np.clip(1 - y / H, 0, 1) ** 0.85 / (1 - 1 / H) ** 0.85 * flare, 0.012)


def trunk_mesh(spec, ring_step: float, sides: int):
    H = spec["H"]
    ys = np.append(np.arange(0.0, H * 0.985, ring_step), H * 0.985)
    ys = np.concatenate([[-0.3], ys])
    P, UV = [], []
    for y in ys:
        r = trunk_radius(spec, y)
        for k in range(sides + 1):
            t = 2 * math.pi * k / sides
            P.append((r * math.cos(t), y, r * math.sin(t)))
            UV.append((2.0 * k / sides, y / 1.6))
    P, UV = np.array(P), np.array(UV)
    F = []
    n = sides + 1
    for j in range(len(ys) - 1):
        for k in range(sides):
            a, b, c, d = j * n + k, j * n + k + 1, (j + 1) * n + k + 1, (j + 1) * n + k
            F += [(a, c, b), (a, d, c)]
    W = np.stack([np.clip(P[:, 1] / H, 0, 1) ** 1.6, np.zeros(len(P)), np.zeros(len(P))], 1)
    return P, np.array(F), UV, W


def branches(spec, rng):
    """List of (base point, unit direction, length, whorl height fraction) for every branch."""
    H = spec["H"]
    yb = spec["base"] * H
    out = []
    y = yb
    phase = rng.uniform(0, 2 * math.pi)
    while y < H - 0.25:
        t = (y - yb) / (H - yb)                       # 0 at crown base, 1 at top
        prof = (1 - t) ** spec["shape"]
        L = max(0.18, spec["radius"] * H * prof * rng.uniform(0.85, 1.12))
        n = int(rng.integers(spec["per"][0], spec["per"][1] + 1))
        pitch = math.radians(spec["pitch"][0] + (spec["pitch"][1] - spec["pitch"][0]) * t ** 1.3)
        phase += 2.39996
        for k in range(n):
            az = phase + 2 * math.pi * k / n + rng.uniform(-0.25, 0.25)
            p = pitch + math.radians(rng.uniform(-7, 7))
            d = np.array([math.cos(az) * math.cos(p), math.sin(p), math.sin(az) * math.cos(p)])
            r0 = float(trunk_radius(spec, y))
            base = np.array([math.cos(az) * r0, y, math.sin(az) * r0])
            out.append((base, d, L * rng.uniform(0.9, 1.08), t))
        y += spec["whorl"] * rng.uniform(0.8, 1.2)
    return out


def card(base, d, L, roll, width, nseg, curl):
    """Curved card along d from base: returns (P (2*(nseg+1),3), F, UV, apar)."""
    up = np.array([0.0, 1.0, 0.0])
    s = np.cross(up, d)
    if np.linalg.norm(s) < 1e-6:
        s = np.array([1.0, 0.0, 0.0])
    s /= np.linalg.norm(s)
    nrm = np.cross(d, s)
    s = s * math.cos(roll) + nrm * math.sin(roll)
    P, UV, ap = [], [], []
    p = base.copy()
    di = d.copy()
    seg = L / nseg
    for i in range(nseg + 1):
        u = i / nseg
        w = width * (0.55 + 0.45 * math.sin(math.pi * min(1.0, 0.15 + u)))   # narrower at the stem base
        P += [p - s * w / 2, p + s * w / 2]
        UV += [(0.01 + 0.94 * u, 0.0), (0.01 + 0.94 * u, 1.0)]
        ap += [u, u]
        if i < nseg:
            p = p + di * seg
            # bend the axis toward up by curl/nseg (tips curl up), around s x up
            ax = np.cross(di, up)
            if np.linalg.norm(ax) > 1e-6:
                ax /= np.linalg.norm(ax)
                ang = -math.radians(curl) / nseg
                di = di * math.cos(ang) + np.cross(ax, di) * math.sin(ang) + ax * np.dot(ax, di) * (1 - math.cos(ang))
    F = []
    for i in range(nseg):
        a, b, c, e = 2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2
        F += [(a, b, c), (a, c, e)]
    return np.array(P), np.array(F), np.array(UV), np.array(ap)


def crown(spec, rng, nseg: int, cards_per: int):
    H = spec["H"]
    Ps, Fs, UVs, APs, CID, off = [], [], [], [], [], 0
    for bi, (base, d, L, t) in enumerate(branches(spec, rng)):
        rolls = [rng.uniform(-0.35, 0.35), rng.uniform(1.2, 1.9)][:cards_per]
        widths = [0.5 * L, 0.36 * L][:cards_per]
        for r, w in zip(rolls, widths):
            P, F, UV, ap = card(base, d, L, r, w, nseg, spec["curl"] * (0.6 + 0.6 * (1 - t)))
            if rng.random() < 0.5:
                UV[:, 1] = 1 - UV[:, 1]
            Ps.append(P); Fs.append(F + off); UVs.append(UV); APs.append(ap); CID.append(np.full(len(P), bi))
            off += len(P)
    # leader: a crossed pair of upright cards at the top
    for r in (0.0, math.pi / 2):
        P, F, UV, ap = card(np.array([0.0, H * 0.93, 0.0]), np.array([0.0, 1.0, 0.0]), H * 0.08 + 0.4, r, 0.5, 1, 0)
        Ps.append(P); Fs.append(F + off); UVs.append(UV); APs.append(ap); CID.append(np.full(len(P), -1))
        off += len(P)
    P, F, UV, ap, cid = (np.concatenate(Ps), np.concatenate(Fs), np.concatenate(UVs), np.concatenate(APs),
                         np.concatenate(CID))
    # crown AO: inside (relative to the crown radius at that height) and low = darker
    yb = spec["base"] * H
    t = np.clip((P[:, 1] - yb) / (H - yb), 0, 1)
    rc = np.maximum(spec["radius"] * H * (1 - t) ** spec["shape"], 0.25)
    rr = np.clip(np.linalg.norm(P[:, [0, 2]], axis=1) / rc, 0, 1.2)
    ao = np.clip(0.40 + 0.55 * rr ** 0.8, 0, 1) * (0.78 + 0.22 * np.clip(P[:, 1] / H, 0, 1))
    var = (0.9 + 0.18 * rng.random(cid.max() + 2))[cid + 1]
    col = np.stack([ao * var * 1.02, ao * var, ao * var * 0.96], 1)
    # normals: crown cone normal (outward + up by the cone slope) blended with the card normal
    cone = np.stack([P[:, 0], np.full(len(P), spec["radius"] * 0.9 + 0.15) * np.maximum(rc, 0.4), P[:, 2]], 1)
    cone /= np.maximum(np.linalg.norm(cone, axis=1, keepdims=True), 1e-6)
    cn = vt.card_normals_from_faces(P, F)
    cn = np.where((np.sum(cn * cone, 1) < 0)[:, None], -cn, cn)
    N = 0.3 * cn + 0.7 * cone
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-6)
    h = np.clip(P[:, 1] / H, 0, 1)
    phase = rng.random(cid.max() + 2)[cid + 1]
    Wd = np.stack([np.clip(h ** 1.6 + 0.3 * rr * h, 0, 1), 0.35 + 0.65 * ap, phase], 1)
    return P, F, UV, N, col, Wd


# ----------------------------------------------------------------------------------------------
# Billboard (LOD2): Cycles render of LOD0, albedo x AO, transparent film
# ----------------------------------------------------------------------------------------------

def emission_material(name, image: Path, alpha: bool):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tex = nt.nodes.new("ShaderNodeTexImage"); tex.image = vt.load_image(image)
    vc = nt.nodes.new("ShaderNodeVertexColor"); vc.layer_name = "Col"
    mul = nt.nodes.new("ShaderNodeMix"); mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 1.0
    nt.links.new(tex.outputs["Color"], mul.inputs[6]); nt.links.new(vc.outputs["Color"], mul.inputs[7])
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(mul.outputs[2], em.inputs["Color"])
    if alpha:
        gt = nt.nodes.new("ShaderNodeMath"); gt.operation = "GREATER_THAN"; gt.inputs[1].default_value = 0.5
        nt.links.new(tex.outputs["Alpha"], gt.inputs[0])
        tr = nt.nodes.new("ShaderNodeBsdfTransparent")
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(gt.outputs[0], mix.inputs["Fac"]); nt.links.new(tr.outputs[0], mix.inputs[1])
        nt.links.new(em.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
    else:
        nt.links.new(em.outputs[0], out.inputs["Surface"])
    return mat


def render_billboard(model_id, objs_and_mats, Hb, Wb, out: Path):
    sc = bpy.context.scene
    saved = []
    for ob, m in objs_and_mats:
        saved.append((ob, ob.data.materials[0]))
        ob.data.materials[0] = m
    cam_data = bpy.data.cameras.new("bbcam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = Hb
    cam = bpy.data.objects.new("bbcam", cam_data)
    sc.collection.objects.link(cam)
    cam.location = (0.0, -60.0, Hb / 2 - 0.05)
    cam.rotation_euler = (math.pi / 2, 0, 0)
    sc.camera = cam
    sc.render.engine = "CYCLES"
    common.set_cycles_device(sc)
    sc.cycles.samples = 24
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 0
    sc.cycles.transparent_max_bounces = 1024   # crown edges: rays cross hundreds of card cut-outs
    sc.render.film_transparent = True
    sc.render.resolution_x = int(512 * Wb / (Hb / 2))
    sc.render.resolution_y = 1024
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    sc.world = bpy.data.worlds.new("black")
    sc.render.filepath = str(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)
    for ob, m in saved:
        ob.data.materials[0] = m
    bpy.data.objects.remove(cam)
    # far trees: thicker alpha (mips eat coverage), colour bled into the transparent texels
    arr = np.asarray(Image.open(out).convert("RGBA")).astype(np.float64) / 255
    a = np.clip(ndimage.gaussian_filter(arr[..., 3], 1.2) * 1.5, 0, 1)
    a = (a > 0.5).astype(np.float64)
    rgb = vt._pushpull(srgb_to_lin(arr[..., :3]), (arr[..., 3] > 0.5).astype(np.float64))
    Image.fromarray(np.concatenate([lin_to_srgb(rgb) * 255, a[..., None] * 255], 2).astype(np.uint8), "RGBA").save(out)
    return out


def billboard_mesh(Hb, Wb, R):
    """Three crossed vertical quads (4 x 6 grid each); normals follow an outward crown."""
    Ps, Fs, UVs, off = [], [], [], 0
    nx, ny = 2, 3
    for k in range(3):
        a = k * math.pi / 3
        ax = np.array([math.cos(a), 0.0, math.sin(a)])
        for j in range(ny + 1):
            for i in range(nx + 1):
                u, v = i / nx, j / ny
                p = ax * (u - 0.5) * Wb + np.array([0.0, v * Hb - 0.05, 0.0])
                Ps.append(p); UVs.append((u, v))
        for j in range(ny):
            for i in range(nx):
                q = off + j * (nx + 1) + i
                Fs += [(q, q + 1, q + nx + 2), (q, q + nx + 2, q + nx + 1)]
        off += (nx + 1) * (ny + 1)
    P, F, UV = np.array(Ps), np.array(Fs), np.array(UVs)
    N = np.stack([P[:, 0], np.full(len(P), 0.5 * R), P[:, 2]], 1)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-6)
    W = np.stack([np.clip(P[:, 1] / Hb, 0, 1) ** 1.6 * 0.6, np.zeros(len(P)), np.zeros(len(P))], 1)
    return P, F, UV, N, W


# ----------------------------------------------------------------------------------------------
# Build
# ----------------------------------------------------------------------------------------------

def build(model_id: str) -> dict:
    t0 = time.time()
    spec = SPECS[model_id]
    rng = np.random.default_rng(spec["seed"])
    spray = make_spray(model_id, spec)
    bark = common.polyhaven_texture(spec["src"], "2k", maps=("bark_diff", "bark_nor_gl"), fmt="png")
    common.reset_scene()
    bmat = vt.material(f"{model_id}_bark", base=vt.resized(bark["bark_diff"], 1024),
                       normal=vt.resized(bark["bark_nor_gl"], 1024), roughness=0.9, double_sided=False, specular=0.3)
    fmat = vt.material(f"{model_id}_needles", base=spray, roughness=0.65, alpha_mask=True, double_sided=True,
                       vertex_color=True, specular=0.45)
    roots = []
    lod0_objs = []
    for li, (nseg, cards_per, ring, sides) in enumerate(((3, 2, 0.6, 10), (1, 2, 2.5, 6))):
        lod = common.empty(f"LOD{li}")
        roots.append(lod)
        P, F, UV, W = trunk_mesh(spec, ring, sides)
        tob = vt.mesh_object(f"{model_id}_LOD{li}_trunk", P, F, uv=UV, wind=W, material=bmat, parent=lod,
                             color=np.ones((len(P), 3)) * 0.85)
        P, F, UV, N, col, Wd = crown(spec, np.random.default_rng(spec["seed"]), nseg, cards_per)
        cob = vt.mesh_object(f"{model_id}_LOD{li}_needles", P, F, uv=UV, normals=N, wind=Wd, color=col,
                             material=fmat, parent=lod)
        vt.log(f"LOD{li}: trunk {len(trunk_mesh(spec, ring, sides)[1])} + needles {len(F)} tris")
        if li == 0:
            lod0_objs = [(tob, bark["bark_diff"], False), (cob, spray, True)]
    # LOD2 billboard from a render of LOD0
    Hb = spec["H"] * 1.02 + 0.1
    R = spec["radius"] * spec["H"] * 1.15 + 0.3
    Wb = min(Hb, 2 * R)
    roots[1].hide_render = True
    em = [(ob, emission_material(f"bb_{i}", img, a)) for i, (ob, img, a) in enumerate(lod0_objs)]
    bb_png = render_billboard(model_id, em, Hb, Wb, vt.VCACHE / "tex" / f"{model_id}_billboard.png")
    roots[1].hide_render = False
    bbmat = vt.material(f"{model_id}_billboard", base=bb_png, roughness=0.7, alpha_mask=True, double_sided=True,
                        specular=0.4)
    lod2 = common.empty("LOD2")
    roots.append(lod2)
    P, F, UV, N, W = billboard_mesh(Hb, Wb, R)
    vt.mesh_object(f"{model_id}_LOD2_billboard", P, F, uv=UV, normals=N, wind=W, material=bbmat, parent=lod2)

    r1 = float(trunk_radius(spec, 1.0))
    colliders = [{"type": "cylinder", "radius": round(r1, 3), "height": round(min(8.0, spec["H"]), 2), "offset": [0, 0, 0]}]
    bounds = vt.bounds_g(list(roots[0].children))
    vt.BLEND_DIR.mkdir(parents=True, exist_ok=True)
    common.save_blend(vt.BLEND_DIR / f"{model_id}.blend")
    stats = vt.export_and_optimize(model_id, roots, max_texture=TEX, quality=90)
    entry = vt.model_entry(model_id, [r.name for r in roots], colliders, bounds, True, spec["wind"])
    vt.write_entry(model_id, entry)
    preview(model_id, roots, spec)
    vt.log(model_id, f"done in {time.time() - t0:.0f} s; bounds {bounds}")
    return stats


def preview(model_id, roots, spec):
    """LOD0, LOD1, LOD2 side by side in golden light (assets-src/previews/vegetation/<id>_lods.png)."""
    H = spec["H"]
    gap = spec["radius"] * H * 2.6 + 2
    for i, r in enumerate(roots):
        r.location = ((i - 1) * gap, 0, 0)
    vt.golden_world(sun_elev=22, sun_rot=210)
    vt.ground_plane(size=200, color=(0.05, 0.07, 0.03))
    vt.render(vt.PREV_DIR / f"{model_id}_lods.png", (0, -gap * 3.2, H * 0.45), (0, 0, H * 0.45), size=(1200, 600), samples=24)
