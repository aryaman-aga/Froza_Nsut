"""Sign faces for the road-furniture kit, drawn with Pillow into one 2048 x 2048 atlas (Task 6b).

Original European-style designs (no copies of real sign sets beyond the generic conventions):
warning triangles with red borders, blue (settlements) / brown (landmarks) place-name plates with white
lettering, white arrow-shaped direction plates with black lettering, red-white chevron boards, plus
swatches the small props share (galvanised posts, sign backs, delineator parts, snow-pole bands, paint).

Font: Barlow Semi Condensed SemiBold (SIL OFL 1.1, google/fonts), a DIN-1451-like face, downloaded to
assets-src/cache/fonts/. Overpass (OFL) is fetched as a fallback.

Geometry and atlas mapping share the same numbers: every face has a pixel rect and the metre ranges
(x_range, y_range) of the plate that map onto it, so the Blender side builds UVs with
geom.uv_rect(ATLAS, rect, x_range, y_range).
"""
from __future__ import annotations

import math
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[3]
FONTS = ROOT / "assets-src" / "cache" / "fonts"
OUT = ROOT / "assets-src" / "cache" / "roadkit" / "tex"
FONT_URLS = {
    "BarlowSemiCondensed-SemiBold.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/barlowsemicondensed/BarlowSemiCondensed-SemiBold.ttf",
    "Barlow-OFL.txt": "https://raw.githubusercontent.com/google/fonts/main/ofl/barlowsemicondensed/OFL.txt",
    "Overpass-var.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/overpass/Overpass%5Bwght%5D.ttf",
    "Overpass-OFL.txt": "https://raw.githubusercontent.com/google/fonts/main/ofl/overpass/OFL.txt",
}
VERSION = "v7"
ATLAS = (2048, 2048)
SS = 2  # supersampling factor while drawing

# Colours (sRGB): sign sheeting is bright and saturated.
WHITE = (236, 238, 234)
RED = (190, 28, 36)
BLACK = (22, 22, 24)
BLUE = (0, 84, 140)
BROWN = (118, 70, 36)
GREEN = (0, 120, 78)
YELLOW = (246, 196, 0)

PLACES = {
    "vellhaven": ("Vellhaven", BLUE),
    "hofstetten": ("Hofstetten", BLUE),
    "kaltenjoch": ("Kaltenjoch", BLUE),
    "sonnhang": ("Sonnhang", BLUE),
    "mirrenwald": ("Mirrenwald", BROWN),
    "grauspitz": ("Grauspitz", BROWN),
    "ilsbach": ("Ilsbach", BROWN),
    "steinbogen": ("Steinbogen", BROWN),
}
# junction signs: (upper plate text, arrow left), (lower plate text, arrow right)  -- from the catalog notes
DIRECTIONS = {
    "a": ("Vellhaven", "Kaltenjoch"),
    "b": ("Hofstetten", "Vellhaven"),
    "c": ("Mirrenwald", "Kaltenjoch"),
    "d": ("Grauspitz", "Hofstetten"),
    "e": ("Sonnhang", "Steinbogen"),
    "f": ("Ilsbach", "Vellhaven"),
}

# ---- plate geometry (metres, x right as seen from the front, y up) ------------------------------
TRI_SIDE = 0.90
TRI_R = 0.05                 # corner radius
PLACE_W, PLACE_H, PLACE_R = 1.50, 0.60, 0.04
DIR_L, DIR_H, DIR_TIP = 1.90, 0.42, 0.22     # arrow plate: total length incl. tip
CHEV_W, CHEV_H = 0.80, 0.50
KM_W, KM_H = 0.33, 0.44                       # inscription area on the km stone
HDISC_D = 0.42


@dataclass
class Face:
    rect: tuple[int, int, int, int]          # pixel rect (x0, y0, x1, y1), y down
    x_range: tuple[float, float]             # plate metres mapped onto the rect
    y_range: tuple[float, float]


def triangle_poly() -> list[tuple[float, float]]:
    s = TRI_SIDE
    return [(-s / 2, 0.0), (s / 2, 0.0), (0.0, s * math.sqrt(3) / 2)]


