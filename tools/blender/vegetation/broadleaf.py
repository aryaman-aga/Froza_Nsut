"""Our own procedural broadleaf trees: beech, birch, small broadleaf, autumn maple and cherry in blossom.

Grown in Blender from Poly Haven CC0 leaf and bark textures (island_tree_02), recoloured per species:

  1. Leaf cluster texture: real leaf sprites (connected pieces of the scan's leaf alpha) are stamped along a fan of
     thin twigs into one 512 px cluster. Autumn: every leaf takes a red / orange / gold colour by its luminance.
     Blossom: five-petal flowers are drawn in code (pink to white) with a few young leaves between them.
  2. Tree: a tapered trunk forks into limbs and secondary branches toward an ellipsoid crown; leaf clusters are
     crossed card pairs scattered through the crown's outer shell, facing outward.
  3. Vertex colour = crown ambient occlusion (deep inside and underneath = darker); normals blend the card
     normal with the ellipsoid normal so the crown shades as one soft volume; _WIND per vertex.
  4. LOD1 = fewer, larger clusters and the limbs only; LOD2 = three crossed billboards of a Cycles render of LOD0.
"""
from __future__ import annotations

import colorsys
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vegtools as vt  # noqa: E402
import spruce as sp  # noqa: E402

common = vt.common

# H: height; fork: trunk fork height / H; crown: (radius x / H, radius y / H, centre y / H); limbs: main limbs;
# clusters: LOD0 leaf clusters; size: cluster card size (m); leaf: leaf scale in the cluster; look: colouring;
# bark: bark style; albedo: target mean linear albedo of the leaves.
SPECS = {
    "tree_beech": dict(H=17.0, fork=0.24, crown=(0.37, 0.41, 0.54), limbs=5, clusters=1050, size=1.7, leaf=1.0,
                       look="green", bark="grey", trunk=0.26, albedo=(0.055, 0.092, 0.030), wind=0.9, seed=41),
    "tree_birch": dict(H=15.0, fork=0.45, crown=(0.21, 0.40, 0.58), limbs=4, clusters=650, size=1.25, leaf=0.62,
                       look="birch", bark="birch", trunk=0.15, albedo=(0.075, 0.110, 0.035), wind=1.1, seed=43),
    "tree_broadleaf_small": dict(H=8.0, fork=0.24, crown=(0.41, 0.39, 0.54), limbs=4, clusters=420, size=1.15,
                                 leaf=0.85, look="green", bark="brown", trunk=0.13, albedo=(0.06, 0.095, 0.032),
                                 wind=1.0, seed=47),
    "tree_maple_autumn": dict(H=14.0, fork=0.24, crown=(0.39, 0.41, 0.54), limbs=5, clusters=950, size=1.6, leaf=0.95,
                              look="autumn", bark="brown", trunk=0.22, albedo=(0.20, 0.075, 0.020), wind=0.9, seed=53),
    "tree_cherry": dict(H=8.5, fork=0.28, crown=(0.50, 0.33, 0.56), limbs=5, clusters=620, size=1.25, leaf=0.7,
                        look="blossom", bark="cherry", trunk=0.16, albedo=(0.55, 0.36, 0.40), wind=0.8, seed=59),
}
LEAF_SRC = "island_tree_02"
AUTUMN = [(0.62, 0.10, 0.03), (0.75, 0.28, 0.04), (0.80, 0.52, 0.08), (0.55, 0.06, 0.04), (0.70, 0.42, 0.10)]


# ----------------------------------------------------------------------------------------------
# Textures
# ----------------------------------------------------------------------------------------------

def leaf_sprites() -> list[Image.Image]:
    maps = common.polyhaven_texture(LEAF_SRC, "2k", maps=("leaves_diff", "leaves_alpha"), fmt="png")
    rgb = np.asarray(Image.open(maps["leaves_diff"]).convert("RGB")).astype(np.float64)
    a = np.asarray(Image.open(maps["leaves_alpha"]).convert("L")) > 127
    lab, _ = ndimage.label(a)
    out = []
    for sl in ndimage.find_objects(lab):
        h, w = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
        if h < 150 or w < 60:
            continue
        m = a[sl]
        out.append(Image.fromarray(np.concatenate([rgb[sl], m[..., None] * 255.0], 2).astype(np.uint8), "RGBA"))
    vt.log(f"{LEAF_SRC}: {len(out)} leaf sprites")
    assert out, "no leaf sprites"
    return out


