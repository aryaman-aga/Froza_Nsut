#!/usr/bin/env python
"""World previews -> assets-src/previews/world/ (read from the built files in public/data/world/).

    .venv/bin/python tools/world/preview.py [--world DIR] [--out DIR] [--only NAME,...] [--scale 1]

Top views: hillshade + roads, shaded splat colours ("satellite"), forest mask, placement overlays
(Vellhaven, pass). Perspective views: a small numba voxel-space renderer of the height field with
splat albedo, forest canopy relief, building boxes, sun + sky light, cast shadows (1024^2 horizon
march), a reflective lake and aerial perspective. Meant for judging landforms, not for final art.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from numba import njit
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))

Image.MAX_IMAGE_PIXELS = None


def log(msg: str) -> None:
    print(f"[preview {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def srgb_to_lin(c):
    c = np.asarray(c, dtype=np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb8(c):
    c = np.clip(c, 0.0, 1.0)
    s = np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)
    return np.clip(np.round(s * 255.0), 0, 255).astype(np.uint8)


def tonemap(c, exposure=1.0):
    """Simple filmic-ish curve on linear radiance."""
    x = c * exposure
    return 1.0 - np.exp(-x * 1.15)


# layer albedo (sRGB) in LAYERS order: grass, forest, rock, scree, snow, dirt, beach, field
LAYER_SRGB = [(96, 110, 56), (66, 58, 40), (126, 122, 114), (150, 146, 136), (238, 242, 248), (108, 88, 62),
              (156, 148, 130), (150, 138, 78)]
CANOPY_SRGB = (36, 50, 30)
ROAD_SRGB = {"asphalt": (60, 60, 62), "asphalt_old": (72, 72, 72), "cobble": (112, 106, 98), "gravel": (142, 134, 120),
             "dirt": (118, 98, 72)}
ROOF_SRGB = [(96, 72, 60), (76, 74, 78), (110, 82, 66), (64, 60, 62)]
WALL_SRGB = (214, 206, 190)
WATER_DEEP = srgb_to_lin((22, 52, 58))
SUN = np.array([-0.45, 0.64, 0.62])
SUN = SUN / np.linalg.norm(SUN)
SUN_COL = np.array([1.0, 0.94, 0.86]) * 2.7
SKY_AMB = np.array([0.36, 0.46, 0.64]) * 0.95
SKY_HOR = np.array([0.70, 0.78, 0.90]) * 1.05
SKY_ZEN = np.array([0.18, 0.34, 0.68]) * 0.95


class World:
    def __init__(self, wdir: Path):
        self.dir = wdir
        self.meta = json.loads((wdir / "world.json").read_text())
        c = self.meta["core"]
        self.mn, self.size = float(c["min"]), float(c["size"])
        hmin, hmax = c["hMin"], c["hMax"]
        hq = np.asarray(Image.open(wdir / "height.png"), dtype=np.float64)
        self.h4 = hmin + hq / 65535.0 * (hmax - hmin)
        n = self.h4.shape[0]
        self.h2 = self.h4.reshape(n // 2, 2, n // 2, 2).mean(axis=(1, 3))
        fq = np.asarray(Image.open(wdir / "height_far.png"), dtype=np.float64)
        self.far = hmin + fq / 65535.0 * (hmax - hmin)
        f = self.meta["far"]
        self.fmn, self.fsize = float(f["min"]), float(f["size"])
        s0 = np.asarray(Image.open(wdir / "splat0.png").convert("RGBA"), dtype=np.float64)
        s1 = np.asarray(Image.open(wdir / "splat1.png").convert("RGBA"), dtype=np.float64)
        self.w = np.concatenate([s0, s1], axis=-1) / 255.0  # (2048, 2048, 8)
        self.masks = np.asarray(Image.open(wdir / "masks.png").convert("RGBA"), dtype=np.float64) / 255.0
        self.roads = json.loads((wdir / "roads.json").read_text())
        self.pl = json.loads((wdir / "placements.json").read_text())
        self.ch = json.loads((wdir / "challenges.json").read_text())
        self.cat = json.loads((ROOT / "tools" / "assets" / "catalog.json").read_text())["models"]
        self.res2 = self.h2.shape[0]
        self.cell2 = self.size / self.res2


# ----------------------------------------------------------------------------- rasters


@njit(cache=True)
def _paint_segments(img, segs, cols, mn, cell, n):
    """segs rows: x0, z0, x1, z1, halfwidth, colour index. Paints with 2x2 subsamples (coverage)."""
    for k in range(segs.shape[0]):
        x0, z0, x1, z1, hw = segs[k, 0], segs[k, 1], segs[k, 2], segs[k, 3], segs[k, 4]
        ci = int(segs[k, 5])
        i0 = int((min(x0, x1) - hw - mn) / cell) - 1
        i1 = int((max(x0, x1) + hw - mn) / cell) + 1
        j0 = int((min(z0, z1) - hw - mn) / cell) - 1
        j1 = int((max(z0, z1) + hw - mn) / cell) + 1
        vx, vz = x1 - x0, z1 - z0
        l2 = vx * vx + vz * vz
        for j in range(max(j0, 0), min(j1 + 1, n)):
            for i in range(max(i0, 0), min(i1 + 1, n)):
                cov = 0.0
                for sj in range(2):
                    for si in range(2):
                        px = mn + (i + 0.25 + 0.5 * si) * cell
                        pz = mn + (j + 0.25 + 0.5 * sj) * cell
                        t = 0.0 if l2 == 0 else ((px - x0) * vx + (pz - z0) * vz) / l2
                        t = min(1.0, max(0.0, t))
                        dx = px - x0 - t * vx
                        dz = pz - z0 - t * vz
                        if dx * dx + dz * dz <= hw * hw:
                            cov += 0.25
                if cov > 0:
                    for c in range(3):
                        img[j, i, c] = img[j, i, c] * (1 - cov) + cols[ci, c] * cov


def road_segments(W: World, scale_w: float = 1.0, min_hw: float = 0.0):
    kinds = list(ROAD_SRGB)
    segs = []
    for r in W.roads["roads"]:
        s = np.array(r["samples"], dtype=np.float64)
        hw = max(min_hw, r["width"] / 2 * scale_w)
        ci = kinds.index(r["kind"])
        for a in range(len(s) - 1):
            segs.append((s[a, 0], s[a, 2], s[a + 1, 0], s[a + 1, 2], hw, ci))
    cols = np.array([srgb_to_lin(ROAD_SRGB[k]) for k in kinds])
    return np.array(segs, dtype=np.float64), cols


def normals(h, cell):
    gz, gx = np.gradient(h, cell)
    n = np.stack([-gx, np.ones_like(h), -gz], axis=-1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


@njit(cache=True)
def _shadow(h, cell, lx, ly, lz, maxdist):
    """1 = lit, 0 = in cast shadow (horizon march toward the sun)."""
    n = h.shape[0]
    out = np.ones_like(h)
    hl = math.sqrt(lx * lx + lz * lz)
    dx, dz = lx / hl, lz / hl
    tan_e = ly / hl
    steps = int(maxdist / cell)
    for j in range(n):
        for i in range(n):
            h0 = h[j, i]
            for k in range(1, steps):
                x = i + dx * k
                z = j + dz * k
                ii = int(x)
                jj = int(z)
                if ii < 0 or jj < 0 or ii >= n - 1 or jj >= n - 1:
                    break
                fx = x - ii
                fz = z - jj
                hh = (h[jj, ii] * (1 - fx) * (1 - fz) + h[jj, ii + 1] * fx * (1 - fz) + h[jj + 1, ii] * (1 - fx) * fz
                      + h[jj + 1, ii + 1] * fx * fz)
                need = h0 + tan_e * k * cell
                if hh > need:
                    out[j, i] = 0.0
                    break
                if need - hh > 2500.0:
                    break
    return out


def hillshade(h, cell, az=315.0, alt=42.0):
    a, e = math.radians(az), math.radians(alt)
    # azimuth clockwise from north (-z); light vector toward the sun
    L = np.array([math.sin(a) * math.cos(e), math.sin(e), -math.cos(a) * math.cos(e)])
    n = normals(h, cell)
    return np.clip(n @ L, 0, 1)


def surface(W: World, res: int, with_canopy=True, with_buildings=True):
    """Render surface at `res` (<= 2048): height (incl. canopy/buildings), linear albedo, flags
    (0 ground, 1 water, 2 building)."""
    f = W.res2 // res
    h = W.h2.reshape(res, f, res, f).mean(axis=(1, 3)) if f > 1 else W.h2.copy()
    w = W.w.reshape(res, f, res, f, 8).mean(axis=(1, 3)) if f > 1 else W.w
    m = W.masks.reshape(res, f, res, f, 4).mean(axis=(1, 3)) if f > 1 else W.masks
    cell = W.size / res
    lay = np.array([srgb_to_lin(c) for c in LAYER_SRGB])
    alb = np.einsum("jik,kc->jic", w, lay)
    rng = np.random.default_rng(5)
    # per-texel tint variation (patchy meadows)
    var = (m[..., 2] - 0.5) * 0.35
    alb *= (1.0 + var)[..., None]
    forest = m[..., 0]
    flags = np.zeros(h.shape, dtype=np.int8)
    if with_canopy:
        jitter = rng.random(h.shape)
        dens = np.clip(forest * 1.25 - 0.1, 0, 1)
        tree = (jitter < dens * 0.92)
        canopy = np.where(tree, 13.0 + 9.0 * rng.random(h.shape), 0.0) * np.clip(dens * 1.6, 0, 1)
        h = h + canopy
        can = srgb_to_lin(CANOPY_SRGB) * (0.75 + 0.5 * rng.random(h.shape))[..., None]
        cov = np.clip(tree * np.clip(dens * 1.4, 0, 1), 0, 1)[..., None]
        alb = alb * (1 - cov) + can * cov
    xs = W.mn + (np.arange(res) + 0.5) * cell
    # water (lake + river)
    water = h <= 0.05
    flags[water] = 1
    rv = np.array(W.meta["rivers"][0]["points"], dtype=np.float64)
    segs = np.array([(rv[a, 0], rv[a, 2], rv[a + 1, 0], rv[a + 1, 2], 0.5 * (rv[a, 3] + rv[a + 1, 3]) / 2, 0)
                     for a in range(len(rv) - 1)])
    wimg = np.zeros(h.shape + (3,))
    _paint_segments(wimg, segs, np.array([[1.0, 1.0, 1.0]]), W.mn, cell, res)
    river = wimg[..., 0] > 0.4
    flags[river] = 1
    # roads (painted, at least ~1 texel wide)
    segs, cols = road_segments(W, 1.0, min_hw=cell * 0.45)
    _paint_segments(alb, segs, cols, W.mn, cell, res)
    if with_buildings:
        k = 0
        for it in W.pl["items"]:
            c = W.cat[it["asset"]]
            if c["category"] not in ("building", "harbour", "bridge") or it["asset"].startswith(("viaduct", "bridge_")):
                continue
            sw, sh, sd = c["size"]
            x, z, ry = it["x"], it["z"], it["rotY"]
            cr, sr = math.cos(ry), math.sin(ry)
            # sample the rotated footprint
            rr = max(sw, sd) * 0.75
            i0, i1 = int((x - rr - W.mn) / cell), int((x + rr - W.mn) / cell) + 1
            j0, j1 = int((z - rr - W.mn) / cell), int((z + rr - W.mn) / cell) + 1
            col = srgb_to_lin(ROOF_SRGB[k % len(ROOF_SRGB)]) if c["category"] == "building" else srgb_to_lin((120, 96, 70))
            k += 1
            for j in range(max(j0, 0), min(j1, res)):
                for i in range(max(i0, 0), min(i1, res)):
                    px, pz = xs[i] - x, xs[j] - z
                    # local frame: model +X = left, +Z = front; heading rotY around +Y
                    lx = px * cr - pz * sr
                    lz = px * sr + pz * cr
                    if abs(lx) <= sw / 2 + cell * 0.3 and abs(lz) <= sd / 2 + cell * 0.3:
                        h[j, i] = max(h[j, i], it["y"] + sh * (0.75 if c["category"] == "building" else 0.4))
                        alb[j, i] = col
                        flags[j, i] = 2
    return h, alb, flags, cell


def lit_colour(h, alb, flags, cell, shadow_res=1024):
    n = normals(h, cell)
    ndl = np.clip(n @ SUN, 0, 1)
    res = h.shape[0]
    f = max(1, res // shadow_res)
    hs = h.reshape(res // f, f, res // f, f).max(axis=(1, 3)) if f > 1 else h
    sh = _shadow(np.ascontiguousarray(hs), cell * f, SUN[0], SUN[1], SUN[2], 6000.0)
    if f > 1:
        sh = np.kron(sh, np.ones((f, f)))
    from scipy.ndimage import gaussian_filter
    sh = gaussian_filter(sh, 0.7)
    amb = (0.55 + 0.45 * n[..., 1])[..., None] * SKY_AMB
    col = alb * (SUN_COL * (ndl * sh)[..., None] + amb)
    col[flags == 1] = WATER_DEEP
    return col, sh


# ----------------------------------------------------------------------------- top views


def save(img_lin_or_u8, path: Path, tm=True):
    a = img_lin_or_u8
    if a.dtype != np.uint8:
        a = lin_to_srgb8(tonemap(a) if tm else a)
    Image.fromarray(a).save(path, optimize=True)
    log(f"wrote {path.relative_to(ROOT) if path.is_relative_to(ROOT) else path}")


def top_views(W: World, out: Path, res=1024):
    h, alb, flags, cell = surface(W, res, with_canopy=True, with_buildings=False)
    col, _ = lit_colour(h, alb, flags, cell)
    # water: depth tint + sky sheen from above
    hg = W.h2.reshape(res, W.res2 // res, res, W.res2 // res).mean(axis=(1, 3))
    depth = np.clip(-hg, 0, 80)
    wcol = WATER_DEEP * (0.6 + 0.4 * np.exp(-depth / 12.0))[..., None] + srgb_to_lin((96, 120, 112)) * np.exp(-depth / 4.0)[..., None]
    col[flags == 1] = wcol[flags == 1] + SKY_HOR * 0.05
    save(col, out / "top_satellite.png")
    # hillshade + roads + river (grey relief, roads by kind in strong colours)
    hs = hillshade(hg, cell)
    base = np.repeat((0.25 + 0.75 * hs)[..., None], 3, axis=-1) * 0.9
    base[hg < 0] = [0.35, 0.5, 0.7]
    rc = {"asphalt": (1.0, 0.25, 0.2), "asphalt_old": (1.0, 0.5, 0.2), "cobble": (1.0, 0.9, 0.2), "gravel": (0.95, 0.95, 0.95),
          "dirt": (0.7, 0.45, 0.2)}
    kinds = list(ROAD_SRGB)
    segs, _ = road_segments(W, 1.0, min_hw=cell * 0.7)
    _paint_segments(base, segs, np.array([rc[k] for k in kinds]), W.mn, cell, res)
    rv = np.array(W.meta["rivers"][0]["points"], dtype=np.float64)
    rsegs = np.array([(rv[a, 0], rv[a, 2], rv[a + 1, 0], rv[a + 1, 2], max(cell * 0.6, rv[a, 3] / 2), 0)
                      for a in range(len(rv) - 1)])
    _paint_segments(base, rsegs, np.array([[0.2, 0.45, 1.0]]), W.mn, cell, res)
    # bridges in cyan
    bsegs = []
    for r in W.roads["roads"]:
        s = np.array(r["samples"])
        ss = np.concatenate([[0], np.cumsum(np.hypot(np.diff(s[:, 0]), np.diff(s[:, 2])))])
        for a, b in r["bridges"]:
            k = np.where((ss >= a) & (ss <= b))[0]
            for i in k[:-1]:
                bsegs.append((s[i, 0], s[i, 2], s[i + 1, 0], s[i + 1, 2], cell * 1.2, 0))
    if bsegs:
        _paint_segments(base, np.array(bsegs), np.array([[0.0, 1.0, 1.0]]), W.mn, cell, res)
    save((np.clip(base, 0, 1) * 255).astype(np.uint8), out / "top_hillshade_roads.png")
    # forest mask over hillshade
    m = W.masks.reshape(res, W.res2 // res, res, W.res2 // res, 4).mean(axis=(1, 3))
    fo = np.stack([0.15 + 0.5 * hs * 0.6, 0.15 + 0.5 * hs * 0.6, 0.15 + 0.5 * hs * 0.6], -1)
    fo = fo * (1 - m[..., 0:1]) + np.array([0.05, 0.55, 0.1]) * m[..., 0:1]
    fo[m[..., 3] < 0.5] = fo[m[..., 3] < 0.5] * 0.5 + np.array([0.5, 0.0, 0.0]) * 0.5
    fo[hg < 0] = [0.2, 0.3, 0.5]
    save((np.clip(fo, 0, 1) * 255).astype(np.uint8), out / "top_forest_mask.png")
    # splat dominant-layer colours (false colour)
    fc = np.array([(0.45, 0.75, 0.25), (0.1, 0.4, 0.1), (0.5, 0.5, 0.5), (0.75, 0.7, 0.6), (1, 1, 1), (0.6, 0.4, 0.2),
                   (0.95, 0.85, 0.5), (0.9, 0.8, 0.1)])
    w = W.w.reshape(res, W.res2 // res, res, W.res2 // res, 8).mean(axis=(1, 3))
    sp = np.einsum("jik,kc->jic", w, fc) * (0.55 + 0.45 * hs)[..., None]
    save((np.clip(sp, 0, 1) * 255).astype(np.uint8), out / "top_splat_layers.png")


def placements_crop(W: World, out: Path, name: str, x0: float, z0: float, x1: float, z1: float, ppm: float = 1.0):
    """Overlay at ppm pixels per metre: hillshade, roads (true width), buildings (catalog footprint),
    furniture dots."""
    wpx, hpx = int((x1 - x0) * ppm), int((z1 - z0) * ppm)
    cell4 = W.size / W.h4.shape[0]
    i0, i1 = int((x0 - W.mn) / cell4), int((x1 - W.mn) / cell4)
    j0, j1 = int((z0 - W.mn) / cell4), int((z1 - W.mn) / cell4)
    hc = W.h4[j0:j1, i0:i1]
    hs = hillshade(hc, cell4)
    img = np.repeat((0.3 + 0.7 * hs)[..., None], 3, -1) * np.array([0.82, 0.86, 0.76])
    img[hc < 0] = [0.45, 0.6, 0.78]
    im = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).resize((wpx, hpx), Image.BILINEAR)
    a = np.asarray(im, dtype=np.float64) / 255.0
    a = np.ascontiguousarray(a)
    segs, _ = road_segments(W, 1.0)
    kinds = list(ROAD_SRGB)
    cols = np.array([np.array(ROAD_SRGB[k]) / 255.0 for k in kinds])
    _paint_segments_rect(a, segs, cols, x0, z0, 1.0 / ppm)
    from PIL import ImageDraw
    im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
    d = ImageDraw.Draw(im)

    def P(x, z):
        return ((x - x0) * ppm, (z - z0) * ppm)
    for it in W.pl["items"]:
        c = W.cat[it["asset"]]
        x, z = it["x"], it["z"]
        if not (x0 - 50 < x < x1 + 50 and z0 - 50 < z < z1 + 50):
            continue
        sw, sh, sd = c["size"]
        ry = it["rotY"]
        cr, sr = math.cos(ry), math.sin(ry)
        # model local (+X left, +Z front) -> world: x = lx*cos + lz*sin ; z = -lx*sin + lz*cos
        pts = []
        for lx, lz in ((-sw / 2, -sd / 2), (sw / 2, -sd / 2), (sw / 2, sd / 2), (-sw / 2, sd / 2)):
            pts.append(P(x + lx * cr + lz * sr, z - lx * sr + lz * cr))
        fill = {"building": (190, 90, 70), "harbour": (140, 100, 60), "bridge": (60, 200, 200)}.get(c["category"], (230, 230, 40))
        d.polygon(pts, fill=fill, outline=(40, 20, 20))
        fx, fz = x + sd / 2 * sr, z + sd / 2 * cr  # front marker
        d.line([P(x, z), P(fx, fz)], fill=(255, 255, 255), width=1)
    for it in W.pl["oriented"]:
        x, y, z = it["p"]
        if not (x0 < x < x1 and z0 < z < z1):
            continue
        a_ = it["asset"]
        col = (255, 255, 255) if a_.startswith(("guardrail", "parapet")) else (255, 140, 0) if a_.startswith("sign_") or a_.startswith("chevron") else (20, 20, 220)
        px, pz = P(x, z)
        d.point((px, pz), fill=col)
    im.save(out / f"top_placements_{name}.png", optimize=True)
    log(f"wrote top_placements_{name}.png")


@njit(cache=True)
def _paint_segments_rect(img, segs, cols, x0, z0, px_m):
    hh, ww = img.shape[0], img.shape[1]
    for k in range(segs.shape[0]):
        ax, az, bx, bz, hw = segs[k, 0], segs[k, 1], segs[k, 2], segs[k, 3], segs[k, 4]
        ci = int(segs[k, 5])
        i0 = int((min(ax, bx) - hw - x0) / px_m) - 1
        i1 = int((max(ax, bx) + hw - x0) / px_m) + 1
        j0 = int((min(az, bz) - hw - z0) / px_m) - 1
        j1 = int((max(az, bz) + hw - z0) / px_m) + 1
        if i1 < 0 or j1 < 0 or i0 >= ww or j0 >= hh:
            continue
        vx, vz = bx - ax, bz - az
        l2 = vx * vx + vz * vz
        for j in range(max(j0, 0), min(j1 + 1, hh)):
            for i in range(max(i0, 0), min(i1 + 1, ww)):
                px = x0 + (i + 0.5) * px_m
                pz = z0 + (j + 0.5) * px_m
                t = 0.0 if l2 == 0 else ((px - ax) * vx + (pz - az) * vz) / l2
                t = min(1.0, max(0.0, t))
                dx = px - ax - t * vx
                dz = pz - az - t * vz
                if dx * dx + dz * dz <= hw * hw:
                    for c in range(3):
                        img[j, i, c] = cols[ci, c]


# ----------------------------------------------------------------------------- perspective


@njit(cache=True)
def _bil(a, mn, cell, x, z):
    n = a.shape[0]
    fx = (x - mn) / cell - 0.5
    fz = (z - mn) / cell - 0.5
    if fx < 0:
        fx = 0.0
    if fz < 0:
        fz = 0.0
    if fx > n - 1.001:
        fx = n - 1.001
    if fz > n - 1.001:
        fz = n - 1.001
    i = int(fx)
    j = int(fz)
    tx = fx - i
    tz = fz - j
    return (a[j, i] * (1 - tx) * (1 - tz) + a[j, i + 1] * tx * (1 - tz) + a[j + 1, i] * (1 - tx) * tz
            + a[j + 1, i + 1] * tx * tz)


@njit(cache=True)
def _render(hc, colc, flagc, mn, cell, hf, colf, fmn, fcell, cx, cy, cz, yaw, pitch, fov, W, H,
            sky_hor, sky_zen, haze, vis, wall, out):
    f = (W / 2) / math.tan(fov / 2)
    hor = H / 2 + f * math.tan(pitch)
    lim = mn + hc.shape[0] * cell
    for x in range(W):
        a = yaw + math.atan((x - W / 2 + 0.5) / f)
        ca = math.cos(a - yaw)
        dx = math.sin(a)
        dz = math.cos(a)
        ybuf = H
        t = 1.0
        prev_top = -1.0
        while t < 30000.0 and ybuf > 0:
            px = cx + dx * t
            pz = cz + dz * t
            d = t * ca
            if mn < px < lim and mn < pz < lim:
                hh = _bil(hc, mn, cell, px, pz)
                i = int((px - mn) / cell)
                j = int((pz - mn) / cell)
                fl = flagc[j, i]
                r = colc[j, i, 0]
                g = colc[j, i, 1]
                b = colc[j, i, 2]
                # bilinear colour
                fx = (px - mn) / cell - 0.5
                fz = (pz - mn) / cell - 0.5
                ii = int(fx)
                jj = int(fz)
                if 0 <= ii < hc.shape[0] - 1 and 0 <= jj < hc.shape[0] - 1 and fl == 0:
                    tx = fx - ii
                    tz = fz - jj
                    r = (colc[jj, ii, 0] * (1 - tx) * (1 - tz) + colc[jj, ii + 1, 0] * tx * (1 - tz)
                         + colc[jj + 1, ii, 0] * (1 - tx) * tz + colc[jj + 1, ii + 1, 0] * tx * tz)
                    g = (colc[jj, ii, 1] * (1 - tx) * (1 - tz) + colc[jj, ii + 1, 1] * tx * (1 - tz)
                         + colc[jj + 1, ii, 1] * (1 - tx) * tz + colc[jj + 1, ii + 1, 1] * tx * tz)
                    b = (colc[jj, ii, 2] * (1 - tx) * (1 - tz) + colc[jj, ii + 1, 2] * tx * (1 - tz)
                         + colc[jj + 1, ii, 2] * (1 - tx) * tz + colc[jj + 1, ii + 1, 2] * tx * tz)
            else:
                hh = _bil(hf, fmn, fcell, px, pz)
                fl = 0
                fx = (px - fmn) / fcell - 0.5
                fz = (pz - fmn) / fcell - 0.5
                ii = min(max(int(fx), 0), hf.shape[0] - 2)
                jj = min(max(int(fz), 0), hf.shape[0] - 2)
                tx = min(max(fx - ii, 0.0), 1.0)
                tz = min(max(fz - jj, 0.0), 1.0)
                r = (colf[jj, ii, 0] * (1 - tx) * (1 - tz) + colf[jj, ii + 1, 0] * tx * (1 - tz)
                     + colf[jj + 1, ii, 0] * (1 - tx) * tz + colf[jj + 1, ii + 1, 0] * tx * tz)
                g = (colf[jj, ii, 1] * (1 - tx) * (1 - tz) + colf[jj, ii + 1, 1] * tx * (1 - tz)
                     + colf[jj + 1, ii, 1] * (1 - tx) * tz + colf[jj + 1, ii + 1, 1] * tx * tz)
                b = (colf[jj, ii, 2] * (1 - tx) * (1 - tz) + colf[jj, ii + 1, 2] * tx * (1 - tz)
                     + colf[jj + 1, ii, 2] * (1 - tx) * tz + colf[jj + 1, ii + 1, 2] * tx * tz)
                if hh <= 0.05:
                    fl = 1
            top = hh
            if hh <= 0.05 and fl != 2:
                top = 0.0
                fl = 1
            sy = hor + (cy - top) / d * f
            if sy < ybuf:
                # water: fresnel sky reflection over the deep colour
                if fl == 1:
                    cosv = cy / math.sqrt(cy * cy + t * t)
                    fr = 0.02 + 0.98 * (1 - cosv) ** 5
                    r = r * (1 - fr) + (sky_hor[0] * 0.92) * fr
                    g = g * (1 - fr) + (sky_hor[1] * 0.92) * fr
                    b = b * (1 - fr) + (sky_hor[2] * 0.92) * fr
                tr = math.exp(-d / vis * (0.55 + 0.45 * math.exp(-max(top, 0.0) / 1800.0)))
                y0 = int(max(sy, 0.0))
                for yy in range(y0, int(ybuf)):
                    rr, gg, bb = r, g, b
                    if fl == 2 and yy > y0 + 1 and top - prev_top > 2.0:
                        rr, gg, bb = wall[0], wall[1], wall[2]
                    out[yy, x, 0] = rr * tr + haze[0] * (1 - tr)
                    out[yy, x, 1] = gg * tr + haze[1] * (1 - tr)
                    out[yy, x, 2] = bb * tr + haze[2] * (1 - tr)
                ybuf = sy
            prev_top = top
            t += 0.35 + t * 0.0022
        # sky
        for yy in range(0, int(max(ybuf, 0))):
            e = (hor - yy) / f  # tan(elevation)
            el = math.atan(e)
            k = max(0.0, min(1.0, el / 1.2))
            k = k ** 0.55
            for c in range(3):
                out[yy, x, c] = sky_hor[c] * (1 - k) + sky_zen[c] * k


def far_colour(W: World):
    hf = W.far
    cell = W.fsize / hf.shape[0]
    n = normals(hf, cell)
    slope = np.degrees(np.arccos(np.clip(n[..., 1], 0, 1)))
    lay = np.array([srgb_to_lin(c) for c in LAYER_SRGB])
    rng = np.random.default_rng(3)
    forest = np.clip((1550 - hf) / 300, 0, 1) * np.clip((40 - slope) / 15, 0, 1) * np.clip(hf / 40, 0, 1)
    alb = lay[0][None, None, :] * np.ones(hf.shape + (3,))
    canopy = srgb_to_lin(CANOPY_SRGB) * (0.8 + 0.4 * rng.random(hf.shape))[..., None]
    alb = alb * (1 - forest[..., None] * 0.85) + canopy * forest[..., None] * 0.85
    rock = np.clip((slope - 33) / 10, 0, 1)
    alb = alb * (1 - rock[..., None]) + lay[2] * rock[..., None]
    snow = np.clip((hf - 1500) / 200, 0, 1) * np.clip((50 - slope) / 15, 0, 1)
    alb = alb * (1 - snow[..., None]) + lay[4] * snow[..., None]
    ndl = np.clip(n @ SUN, 0, 1)
    sh = _shadow(np.ascontiguousarray(hf), cell, SUN[0], SUN[1], SUN[2], 12000.0)
    col = alb * (SUN_COL * (ndl * sh)[..., None] + (0.55 + 0.45 * n[..., 1])[..., None] * SKY_AMB)
    col[hf <= 0.05] = WATER_DEEP
    return col


VIEWS = {
    # name: (x, z, height above terrain, heading deg (0 = south, 90 = east), pitch deg, fov deg)
    "vellhaven_south": (-470.0, 640.0, 30.0, 8.0, -3.0, 70.0),
    "pass_down": (-240.0, -2690.0, 40.0, 172.0, -10.0, 70.0),
    "lake_north": (300.0, 1900.0, 25.0, 175.0, 2.0, 75.0),
    "hofstetten_north": (2300.0, 300.0, 40.0, 182.0, -1.0, 70.0),
    "steinbogen": (1700.0, 300.0, 60.0, 155.0, -4.0, 65.0),
    "aerial_sw": (-3200.0, 3300.0, 900.0, 140.0, -17.0, 60.0),
}


def render_views(W: World, out: Path, names=None, scale=1.0):
    t0 = time.time()
    h, alb, flags, cell = surface(W, W.res2, with_canopy=True, with_buildings=True)
    col, _ = lit_colour(h, alb, flags, cell, shadow_res=1024)
    colf = far_colour(W)
    log(f"surface + light {time.time() - t0:.1f}s")
    ww, hh = int(1280 * scale), int(720 * scale)
    ss = 2
    haze = SKY_HOR * 0.95
    for name, (x, z, above, hd, pt, fov) in VIEWS.items():
        if names and name not in names:
            continue
        y = float(_bil(W.h2, W.mn, cell, x, z)) + above
        y = max(y, above)
        img = np.zeros((hh * ss, ww * ss, 3))
        _render(h, col, flags, W.mn, cell, W.far, colf, W.fmn, W.fsize / W.far.shape[0], x, y, z,
                math.radians(hd), math.radians(pt), math.radians(fov), ww * ss, hh * ss,
                SKY_HOR, SKY_ZEN, haze, 16000.0, srgb_to_lin(WALL_SRGB) * 1.6, img)
        img = img.reshape(hh, ss, ww, ss, 3).mean(axis=(1, 3))
        save(img, out / f"view_{name}.png")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--world", default=str(ROOT / "public" / "data" / "world"))
    ap.add_argument("--out", default=str(ROOT / "assets-src" / "previews" / "world"))
    ap.add_argument("--only", default="")
    ap.add_argument("--scale", type=float, default=1.0)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    W = World(Path(args.world))
    only = [s for s in args.only.split(",") if s]
    if not only or "top" in only:
        top_views(W, out)
    if not only or "crops" in only:
        placements_crop(W, out, "vellhaven", -1000.0, 380.0, 100.0, 900.0, 1.0)
        placements_crop(W, out, "pass", -1000.0, -2800.0, 900.0, -1000.0, 0.5)
        placements_crop(W, out, "steinbogen", 1500.0, -600.0, 2700.0, 200.0, 0.8)
    views = [s[5:] for s in only if s.startswith("view_")]
    if not only or "views" in only or views:
        render_views(W, out, views or None, args.scale)
    return 0


def all_previews(world_dir: Path, out: Path) -> None:
    sys.argv = [sys.argv[0], "--world", str(world_dir), "--out", str(out)]
    main()


if __name__ == "__main__":
    sys.exit(main())