def arrow_poly(direction: int) -> list[tuple[float, float]]:
    """Arrow-shaped plate centred at x=0, y in [0, DIR_H]; direction -1 = points left, +1 = right."""
    L, H, T = DIR_L, DIR_H, DIR_TIP
    if direction > 0:
        return [(-L / 2, 0), (L / 2 - T, 0), (L / 2, H / 2), (L / 2 - T, H), (-L / 2, H)]
    return [(-L / 2 + T, 0), (L / 2, 0), (L / 2, H), (-L / 2 + T, H), (-L / 2, H / 2)]


# ---- atlas layout -------------------------------------------------------------------------------
TRI_ORDER = ["curve_left", "curve_right", "hairpins", "steep", "cattle"]
FACES: dict[str, Face] = {}
SWATCH: dict[str, tuple[int, int, int, int]] = {}


def _layout():
    m = 0.04
    for i, k in enumerate(TRI_ORDER):
        FACES[f"tri_{k}"] = Face((i * 384, 0, (i + 1) * 384, 384), (-0.47, 0.47), (-0.08, 0.86))
    for i, k in enumerate(PLACES):
        col, row = i % 3, i // 3
        FACES[f"place_{k}"] = Face((col * 640, 384 + row * 266, (col + 1) * 640, 384 + (row + 1) * 266),
                                   (-PLACE_W / 2 - 0.02, PLACE_W / 2 + 0.02), (-0.02, PLACE_H + 0.02))
    plates = []
    for k, (up, lo) in DIRECTIONS.items():
        for name, d in ((up, -1), (lo, 1)):
            if (name, d) not in plates:
                plates.append((name, d))
    for i, (name, d) in enumerate(plates):
        col, row = i % 3, i // 3
        FACES[f"dir_{name.lower()}_{'l' if d < 0 else 'r'}"] = Face(
            (col * 640, 1182 + row * 152, (col + 1) * 640, 1182 + (row + 1) * 152),
            (-DIR_L / 2 - 0.02, DIR_L / 2 + 0.02), (-0.02, DIR_H + 0.02))
    y = 1790
    FACES["chevron"] = Face((0, y, 252, y + 162), (-CHEV_W / 2 - 0.02, CHEV_W / 2 + 0.02), (-0.02, CHEV_H + 0.02))
    FACES["km"] = Face((260, y, 425, y + 200), (-KM_W / 2, KM_W / 2), (0.0, KM_H))
    FACES["hdisc"] = Face((432, y, 616, y + 184), (-HDISC_D / 2 - 0.02, HDISC_D / 2 + 0.02), (-HDISC_D / 2 - 0.02, HDISC_D / 2 + 0.02))
    SWATCH["back"] = (624, y, 864, y + 240)            # sign backs: dull aluminium
    SWATCH["band"] = (872, y, 936, y + 240)            # delineator black band
    SWATCH["reflector"] = (944, y, 976, y + 120)       # rectangular retro-reflector (white)
    SWATCH["reflector_round"] = (944, y + 128, 976, y + 160)
    SWATCH["amber"] = (944, y + 168, 976, y + 232)     # amber reflector (left-hand posts in some countries)
    SWATCH["plastic"] = (984, y, 1080, y + 240)        # white plastic
    SWATCH["snowpole"] = (1088, y, 1136, y + 256)      # red/white bands, 0.5 m each, v up = pole up
    SWATCH["red"] = (1144, y, 1192, y + 64)
    SWATCH["black"] = (1144, y + 72, 1192, y + 136)
    SWATCH["stonepaint"] = (1200, y, 1296, y + 240)    # white-painted concrete
    SWATCH["galv"] = (1920, 0, 2048, 2048)             # galvanised post strip: u = circumference, v = height


_layout()
SNOWPOLE_LEN = 2.5         # metres covered by the snow-pole swatch (bottom -> top)
GALV_STRIP_M = (0.24, 3.6)  # metres covered by the galvanised strip (u, v)


# ---- fonts --------------------------------------------------------------------------------------

def font(size_px: int) -> ImageFont.FreeTypeFont:
    from common import fetch
    for name, url in FONT_URLS.items():
        if not (FONTS / name).exists():
            fetch(url, FONTS / name)
    return ImageFont.truetype(str(FONTS / "BarlowSemiCondensed-SemiBold.ttf"), size_px)


# ---- drawing helpers ----------------------------------------------------------------------------