def recolor(sprite: Image.Image, rgb_lin, gain: float) -> Image.Image:
    arr = np.asarray(sprite).astype(np.float64)
    lum = sp.srgb_to_lin(arr[..., :3] / 255) @ np.array([0.2126, 0.7152, 0.0722])
    lum = lum / max(lum[arr[..., 3] > 127].mean(), 1e-4)
    col = np.clip(lum[..., None] * np.asarray(rgb_lin) * gain, 0, 1)
    arr[..., :3] = sp.lin_to_srgb(col) * 255
    return Image.fromarray(arr.astype(np.uint8), "RGBA")


def flower(size: int, rng) -> Image.Image:
    """Five-petal blossom, pink to white, darker centre (tip up = petal up)."""
    s = size * 4
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    h = rng.uniform(0.93, 0.99)
    for k in range(5):
        a = 2 * math.pi * k / 5 + rng.uniform(-0.15, 0.15) - math.pi / 2
        cx, cy = s / 2 + math.cos(a) * s * 0.22, s / 2 + math.sin(a) * s * 0.22
        r = s * rng.uniform(0.17, 0.21)
        sat = rng.uniform(0.18, 0.45)
        c = colorsys.hsv_to_rgb(h, sat, rng.uniform(0.92, 1.0))
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(int(c[0] * 255), int(c[1] * 255), int(c[2] * 255), 255))
    c = colorsys.hsv_to_rgb(0.95, 0.65, 0.75)
    d.ellipse([s * 0.42, s * 0.42, s * 0.58, s * 0.58], fill=(int(c[0] * 255), int(c[1] * 255), int(c[2] * 255), 255))
    return im.resize((size, size), Image.LANCZOS)


def make_cluster(model_id: str, spec: dict) -> Path:
    out = vt.VCACHE / "tex" / f"{model_id}_leaves.png"
    rng = np.random.default_rng(spec["seed"])
    leaves = leaf_sprites()
    S = 512
    cv = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    dr = ImageDraw.Draw(cv)
    look = spec["look"]
    twigs = []
    for k in range(6):
        ang = math.radians(90 + (k - 2.5) * 22 + rng.uniform(-8, 8))
        L = rng.uniform(300, 440)
        x0, y0 = S / 2 + rng.uniform(-10, 10), S - 8
        x1, y1 = x0 + math.cos(ang) * L, y0 - math.sin(ang) * L
        twigs.append((x0, y0, x1, y1, ang))
        dr.line([(x0, y0), (x1, y1)], fill=(70, 52, 38, 255), width=4)
    n_per = 9 if look != "blossom" else 7
    for (x0, y0, x1, y1, ang) in twigs:
        for i in range(n_per):
            t = 0.15 + 0.85 * (i + rng.uniform(0, 0.6)) / n_per
            bx, by = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
            side = 1 if i % 2 else -1
            a = math.degrees(ang) + side * rng.uniform(30, 60)
            if look == "blossom" and rng.random() < 0.8:
                fs = int(rng.uniform(46, 70) * spec["leaf"] / 0.7)
                for _ in range(2):
                    f = flower(fs, rng)
                    ox, oy = rng.uniform(-22, 22), rng.uniform(-22, 22)
                    cv.alpha_composite(f, (int(bx + ox - fs / 2), int(by + oy - fs / 2)))
                continue
            lf = leaves[rng.integers(len(leaves))]
            if look == "autumn":
                lf = recolor(lf, AUTUMN[rng.integers(len(AUTUMN))], rng.uniform(0.8, 1.15))
            elif look == "birch":
                lf = recolor(lf, (0.10, 0.16, 0.035), rng.uniform(0.85, 1.15))
            elif look == "blossom":
                lf = recolor(lf, (0.10, 0.20, 0.04), 1.0)
            hp = rng.uniform(95, 135) * spec["leaf"] * (1.1 - 0.3 * t)
            sp.stamp(cv, lf, (bx, by), a, hp, rng.uniform(0.8, 1.12))
    arr = np.asarray(cv).astype(np.float64) / 255
    a = (arr[..., 3] > 0.5).astype(np.float64)
    rgb = sp.srgb_to_lin(arr[..., :3])
    m = a > 0
    gain = np.asarray(spec["albedo"]) / np.maximum(rgb[m].mean(0), 1e-4)
    if look in ("autumn", "blossom"):          # keep the palette's hue spread: one overall gain only
        gain = np.full(3, float(np.mean(spec["albedo"]) / max(rgb[m].mean(), 1e-4)))
    rgb = vt._pushpull(np.clip(rgb * gain, 0, 1), a)
    img = np.concatenate([sp.lin_to_srgb(rgb) * 255, a[..., None] * 255], 2).astype(np.uint8)
    out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(img, "RGBA").save(out)
    vt.log(f"cluster {out.name}: coverage {a.mean():.2f}")
    return out


