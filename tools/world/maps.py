"""Splat weights (8 layers), masks (forest, wetness, variation, vegetation allowed) and the
map image (map.webp) - architecture 5.3. All maps are 2048^2 over the core square (4 m texels)."""
from __future__ import annotations

import math

import numpy as np
from numba import njit
from PIL import Image, ImageDraw, ImageFilter
from scipy.ndimage import gaussian_filter, maximum_filter, binary_dilation, distance_transform_edt

import layout as L
from util import fbm_grid, grid_coords, make_perm, polygon_mask, smoothstep

RES = L.MAP_RES
CELL = L.CORE["size"] / RES  # 4 m
LAYERS = ["grass", "forest", "rock", "scree", "snow", "dirt", "beach", "field"]


# ----------------------------------------------------------------------------- flow accumulation


@njit(cache=True)
def flow_accumulation(h):
    """D8 flow accumulation (cells draining through each cell, including itself)."""
    n = h.shape[0]
    order = np.argsort(h.ravel())[::-1]
    acc = np.ones(n * n)
    for k in range(order.shape[0]):
        idx = order[k]
        j = idx // n
        i = idx % n
        hc = h[j, i]
        best = 0.0
        bj = -1
        bi = -1
        for dj in range(-1, 2):
            for di in range(-1, 2):
                if di == 0 and dj == 0:
                    continue
                jj = j + dj
                ii = i + di
                if jj < 0 or ii < 0 or jj >= n or ii >= n:
                    continue
                dist = 1.4142 if di != 0 and dj != 0 else 1.0
                drop = (hc - h[jj, ii]) / dist
                if drop > best:
                    best = drop
                    bj = jj
                    bi = ii
        if bj >= 0:
            acc[bj * n + bi] += acc[idx]
    return acc.reshape(n, n)


# ----------------------------------------------------------------------------- rasterised helpers