class Tile:
    """Maps plate metres to supersampled atlas pixels for one face."""

    def __init__(self, face: Face):
        self.f = face
        x0, y0, x1, y1 = face.rect
        self.x0, self.y0, self.x1, self.y1 = x0 * SS, y0 * SS, x1 * SS, y1 * SS
        self.sx = (self.x1 - self.x0) / (face.x_range[1] - face.x_range[0])
        self.sy = (self.y1 - self.y0) / (face.y_range[1] - face.y_range[0])

    def p(self, x, y):
        return (self.x0 + (x - self.f.x_range[0]) * self.sx, self.y0 + (self.f.y_range[1] - y) * self.sy)

    def pts(self, poly):
        return [self.p(x, y) for (x, y) in poly]

    def m(self, metres: float) -> float:
        return metres * self.sx


def offset_poly(poly, d):
    """Inset (d > 0) a convex CCW polygon by d metres (miter)."""
    n = len(poly)
    lines = []
    for i in range(n):
        (x0, y0), (x1, y1) = poly[i], poly[(i + 1) % n]
        tx, ty = x1 - x0, y1 - y0
        L = math.hypot(tx, ty)
        nx, ny = -ty / L, tx / L      # inward normal for CCW
        lines.append((x0 + nx * d, y0 + ny * d, tx / L, ty / L))
    out = []
    for i in range(n):
        ax, ay, adx, ady = lines[i - 1]
        bx, by, bdx, bdy = lines[i]
        den = adx * bdy - ady * bdx
        t = ((bx - ax) * bdy - (by - ay) * bdx) / den
        out.append((ax + adx * t, ay + ady * t))
    return out


def round_corners(poly, r, segs=6):
    """Round the corners of a convex CCW polygon with radius r (pure Python; shared with the mesh code)."""
    n = len(poly)
    out = []
    for i in range(n):
        px, py = poly[i]
        ax, ay = poly[i - 1]
        cx, cy = poly[(i + 1) % n]
        dax, day = ax - px, ay - py
        dcx, dcy = cx - px, cy - py
        la, lc = math.hypot(dax, day), math.hypot(dcx, dcy)
        dax, day, dcx, dcy = dax / la, day / la, dcx / lc, dcy / lc
        ang = math.acos(max(-1.0, min(1.0, dax * dcx + day * dcy)))
        d = r / math.tan(ang / 2)
        p0 = (px + dax * d, py + day * d)
        p1 = (px + dcx * d, py + dcy * d)
        bx, by = dax + dcx, day + dcy
        bl = math.hypot(bx, by)
        bx, by = bx / bl, by / bl
        hc = r / math.sin(ang / 2)
        ccx, ccy = px + bx * hc, py + by * hc
        a0 = math.atan2(p0[1] - ccy, p0[0] - ccx)
        a1 = math.atan2(p1[1] - ccy, p1[0] - ccx)
        da = a1 - a0
        while da > math.pi:
            da -= 2 * math.pi
        while da < -math.pi:
            da += 2 * math.pi
        for k in range(segs + 1):
            t = a0 + da * k / segs
            out.append((ccx + r * math.cos(t), ccy + r * math.sin(t)))
    return out


def rounded(poly, r, segs=6):
    return round_corners(poly, r, segs)


def thick_path(draw, tile: Tile, pts, width_m, fill):
    P = tile.pts(pts)
    w = max(1, int(round(tile.m(width_m))))
    draw.line(P, fill=fill, width=w, joint="curve")


def bezier(p0, p1, p2, p3, n=40):
    out = []
    for i in range(n + 1):
        t = i / n
        a = (1 - t) ** 3
        b = 3 * (1 - t) ** 2 * t
        c = 3 * (1 - t) * t * t
        d = t ** 3
        out.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))
    return out


# ---- faces --------------------------------------------------------------------------------------

