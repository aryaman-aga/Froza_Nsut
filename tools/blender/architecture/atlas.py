"""Detail atlases for the architecture kit, painted procedurally (numpy + Pillow) on top of the
processed photo wood (textures.py), so they share its grain and colour.

  details  2048 x 2048, opaque:  windows (glass + frames + lace curtains), balcony doors, doors, shutters,
                                 shop and church windows, barn/garage doors, clock, signs.
                                 Glass regions are low-roughness so the sky reflects in them.
  mask     1024 x 2048, alpha MASK, double-sided: sawn balcony balustrades, slatted boards, geraniums,
                                 steel railing infill. Every mask region is a full-width strip so U tiles.

Each image is written as <name>_albedo.png (RGBA for mask), <name>_normal.png, <name>_arm.png in the texture
cache. `R[...]` gives the UV rectangle (u0, v0, u1, v1; v from the bottom, Blender convention) of each region;
builders import it without regenerating anything.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from textures import TEX, build_photo, lin_to_srgb, load, save, srgb_to_lin  # noqa: E402
from common import dejavu_font  # noqa: E402  (textures put tools/blender on sys.path)

DW, DH = 2048, 2048
MW, MH = 1024, 2048
PAD = 6
FONT = "DejaVuSerif-Bold.ttf"  # common.dejavu_font() downloads it once into assets-src/cache/fonts/

# Region layout in pixels (x, y, w, h; top-left origin) including PAD on every side.
LAYOUT = {}
for i in range(4):
    LAYOUT[f"win_w{i}"] = (i * 256, 0, 256, 336)
    LAYOUT[f"win_b{i}"] = (1024 + i * 256, 0, 256, 336)
x = 0
for name, w in [("french_w0", 208), ("french_w1", 208), ("french_b0", 208), ("french_b1", 208),
                ("door_a0", 224), ("door_a1", 224), ("door_glass", 224), ("win_arch", 176)]:
    LAYOUT[name] = (x, 336, w, 464)
    x += w
LAYOUT["shutter_0"] = (x, 336, 128, 336)
LAYOUT["shutter_1"] = (x + 128, 336, 128, 336)
LAYOUT["louver"] = (x, 672, 256, 128)
LAYOUT["door_barn"] = (0, 800, 384, 384)
LAYOUT["door_garage"] = (384, 800, 384, 336)
LAYOUT["door_church"] = (768, 800, 216, 384)
LAYOUT["win_shop"] = (984, 800, 460, 384)
LAYOUT["win_small0"] = (1444, 800, 160, 160)
LAYOUT["win_small1"] = (1444, 960, 160, 160)
LAYOUT["clock"] = (1604, 800, 256, 256)
LAYOUT["dark"] = (1860, 800, 188, 384)
LAYOUT["sign_hotel"] = (0, 1184, 1024, 160)
LAYOUT["sign_cafe"] = (1024, 1184, 640, 160)
LAYOUT["sign_rooms"] = (1664, 1184, 384, 160)
LAYOUT["sign_hut"] = (0, 1344, 768, 160)
LAYOUT["belfry"] = (768, 1344, 192, 320)
LAYOUT["win_attic0"] = (960, 1344, 160, 208)
LAYOUT["win_attic1"] = (1120, 1344, 160, 208)
LAYOUT["paint_white"] = (1280, 1344, 128, 128)
LAYOUT["metal_dark"] = (1408, 1344, 128, 128)
LAYOUT["boatdoor"] = (1536, 1344, 512, 448)
LAYOUT["flowerbox"] = (0, 1504, 768, 96)
LAYOUT["win_chapel"] = (960, 1552, 160, 288)
LAYOUT["grille"] = (1120, 1552, 256, 320)
LAYOUT["awning"] = (0, 1600, 768, 192)

MASK_LAYOUT = {
    "bal_a": (0, 0, 1024, 480),
    "bal_b": (0, 480, 1024, 480),
    "ger_r": (0, 960, 1024, 256),
    "ger_p": (0, 1216, 1024, 256),
    "rail": (0, 1472, 1024, 256),
    "slats": (0, 1728, 1024, 320),
}


def _uv(lay, W, H, pad):
    out = {}
    for k, (x, y, w, h) in lay.items():
        p = 0 if k in MASK_LAYOUT else pad
        out[k] = ((x + p) / W, 1 - (y + h - p) / H, (x + w - p) / W, 1 - (y + p) / H)
    return out


R = _uv(LAYOUT, DW, DH, PAD)
RM = {k: (x / MW, 1 - (y + h) / MH, (x + w) / MW, 1 - y / MH) for k, (x, y, w, h) in MASK_LAYOUT.items()}


# ------------------------------------------------------------------------------------------------
# Canvas
# ------------------------------------------------------------------------------------------------

class Canvas:
    def __init__(self, w, h):
        self.w, self.h = w, h
        self.alb = np.zeros((h, w, 3), np.float32) + 0.2
        self.hgt = np.zeros((h, w), np.float32)
        self.rgh = np.full((h, w), 0.7, np.float32)
        self.met = np.zeros((h, w), np.float32)
        self.a = np.ones((h, w), np.float32)

    def sub(self, x, y, w, h):
        return Region(self, x, y, w, h)


class Region:
    """Drawing window into a canvas; coordinates in pixels relative to the region's top-left."""

    def __init__(self, cv, x, y, w, h):
        self.cv, self.x, self.y, self.w, self.h = cv, x, y, w, h
        self.alb = cv.alb[y:y + h, x:x + w]
        self.hgt = cv.hgt[y:y + h, x:x + w]
        self.rgh = cv.rgh[y:y + h, x:x + w]
        self.met = cv.met[y:y + h, x:x + w]
        self.a = cv.a[y:y + h, x:x + w]
        yy, xx = np.mgrid[0:h, 0:w]
        self.xx, self.yy = xx.astype(np.float32), yy.astype(np.float32)

    def mask_rect(self, x0, y0, x1, y1):
        return (self.xx >= x0) & (self.xx < x1) & (self.yy >= y0) & (self.yy < y1)

    def paint(self, m, col=None, h=None, r=None, met=None, a=None, hadd=None):
        if col is not None:
            col = np.asarray(col, np.float32)
            if col.ndim == 3:
                self.alb[m] = col[m]
            else:
                self.alb[m] = col
        if h is not None:
            self.hgt[m] = h if np.isscalar(h) else h[m]
        if hadd is not None:
            self.hgt[m] += hadd if np.isscalar(hadd) else hadd[m]
        if r is not None:
            self.rgh[m] = r if np.isscalar(r) else r[m]
        if met is not None:
            self.met[m] = met
        if a is not None:
            self.a[m] = a if np.isscalar(a) else a[m]