def make_bark(model_id: str, spec: dict) -> tuple[Path, Path | None]:
    style = spec["bark"]
    if style == "birch":
        rng = np.random.default_rng(spec["seed"])
        W = 512
        base = np.full((W, W, 3), (222, 219, 210), np.float64)
        base += rng.normal(0, 6, (W, W, 1))
        im = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        for _ in range(260):                       # dark horizontal lenticels and scars
            x, y = rng.uniform(0, W), rng.uniform(0, W)
            L, t = rng.uniform(6, 60), rng.uniform(1.5, 5)
            g = int(rng.uniform(25, 70))
            d.ellipse([x, y, x + L, y + t], fill=(g, g - 3, g - 6))
        im = im.filter(ImageFilter.GaussianBlur(0.7))
        out = vt.VCACHE / "tex" / f"{model_id}_bark.png"
        out.parent.mkdir(parents=True, exist_ok=True)
        im.save(out)
        return out, None
    maps = common.polyhaven_texture(LEAF_SRC, "2k", maps=("branches_diff", "branches_nor_gl"), fmt="png")
    tint = {"grey": (0.78, 0.80, 0.80), "brown": (0.85, 0.75, 0.62), "cherry": (0.62, 0.42, 0.38)}[style]
    arr = np.asarray(Image.open(maps["branches_diff"]).convert("RGB").resize((1024, 1024))).astype(np.float64) / 255
    lum = arr @ np.array([0.3, 0.55, 0.15])
    col = np.clip((0.35 * arr + 0.65 * lum[..., None]) * np.asarray(tint) * 1.1, 0, 1)
    out = vt.VCACHE / "tex" / f"{model_id}_bark.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray((col * 255).astype(np.uint8)).save(out)
    return out, vt.resized(maps["branches_nor_gl"], 1024)


# ----------------------------------------------------------------------------------------------
# Geometry (glTF space)
# ----------------------------------------------------------------------------------------------

def tube(p0, p1, r0, r1, sides, segs=3, bend=None):
    """Tapered tube from p0 to p1 (optionally bowed by `bend`), returns P, F, UV."""
    d = p1 - p0
    L = np.linalg.norm(d)
    a = d / max(L, 1e-6)
    ref = np.array([0.0, 1.0, 0.0]) if abs(a[1]) < 0.95 else np.array([1.0, 0.0, 0.0])
    u = np.cross(a, ref); u /= np.linalg.norm(u)
    v = np.cross(a, u)
    P, UV = [], []
    for j in range(segs + 1):
        t = j / segs
        c = p0 + d * t + (bend * math.sin(math.pi * t) if bend is not None else 0)
        r = r0 + (r1 - r0) * t
        for k in range(sides + 1):
            th = 2 * math.pi * k / sides
            P.append(c + (u * math.cos(th) + v * math.sin(th)) * r)
            UV.append((k / sides, t * L / 1.2))
    F = []
    n = sides + 1
    for j in range(segs):
        for k in range(sides):
            q = j * n + k
            F += [(q, q + 1, q + n + 1), (q, q + n + 1, q + n)]
    return np.array(P), np.array(F), np.array(UV)