def draw_triangle(draw, key: str):
    t = Tile(FACES[f"tri_{key}"])
    tri = triangle_poly()
    outer = rounded(tri, TRI_R)
    draw.polygon(t.pts(outer), fill=WHITE)
    red = rounded(offset_poly(tri, 0.012), TRI_R - 0.008)
    draw.polygon(t.pts(red), fill=RED)
    inner = rounded(offset_poly(tri, 0.085), 0.02)
    draw.polygon(t.pts(inner), fill=WHITE)
    h = TRI_SIDE * math.sqrt(3) / 2
    w = 0.075        # stroke width of curve pictograms
    base = 0.16      # pictogram bottom
    top = h * 0.70
    if key in ("curve_left", "curve_right"):
        sgn = -1 if key == "curve_left" else 1
        pts = [(0.03 * sgn * -1, base)] + bezier((0.03 * -sgn, base), (0.03 * -sgn, top - 0.06),
                                                  (0.02 * -sgn, top + 0.0), (0.17 * sgn, top - 0.05), 30)[1:]
        thick_path(draw, t, pts, w, BLACK)
    elif key == "hairpins":
        pts = bezier((0.05, base), (0.05, base + 0.12), (-0.13, base + 0.10), (-0.10, base + 0.25), 24)
        pts += bezier((-0.10, base + 0.25), (-0.07, base + 0.38), (0.13, base + 0.30), (0.10, top - 0.02), 24)[1:]
        thick_path(draw, t, pts, w * 0.9, BLACK)
    elif key == "steep":
        # descent to the right: black wedge + gradient figure
        wedge = [(-0.20, 0.14), (0.22, 0.14), (-0.20, 0.36)]
        draw.polygon(t.pts(wedge), fill=BLACK)
        f = font(int(t.m(0.13)))
        draw.text(t.p(0.06, 0.37), "12%", font=f, fill=BLACK, anchor="ms")
    elif key == "cattle":
        draw.polygon(t.pts(_cow()), fill=BLACK)
        # tail
        thick_path(draw, t, [(0.155, 0.335), (0.19, 0.30), (0.195, 0.22)], 0.012, BLACK)
        draw.ellipse([*t.p(0.180, 0.235), *t.p(0.210, 0.195)], fill=BLACK)
        # horns
        thick_path(draw, t, [(-0.165, 0.365), (-0.185, 0.395), (-0.175, 0.415)], 0.012, BLACK)
        thick_path(draw, t, [(-0.135, 0.365), (-0.12, 0.40), (-0.13, 0.42)], 0.012, BLACK)


def _cow():
    """Original cow silhouette walking left, metres on the triangle face (y up)."""
    return [
        (-0.235, 0.290), (-0.228, 0.318), (-0.205, 0.345), (-0.180, 0.368), (-0.150, 0.370), (-0.128, 0.352),
        (-0.110, 0.338), (-0.060, 0.345), (0.020, 0.343), (0.100, 0.345), (0.150, 0.338), (0.165, 0.318),
        (0.168, 0.285), (0.160, 0.252), (0.150, 0.230), (0.152, 0.195), (0.150, 0.150), (0.128, 0.150),
        (0.125, 0.192), (0.112, 0.222), (0.100, 0.225), (0.104, 0.190), (0.100, 0.150), (0.080, 0.150),
        (0.078, 0.200), (0.072, 0.228), (0.020, 0.222), (-0.040, 0.220), (-0.075, 0.224), (-0.082, 0.195),
        (-0.080, 0.150), (-0.100, 0.150), (-0.104, 0.200), (-0.112, 0.225), (-0.122, 0.205), (-0.120, 0.150),
        (-0.140, 0.150), (-0.142, 0.210), (-0.145, 0.262), (-0.160, 0.288), (-0.182, 0.290), (-0.205, 0.272),
        (-0.228, 0.268),
    ]


def draw_place(draw, key: str):
    text, bg = PLACES[key]
    t = Tile(FACES[f"place_{key}"])
    W, H = PLACE_W, PLACE_H
    rect = [(-W / 2, 0), (W / 2, 0), (W / 2, H), (-W / 2, H)]
    # bleed the background into the margin (mip padding), then the plate
    draw.rectangle([*t.p(-W / 2 - 0.02, H + 0.02), *t.p(W / 2 + 0.02, -0.02)], fill=bg)
    draw.polygon(t.pts(rounded(rect, PLACE_R)), fill=bg)
    inner = rounded(offset_poly(rect, 0.022), 0.02)
    draw.polygon(t.pts(inner), fill=WHITE)
    inner2 = rounded(offset_poly(rect, 0.040), 0.012)
    draw.polygon(t.pts(inner2), fill=bg)
    f = font(int(t.m(0.255)))
    draw.text(t.p(0, H / 2 - 0.005), text, font=f, fill=WHITE, anchor="mm")


