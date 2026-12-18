"""Procedural texture maps for the Ravelle GT (plan Task 5), drawn with numpy + Pillow, all our own work.

    apply_textures(M, log)   called by build_car.py before any mesh is built

Maps (written to assets-src/cache/car_tex/, packed into the .blend, exported into the GLB):
  Rubber normal (2048²): left half = sidewall disc (wheels.build_tyre's planar atlas: an ellipse in UV, a circle
      on the tyre) with raised original lettering ("Kaltenjoch Sport", size and load index), ribs and a rim
      protector line; right half = tread strip (u across the width, 6 repeats around) with lateral shoulder
      grooves and centre-rib sipes.
  Interior_Leather normal (1024², tiles every 0.12 m): pebbled grain.
  Interior_Alcantara normal (1024², tiles every 0.24 m): quilted channels every 0.06 m with twin stitch rows
      (seat inserts) over a fine nap. The pleat seams sit at v = k/4; v = 0.125 +- 0.1 is seam-free (headliner).
  GaugeScreen emissive (512 x 256): a dim fallback dial; the runtime swaps in its canvas.

Fonts: Barlow Semi Condensed SemiBold (SIL OFL 1.1), fetched into assets-src/cache/fonts/ like roadkit/signs.py.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import common  # noqa: E402

ROOT = common.ROOT
OUT = ROOT / "assets-src" / "cache" / "car_tex"
FONTS = ROOT / "assets-src" / "cache" / "fonts"
FONT_URLS = {
    "BarlowSemiCondensed-SemiBold.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/barlowsemicondensed/BarlowSemiCondensed-SemiBold.ttf",
    "Barlow-OFL.txt": "https://raw.githubusercontent.com/google/fonts/main/ofl/barlowsemicondensed/OFL.txt",
}
VERSION = "t8"

LEATHER_TILE = 0.12      # metres per UV unit (interior.py uses the same numbers)
ALCANTARA_TILE = 0.24


def font_path() -> Path:
    for name, url in FONT_URLS.items():
        common.fetch(url, FONTS / name)
    return FONTS / "BarlowSemiCondensed-SemiBold.ttf"


def height_to_normal(H, strength, wrap=True):
    """H[row, col] (row 0 = top = v 1) -> OpenGL/glTF tangent-space normal map (uint8 RGB)."""
    mode = "wrap" if wrap else "nearest"
    du = (np.roll(H, -1, 1) - np.roll(H, 1, 1)) / 2 if wrap else ndimage.sobel(H, 1, mode=mode) / 8
    dv_rows = (np.roll(H, -1, 0) - np.roll(H, 1, 0)) / 2 if wrap else ndimage.sobel(H, 0, mode=mode) / 8
    dv = -dv_rows                        # +v is up the image
    n = np.stack([-du * strength, -dv * strength, np.ones_like(H)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return ((n * 0.5 + 0.5) * 255 + 0.5).clip(0, 255).astype(np.uint8)


def periodic_noise(shape, sigma, rng):
    return ndimage.gaussian_filter(rng.standard_normal(shape), sigma, mode="wrap")


# ----------------------------------------------------------------------------------------------
# Tyre
# ----------------------------------------------------------------------------------------------

def _text_strip(texts, width, height, fnt):
    """Text laid along a strip: (string, centre fraction of the strip, size fraction of the height)."""
    img = Image.new("L", (width, height), 0)
    d = ImageDraw.Draw(img)
    for s, cx, size in texts:
        f = ImageFont.truetype(str(fnt), int(height * size))
        d.text((cx * width, height * 0.5), s, font=f, fill=255, anchor="mm")
    return np.asarray(img, np.float32) / 255.0


def tyre_normal(size=2048):
    rng = np.random.default_rng(5)
    H = np.zeros((size, size), np.float32)
    half = size // 2
    fnt = font_path()

    # --- sidewall (left half): polar mapping of wheels.build_tyre's atlas --------------------------
    cols = (np.arange(half) + 0.5) / size
    rows = 1.0 - (np.arange(size) + 0.5) / size
    u, v = np.meshgrid(cols, rows)
    a = (u - 0.25) / 0.25
    b = (v - 0.5) / 0.5
    r = 0.36 * np.hypot(a, b)                       # metres from the axle
    ang = (-np.arctan2(a, b) / (2 * math.pi)) % 1.0  # 0..1 around (reads left to right from outside)
    side = np.zeros_like(r)
    # lettering band 0.296..0.326 m: big name twice, size/load index twice, small lines between
    SW, SH = 8192, 512
    strip = _text_strip([("KALTENJOCH  SPORT", 0.13, 0.5), ("255/35 ZR20  96Y", 0.385, 0.40),
                         ("KALTENJOCH  SPORT", 0.63, 0.5), ("255/35 ZR20  96Y", 0.885, 0.40)], SW, SH, fnt)
    strip = ndimage.gaussian_filter(strip, 1.2)
    small = _text_strip([("RADIAL TUBELESS   STEEL BELTED   TREAD 2 POLYESTER + 2 STEEL + 1 NYLON", 0.25, 0.5),
                         ("ROTATION  >>>   MADE IN TARNWALD   DOT X7K4 2526", 0.75, 0.5)], SW, 192, fnt)
    small = ndimage.gaussian_filter(small, 1.0)
    r0, r1 = 0.296, 0.326
    t = (r1 - r) / (r1 - r0)
    inband = (t >= 0) & (t <= 1)
    sx = ang * SW
    sy = np.clip(t, 0, 1) * (SH - 1)
    letters = ndimage.map_coordinates(strip, [sy, sx], order=1, mode="grid-wrap")
    side += np.where(inband, letters, 0) * 1.0
    rs0, rs1 = 0.281, 0.292                         # small print ring nearer the rim
    ts = (rs1 - r) / (rs1 - rs0)
    inband2 = (ts >= 0) & (ts <= 1)
    sm = ndimage.map_coordinates(small, [np.clip(ts, 0, 1) * 191, ang * SW], order=1, mode="grid-wrap")
    side += np.where(inband2, sm, 0) * 0.5
    # fine concentric ribs and two raised rings framing the lettering, and the rim protector edge
    side += 0.08 * np.sin(r * 2 * math.pi / 0.0012) * ((r > 0.327) & (r < 0.336))
    for rr in (0.2935, 0.3285):
        side += 0.5 * np.exp(-((r - rr) / 0.0007) ** 2)
    side += 0.06 * periodic_noise(side.shape, 1.5, rng)
    H[:, :half] = side

    # --- tread (right half): u across the width, v around (1/6 of the circumference per tile) ------
    TU = (np.arange(half) + 0.5) / half            # 0..1 across the tread (inner shoulder -> outer)
    TV = 1.0 - (np.arange(size) + 0.5) / size     # 0..1 along one tile (~0.36 m)
    tu, tv = np.meshgrid(TU, TV)
    tread = np.zeros_like(tu)
    n_blocks = 14                                  # lateral grooves per tile in the shoulders
    phase = (tv * n_blocks + 0.15 * tu) % 1.0
    groove = np.exp(-((phase - 0.5) / 0.05) ** 2)
    shoulder = np.clip((0.17 - np.minimum(tu, 1 - tu)) / 0.05, 0, 1)
    tread -= groove * shoulder
    # angled sipes in the centre ribs
    sp = (tv * n_blocks * 2 + 0.9 * tu) % 1.0
    sipe = np.exp(-((sp - 0.5) / 0.03) ** 2)
    centre = np.clip((np.minimum(tu, 1 - tu) - 0.20) / 0.03, 0, 1)
    tread -= 0.5 * sipe * centre
    tread += 0.04 * periodic_noise(tread.shape, 1.2, rng)
    H[:, half:] = tread
    return height_to_normal(H, strength=3.0, wrap=False)


# ----------------------------------------------------------------------------------------------
# Leather and Alcantara
# ----------------------------------------------------------------------------------------------

def leather_normal(size=1024):
    rng = np.random.default_rng(11)
    n_cells = 9000                                  # ~1.3 mm pebbles over a 0.12 m tile
    pts = rng.random((n_cells, 2))
    tree = cKDTree(pts * size, boxsize=size)
    g = (np.indices((size, size)).reshape(2, -1).T + 0.5).astype(np.float64)
    d, _ = tree.query(g, k=2)
    d1 = d[:, 0].reshape(size, size)
    d2 = d[:, 1].reshape(size, size)
    edge = np.clip((d2 - d1) / 7.0, 0, 1)           # 0 on the creases between pebbles
    H = (1 - (1 - edge) ** 2) * 2.0                 # rounded pebbles
    H += 0.6 * periodic_noise((size, size), 10, rng) / 0.03 * 0.03
    H = ndimage.gaussian_filter(H, 1.3, mode="wrap")
    return height_to_normal(H, strength=1.0)


def alcantara_normal(size=1024):
    rng = np.random.default_rng(17)
    v = 1.0 - (np.arange(size) + 0.5) / size
    u = (np.arange(size) + 0.5) / size
    U, V = np.meshgrid(u, v)
    ph = (V * 4.0) % 1.0                            # 4 channels per tile; seams at ph = 0
    dist = np.minimum(ph, 1 - ph)                   # 0 at the seam, 0.5 mid-channel
    puff = np.sin(np.clip(dist / 0.5, 0, 1) * math.pi / 2) ** 0.6   # channels bulge between seams
    H = 22.0 * puff
    # twin stitch rows 6 mm either side of the seam (0.006 m / 0.06 m channel = 0.1 of a channel)
    stitch_len = 0.004 / ALCANTARA_TILE             # 4 mm stitches, 2 mm gaps
    for off in (0.1, -0.1):
        dd = ph - (off % 1.0)
        dd = np.minimum(np.abs(dd), 1 - np.abs(dd))
        row = np.exp(-(dd / 0.012) ** 2)
        dash = ((U / (stitch_len * 1.5)) % 1.0) < 0.66
        H += 1.2 * row * dash - 2.0 * row
    H += 0.08 * periodic_noise((size, size), 0.8, rng)      # nap
    H = ndimage.gaussian_filter(H, 0.8, mode="wrap")
    return height_to_normal(H, strength=1.2)


# ----------------------------------------------------------------------------------------------
# Brake disc (wheels.build_disc's planar UVs: centre (0.5, 0.5), 0.2 m radius = 0.5 UV)
# ----------------------------------------------------------------------------------------------

def disc_maps(size=1024):
    rng = np.random.default_rng(23)
    c = (np.arange(size) + 0.5) / size
    U, V = np.meshgrid(c, 1.0 - c)
    x, y = (U - 0.5) / 0.5 * 0.2, (V - 0.5) / 0.5 * 0.2
    r = np.hypot(x, y)
    a = np.arctan2(y, x)
    ring = (r > 0.112) & (r < 0.192)
    # machined friction ring: fine concentric streaks
    streak = ndimage.gaussian_filter1d(rng.standard_normal(4096), 1.5)
    s_r = np.interp(r, np.linspace(0, 0.2, 4096), streak)
    alb = np.where(ring, 0.34 + 0.035 * s_r, 0.11)          # hat: dark anodised
    H = np.where(ring, 0.15 * s_r, 0.0)
    # cross-drilled holes on three radii, staggered, 30 per row; slightly chamfered
    holes = np.zeros_like(r)
    for k, rr in enumerate((0.130, 0.150, 0.170)):
        n = 30
        for j in range(n):
            aj = 2 * math.pi * (j + k / 3.0) / n
            d = np.hypot(x - rr * math.cos(aj), y - rr * math.sin(aj))
            holes = np.maximum(holes, np.clip((0.0052 - d) / 0.0012, 0, 1))
    alb = alb * (1 - holes) + 0.015 * holes
    H -= 6.0 * holes
    # a light heat tint band at the outer edge
    tint = np.exp(-((r - 0.185) / 0.006) ** 2) * ring
    rgb = np.stack([alb * (1 + 0.10 * tint), alb * (1 + 0.02 * tint), alb * (1 + 0.12 * tint)], -1)
    srgb = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * np.power(np.clip(rgb, 0, 1), 1 / 2.4) - 0.055)
    albedo = (srgb * 255 + 0.5).clip(0, 255).astype(np.uint8)
    return albedo, height_to_normal(H, strength=2.0, wrap=False)


# ----------------------------------------------------------------------------------------------
# Registration plate (520 x 110 mm, invented valley format: blue band "TW", district "VH")
# ----------------------------------------------------------------------------------------------

PLATE_TEXT = "VH \u00b7 RG 512"


def plate_albedo(w=1024, h=216):
    ss = 2
    img = Image.new("RGB", (w * ss, h * ss), (232, 232, 226))
    d = ImageDraw.Draw(img)
    W, H = w * ss, h * ss
    d.rounded_rectangle([6, 6, W - 7, H - 7], radius=22, outline=(20, 20, 22), width=8)
    d.rounded_rectangle([14, 14, 14 + int(W * 0.085), H - 15], radius=14, fill=(24, 52, 140))
    f_band = ImageFont.truetype(str(font_path()), int(H * 0.26))
    d.text((14 + W * 0.0425, H * 0.70), "TW", font=f_band, fill=(235, 235, 235), anchor="mm")
    f = ImageFont.truetype(str(font_path()), int(H * 0.78))
    d.text((W * 0.545, H * 0.53), PLATE_TEXT, font=f, fill=(18, 18, 20), anchor="mm")
    return img.resize((w, h), Image.LANCZOS)


# ----------------------------------------------------------------------------------------------
# Gauge fallback
# ----------------------------------------------------------------------------------------------

def gauge_fallback(w=512, h=256):
    img = Image.new("RGB", (w, h), (4, 5, 6))
    d = ImageDraw.Draw(img)
    for cx in (w * 0.25, w * 0.75):
        R = h * 0.42
        for i in range(41):
            a = math.radians(225 - 270 * i / 40)
            r0 = R * (0.86 if i % 5 else 0.78)
            d.line([(cx + r0 * math.cos(a), h / 2 - r0 * math.sin(a)), (cx + R * math.cos(a), h / 2 - R * math.sin(a))],
                   fill=(70, 74, 78), width=2 if i % 5 else 3)
    return img


# ----------------------------------------------------------------------------------------------

def _save(name, arr_or_img):
    OUT.mkdir(parents=True, exist_ok=True)
    p = OUT / f"{VERSION}_{name}.png"
    if not p.exists():
        img = arr_or_img() if callable(arr_or_img) else arr_or_img
        if isinstance(img, np.ndarray):
            img = Image.fromarray(img)
        img.save(p, optimize=True)
    return p


def apply_textures(M, log=print):
    import materials as mats
    paths = {
        "rubber": _save("rubber_nor", tyre_normal),
        "leather": _save("leather_nor", leather_normal),
        "alcantara": _save("alcantara_nor", alcantara_normal),
        "gauge": _save("gauge_emit", gauge_fallback),
        "disc_alb": _save("disc_alb", lambda: disc_maps()[0]),
        "disc_nor": _save("disc_nor", lambda: disc_maps()[1]),
        "plate": _save("plate_alb", plate_albedo),
    }
    mats.attach_maps(M["Rubber"], normal=paths["rubber"], normal_strength=1.0)
    mats.attach_maps(M["Interior_Leather"], normal=paths["leather"], normal_strength=0.35)
    mats.attach_maps(M["Interior_Alcantara"], normal=paths["alcantara"], normal_strength=1.0)
    mats.attach_maps(M["GaugeScreen"], emissive=paths["gauge"])
    mats.attach_maps(M["Disc"], albedo=paths["disc_alb"], normal=paths["disc_nor"])
    # Extra material (not in the contract list): the rear registration plate (badge.build_plate).
    m, nt, p = mats._principled("Plate")
    mats._set(p, base=(0.8, 0.8, 0.8), metallic=0.0, roughness=0.35)
    mats.attach_maps(m, albedo=paths["plate"])
    M["Plate"] = m
    log("textures: " + ", ".join(p.name for p in paths.values()))
    return paths