def skeleton(spec, rng, lod: int):
    H = spec["H"]
    rx, ry, cyf = spec["crown"]
    R = np.array([rx * H, ry * H, rx * H])
    C = np.array([0.0, cyf * H, 0.0])
    hf = spec["fork"] * H
    parts = [(np.array([0.0, -0.3, 0.0]), np.array([0.0, hf, 0.0]), spec["trunk"] * 1.25, spec["trunk"] * 0.8, None)]
    tips = []
    n = spec["limbs"]
    ph = rng.uniform(0, 2 * math.pi)
    for k in range(n):
        az = ph + 2 * math.pi * k / n + rng.uniform(-0.3, 0.3)
        el = math.radians(rng.uniform(40, 68))
        dirv = np.array([math.cos(az) * math.cos(el), math.sin(el), math.sin(az) * math.cos(el)])
        start = np.array([0.0, hf * rng.uniform(0.92, 1.08), 0.0])
        # end: where the direction from the crown centre meets 70 % of the crown
        end = C + dirv * R * 0.7
        end[1] = max(end[1], start[1] + 1.0)
        bend = np.array([0.0, 0.4, 0.0]) * rng.uniform(0, 1)
        parts.append((start, end, spec["trunk"] * 0.62, spec["trunk"] * 0.18, bend))
        tips.append(end)
        if lod == 0:
            for _ in range(int(rng.integers(2, 4))):
                t = rng.uniform(0.45, 0.85)
                s = start + (end - start) * t
                d2 = dirv + rng.normal(0, 0.45, 3)
                d2[1] = abs(d2[1]) * 0.6 + 0.2
                d2 /= np.linalg.norm(d2)
                e = C + (s - C) * 0.3 + d2 * R * rng.uniform(0.75, 0.95)
                parts.append((s, e, spec["trunk"] * 0.15, spec["trunk"] * 0.04, None))
                tips.append(e)
    if spec["look"] == "birch":                      # birch: the leader continues to the top
        parts.append((np.array([0.0, hf, 0.0]), C + np.array([0.0, R[1] * 0.85, 0.0]), spec["trunk"] * 0.75,
                      spec["trunk"] * 0.08, None))
    return parts, C, R


def leaf_cards(spec, rng, C, R, count, size):
    up = np.array([0.0, 1.0, 0.0])
    Ps, Fs, UVs, Ns, cols, Ws, off = [], [], [], [], [], [], 0
    H = spec["H"]
    for i in range(count):
        d = rng.normal(0, 1, 3)
        d /= np.linalg.norm(d)
        if d[1] < -0.55:                               # few clusters underneath
            d[1] = -d[1] * 0.4
            d /= np.linalg.norm(d)
        rf = 0.55 + 0.45 * rng.random() ** 0.5
        p = C + d * R * rf
        o = (p - C) / (R ** 2)
        o /= np.linalg.norm(o)
        s = size * rng.uniform(0.8, 1.2)
        ax = o * 0.55 + up * 0.45 + rng.normal(0, 0.25, 3)          # texture "up" (twig base -> tips)
        ax /= np.linalg.norm(ax)
        side = np.cross(ax, o)
        if np.linalg.norm(side) < 1e-3:
            side = np.cross(ax, np.array([1.0, 0, 0]))
        side /= np.linalg.norm(side)
        nrm = np.cross(side, ax)
        base = p - ax * s * 0.45
        for plane in (side, nrm):
            q = [base - plane * s / 2, base + plane * s / 2, base + plane * s / 2 + ax * s, base - plane * s / 2 + ax * s]
            Ps += q
            UVs += [(0, 0), (1, 0), (1, 1), (0, 1)]
            Fs += [(off, off + 1, off + 2), (off, off + 2, off + 3)]
            off += 4
            for v in q:
                rr = np.linalg.norm((v - C) / R)
                hh = np.clip((v[1] - (C[1] - R[1])) / (2 * R[1]), 0, 1)
                ao = np.clip(0.42 + 0.58 * np.clip(rr, 0, 1) ** 1.6, 0, 1) * (0.75 + 0.25 * hh)
                var = 0.9 + 0.2 * ((i * 0.618) % 1.0)
                cols.append((ao * var, ao * var, ao * var))
                en = (v - C) / (R ** 2)
                en /= np.linalg.norm(en)
                Ns.append(en)
                Ws.append((min(1.0, (v[1] / H) ** 1.4 + 0.3 * rr), 0.6 + 0.4 * min(rr, 1), (i * 0.3819) % 1.0))
    P, F = np.array(Ps), np.array(Fs)
    cn = vt.card_normals_from_faces(P, F)
    En = np.array(Ns)
    cn = np.where((np.sum(cn * En, 1) < 0)[:, None], -cn, cn)
    N = 0.25 * cn + 0.75 * En
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-6)
    return P, F, np.array(UVs), N, np.array(cols), np.array(Ws)