def draw_direction(draw, name: str, d: int):
    t = Tile(FACES[f"dir_{name.lower()}_{'l' if d < 0 else 'r'}"])
    poly = arrow_poly(d)
    draw.rectangle([*t.p(-DIR_L / 2 - 0.02, DIR_H + 0.02), *t.p(DIR_L / 2 + 0.02, -0.02)], fill=WHITE)
    draw.polygon(t.pts(rounded(poly, 0.02)), fill=BLACK)
    draw.polygon(t.pts(rounded(offset_poly(poly, 0.016), 0.012)), fill=WHITE)
    f = font(int(t.m(0.215)))
    cx = (DIR_TIP / 2) * (-d) * 0.9
    draw.text(t.p(cx, DIR_H / 2 - 0.004), name, font=f, fill=BLACK, anchor="mm")


def draw_chevron(draw):
    t = Tile(FACES["chevron"])
    W, H = CHEV_W, CHEV_H
    draw.rectangle([*t.p(-W / 2 - 0.02, H + 0.02), *t.p(W / 2 + 0.02, -0.02)], fill=WHITE)
    for cx in (-0.17, 0.17):
        # chevron pointing left (as seen by the driver); chevron_right uses mirrored UVs
        a = 0.17
        pts = [(cx - a, H / 2), (cx + 0.02, H - 0.03), (cx + 0.02 + 0.13, H - 0.03), (cx - a + 0.13, H / 2),
               (cx + 0.02 + 0.13, 0.03), (cx + 0.02, 0.03)]
        draw.polygon(t.pts(pts), fill=RED)


def draw_km(draw):
    t = Tile(FACES["km"])
    draw.rectangle([*t.p(-KM_W / 2, KM_H), *t.p(KM_W / 2, 0)], fill=(222, 222, 214))
    f = font(int(t.m(0.11)))
    draw.text(t.p(0, KM_H * 0.60), "km", font=f, fill=BLACK, anchor="mm")
    draw.line([t.p(-0.10, KM_H * 0.38), t.p(0.10, KM_H * 0.38)], fill=BLACK, width=int(t.m(0.008)))


def draw_hdisc(draw):
    t = Tile(FACES["hdisc"])
    r = HDISC_D / 2
    draw.rectangle([*t.p(-r - 0.02, r + 0.02), *t.p(r + 0.02, -r - 0.02)], fill=GREEN)
    draw.ellipse([*t.p(-r, r), *t.p(r, -r)], fill=GREEN)
    draw.ellipse([*t.p(-r + 0.028, r - 0.028), *t.p(r - 0.028, -r + 0.028)], fill=YELLOW)
    f = font(int(t.m(0.30)))
    draw.text(t.p(0, -0.005), "H", font=f, fill=GREEN, anchor="mm")


def draw_swatches(draw, rgba):
    def R(name):
        x0, y0, x1, y1 = SWATCH[name]
        return [x0 * SS, y0 * SS, x1 * SS - 1, y1 * SS - 1]
    draw.rectangle(R("back"), fill=(150, 152, 150))
    draw.rectangle(R("band"), fill=(18, 18, 20))
    draw.rectangle(R("reflector"), fill=(226, 226, 220))
    draw.rectangle(R("reflector_round"), fill=(226, 226, 220))
    draw.rectangle(R("amber"), fill=(230, 132, 20))
    draw.rectangle(R("plastic"), fill=(226, 226, 220))
    x0, y0, x1, y1 = R("snowpole")
    nb = 5
    for i in range(nb):
        # v up = pole up: band 0 at the bottom (image bottom)
        yb1 = y1 - (y1 - y0) * i / nb
        yb0 = y1 - (y1 - y0) * (i + 1) / nb
        draw.rectangle([x0, yb0, x1, yb1], fill=RED if i % 2 == 0 else WHITE)
    draw.rectangle(R("red"), fill=(160, 30, 30))
    draw.rectangle(R("black"), fill=(20, 20, 20))
    draw.rectangle(R("stonepaint"), fill=(205, 204, 196))


# ---- build --------------------------------------------------------------------------------------