def road_distance_raster(edges, res: int = RES) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Distance (m) from each map texel centre to the nearest road centreline (within 60 m), the
    footprint half-width of that road and its kind index (0 asphalt.. 4 dirt, -1 none)."""
    segs = []
    kinds = {"asphalt": 0, "asphalt_old": 1, "cobble": 2, "gravel": 3, "dirt": 4}
    for e in edges:
        k = kinds[e.kind]
        for a in range(len(e.xz) - 1):
            segs.append((e.xz[a, 0], e.xz[a, 1], e.xz[a + 1, 0], e.xz[a + 1, 1], e.footprint, k))
    segs = np.array(segs, dtype=np.float64)
    xs = grid_coords(L.CORE["min"], L.CORE["size"], res)
    return _road_dist(segs, xs, 60.0)


@njit(cache=True)
def _road_dist(segs, xs, maxd):
    n = xs.shape[0]
    dx = xs[1] - xs[0]
    dist = np.full((n, n), 1e9)
    fw = np.zeros((n, n))
    kind = np.full((n, n), -1, dtype=np.int64)
    for k in range(segs.shape[0]):
        ax, az, bx, bz = segs[k, 0], segs[k, 1], segs[k, 2], segs[k, 3]
        i0 = max(0, int((min(ax, bx) - maxd - xs[0]) / dx))
        i1 = min(n - 1, int((max(ax, bx) + maxd - xs[0]) / dx) + 1)
        j0 = max(0, int((min(az, bz) - maxd - xs[0]) / dx))
        j1 = min(n - 1, int((max(az, bz) + maxd - xs[0]) / dx) + 1)
        sx = bx - ax
        sz = bz - az
        L2 = sx * sx + sz * sz
        for j in range(j0, j1 + 1):
            for i in range(i0, i1 + 1):
                px = xs[i]
                pz = xs[j]
                t = ((px - ax) * sx + (pz - az) * sz) / L2 if L2 > 0 else 0.0
                if t < 0:
                    t = 0.0
                elif t > 1:
                    t = 1.0
                d = math.sqrt((px - ax - t * sx) ** 2 + (pz - az - t * sz) ** 2)
                # keep the road whose footprint edge is nearest (overlaps resolve to the wider one)
                if d - segs[k, 4] < dist[j, i] - fw[j, i]:
                    dist[j, i] = d
                    fw[j, i] = segs[k, 4]
                    kind[j, i] = int(segs[k, 5])
    return dist, fw, kind


def river_distance_raster(river_pts: np.ndarray, res: int = RES) -> tuple[np.ndarray, np.ndarray]:
    xs = grid_coords(L.CORE["min"], L.CORE["size"], res)
    return _river_dist(river_pts, xs, 80.0)


@njit(cache=True)
def _river_dist(rp, xs, maxd):
    n = xs.shape[0]
    dx = xs[1] - xs[0]
    dist = np.full((n, n), 1e9)
    hw = np.zeros((n, n))
    for k in range(rp.shape[0] - 1):
        ax, az, bx, bz = rp[k, 0], rp[k, 2], rp[k + 1, 0], rp[k + 1, 2]
        wa, wb = rp[k, 3], rp[k + 1, 3]
        i0 = max(0, int((min(ax, bx) - maxd - xs[0]) / dx))
        i1 = min(n - 1, int((max(ax, bx) + maxd - xs[0]) / dx) + 1)
        j0 = max(0, int((min(az, bz) - maxd - xs[0]) / dx))
        j1 = min(n - 1, int((max(az, bz) + maxd - xs[0]) / dx) + 1)
        sx = bx - ax
        sz = bz - az
        L2 = sx * sx + sz * sz
        for j in range(j0, j1 + 1):
            for i in range(i0, i1 + 1):
                px = xs[i]
                pz = xs[j]
                t = ((px - ax) * sx + (pz - az) * sz) / L2 if L2 > 0 else 0.0
                if t < 0:
                    t = 0.0
                elif t > 1:
                    t = 1.0
                d = math.sqrt((px - ax - t * sx) ** 2 + (pz - az - t * sz) ** 2)
                if d < dist[j, i]:
                    dist[j, i] = d
                    hw[j, i] = 0.5 * (wa + t * (wb - wa))
    return dist, hw


def footprint_mask(items, cat, res: int = RES, margin: float = 2.0) -> np.ndarray:
    """Rasterise building/prop footprints (rotated rectangles from catalog sizes) + margin."""
    xs = grid_coords(L.CORE["min"], L.CORE["size"], res)
    rects = []
    for it in items:
        c = cat[it["asset"]]
        if c["category"] not in ("building", "prop", "bridge", "boat"):
            continue
        w, _, d = c["size"]
        sc = it.get("scale", 1.0)
        rects.append((it["x"], it["z"], w * sc / 2 + margin, d * sc / 2 + margin, it["rotY"]))
    if not rects:
        return np.zeros((res, res), dtype=bool)
    return _rects(np.array(rects), xs)


@njit(cache=True)
def _rects(rects, xs):
    n = xs.shape[0]
    dx = xs[1] - xs[0]
    out = np.zeros((n, n), dtype=np.bool_)
    for k in range(rects.shape[0]):
        cx, cz, hw, hd, rot = rects[k, 0], rects[k, 1], rects[k, 2], rects[k, 3], rects[k, 4]
        c = math.cos(rot)
        s = math.sin(rot)
        r = math.sqrt(hw * hw + hd * hd)
        i0 = max(0, int((cx - r - xs[0]) / dx))
        i1 = min(n - 1, int((cx + r - xs[0]) / dx) + 1)
        j0 = max(0, int((cz - r - xs[0]) / dx))
        j1 = min(n - 1, int((cz + r - xs[0]) / dx) + 1)
        for j in range(j0, j1 + 1):
            for i in range(i0, i1 + 1):
                px = xs[i] - cx
                pz = xs[j] - cz
                lx = px * c - pz * s
                lz = px * s + pz * c
                if abs(lx) <= hw and abs(lz) <= hd:
                    out[j, i] = True
    return out


# ----------------------------------------------------------------------------- fields (Hofstetten patchwork)


def field_polygons(seed: int, edges) -> list[list[tuple[float, float]]]:
    """Patchwork of fields on the Hofstetten basin floor: strips oriented along the valley,
    split irregularly; skipped where roads/river/buildings sit (handled by the caller's masks)."""
    rng = np.random.default_rng(seed)
    polys = []
    # basin floor band along the valley axis
    for zc in np.arange(-2450, -500, 150.0):
        x = 1950.0 + rng.uniform(-40, 40)
        while x < 3100:
            w = rng.uniform(70, 160)
            h = rng.uniform(110, 160)
            ang = rng.uniform(-0.12, 0.12)
            cx, cz = x + w / 2, zc + rng.uniform(-15, 15)
            c, s = math.cos(ang), math.sin(ang)
            pts = []
            for lx, lz in ((-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)):
                pts.append((cx + lx * c - lz * s, cz + lx * s + lz * c))
            if rng.random() < 0.8:
                polys.append(pts)
            x += w + rng.uniform(6, 14)
    return polys


# ----------------------------------------------------------------------------- main


def build_maps(h_core: np.ndarray, edges, river_pts: np.ndarray, items: list, cat: dict, seed: int,
               regions: list, quick: bool = False) -> dict:
    """Returns dict with splat0, splat1, masks (uint8 RGBA 2048^2), map image and diagnostics."""
    f = h_core.shape[0] // RES
    h = h_core.reshape(RES, f, RES, f).mean(axis=(1, 3))
    xs = grid_coords(L.CORE["min"], L.CORE["size"], RES)
    X, Z = np.meshgrid(xs, xs)
    gz, gx = np.gradient(h, CELL)
    slope = np.degrees(np.arctan(np.hypot(gx, gz)))
    # curvature (laplacian of smoothed height): positive = hollow/concave
    hs = gaussian_filter(h, 2.0)
    lap = (np.roll(hs, 1, 0) + np.roll(hs, -1, 0) + np.roll(hs, 1, 1) + np.roll(hs, -1, 1) - 4 * hs) / (CELL * CELL)
    acc = flow_accumulation(h)
    flow = np.clip(np.log10(acc) / 4.0, 0, 1)  # 1 = 10^4 cells (16 ha) drain here
    north = -gz / np.maximum(np.hypot(gx, gz), 1e-6)  # +1 where the slope faces north (descends to -z)
    aspect_n = np.clip(gz * 0 + (-gz) / np.maximum(np.hypot(gx, gz), 1e-6), -1, 1)
    perm = make_perm(seed + 11)
    n1 = fbm_grid(xs, xs, perm, 300.0, 4, 2.0, 0.5, 40.0, 200.0)
    n2 = fbm_grid(xs, xs, make_perm(seed + 12), 1400.0, 3, 2.0, 0.5, 0.0, 1.0)
    n3 = fbm_grid(xs, xs, make_perm(seed + 13), 60.0, 3, 2.0, 0.5, 0.0, 1.0)

    # roads, river, buildings
    rd, rfw, rkind = road_distance_raster(edges)
    on_road = rd <= rfw
    riv_d, riv_hw = river_distance_raster(river_pts)
    in_river = riv_d <= riv_hw + 1.0
    fp = footprint_mask(items, cat, margin=2.5)
    water = (h < 0.15) | in_river

    # region masks
    reg = {rid: gaussian_filter(polygon_mask(poly, xs, xs).astype(np.float64), 7.0) for rid, _, poly in regions}

    # fields
    fpolys = field_polygons(seed + 5, edges)
    field = np.zeros((RES, RES), dtype=bool)
    for p in fpolys:
        field |= polygon_mask(p, xs, xs)
    field &= (slope < 9) & (h > 100) & ~water & ~on_road & (rd > rfw + 3) & (riv_d > riv_hw + 12) & ~fp
    field &= reg["hofstetten"] > 0.5
    field_soft = gaussian_filter(field.astype(np.float64), 0.7)

    # ---------------------------------------------------------------- weights (float, then normalised)
    W = {k: np.zeros((RES, RES)) for k in LAYERS}
    rock = smoothstep(33.0, 43.0, slope + n1 * 4.0)
    rock = np.maximum(rock, smoothstep(30.0, 38.0, slope) * smoothstep(1500, 1800, h))
    # lake bed: steep underwater slopes are rock
    rock = np.where(h < -1.0, smoothstep(20, 35, slope), rock)
    # Road cut and fill banks (32-40 deg) are grassed, as on real alpine roads, not bare rock; high up they stay rock.
    banks = smoothstep(rfw + 36.0, rfw + 12.0, rd) * smoothstep(1750.0, 1450.0, h)
    rock *= 1.0 - 0.9 * banks
    rock_d = maximum_filter(rock, size=9)
    scree = smoothstep(18.0, 28.0, slope) * (1 - rock) * smoothstep(700, 1100, h) * np.clip(rock_d * 1.6, 0, 1)
    scree += 0.5 * smoothstep(1700, 2000, h) * (1 - rock) * smoothstep(12, 22, slope)
    scree = np.clip(scree * (0.7 + 0.6 * smoothstep(-0.2, 0.3, n1)), 0, 1)
    # snow: above ~1450 m plus shaded hollows above ~750 m; slides off steep slopes
    snowline = 1450.0 + 120.0 * n2 + 80.0 * n1
    snow = smoothstep(snowline - 120, snowline + 80, h)
    hollow = smoothstep(0.0005, 0.004, lap) * smoothstep(0.1, 0.8, aspect_n) * smoothstep(750, 950, h)
    snow = np.maximum(snow, hollow * smoothstep(0.1, 0.5, n3 + 0.2 * n1))
    snow *= 1 - smoothstep(42.0, 55.0, slope)
    beach = smoothstep(2.4, 1.2, h) * smoothstep(14.0, 8.0, slope) * (h > -4.0)
    beach = np.maximum(beach, (h < 0.15) & (h > -6.0) & (slope < 20))
    beach *= 1 - reg["vellhaven"] * 0.6
    dirt = np.zeros((RES, RES))
    # dirt along farm tracks and gravel/dirt roads, field edges, village yards, riverbanks
    dirt += np.where(rkind >= 3, smoothstep(rfw + 3.0, rfw + 0.5, rd), 0.0) * 0.7
    fe = binary_dilation(field, iterations=2) & ~field
    dirt += fe * 0.6
    dirt += (riv_d < riv_hw + 4) * 0.6 * (~water)
    dirt += binary_dilation(fp, iterations=1) * 0.5
    dirt += 0.25 * smoothstep(0.55, 0.9, flow) * (1 - rock)
    dirt = np.clip(dirt, 0, 1)

    # ---------------------------------------------------------------- forest density (R)
    treeline = 1520.0 + 60 * n2
    forest = smoothstep(treeline + 40, treeline - 180, h) * smoothstep(-0.5, 3.0, h)
    patches = smoothstep(-0.25, 0.25, n2 * 0.8 + n1 * 0.6 + 0.05)
    base = 0.35 + 0.65 * patches
    mw = reg["mirrenwald"]
    base = base + (np.maximum(base, 0.80 + 0.2 * smoothstep(-0.3, 0.3, n1)) - base) * mw
    # Sonnhang meadows: mostly open, forest only in gullies and the upper slopes
    son = reg["sonnhang"]
    son_b = base * (0.15 + 0.85 * smoothstep(0.35, 0.75, flow + 0.25 * n1)) * (0.4 + 0.6 * smoothstep(650, 900, h))
    base = base + (son_b - base) * son
    # village and Hofstetten floor are open
    base = base * (1 - 0.88 * reg["vellhaven"])
    hof_floor = reg["hofstetten"] * smoothstep(13.0, 8.0, slope) * smoothstep(380.0, 300.0, h)
    base = base * (1 - 0.92 * hof_floor)
    forest = forest * base * (1 - rock) * (1 - 0.8 * scree) * (1 - snow)
    forest *= smoothstep(48.0, 36.0, slope)
    forest *= 1 - field_soft
    # clear around roads and buildings (vegetation scatter also respects A)
    forest *= smoothstep(rfw + 2.0, rfw + 9.0, rd)
    forest *= ~fp
    forest *= ~water
    forest = np.clip(forest, 0, 1)

    # ---------------------------------------------------------------- final weights
    W["rock"] = rock
    W["scree"] = scree * (1 - rock)
    W["snow"] = snow * (1 - 0.6 * rock)
    W["beach"] = beach * (1 - rock)
    W["field"] = field_soft * (1 - rock)
    W["dirt"] = dirt * (1 - rock) * (1 - field_soft) * (1 - snow)
    W["forest"] = smoothstep(0.25, 0.7, forest) * (1 - rock) * (1 - snow) * (1 - W["beach"])
    rem = np.clip(1.0 - (W["rock"] + W["scree"] + W["snow"] + W["beach"] + W["field"] + W["dirt"] + W["forest"]), 0, 1)
    W["grass"] = rem + 0.02
    stack = np.stack([W[k] for k in LAYERS], axis=0)
    stack = np.clip(stack, 0, None)
    stack /= stack.sum(axis=0, keepdims=True)
    q = _quantize_weights(stack)
    splat0 = np.ascontiguousarray(np.moveaxis(q[0:4], 0, -1))
    splat1 = np.ascontiguousarray(np.moveaxis(q[4:8], 0, -1))

    # ---------------------------------------------------------------- masks
    wet = np.clip(0.75 * flow + 0.5 * smoothstep(8.0, 0.0, riv_d - riv_hw) + 0.4 * smoothstep(3.0, 0.2, h), 0, 1)
    var = np.clip(0.5 + 0.5 * (0.7 * n2 + 0.3 * n1), 0, 1)
    allowed = ~(water | (rd <= rfw + 1.5) | fp | field | (h < 0.4))
    # village yards: allowed only where forest density is meaningful (gardens get ground cover)
    masks = np.stack([forest, wet, var, allowed.astype(np.float64)], axis=-1)
    masks = np.clip(np.round(masks * 255), 0, 255).astype(np.uint8)
    masks[..., 3] = np.where(allowed, 255, 0)

    return dict(splat0=splat0, splat1=splat1, masks=masks, h=h, slope=slope, forest=forest, water=water,
                field=field, fpolys=fpolys, rd=rd, rfw=rfw, rkind=rkind, riv_d=riv_d, riv_hw=riv_hw, flow=flow,
                weights=stack)


def _quantize_weights(stack: np.ndarray) -> np.ndarray:
    """Quantise normalised weights to uint8 so that every texel sums to exactly 255."""
    v = stack * 255.0
    q = np.floor(v).astype(np.int32)
    rem = 255 - q.sum(axis=0)
    frac = v - q
    order = np.argsort(-frac, axis=0)
    for k in range(stack.shape[0]):
        idx = order[k]
        add = (rem > k).astype(np.int32)
        np.put_along_axis(q, idx[None], np.take_along_axis(q, idx[None], 0) + add[None], 0)
    return np.clip(q, 0, 255).astype(np.uint8)


# ----------------------------------------------------------------------------- map image


HYPSO = [(-100, (74, 122, 168)), (0, (128, 160, 104)), (120, (150, 172, 112)), (400, (176, 182, 128)),
         (800, (186, 176, 136)), (1200, (176, 160, 140)), (1500, (170, 164, 158)), (1800, (222, 222, 220)),
         (2400, (248, 248, 248))]


def map_image(m: dict, edges, river_pts: np.ndarray, out_path) -> Image.Image:
    h = m["h"]
    # hillshade from the north-west
    hs = gaussian_filter(h, 1.0)
    gz, gx = np.gradient(hs, CELL)
    nx_, ny_, nz_ = -gx, np.ones_like(gx), -gz
    ln = np.sqrt(nx_ ** 2 + ny_ ** 2 + nz_ ** 2)
    lx, ly, lz = -0.55, 0.65, -0.52
    ll = math.sqrt(lx * lx + ly * ly + lz * lz)
    shade = (nx_ * lx + ny_ * ly + nz_ * lz) / (ln * ll)
    shade = np.clip(shade, 0, 1)
    hv = np.array([p[0] for p in HYPSO], dtype=np.float64)
    cols = np.array([p[1] for p in HYPSO], dtype=np.float64)
    tint = np.stack([np.interp(h, hv, cols[:, c]) for c in range(3)], axis=-1)
    # forest tint
    f = m["forest"][..., None]
    tint = tint * (1 - 0.45 * f) + np.array([70, 104, 64]) * 0.45 * f
    fl = m["field"][..., None]
    tint = tint * (1 - 0.5 * fl) + np.array([196, 186, 120]) * 0.5 * fl
    img = tint * (0.55 + 0.65 * shade[..., None])
    # water with depth tint
    water = m["water"]
    depth = np.clip(-h / 60.0, 0, 1)[..., None]
    wcol = np.array([120, 170, 205]) * (1 - depth) + np.array([58, 104, 150]) * depth
    img = np.where(water[..., None], wcol, img)
    img = np.clip(img, 0, 255).astype(np.uint8)
    im = Image.fromarray(img, "RGB")
    # roads, drawn at 2x then downsampled
    S = 2
    big = im.resize((RES * S, RES * S), Image.BILINEAR)
    dr = ImageDraw.Draw(big)

    def to_px(x, z):
        return ((x - L.CORE["min"]) / CELL * S, (z - L.CORE["min"]) / CELL * S)

    order = {"dirt": 0, "gravel": 1, "cobble": 2, "asphalt_old": 3, "asphalt": 4}
    style = {"asphalt": ((88, 76, 66), (252, 248, 238), 9, 5), "asphalt_old": ((88, 76, 66), (240, 232, 214), 8, 4),
             "cobble": ((100, 86, 72), (236, 226, 206), 7, 4), "gravel": ((120, 100, 70), (226, 210, 168), 6, 3),
             "dirt": ((130, 108, 78), (206, 184, 140), 5, 2)}
    # river
    rp = [to_px(p[0], p[2]) for p in river_pts]
    dr.line(rp, fill=(110, 160, 200), width=5, joint="curve")
    for e in sorted(edges, key=lambda e: order[e.kind]):
        pts = [to_px(x, z) for x, z in e.xz[::2]]
        dr.line(pts, fill=style[e.kind][0], width=style[e.kind][2], joint="curve")
    for e in sorted(edges, key=lambda e: order[e.kind]):
        pts = [to_px(x, z) for x, z in e.xz[::2]]
        dr.line(pts, fill=style[e.kind][1], width=style[e.kind][3], joint="curve")
    im = big.resize((RES, RES), Image.LANCZOS)
    im.save(out_path, "WEBP", quality=88, method=6)
    return im