def wood_mesh(parts, sides, H):
    Ps, Fs, UVs, off = [], [], [], 0
    for (p0, p1, r0, r1, bend) in parts:
        P, F, UV = tube(p0, p1, r0, r1, sides, 3 if sides > 4 else 1, bend)
        Ps.append(P); Fs.append(F + off); UVs.append(UV); off += len(P)
    P = np.concatenate(Ps)
    W = np.stack([np.clip(P[:, 1] / H, 0, 1) ** 1.6, np.zeros(len(P)), np.zeros(len(P))], 1)
    return P, np.concatenate(Fs), np.concatenate(UVs), W


# ----------------------------------------------------------------------------------------------
# Build
# ----------------------------------------------------------------------------------------------

def build(model_id: str) -> dict:
    t0 = time.time()
    spec = SPECS[model_id]
    cluster = make_cluster(model_id, spec)
    bark, bark_n = make_bark(model_id, spec)
    common.reset_scene()
    bmat = vt.material(f"{model_id}_bark", base=bark, normal=bark_n, roughness=0.85, double_sided=False, specular=0.3)
    lmat = vt.material(f"{model_id}_leaves", base=cluster, roughness=0.6, alpha_mask=True, double_sided=True,
                       vertex_color=True, specular=0.45)
    H = spec["H"]
    roots, lod0 = [], []
    for li, (frac, scale, sides) in enumerate(((1.0, 1.0, 8), (0.33, 1.55, 5))):
        rng = np.random.default_rng(spec["seed"])
        lod = common.empty(f"LOD{li}")
        roots.append(lod)
        parts, C, R = skeleton(spec, rng, li)
        P, F, UV, W = wood_mesh(parts, sides, H)
        wob = vt.mesh_object(f"{model_id}_LOD{li}_wood", P, F, uv=UV, wind=W, material=bmat, parent=lod,
                             color=np.ones((len(P), 3)))
        P, F, UV, N, col, Wd = leaf_cards(spec, np.random.default_rng(spec["seed"] + li), C, R,
                                          int(spec["clusters"] * frac), spec["size"] * scale)
        lob = vt.mesh_object(f"{model_id}_LOD{li}_leaves", P, F, uv=UV, normals=N, wind=Wd, color=col,
                             material=lmat, parent=lod)
        vt.log(f"LOD{li}: wood {common.triangle_count(wob)} + leaves {len(F)} tris")
        if li == 0:
            lod0 = [(wob, bark, False), (lob, cluster, True)]
    rx, ry, cyf = spec["crown"]
    Hb = (cyf + ry) * H * 1.08 + 0.2
    Wb = min(Hb, 2 * rx * H * 1.25 + 0.6)
    roots[1].hide_render = True
    em = [(ob, sp.emission_material(f"bb_{i}", img, a)) for i, (ob, img, a) in enumerate(lod0)]
    bb = sp.render_billboard(model_id, em, Hb, Wb, vt.VCACHE / "tex" / f"{model_id}_billboard.png")
    roots[1].hide_render = False
    bbmat = vt.material(f"{model_id}_billboard", base=bb, roughness=0.7, alpha_mask=True, double_sided=True, specular=0.4)
    lod2 = common.empty("LOD2")
    roots.append(lod2)
    P, F, UV, N, W = sp.billboard_mesh(Hb, Wb, rx * H)
    vt.mesh_object(f"{model_id}_LOD2_billboard", P, F, uv=UV, normals=N, wind=W, material=bbmat, parent=lod2)

    colliders = [{"type": "cylinder", "radius": round(spec["trunk"], 3), "height": round(min(8.0, spec["fork"] * H + 2), 2),
                  "offset": [0, 0, 0]}]
    bounds = vt.bounds_g(list(roots[0].children))
    vt.BLEND_DIR.mkdir(parents=True, exist_ok=True)
    common.save_blend(vt.BLEND_DIR / f"{model_id}.blend")
    stats = vt.export_and_optimize(model_id, roots, max_texture=1024, quality=90)
    entry = vt.model_entry(model_id, [r.name for r in roots], colliders, bounds, True, spec["wind"])
    vt.write_entry(model_id, entry)
    vt.log(model_id, f"done in {time.time() - t0:.0f} s; bounds {bounds}")
    return stats