def build_atlas() -> dict[str, Path]:
    """Draw the atlas and its ARM/normal maps. Returns {"albedo", "normal", "arm"} paths (PNG)."""
    paths = {k: OUT / f"signs_{VERSION}_{k}.png" for k in ("albedo", "normal", "arm")}
    if all(p.exists() for p in paths.values()):
        return paths
    from textures import galvanized, pnoise, normal_from_height, save_rgb
    W, H = ATLAS
    img = Image.new("RGB", (W * SS, H * SS), (128, 128, 128))
    draw = ImageDraw.Draw(img)
    for k in TRI_ORDER:
        draw_triangle(draw, k)
    for k in PLACES:
        draw_place(draw, k)
    seen = set()
    for up, lo in DIRECTIONS.values():
        for name, d in ((up, -1), (lo, 1)):
            if (name, d) not in seen:
                seen.add((name, d))
                draw_direction(draw, name, d)
    draw_chevron(draw)
    draw_km(draw)
    draw_hdisc(draw)
    draw_swatches(draw, None)
    img = img.resize((W, H), Image.LANCZOS)
    a = np.asarray(img, np.float32) / 255.0

    # ARM defaults: sign sheeting (glossy, non-metal)
    ao = np.ones((H, W), np.float32)
    rough = np.full((H, W), 0.42, np.float32)
    metal = np.zeros((H, W), np.float32)
    nh = np.zeros((H, W), np.float32)

    # weathering on faces: faint dust toward the bottom of each face, sheeting micro-texture
    dust = pnoise(W, 40, seed=401) * 0.5 + 0.5
    fine = pnoise(W, 1.2, seed=402)
    a = a * (1 - 0.02 * dust[..., None])
    nh += 0.25 * fine

    def sl(name):
        x0, y0, x1, y1 = SWATCH[name]
        return np.s_[y0:y1, x0:x1]

    galv = galvanized()
    g_alb = np.asarray(Image.open(galv["albedo"]).convert("RGB"), np.float32) / 255
    g_arm = np.asarray(Image.open(galv["arm"]).convert("RGB"), np.float32) / 255
    g_nrm = np.asarray(Image.open(galv["normal"]).convert("RGB"), np.uint8)
    # galvanised strip: 128 x 2048 crop (0.24 m x 3.6 m at ~1.8 mm/px): resample from the 1 m tile
    gx0, gy0, gx1, gy1 = SWATCH["galv"]
    gw, gh = gx1 - gx0, gy1 - gy0
    src_px = 1024  # 1 m
    u = (np.arange(gw) * (GALV_STRIP_M[0] / gw) * src_px).astype(int) % src_px
    v = (np.arange(gh) * (GALV_STRIP_M[1] / gh) * src_px).astype(int) % src_px
    a[gy0:gy1, gx0:gx1] = g_alb[v][:, u]
    ao[gy0:gy1, gx0:gx1] = g_arm[v][:, u, 0]
    rough[gy0:gy1, gx0:gx1] = g_arm[v][:, u, 1]
    metal[gy0:gy1, gx0:gx1] = g_arm[v][:, u, 2]

    # sign back: dull aluminium, slightly mottled
    s = sl("back")
    mott = pnoise(W, 20, seed=403)[s]
    a[s] = a[s] * (1 + 0.05 * mott[..., None])
    rough[s] = 0.48 + 0.06 * mott
    metal[s] = 0.85
    for k in ("band", "black"):
        rough[sl(k)] = 0.45
    for k in ("reflector", "reflector_round", "amber"):
        rough[sl(k)] = 0.18
    rough[sl("plastic")] = 0.40
    rough[sl("snowpole")] = 0.55
    rough[sl("red")] = 0.6
    s = sl("stonepaint")
    rough[s] = 0.82
    nh[s] += 1.5 * pnoise(W, 1.5, seed=404)[s]
    # km face is painted stone too
    x0, y0, x1, y1 = FACES["km"].rect
    rough[y0:y1, x0:x1] = 0.8
    nh[y0:y1, x0:x1] += 1.2 * pnoise(W, 1.5, seed=405)[y0:y1, x0:x1]

    nrm = normal_from_height(nh, 0.5, wrap=False)
    nrm[gy0:gy1, gx0:gx1] = g_nrm[v][:, u]

    rgb8 = np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8)
    save_rgb(rgb8, paths["albedo"])
    save_rgb(nrm, paths["normal"])
    arm = np.stack([ao, rough, metal], -1)
    save_rgb(np.clip(arm * 255 + 0.5, 0, 255).astype(np.uint8), paths["arm"])
    return paths


if __name__ == "__main__":
    p = build_atlas()
    print({k: str(v) for k, v in p.items()})