def noise2(h, w, scale, seed, octaves=3):
    rng = np.random.default_rng(seed)
    out = np.zeros((h, w), np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        s = max(scale / (2 ** o), 1.0)
        gh, gw = int(h / s) + 2, int(w / s) + 2
        g = rng.random((gh, gw)).astype(np.float32)
        z = ndimage.zoom(g, (h / (gh - 1) + 1e-3, w / (gw - 1) + 1e-3), order=3)[:h, :w]
        out += amp * z
        tot += amp
        amp *= 0.5
    return out / tot


_WOOD = {}


def wood(kind, w, h, vertical=True, seed=0):
    """Linear albedo crop of a processed wood scan, resampled to (h, w)."""
    if kind not in _WOOD:
        build_photo(kind)
        _WOOD[kind] = srgb_to_lin(load(TEX / f"{kind}_albedo.png"))
    src = _WOOD[kind]
    if vertical and kind == "timber":
        src = np.rot90(src)
    rng = np.random.default_rng(seed)
    S = src.shape[0]
    cw, ch = min(S, w * 2), min(S, h * 2)
    ox, oy = rng.integers(0, S - cw + 1), rng.integers(0, S - ch + 1)
    crop = src[oy:oy + ch, ox:ox + cw]
    im = np.stack([np.asarray(Image.fromarray(crop[..., c], "F").resize((w, h), Image.BILINEAR)) for c in range(3)], -1)
    return im


def lum(c):
    return c[..., 0] * 0.2126 + c[..., 1] * 0.7152 + c[..., 2] * 0.0722


def painted(base_col, w, h, seed, wear=0.15):
    """Painted wood: paint colour with grain showing through faintly and worn darker spots."""
    g = wood("timber_weathered", w, h, True, seed)
    gl = lum(g)
    gl = gl / max(gl.mean(), 1e-4)
    n = noise2(h, w, 24, seed + 1, 3)
    col = np.asarray(base_col, np.float32)[None, None, :] * (0.9 + 0.1 * gl[..., None])
    worn = n > (1.0 - wear)
    col[worn] = g[worn] * 1.2
    return col


# ------------------------------------------------------------------------------------------------
# Details atlas
# ------------------------------------------------------------------------------------------------

WHITE_PAINT = (0.72, 0.71, 0.67)
BROWN_FRAME = (0.075, 0.042, 0.022)


def draw_glass(r: Region, m, seed, curtain="lace", interior=0.045):
    """Pane interior seen through glass: dark room, lace curtains, occasional plant pot."""
    h, w = r.h, r.w
    n = noise2(h, w, 40, seed, 2)
    room = np.stack([n * 0 + interior * 0.9, n * 0 + interior, n * 0 + interior * 1.15], -1) * (0.6 + 0.8 * n[..., None])
    # floor/ceiling gradient (lighter lower part: window light falling on the sill area)
    grad = (r.yy / max(h, 1))[..., None]
    room = room * (0.7 + 0.6 * grad)
    col = room
    if curtain:
        rng = np.random.default_rng(seed)
        lace = noise2(h, w, 3, seed + 5, 2)
        motif = (np.sin(r.xx * 0.55) * np.sin(r.yy * 0.55) > 0.2).astype(np.float32)
        sheer = 0.20 + 0.10 * lace + 0.06 * motif
        if curtain == "lace":
            # cafe curtain across the lower half with a scalloped hem + half-drawn side drapes
            top = h * rng.uniform(0.45, 0.6)
            scallop = top + 6 * np.abs(np.sin(r.xx * 0.12))
            cm = r.yy < scallop
            side = rng.uniform(0.18, 0.3) * w
            drape = (r.xx < side - 6 * np.sin(r.yy * 0.05) ** 2) | (r.xx > w - side + 6 * np.sin(r.yy * 0.05) ** 2)
            cm = cm | drape
        else:  # full sheer
            cm = np.ones((h, w), bool)
            sheer = sheer * 0.8
        folds = 0.85 + 0.15 * np.sin(r.xx * 0.35 + 2 * noise2(h, w, 30, seed + 9, 1))
        cur = np.stack([sheer * 1.0, sheer * 0.98, sheer * 0.93], -1) * folds[..., None]
        col = np.where(cm[..., None], cur * 0.8 + col * 0.2, col)
    r.paint(m, col=col, h=0.0, r=0.035)


def draw_window(r: Region, frame, seed, panes=(2, 3), curtain="lace", arch=False):
    h, w = r.h, r.w
    P = PAD
    r.paint(np.ones((h, w), bool), col=frame, h=1.0, r=0.42)
    ix0, iy0, ix1, iy1 = P, P, w - P, h - P
    fw = 0.065 * (ix1 - ix0) / 1.0 * 1.6        # outer frame width
    fw = max(10, int(0.075 * (ix1 - ix0)))
    gx0, gy0, gx1, gy1 = ix0 + fw, iy0 + fw, ix1 - fw, iy1 - fw
    if frame is WHITE_PAINT or frame == WHITE_PAINT:
        fcol = painted(WHITE_PAINT, w, h, seed, wear=0.06)
    else:
        fcol = wood("timber", w, h, True, seed) * 1.2
    r.paint(np.ones((h, w), bool), col=fcol)
    glass = r.mask_rect(gx0, gy0, gx1, gy1)
    draw_glass(r, glass, seed, curtain)
    # sashes: two casements with a central meeting stile, glazing bars
    cols, rows = panes
    sash = max(6, int(fw * 0.7))
    bar = max(3, int(fw * 0.32))
    stile = r.mask_rect((gx0 + gx1) / 2 - sash * 0.9, gy0, (gx0 + gx1) / 2 + sash * 0.9, gy1)
    r.paint(stile, col=fcol, h=0.85, r=0.42)
    ring = glass & ~r.mask_rect(gx0 + sash, gy0 + sash, gx1 - sash, gy1 - sash)
    r.paint(ring, col=fcol * 0.95, h=0.8, r=0.42)
    half = [(gx0 + sash, (gx0 + gx1) / 2 - sash * 0.9), ((gx0 + gx1) / 2 + sash * 0.9, gx1 - sash)]
    for (a, b) in half:
        for c in range(1, cols // 2 + (1 if cols > 2 else 0)):
            pass
        for k in range(1, rows):
            yk = gy0 + sash + (gy1 - gy0 - 2 * sash) * k / rows
            r.paint(r.mask_rect(a, yk - bar / 2, b, yk + bar / 2), col=fcol, h=0.7, r=0.42)
        if cols >= 4:
            xm = (a + b) / 2
            r.paint(r.mask_rect(xm - bar / 2, gy0, xm + bar / 2, gy1), col=fcol, h=0.7, r=0.42)
    # handle (dark metal) on the meeting stile
    hy = (gy0 + gy1) / 2
    r.paint(r.mask_rect((gx0 + gx1) / 2 - 2, hy - 14, (gx0 + gx1) / 2 + 3, hy + 14), col=(0.05, 0.05, 0.05), h=1.0, r=0.3, met=1.0)
    # inner frame shadow line (glass edge)
    edge = glass & ~r.mask_rect(gx0 + 2, gy0 + 2, gx1 - 2, gy1 - 2)
    r.alb[edge] *= 0.4


def draw_door(r: Region, seed, kind="panel"):
    h, w = r.h, r.w
    P = PAD
    wd = wood("timber", w, h, True, seed) * 1.25
    r.paint(np.ones((h, w), bool), col=wd, h=0.9, r=0.55)
    ix0, iy0, ix1, iy1 = P, P, w - P, h - P
    fr = int(0.07 * w)
    # frame
    r.paint(~r.mask_rect(ix0 + fr, iy0 + fr, ix1 - fr, iy1), col=wd * 0.8, h=1.0)
    if kind == "panel":
        # diagonal herringbone boards in two panels (classic alpine front door)
        y_mid = iy0 + (iy1 - iy0) * 0.42
        for (py0, py1) in [(iy0 + fr * 2.2, y_mid - fr * 0.5), (y_mid + fr * 0.5, iy1 - fr * 1.6)]:
            m = r.mask_rect(ix0 + fr * 1.6, py0, ix1 - fr * 1.6, py1)
            cx = (ix0 + ix1) / 2
            d = (np.abs(r.xx - cx) + (r.yy - py0)) % 22
            grooves = (d < 2.0)
            r.paint(m, h=0.6)
            r.paint(m & grooves, col=wd * 0.45, h=0.45)
            edge = m & ~r.mask_rect(ix0 + fr * 1.6 + 4, py0 + 4, ix1 - fr * 1.6 - 4, py1 - 4)
            r.paint(edge, col=wd * 0.5, h=0.75)
        # small glazed window at the top
        gm = r.mask_rect(ix0 + fr * 2.2, iy0 + fr * 2.6, ix1 - fr * 2.2, iy0 + fr * 2.6 + (iy1 - iy0) * 0.16)
        r.paint(gm & False, col=None)
        draw_glass(r, gm, seed + 3, curtain="sheer", interior=0.04)
    else:
        # vertical boards
        bw = max(18, int(w / 7))
        grooves = (r.xx % bw) < 2
        r.paint(r.mask_rect(ix0 + fr, iy0 + fr, ix1 - fr, iy1) & grooves, col=wd * 0.4, h=0.6)
    # handle + plate
    hx, hy = ix1 - fr * 2.5, iy0 + (iy1 - iy0) * 0.5
    r.paint(r.mask_rect(hx - 4, hy - 30, hx + 4, hy + 30), col=(0.12, 0.1, 0.08), h=1.0, r=0.35, met=1.0)
    r.paint(r.mask_rect(hx - 22, hy - 3, hx + 4, hy + 3), col=(0.25, 0.2, 0.12), h=1.0, r=0.25, met=1.0)


def draw_glass_door(r: Region, seed):
    h, w = r.h, r.w
    P = PAD
    fcol = np.zeros((h, w, 3), np.float32) + np.array([0.035, 0.035, 0.035], np.float32)
    r.paint(np.ones((h, w), bool), col=fcol, h=1.0, r=0.35, met=0.8)
    fw = int(0.09 * w)
    gm = r.mask_rect(P + fw, P + fw, w - P - fw, h - P - fw * 2.5)
    draw_glass(r, gm, seed, curtain=None, interior=0.05)
    r.paint(r.mask_rect(w * 0.5 - 3, P, w * 0.5 + 3, h - P), col=fcol, h=0.9, r=0.35, met=0.8)
    r.paint(r.mask_rect(P + fw, h * 0.52, w - P - fw, h * 0.52 + 6), col=(0.5, 0.5, 0.5), h=1.0, r=0.2, met=1.0)


def draw_shutter(r: Region, seed, kind="louver"):
    h, w = r.h, r.w
    P = PAD
    col = painted((0.70, 0.70, 0.68), w, h, seed, wear=0.08)
    r.paint(np.ones((h, w), bool), col=col, h=0.9, r=0.5)
    fr = int(0.13 * w)
    inner = r.mask_rect(P + fr, P + fr, w - P - fr, h - P - fr)
    if kind == "louver":
        pitch = 11
        t = ((r.yy - P) % pitch) / pitch
        r.paint(inner, h=0.35 + 0.5 * t)
        shade = 0.55 + 0.45 * t
        r.alb[inner] *= shade[inner][..., None]
        mid = r.mask_rect(P + fr, h / 2 - fr * 0.4, w - P - fr, h / 2 + fr * 0.4)
        r.paint(mid, col=col, h=0.9)
    else:
        bw = max(12, (w - 2 * P) // 4)
        grooves = ((r.xx - P) % bw) < 2
        r.paint(inner & grooves, h=0.5)
        r.alb[inner & grooves] *= 0.45
        # heart cut-out (dark)
        cx, cy, s = w / 2, h * 0.3, w * 0.16
        X, Y = (r.xx - cx) / s, -(r.yy - cy) / s
        heart = (X ** 2 + (Y - np.sqrt(np.abs(X)) * 0.9) ** 2) < 1.0
        r.paint(heart, col=(0.01, 0.01, 0.01), h=0.0, r=0.9)


def draw_barn_door(r: Region, seed):
    h, w = r.h, r.w
    wd = wood("timber_weathered", w, h, True, seed) * 1.0
    r.paint(np.ones((h, w), bool), col=wd, h=0.8, r=0.85)
    bw = max(20, w // 12)
    g = (r.xx % bw) < 3
    r.paint(g, col=wd * 0.35, h=0.4)
    # Z bracing on both leaves
    for (x0, x1) in [(PAD, w / 2), (w / 2, w - PAD)]:
        for yb in (h * 0.18, h * 0.82):
            m = r.mask_rect(x0 + 6, yb - 12, x1 - 6, yb + 12)
            r.paint(m, col=wd * 0.75, h=1.0)
        # diagonal
        t = (r.xx - x0) / (x1 - x0)
        yd = h * 0.82 - t * (h * 0.64)
        m = (np.abs(r.yy - yd) < 13) & (r.xx > x0 + 6) & (r.xx < x1 - 6) & (r.yy > h * 0.18) & (r.yy < h * 0.82)
        r.paint(m, col=wd * 0.75, h=1.0)
    r.paint(r.mask_rect(w / 2 - 2, 0, w / 2 + 2, h), col=wd * 0.2, h=0.3)
    # iron hinges
    for yb in (h * 0.18, h * 0.82):
        r.paint(r.mask_rect(PAD, yb - 4, PAD + w * 0.22, yb + 4), col=(0.04, 0.035, 0.03), h=1.0, r=0.5, met=0.9)
        r.paint(r.mask_rect(w - PAD - w * 0.22, yb - 4, w - PAD, yb + 4), col=(0.04, 0.035, 0.03), h=1.0, r=0.5, met=0.9)


def draw_garage(r: Region, seed):
    h, w = r.h, r.w
    wd = wood("timber", w, h, True, seed) * 1.3
    r.paint(np.ones((h, w), bool), col=wd, h=0.8, r=0.6)
    bw = max(16, w // 16)
    g = (r.xx % bw) < 2
    r.paint(g, col=wd * 0.45, h=0.45)
    r.paint(r.mask_rect(w / 2 - 2, 0, w / 2 + 2, h), col=wd * 0.25, h=0.3)
    r.paint(r.mask_rect(w / 2 - 30, h * 0.55, w / 2 - 8, h * 0.55 + 5), col=(0.3, 0.3, 0.3), h=1, r=0.25, met=1)


def draw_church_door(r: Region, seed):
    h, w = r.h, r.w
    wd = wood("timber", w, h, True, seed) * 1.1
    r.paint(np.ones((h, w), bool), col=(0.45, 0.43, 0.4), h=1.0, r=0.8)  # stone surround
    cx = w / 2
    rad = (w - 2 * PAD) / 2 - 10
    spring = PAD + 10 + rad
    inside = (r.yy > spring) & (np.abs(r.xx - cx) < rad)
    inside |= ((r.xx - cx) ** 2 + (r.yy - spring) ** 2) < rad ** 2
    inside &= r.yy < h - PAD
    r.paint(inside, col=wd, h=0.6, r=0.6)
    panel = ((r.yy - spring) % 60 < 3) | (np.abs(r.xx - cx) < 2)
    r.paint(inside & panel, col=wd * 0.4, h=0.4)
    studs = ((r.xx - cx) % 24 < 4) & ((r.yy - spring) % 30 < 4) & inside
    r.paint(studs, col=(0.05, 0.04, 0.03), h=1.0, r=0.4, met=0.9)


def draw_shop(r: Region, seed):
    h, w = r.h, r.w
    fcol = np.zeros((h, w, 3), np.float32) + np.array([0.05, 0.035, 0.022], np.float32)
    r.paint(np.ones((h, w), bool), col=wood("timber", w, h, True, seed) * 1.1, h=1.0, r=0.45)
    fw = 16
    for (x0, x1) in [(PAD + fw, w / 2 - fw / 2), (w / 2 + fw / 2, w - PAD - fw)]:
        gm = r.mask_rect(x0, PAD + fw, x1, h - PAD - fw)
        draw_glass(r, gm, seed + int(x0), curtain=None, interior=0.06)
    # warm interior lights and a counter silhouette
    yy = r.yy / h
    glow = np.exp(-((r.xx - w * 0.3) ** 2 + (r.yy - h * 0.25) ** 2) / (2 * 30 ** 2)) + np.exp(-((r.xx - w * 0.72) ** 2 + (r.yy - h * 0.25) ** 2) / (2 * 30 ** 2))
    gl = (r.rgh < 0.05)
    r.alb[gl] += (np.array([0.5, 0.33, 0.15]) * glow[gl][..., None] * 0.35).astype(np.float32)
    counter = gl & (yy > 0.68)
    r.alb[counter] = r.alb[counter] * 0.4 + np.array([0.06, 0.035, 0.02], np.float32)
    # lettering on the glass
    r.paint(r.mask_rect(PAD + fw, h * 0.45, w - PAD - fw, h * 0.45 + 3), col=(0.6, 0.5, 0.25), h=0.1, r=0.3, met=1.0)


def draw_arch_window(r: Region, seed, leaded=True):
    h, w = r.h, r.w
    r.paint(np.ones((h, w), bool), col=(0.55, 0.53, 0.5), h=1.0, r=0.8)
    cx = w / 2
    rad = (w - 2 * PAD) / 2 - 8
    spring = PAD + 8 + rad
    inside = ((r.yy > spring) & (np.abs(r.xx - cx) < rad)) | (((r.xx - cx) ** 2 + (r.yy - spring) ** 2) < rad ** 2)
    inside &= r.yy < h - PAD - 8
    n = noise2(h, w, 10, seed, 2)
    tint = np.stack([0.05 + 0.05 * n, 0.06 + 0.04 * n, 0.07 + 0.05 * n], -1)
    r.paint(inside, col=tint, h=0.0, r=0.05)
    if leaded:
        d1 = ((r.xx - cx) + (r.yy)) % 18 < 1.5
        d2 = ((r.xx - cx) - (r.yy)) % 18 < 1.5
        r.paint(inside & (d1 | d2), col=(0.02, 0.02, 0.02), h=0.3, r=0.4, met=0.5)
        bars = inside & ((r.yy - spring) % 70 < 3)
        r.paint(bars, col=(0.03, 0.03, 0.03), h=0.5, r=0.4, met=0.8)


def draw_small_window(r: Region, seed):
    h, w = r.h, r.w
    fcol = wood("timber", w, h, True, seed) * 1.2
    r.paint(np.ones((h, w), bool), col=fcol, h=1.0, r=0.5)
    fw = 14
    gm = r.mask_rect(PAD + fw, PAD + fw, w - PAD - fw, h - PAD - fw)
    draw_glass(r, gm, seed, curtain="sheer" if seed % 2 else None, interior=0.03)
    r.paint(r.mask_rect(w / 2 - 3, PAD, w / 2 + 3, h - PAD), col=fcol, h=0.8)
    r.paint(r.mask_rect(PAD, h / 2 - 3, w - PAD, h / 2 + 3), col=fcol, h=0.8)


def draw_clock(r: Region):
    h, w = r.h, r.w
    cx, cy = w / 2, h / 2
    rr = np.hypot(r.xx - cx, r.yy - cy)
    R0 = w / 2 - PAD
    r.paint(np.ones((h, w), bool), col=(0.6, 0.58, 0.54), h=1.0, r=0.8)
    face = rr < R0 * 0.92
    r.paint(face, col=(0.62, 0.6, 0.55), h=0.8, r=0.5)
    ring = (rr > R0 * 0.92) & (rr < R0)
    r.paint(ring, col=(0.55, 0.38, 0.12), h=1.0, r=0.3, met=1.0)
    ang = np.arctan2(r.yy - cy, r.xx - cx)
    for k in range(12):
        a = k * math.pi / 6
        d = np.abs(np.angle(np.exp(1j * (ang - a))))
        m = (d < (0.05 if k % 3 else 0.08)) & (rr > R0 * 0.68) & (rr < R0 * 0.86)
        r.paint(m, col=(0.02, 0.02, 0.02), h=0.9)
    for a, L, t in [(-math.pi / 2 + 0.9, 0.5, 5), (-math.pi / 2 - 1.9, 0.72, 3)]:
        ux, uy = math.cos(a), math.sin(a)
        px, py = r.xx - cx, r.yy - cy
        along = px * ux + py * uy
        perp = np.abs(-px * uy + py * ux)
        m = (along > -6) & (along < R0 * L) & (perp < t)
        r.paint(m, col=(0.35, 0.24, 0.07), h=1.0, r=0.3, met=1.0)


def draw_sign(r: Region, text, seed, bg=(0.06, 0.045, 0.03), fg=(0.62, 0.48, 0.2), size=0.62, serif=True):
    h, w = r.h, r.w
    wd = wood("timber", w, h, False, seed) * 1.0
    r.paint(np.ones((h, w), bool), col=wd * 0.9 + np.asarray(bg, np.float32) * 0.2, h=0.8, r=0.55)
    edge = ~r.mask_rect(PAD + 8, PAD + 8, w - PAD - 8, h - PAD - 8)
    r.paint(edge, col=wd * 0.6, h=1.0)
    img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(img)
    fs = int(h * size)
    font_file = str(dejavu_font(FONT))
    font = ImageFont.truetype(font_file, fs)
    while d.textlength(text, font=font) > w - 2 * PAD - 40 and fs > 10:
        fs -= 2
        font = ImageFont.truetype(font_file, fs)
    tw = d.textlength(text, font=font)
    d.text(((w - tw) / 2, (h - fs) / 2 - fs * 0.12), text, fill=255, font=font)
    t = np.asarray(img, np.float32) / 255.0
    m = t > 0.5
    r.paint(m, col=fg, h=1.0, r=0.3, met=0.85)


def draw_louver(r: Region, seed):
    h, w = r.h, r.w
    wd = wood("timber_weathered", w, h, False, seed) * 0.8
    pitch = 12
    t = (r.yy % pitch) / pitch
    r.paint(np.ones((h, w), bool), col=wd * (0.35 + 0.65 * t)[..., None], h=0.3 + 0.6 * t, r=0.85)


def draw_belfry(r: Region, seed):
    h, w = r.h, r.w
    r.paint(np.ones((h, w), bool), col=(0.6, 0.58, 0.55), h=1.0, r=0.85)
    cx = w / 2
    rad = (w - 2 * PAD) / 2 - 10
    spring = PAD + 10 + rad
    inside = ((r.yy > spring) & (np.abs(r.xx - cx) < rad)) | (((r.xx - cx) ** 2 + (r.yy - spring) ** 2) < rad ** 2)
    inside &= r.yy < h - PAD - 6
    wd = wood("timber_weathered", w, h, False, seed) * 0.6
    pitch = 16
    t = (r.yy % pitch) / pitch
    r.paint(inside, col=wd * (0.15 + 0.6 * t)[..., None], h=0.2 + 0.5 * t, r=0.85)


def draw_dark(r: Region, seed):
    h, w = r.h, r.w
    n = noise2(h, w, 16, seed, 3)
    hay = np.stack([0.06 + 0.05 * n, 0.045 + 0.035 * n, 0.015 + 0.01 * n], -1) * (r.yy / h)[..., None] ** 0.7
    r.paint(np.ones((h, w), bool), col=hay + 0.004, h=0.0, r=0.95)


def draw_flowerbox(r: Region, seed):
    h, w = r.h, r.w
    wd = wood("timber", w, h, False, seed) * 1.15
    r.paint(np.ones((h, w), bool), col=wd, h=0.8, r=0.6)
    for k in range(6):
        cx = w * (k + 0.5) / 6
        m = ((r.xx - cx) ** 2 / (h * 0.28) ** 2 + (r.yy - h / 2) ** 2 / (h * 0.28) ** 2) < 1
        r.paint(m, col=wd * 0.55, h=0.6)


def draw_awning(r: Region, seed):
    h, w = r.h, r.w
    stripes = ((r.xx // 48) % 2).astype(bool)
    n = noise2(h, w, 30, seed, 2)
    a = np.where(stripes[..., None], np.array([0.42, 0.03, 0.03], np.float32), np.array([0.62, 0.6, 0.55], np.float32)) * (0.9 + 0.1 * n)[..., None]
    r.paint(np.ones((h, w), bool), col=a, h=0.5 + 0.1 * np.sin(r.xx * 0.13), r=0.85)
    scallop = r.yy > h - PAD - 18 + 10 * np.abs(np.sin(r.xx * math.pi / 48))
    r.paint(scallop, col=a * 0.85)


def draw_boatdoor(r: Region, seed):
    h, w = r.h, r.w
    wd = wood("timber_weathered", w, h, True, seed)
    r.paint(np.ones((h, w), bool), col=wd, h=0.8, r=0.85)
    bw = max(20, w // 14)
    r.paint((r.xx % bw) < 3, col=wd * 0.3, h=0.4)
    for yb in (h * 0.15, h * 0.5, h * 0.85):
        r.paint(r.mask_rect(PAD, yb - 10, w - PAD, yb + 10), col=wd * 0.8, h=1.0)
    r.paint(r.mask_rect(w / 2 - 2, 0, w / 2 + 2, h), col=wd * 0.2, h=0.3)


def draw_grille(r: Region, seed):
    h, w = r.h, r.w
    draw_arch_window(r, seed, leaded=False)
    inside = r.rgh < 0.1
    # dim chapel interior: warm altar glow
    n = noise2(h, w, 12, seed, 2)
    glow = np.exp(-((r.xx - w / 2) ** 2 + (r.yy - h * 0.7) ** 2) / (2 * (w * 0.2) ** 2))
    col = np.stack([0.03 + 0.25 * glow, 0.025 + 0.16 * glow, 0.02 + 0.06 * glow], -1) * (0.8 + 0.4 * n)[..., None]
    r.paint(inside, col=col, r=0.9)
    bars = inside & (((r.xx % 22) < 3) | ((r.yy % 40) < 3))
    r.paint(bars, col=(0.02, 0.02, 0.02), h=1.0, r=0.4, met=0.9)


def build_details(force=False):
    out = {k: TEX / f"details_{k}.png" for k in ("albedo", "normal", "arm")}
    if not force and all(p.exists() for p in out.values()):
        return out
    cv = Canvas(DW, DH)
    S = lambda k: cv.sub(*LAYOUT[k])  # noqa: E731
    curt = ["lace", "lace", "sheer", "lace"]
    for i in range(4):
        draw_window(S(f"win_w{i}"), WHITE_PAINT, 10 + i, curtain=curt[i])
        draw_window(S(f"win_b{i}"), BROWN_FRAME, 20 + i, curtain=curt[(i + 1) % 4])
    draw_window(S("french_w0"), WHITE_PAINT, 31, panes=(2, 4), curtain="sheer")
    draw_window(S("french_w1"), WHITE_PAINT, 32, panes=(2, 4), curtain="lace")
    draw_window(S("french_b0"), BROWN_FRAME, 33, panes=(2, 4), curtain="sheer")
    draw_window(S("french_b1"), BROWN_FRAME, 34, panes=(2, 4), curtain="lace")
    draw_door(S("door_a0"), 41, "panel")
    draw_door(S("door_a1"), 42, "boards")
    draw_glass_door(S("door_glass"), 43)
    draw_arch_window(S("win_arch"), 44)
    draw_shutter(S("shutter_0"), 45, "louver")
    draw_shutter(S("shutter_1"), 46, "planks")
    draw_louver(S("louver"), 47)
    draw_barn_door(S("door_barn"), 48)
    draw_garage(S("door_garage"), 49)
    draw_church_door(S("door_church"), 50)
    draw_shop(S("win_shop"), 51)
    draw_small_window(S("win_small0"), 52)
    draw_small_window(S("win_small1"), 53)
    draw_clock(S("clock"))
    draw_dark(S("dark"), 54)
    draw_sign(S("sign_hotel"), "Seehotel Vellen", 55)
    draw_sign(S("sign_cafe"), "Café am Hafen", 56)
    draw_sign(S("sign_rooms"), "Zimmer frei", 57, size=0.5)
    draw_sign(S("sign_hut"), "Kaltenjochhütte", 58)
    draw_belfry(S("belfry"), 59)
    draw_window(S("win_attic0"), BROWN_FRAME, 60, panes=(2, 2), curtain=None)
    draw_window(S("win_attic1"), WHITE_PAINT, 61, panes=(2, 2), curtain="sheer")
    r = S("paint_white")
    r.paint(np.ones((r.h, r.w), bool), col=painted(WHITE_PAINT, r.w, r.h, 62, wear=0.03), h=0.5, r=0.45)
    r = S("metal_dark")
    r.paint(np.ones((r.h, r.w), bool), col=(0.03, 0.03, 0.03), h=0.5, r=0.45, met=1.0)
    draw_boatdoor(S("boatdoor"), 63)
    draw_flowerbox(S("flowerbox"), 64)
    draw_arch_window(S("win_chapel"), 65)
    draw_grille(S("grille"), 66)
    draw_awning(S("awning"), 67)
    _write(cv, out, alpha=False)
    return out


# ------------------------------------------------------------------------------------------------
# Mask atlas (alpha-tested)
# ------------------------------------------------------------------------------------------------

def draw_balustrade(r: Region, seed, kind):
    h, w = r.h, r.w
    wd = wood("timber", w, h, True, seed) * 1.35
    r.paint(np.ones((h, w), bool), col=wd, h=0.8, r=0.6, a=1.0)
    if kind == "a":
        n_boards = 10
        bw = w / n_boards
        xr = r.xx % bw
        seam = (xr < 1.5) | (xr > bw - 1.5)
        r.paint(seam, col=wd * 0.4, h=0.5)
        # cut-outs centred on the seams: a heart-like shape mid-height, round holes top and bottom
        xs = (r.xx + bw / 2) % bw - bw / 2  # distance to the nearest seam
        X = xs / (bw * 0.42)
        Y = -(r.yy - h * 0.52) / (bw * 0.42)
        heart = (X ** 2 + (Y - np.sqrt(np.abs(X)) * 0.85) ** 2) < 1.0
        holes = ((xs / (bw * 0.18)) ** 2 + ((r.yy - h * 0.16) / (bw * 0.18)) ** 2 < 1) | ((xs / (bw * 0.18)) ** 2 + ((r.yy - h * 0.86) / (bw * 0.18)) ** 2 < 1)
        cut = heart | holes
        # darken rim of cuts (end grain)
        rim = ndimage.binary_dilation(cut, iterations=3) & ~cut
        r.paint(rim, col=wd * 0.55, h=0.6)
        r.paint(cut, a=0.0, h=0.0)
    else:
        n = 16
        sw = w / n
        xr = r.xx % sw
        gap = xr > sw * 0.7
        r.paint(gap, a=0.0, h=0.0)
        edge = (xr < 2) | ((xr > sw * 0.7 - 2) & ~gap)
        r.paint(edge, col=wd * 0.55)


def draw_geraniums(r: Region, seed, palette):
    h, w = r.h, r.w
    rng = np.random.default_rng(seed)
    alb = np.zeros((h, w, 3), np.float32)
    a = np.zeros((h, w), np.float32)
    hg = np.zeros((h, w), np.float32)
    # mound profile: dense in the upper 55%, trailing stems hang below (tiles horizontally)
    def stamp(cx, cy, rad, col, hh):
        x0, x1 = int(cx - rad - 2), int(cx + rad + 3)
        y0, y1 = max(int(cy - rad - 2), 0), min(int(cy + rad + 3), h)
        if y1 <= y0:
            return
        xs = np.arange(x0, x1)
        ys = np.arange(y0, y1)
        X, Y = np.meshgrid(xs, ys)
        d = np.hypot(X - cx, Y - cy) / rad
        m = d < 1.0
        xi = X % w
        sh = (1.0 - d ** 2).clip(0, 1)
        sel = m
        alb[Y[sel], xi[sel]] = np.asarray(col, np.float32) * (0.65 + 0.35 * sh[sel])[..., None]
        a[Y[sel], xi[sel]] = 1.0
        hg[Y[sel], xi[sel]] = np.maximum(hg[Y[sel], xi[sel]], hh * sh[sel])
    # leaves
    for _ in range(int(w * 1.1)):
        cx = rng.uniform(0, w)
        cy = rng.uniform(h * 0.18, h * 0.62)
        rad = rng.uniform(7, 15)
        g = rng.uniform(0.6, 1.0)
        stamp(cx, cy, rad, (0.028 * g, 0.075 * g, 0.018 * g), 0.6)
    # trailing stems with leaves
    for _ in range(int(w / 40)):
        cx = rng.uniform(0, w)
        length = rng.uniform(0.15, 0.38) * h
        y = h * 0.55
        while y < h * 0.55 + length and y < h - 6:
            cx += rng.uniform(-3, 3)
            stamp(cx, y, rng.uniform(5, 9), (0.03, 0.08, 0.02), 0.5)
            y += 6
        if rng.random() < 0.8:
            for _k in range(5):
                stamp(cx + rng.uniform(-8, 8), y + rng.uniform(-8, 4), rng.uniform(3, 5), palette[rng.integers(len(palette))], 0.9)
    # flower umbels on top
    for _ in range(int(w / 5)):
        cx = rng.uniform(0, w)
        cy = rng.uniform(h * 0.07, h * 0.5)
        col = palette[rng.integers(len(palette))]
        for _k in range(rng.integers(7, 13)):
            ang = rng.uniform(0, 2 * math.pi)
            dist = rng.uniform(0, 11)
            shade = rng.uniform(0.75, 1.1)
            stamp(cx + math.cos(ang) * dist, cy + math.sin(ang) * dist, rng.uniform(3.0, 5.0), tuple(c * shade for c in col), 1.0)
    r.paint(np.ones((h, w), bool), col=alb, h=hg, r=0.65, a=a)


def draw_rail(r: Region):
    h, w = r.h, r.w
    r.paint(np.ones((h, w), bool), col=(0.04, 0.045, 0.05), h=0.0, r=0.45, met=0.7, a=0.0)
    bar = (r.xx % (w / 13.333)) < 7
    hbar = np.abs(r.yy - h * 0.5) < 5
    m = bar | hbar
    r.paint(m, a=1.0, h=1.0)


def draw_slats(r: Region, seed):
    h, w = r.h, r.w
    wd = wood("timber_weathered", w, h, False, seed)
    r.paint(np.ones((h, w), bool), col=wd, h=0.8, r=0.85, a=1.0)
    pitch = h / 5
    gap = (r.yy % pitch) > pitch * 0.78
    r.paint(gap, a=0.0)
    r.paint(((r.yy % pitch) < 2), col=wd * 0.5)


def build_mask(force=False):
    out = {k: TEX / f"mask_{k}.png" for k in ("albedo", "normal", "arm")}
    if not force and all(p.exists() for p in out.values()):
        return out
    cv = Canvas(MW, MH)
    cv.a[:] = 0.0
    S = lambda k: cv.sub(*MASK_LAYOUT[k])  # noqa: E731
    draw_balustrade(S("bal_a"), 71, "a")
    draw_balustrade(S("bal_b"), 72, "b")
    red = [(0.62, 0.025, 0.03), (0.55, 0.02, 0.035), (0.7, 0.05, 0.04)]
    mix = [(0.62, 0.025, 0.03), (0.72, 0.18, 0.32), (0.75, 0.72, 0.7), (0.62, 0.08, 0.2)]
    draw_geraniums(S("ger_r"), 73, red)
    draw_geraniums(S("ger_p"), 74, mix)
    draw_rail(S("rail"))
    draw_slats(S("slats"), 75)
    _write(cv, out, alpha=True)
    return out


def _write(cv: Canvas, out, alpha):
    # normal map from the height field (OpenGL convention: green = +Y = up in the image)
    hgt = ndimage.gaussian_filter(cv.hgt, 1.0)
    k = 3.0
    dx = ndimage.sobel(hgt, axis=1) * k
    dy = ndimage.sobel(hgt, axis=0) * k
    nrm = np.stack([-dx, dy, np.ones_like(hgt)], -1)
    nrm /= np.linalg.norm(nrm, axis=-1, keepdims=True)
    # cavity AO: darker where the surface sits below its surroundings
    blur = ndimage.gaussian_filter(cv.hgt, 6.0)
    ao = np.clip(1.0 - np.clip(blur - cv.hgt, 0, 1) * 1.4, 0.35, 1.0)
    alb = lin_to_srgb(np.clip(cv.alb, 0, 1))
    if alpha:
        rgba = np.concatenate([alb, cv.a[..., None]], -1)
        # bleed colour into transparent texels so mipmaps don't fringe dark
        a = cv.a > 0.5
        if a.any():
            idx = ndimage.distance_transform_edt(~a, return_distances=False, return_indices=True)
            rgba[..., :3] = rgba[idx[0], idx[1], :3]
        save(rgba, out["albedo"])
    else:
        save(alb, out["albedo"])
    save(nrm * 0.5 + 0.5, out["normal"])
    save(np.stack([ao, np.clip(cv.rgh, 0.03, 1), np.clip(cv.met, 0, 1)], -1), out["arm"])


def build_copper(force=False):
    """Weathered copper (verdigris) sheet with standing seams, 512²; U spans 4 seams."""
    out = {k: TEX / f"copper_{k}.png" for k in ("albedo", "normal", "arm")}
    if not force and all(p.exists() for p in out.values()):
        return out
    S = 512
    cv = Canvas(S, S)
    r = cv.sub(0, 0, S, S)
    n1 = noise2(S, S, 64, 81, 4)
    n2 = noise2(S, S, 8, 82, 2)
    streak = noise2(S, S, 6, 83, 1)
    streak = ndimage.gaussian_filter(streak, (24, 0.6))
    base = np.array([0.10, 0.25, 0.20], np.float32)
    dark = np.array([0.05, 0.09, 0.07], np.float32)
    brown = np.array([0.12, 0.06, 0.03], np.float32)
    t = np.clip(n1 * 1.3 - 0.15 + (streak - 0.5) * 0.8, 0, 1)
    col = base[None, None] * t[..., None] + dark[None, None] * (1 - t[..., None])
    bm = n2 > 0.78
    col[bm] = col[bm] * 0.5 + brown * 0.5
    seam = (r.xx % (S / 4)) < 6
    hgt = np.where(seam, 1.0, 0.2 + 0.1 * n2)
    r.paint(np.ones((S, S), bool), col=col, h=hgt, r=0.55 + 0.2 * n2, met=0.0)
    r.paint(seam, col=col * 0.8)
    _write(cv, out, alpha=False)
    return out


def build_all(force=False):
    return {"details": build_details(force), "mask": build_mask(force), "copper": build_copper(force)}


if __name__ == "__main__":
    import time
    t0 = time.time()
    res = build_all("--force" in sys.argv)
    print({k: str(v["albedo"]) for k, v in res.items()}, f"{time.time() - t0:.1f}s")
