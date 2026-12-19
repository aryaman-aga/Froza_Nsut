"""Terrain: designed macro shape (layout.py), fBm + ridged noise, hydraulic + thermal erosion,
river channel, building pads, road carving support and the far backdrop.

Heights are metres (float64 while building). The core grid is 4096^2 at 2 m; macro work runs at
1024^2 (8 m) and erosion at 2048^2 (4 m).
"""
from __future__ import annotations

import math
import time

import numpy as np
from numba import njit

import layout as L
from util import (bilinear1, grid_coords, interp_vertex, make_perm, polygon_sdf_grid, polyline_field,
                  resample, ridged_grid, fbm_grid, smin1, smoothstep, box_down)

CORE_MIN = float(L.CORE["min"])
CORE_SIZE = float(L.CORE["size"])


def log(msg: str) -> None:
    print(f"[terrain {time.strftime('%H:%M:%S')}] {msg}", flush=True)


# ----------------------------------------------------------------------------- macro shape


@njit(cache=True)
def _block_base(xs, zs, pts, dflt_h, dflt_r):
    nz, nx = zs.shape[0], xs.shape[0]
    out = np.empty((nz, nx))
    for j in range(nz):
        for i in range(nx):
            x, z = xs[i], zs[j]
            # default weight decays slowly so the far field is the default height
            num = dflt_h * 0.02
            den = 0.02
            for k in range(pts.shape[0]):
                dx = x - pts[k, 0]
                dz = z - pts[k, 1]
                w = math.exp(-(dx * dx + dz * dz) / (2 * pts[k, 3] * pts[k, 3]))
                num += w * pts[k, 2]
                den += w
            out[j, i] = num / den
    return out


@njit(cache=True)
def _peaks(xs, zs, base, peaks):
    nz, nx = zs.shape[0], xs.shape[0]
    out = base.copy()
    for k in range(peaks.shape[0]):
        px, pz, ph, pr = peaks[k, 0], peaks[k, 1], peaks[k, 2], peaks[k, 3]
        for j in range(nz):
            dz = zs[j] - pz
            if abs(dz) > pr * 2.6:
                continue
            for i in range(nx):
                dx = xs[i] - px
                d = math.sqrt(dx * dx + dz * dz) / pr
                if d > 2.6:
                    continue
                # concave cone with a rounded top
                shape = math.exp(-(d ** 1.35) * 2.2)
                cand = ph * shape + out[j, i] * (1 - shape)
                if cand > out[j, i]:
                    out[j, i] = cand
    return out


@njit(cache=True)
def _valley_height(dist, pos, side, floor, hw, a, b):
    nz, nx = dist.shape
    out = np.full((nz, nx), 1e9)
    for j in range(nz):
        for i in range(nx):
            d = dist[j, i]
            if d >= 1e8:
                continue
            p = pos[j, i]
            f = interp_vertex(floor, p)
            w = interp_vertex(hw, p)
            aa = interp_vertex(a, p)
            bb = interp_vertex(b, p)
            t = d - w
            if t < 0:
                # gently dished floor
                out[j, i] = f + 0.02 * (d * d) / max(w, 1.0)
            else:
                out[j, i] = f + 0.02 * w + aa * t + bb * t * t
    return out


@njit(cache=True)
def _lake_height(sdf, zs, xs, north, south, cx, cz, max_depth, hx0, hx1, hz, hdepth):
    nz, nx = sdf.shape
    out = np.empty((nz, nx))
    for j in range(nz):
        z = zs[j]
        for i in range(nx):
            dxc = xs[i] - cx
            dzc = z - cz
            r = math.sqrt(dxc * dxc + dzc * dzc) + 1.0
            f = (dzc / r + 0.30) / 0.75
            if f < 0:
                f = 0.0
            elif f > 1:
                f = 1.0
            f = f * f * (3 - 2 * f)
            a = north[0] * (1 - f) + south[0] * f
            b = north[1] * (1 - f) + south[1] * f
            d = sdf[j, i]
            if d >= 0:
                out[j, i] = a * d + b * d * d
            else:
                di = -d
                # bed: shelf near the shore (steeper on the south side), deep middle
                shelf = 0.06 * (1 - f) + 0.55 * f
                dep = min(max_depth, shelf * di + max_depth * (1 - math.exp(-di / 420.0)) * 0.9)
                x = xs[i]
                if hx0 <= x <= hx1 and z > hz - 60 and di < 60:
                    dep = max(dep, hdepth)  # harbour basin: quay with deep water at the edge
                out[j, i] = -dep
    return out


def macro_grid(xs: np.ndarray, zs: np.ndarray, with_valleys: bool = True) -> np.ndarray:
    """Designed macro terrain on the grid xs (columns) x zs (rows)."""
    bp = np.array(L.BLOCK_POINTS, dtype=np.float64)
    base = _block_base(xs, zs, bp, L.BLOCK_DEFAULT[0], L.BLOCK_DEFAULT[1])
    pk = np.array(L.PEAKS, dtype=np.float64)
    h = _peaks(xs, zs, base, pk)
    if not with_valleys:
        return h
    sdf = lake_sdf(xs, zs)
    hb = L.HARBOUR
    hl = _lake_height(sdf, zs, xs, np.array(L.SHORE_NORTH), np.array(L.SHORE_SOUTH), L.LAKE_CENTRE[0],
                      L.LAKE_CENTRE[1], L.LAKE_MAX_DEPTH, hb["x0"], hb["x1"], hb["quay_z"], hb["depth"])
    feats = [hl]
    for name, v in L.VALLEYS.items():
        v = np.array(v, dtype=np.float64)
        dist, pos, side = polyline_field(v[:, :2].copy(), xs, zs, 3000.0)
        feats.append(_valley_height(dist, pos, side, v[:, 2].copy(), v[:, 3].copy(), v[:, 4].copy(), v[:, 5].copy()))
    out = _smin_stack(h, np.stack(feats), 36.0)
    # village plateau (Vellhaven): gentle designed slope rising north from the quay
    X, Z = np.meshgrid(xs, zs)
    vx, vz, rx, rz = L.VILLAGE_PLATEAU["x"], L.VILLAGE_PLATEAU["z"], L.VILLAGE_PLATEAU["rx"], L.VILLAGE_PLATEAU["rz"]
    er = np.sqrt(((X - vx) / rx) ** 2 + ((Z - vz) / rz) ** 2)
    w = smoothstep(1.0, 0.55, er) * (sdf > 0)
    yv = L.VILLAGE_PLATEAU["y0"] + L.VILLAGE_PLATEAU["grade"] * np.maximum(0.0, L.VILLAGE_PLATEAU["z0"] - Z)
    out = out + w * (yv - out)
    # island
    out = _island(out, xs, zs)
    from scipy.ndimage import gaussian_filter
    sig = 24.0 / (xs[1] - xs[0])
    if sig >= 0.5:
        out = gaussian_filter(out, sig)
    return out


def lake_sdf(xs, zs) -> np.ndarray:
    """Signed distance to the shoreline (negative in the lake), perturbed by noise for natural bays."""
    lake = np.array(L.LAKE, dtype=np.float64)
    sdf = polygon_sdf_grid(lake, xs, zs)
    perm = make_perm(L.SEED + 99)
    n = fbm_grid(xs, zs, perm, 380.0, 3, 2.1, 0.5, 60.0, 500.0)
    # keep the harbour quay and the village shore regular
    X, Z = np.meshgrid(xs, zs)
    calm = 1.0 - np.exp(-(((X + 500) / 260.0) ** 2 + ((Z - 800) / 120.0) ** 2))
    return sdf + 38.0 * n * calm * np.exp(-np.abs(sdf) / 300.0)


def land_floor(h: np.ndarray, xs, zs, sdf_coarse: np.ndarray, xs_coarse) -> np.ndarray:
    """Outside the lake no land sits below +0.6 m (no stray ponds); inside it the bed stays below 0."""
    from scipy.ndimage import map_coordinates
    f = (xs - xs_coarse[0]) / (xs_coarse[1] - xs_coarse[0])
    J, I = np.meshgrid(f, f, indexing="ij")
    sd = map_coordinates(sdf_coarse, [J, I], order=1, mode="nearest")
    floor = np.where(sd > 3.0, 0.6 + np.minimum(sd - 3.0, 30.0) * 0.02, -1e9)
    out = np.maximum(h, floor)
    # the lake bed (well inside) never pokes above the surface except the island
    I_ = L.ISLAND
    X, Z = np.meshgrid(xs - I_["x"], zs - I_["z"])
    near_island = (X / (I_["rx"] + 60)) ** 2 + (Z / (I_["rz"] + 60)) ** 2 < 1.0
    ceil = np.where((sd < -12.0) & ~near_island, -0.8, 1e9)
    return np.minimum(out, ceil)


@njit(cache=True)
def _smin_stack(h, feats, k):
    out = h.copy()
    nz, nx = h.shape
    for f in range(feats.shape[0]):
        for j in range(nz):
            for i in range(nx):
                out[j, i] = smin1(out[j, i], feats[f, j, i], k)
    return out


def _island(h, xs, zs):
    I = L.ISLAND
    X, Z = np.meshgrid(xs - I["x"], zs - I["z"])
    c, s = math.cos(I["rot"]), math.sin(I["rot"])
    u = (X * c + Z * s) / I["rx"]
    v = (-X * s + Z * c) / I["rz"]
    r = np.sqrt(u * u + v * v)
    # rises from the lake bed to ~height with a rounded top; shoreline near r = 1
    isl = I["height"] * (1.0 - r ** 1.6) + 2.0 * (1 - r)
    isl = np.where(r < 1.0, isl, -6.0 * (r - 1.0) * 12.0)
    return np.maximum(h, isl)


# ----------------------------------------------------------------------------- noise detail


def add_noise(h: np.ndarray, xs: np.ndarray, zs: np.ndarray, road_atten: np.ndarray | None, seed: int,
              finest: float) -> np.ndarray:
    """Mountain ridged noise + hill fBm, amplitude by altitude/relief, attenuated near roads,
    in the village and on the lake bed. `finest` = shortest wavelength to add (m)."""
    perm = make_perm(seed)
    perm2 = make_perm(seed + 1)
    oct_r = max(1, int(math.log2(2600.0 / finest)) + 1)
    oct_f = max(1, int(math.log2(1100.0 / finest)) + 1)
    r = ridged_grid(xs, zs, perm, 2600.0, oct_r, 2.03, 0.5, 260.0, 1900.0)
    f = fbm_grid(xs, zs, perm2, 1100.0, oct_f, 2.01, 0.5, 180.0, 1500.0)
    hi = smoothstep(250.0, 1300.0, h)              # mountain weight
    lo = 1.0 - hi
    amp_r = 420.0 * hi ** 1.2
    amp_f = 18.0 + 55.0 * lo * smoothstep(40.0, 260.0, h) + 60.0 * hi
    # calmer near the lake and in the village
    X, Z = np.meshgrid(xs, zs)
    vill = np.exp(-(((X + 470) / 650.0) ** 2 + ((Z - 640) / 330.0) ** 2))
    calm = (1.0 - 0.85 * vill) * smoothstep(-5.0, 25.0, h)
    n = (r - 0.55) * amp_r + f * amp_f * calm
    if road_atten is not None:
        n *= road_atten
    out = h + n * np.where(h < 0, 0.15, 1.0)
    return out


def fine_detail(h: np.ndarray, xs: np.ndarray, zs: np.ndarray, road_atten: np.ndarray | None, seed: int) -> np.ndarray:
    perm = make_perm(seed + 7)
    f = fbm_grid(xs, zs, perm, 90.0, 4, 2.1, 0.5, 15.0, 120.0)
    gz, gx = np.gradient(h, xs[1] - xs[0])
    slope = np.hypot(gx, gz)
    amp = 0.6 + 3.0 * np.clip(slope, 0, 1.2) + 1.5 * smoothstep(600, 1500, h)
    amp *= smoothstep(-2.0, 6.0, h) * 0.9 + 0.1
    if road_atten is not None:
        amp *= road_atten
    return h + f * amp


# ----------------------------------------------------------------------------- erosion


@njit(cache=True)
def _erode_droplets(h, n_drops, seed, cell, inertia, capacity, min_cap, erode, deposit, evap, gravity,
                    max_steps, radius, protect):
    """Particle-based hydraulic erosion (after H. Beyer 2015). h in metres, cell in metres.
    Heights are handled in cell units internally (so slopes are true tangents).
    protect: per-cell factor 0..1 scaling erosion/deposition (0 = untouched)."""
    n = h.shape[0]
    np.random.seed(seed)
    # brush weights
    r = radius
    bw = []
    bo = []
    tot = 0.0
    for dj in range(-r, r + 1):
        for di in range(-r, r + 1):
            d = math.sqrt(di * di + dj * dj)
            if d <= r:
                w = 1 - d / r
                bw.append(w)
                bo.append((dj, di))
                tot += w
    nb = len(bw)
    bwa = np.empty(nb)
    boj = np.empty(nb, dtype=np.int64)
    boi = np.empty(nb, dtype=np.int64)
    for k in range(nb):
        bwa[k] = bw[k] / tot
        boj[k] = bo[k][0]
        boi[k] = bo[k][1]
    inv = 1.0 / cell
    for _ in range(n_drops):
        x = np.random.random() * (n - 3) + 1
        y = np.random.random() * (n - 3) + 1
        dx = 0.0
        dy = 0.0
        speed = 1.0
        water = 1.0
        sed = 0.0
        for step in range(max_steps):
            ix = int(x)
            iy = int(y)
            fx = x - ix
            fy = y - iy
            h00 = h[iy, ix] * inv
            h10 = h[iy, ix + 1] * inv
            h01 = h[iy + 1, ix] * inv
            h11 = h[iy + 1, ix + 1] * inv
            gx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy
            gy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx
            hcur = h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy
            dx = dx * inertia - gx * (1 - inertia)
            dy = dy * inertia - gy * (1 - inertia)
            ln = math.sqrt(dx * dx + dy * dy)
            if ln < 1e-9:
                break
            dx /= ln
            dy /= ln
            nx_ = x + dx
            ny_ = y + dy
            if nx_ < 1 or ny_ < 1 or nx_ >= n - 2 or ny_ >= n - 2:
                break
            jx = int(nx_)
            jy = int(ny_)
            gfx = nx_ - jx
            gfy = ny_ - jy
            hnew = (h[jy, jx] * (1 - gfx) * (1 - gfy) + h[jy, jx + 1] * gfx * (1 - gfy)
                    + h[jy + 1, jx] * (1 - gfx) * gfy + h[jy + 1, jx + 1] * gfx * gfy) * inv
            dh = hnew - hcur
            cap = max(-dh * speed * water * capacity, min_cap)
            pf = protect[iy, ix]
            if sed > cap or dh > 0:
                amt = min(dh, sed) if dh > 0 else (sed - cap) * deposit
                amt *= pf
                sed -= amt
                # deposit bilinearly
                h[iy, ix] += amt * (1 - fx) * (1 - fy) * cell
                h[iy, ix + 1] += amt * fx * (1 - fy) * cell
                h[iy + 1, ix] += amt * (1 - fx) * fy * cell
                h[iy + 1, ix + 1] += amt * fx * fy * cell
            else:
                amt = min((cap - sed) * erode, -dh) * pf
                for k in range(nb):
                    jj = iy + boj[k]
                    ii = ix + boi[k]
                    if jj < 0 or ii < 0 or jj >= n or ii >= n:
                        continue
                    w = amt * bwa[k]
                    cur = h[jj, ii] * inv
                    if cur < w:
                        w = cur if cur > 0 else w
                    h[jj, ii] -= w * cell
                sed += amt
            speed = math.sqrt(max(0.0, speed * speed + dh * gravity))
            water *= (1 - evap)
            x = nx_
            y = ny_
    return h


@njit(cache=True)
def _thermal(h, iters, talus, rate, protect):
    """Thermal (talus) erosion: move material downhill where slope (rise per cell) > talus."""
    n = h.shape[0]
    for _ in range(iters):
        d = np.zeros_like(h)
        for j in range(1, n - 1):
            for i in range(1, n - 1):
                hc = h[j, i]
                maxd = 0.0
                tot = 0.0
                for dj in range(-1, 2):
                    for di in range(-1, 2):
                        if di == 0 and dj == 0:
                            continue
                        dist = 1.4142 if di != 0 and dj != 0 else 1.0
                        dd = (hc - h[j + dj, i + di]) / dist
                        if dd > talus:
                            tot += dd - talus
                            if dd > maxd:
                                maxd = dd
                if tot <= 0:
                    continue
                mv = rate * (maxd - talus) * 0.5 * protect[j, i]
                for dj in range(-1, 2):
                    for di in range(-1, 2):
                        if di == 0 and dj == 0:
                            continue
                        dist = 1.4142 if di != 0 and dj != 0 else 1.0
                        dd = (hc - h[j + dj, i + di]) / dist
                        if dd > talus:
                            f = mv * (dd - talus) / tot
                            d[j, i] -= f
                            d[j + dj, i + di] += f
        h += d
    return h


def erode(h: np.ndarray, cell: float, n_drops: int, protect: np.ndarray, seed: int) -> np.ndarray:
    t0 = time.time()
    h = h.copy()
    _erode_droplets(h, n_drops, seed, cell, 0.06, 5.0, 0.005, 0.35, 0.25, 0.015, 6.0, 70, 3, protect)
    log(f"droplet erosion {n_drops} drops on {h.shape[0]}^2: {time.time() - t0:.1f}s")
    t0 = time.time()
    # talus ~ 38 degrees for loose material (per cell rise = tan * cell)
    _thermal(h, 6, math.tan(math.radians(40)) * cell, 0.5, protect)
    log(f"thermal erosion: {time.time() - t0:.1f}s")
    return h


# ----------------------------------------------------------------------------- cliffs (rock bands)


def cliff_bands(h: np.ndarray, xs, zs, seed: int, strength: float = 0.55) -> np.ndarray:
    """Terrace steep high slopes into rock bands (strata), masked by noise."""
    perm = make_perm(seed + 3)
    m = fbm_grid(xs, zs, perm, 700.0, 3, 2.0, 0.5, 0.0, 1.0)
    gz, gx = np.gradient(h, xs[1] - xs[0])
    slope = np.hypot(gx, gz)
    band = 38.0
    t = h / band
    frac = t - np.floor(t)
    # terrace curve: flat-ish benches and steep risers
    terr = (np.floor(t) + smoothstep(0.55, 1.0, frac)) * band
    w = strength * smoothstep(0.55, 1.1, slope) * smoothstep(500, 900, h) * smoothstep(-0.1, 0.35, m)
    return h + (terr - h) * w


# ----------------------------------------------------------------------------- river


def carve_river(h: np.ndarray, xs, zs, river_pts: np.ndarray) -> np.ndarray:
    """river_pts: (n, 4) x, ySurface, z, width. Carves the channel (bed 1.2-2 m below the surface,
    banks at ~30 degrees) and keeps banks above water."""
    return _carve_river(h, xs, zs, river_pts)


@njit(cache=True)
def _carve_river(h, xs, zs, rp):
    nz, nx = h.shape
    dx = xs[1] - xs[0]
    out = h.copy()
    for k in range(rp.shape[0] - 1):
        ax, ay, az, aw = rp[k, 0], rp[k, 1], rp[k, 2], rp[k, 3]
        bx, by, bz, bw = rp[k + 1, 0], rp[k + 1, 1], rp[k + 1, 2], rp[k + 1, 3]
        reach = max(aw, bw) * 0.5 + 40.0
        i0 = max(0, int((min(ax, bx) - reach - xs[0]) / dx))
        i1 = min(nx - 1, int((max(ax, bx) + reach - xs[0]) / dx) + 1)
        j0 = max(0, int((min(az, bz) - reach - zs[0]) / dx))
        j1 = min(nz - 1, int((max(az, bz) + reach - zs[0]) / dx) + 1)
        sx = bx - ax
        sz = bz - az
        L2 = sx * sx + sz * sz
        for j in range(j0, j1 + 1):
            for i in range(i0, i1 + 1):
                px = xs[i]
                pz = zs[j]
                t = ((px - ax) * sx + (pz - az) * sz) / L2 if L2 > 0 else 0.0
                if t < 0:
                    t = 0.0
                elif t > 1:
                    t = 1.0
                qx = ax + t * sx
                qz = az + t * sz
                d = math.sqrt((px - qx) ** 2 + (pz - qz) ** 2)
                ys = ay + t * (by - ay)
                w = aw + t * (bw - aw)
                hw = 0.5 * w
                depth = 1.3 + 0.08 * w
                if d <= hw:
                    bed = ys - depth * (1 - (d / hw) ** 2) - 0.35
                    if out[j, i] > bed:
                        out[j, i] = bed
                else:
                    # bank rising at ~35 degrees from just below the water line
                    lim = ys - 0.35 + (d - hw) * 0.7
                    if out[j, i] > lim:
                        out[j, i] = lim
    return out


# ----------------------------------------------------------------------------- pads (building platforms)


def flatten_pads(h: np.ndarray, xs, zs, pads: list[tuple[float, float, float, float, float, float]]) -> np.ndarray:
    """pads: (x, z, half_w, half_d, rotY, height) rectangles flattened to `height`, blended over 6 m."""
    if not pads:
        return h
    arr = np.array(pads, dtype=np.float64)
    return _flatten_pads(h, xs, zs, arr)


@njit(cache=True)
def _flatten_pads(h, xs, zs, pads):
    out = h.copy()
    nz, nx = h.shape
    dx = xs[1] - xs[0]
    for k in range(pads.shape[0]):
        cx, cz, hw, hd, rot, ph = pads[k, 0], pads[k, 1], pads[k, 2], pads[k, 3], pads[k, 4], pads[k, 5]
        c = math.cos(rot)
        s = math.sin(rot)
        reach = math.sqrt(hw * hw + hd * hd) + 8.0
        i0 = max(0, int((cx - reach - xs[0]) / dx))
        i1 = min(nx - 1, int((cx + reach - xs[0]) / dx) + 1)
        j0 = max(0, int((cz - reach - zs[0]) / dx))
        j1 = min(nz - 1, int((cz + reach - zs[0]) / dx) + 1)
        for j in range(j0, j1 + 1):
            for i in range(i0, i1 + 1):
                px = xs[i] - cx
                pz = zs[j] - cz
                # model axes: x' = x cos - z sin ... (rotY about +Y: local = R^-1 * world)
                lx = px * c - pz * s
                lz = px * s + pz * c
                ex = max(0.0, abs(lx) - hw)
                ez = max(0.0, abs(lz) - hd)
                e = math.sqrt(ex * ex + ez * ez)
                if e <= 0.0:
                    out[j, i] = ph
                elif e < 7.0:
                    t = e / 7.0
                    t = t * t * (3 - 2 * t)
                    out[j, i] = ph * (1 - t) + out[j, i] * t
    return out


# ----------------------------------------------------------------------------- road carving


@njit(cache=True)
def carve_roads_kernel(h, xs, zs, segs, clear, flat_extra, cut_tan, fill_tan, fade0, fade1):
    """segs: (n, 10) rows [x0, y0, z0, bank0, x1, y1, z1, bank1, half_footprint, is_bridge].
    For each texel accumulates an upper bound (cut/footprint) and a lower bound (fill) from every
    segment within reach and applies them with a fade to natural terrain between fade0 and fade1
    metres beyond the footprint. Inside the footprint (+flat_extra) the terrain sits exactly
    `clear` below the road surface. Bridge segments only cap the terrain below the deck."""
    nz, nx = h.shape
    dx = xs[1] - xs[0]
    UB = np.full((nz, nx), 1e9)
    LB = np.full((nz, nx), -1e9)
    WT = np.zeros((nz, nx))
    for k in range(segs.shape[0]):
        x0, y0, z0, b0 = segs[k, 0], segs[k, 1], segs[k, 2], segs[k, 3]
        x1, y1, z1, b1 = segs[k, 4], segs[k, 5], segs[k, 6], segs[k, 7]
        hf = segs[k, 8]
        bridge = segs[k, 9] > 0.5
        reach = hf + fade1 + 2.0
        i0 = max(0, int((min(x0, x1) - reach - xs[0]) / dx))
        i1 = min(nx - 1, int((max(x0, x1) + reach - xs[0]) / dx) + 1)
        j0 = max(0, int((min(z0, z1) - reach - zs[0]) / dx))
        j1 = min(nz - 1, int((max(z0, z1) + reach - zs[0]) / dx) + 1)
        sx = x1 - x0
        sz = z1 - z0
        L2 = sx * sx + sz * sz
        Ls = math.sqrt(L2) if L2 > 0 else 1.0
        tx = sx / Ls
        tz = sz / Ls
        for j in range(j0, j1 + 1):
            pz = zs[j]
            for i in range(i0, i1 + 1):
                px = xs[i]
                t = ((px - x0) * sx + (pz - z0) * sz) / L2 if L2 > 0 else 0.0
                if t < 0:
                    t = 0.0
                elif t > 1:
                    t = 1.0
                qx = x0 + t * sx
                qz = z0 + t * sz
                ddx = px - qx
                ddz = pz - qz
                dist = math.sqrt(ddx * ddx + ddz * ddz)
                if dist > reach:
                    continue
                u = ddx * (-tz) + ddz * tx
                y = y0 + t * (y1 - y0)
                bank = b0 + t * (b1 - b0)
                if bridge:
                    if dist <= hf + 1.0:
                        cap = y + bank * max(-hf, min(hf, u)) - 2.3
                        if cap < UB[j, i]:
                            UB[j, i] = cap
                    continue
                e = dist - hf
                d = e - flat_extra
                uc = u
                if uc > hf:
                    uc = hf
                elif uc < -hf:
                    uc = -hf
                if e <= 0:
                    surf = y + bank * uc - clear
                else:
                    # shoulder berm rises from -clear to -0.2 within 0.5 m beyond the footprint
                    f = e / 0.5
                    if f > 1.0:
                        f = 1.0
                    surf = y + bank * uc - clear + (clear - 0.2) * f
                if d <= 0:
                    ub = surf
                    lb = surf - 0.02
                    w = 1.0
                else:
                    ub = surf + d * cut_tan
                    lb = surf - d * fill_tan
                    if d <= fade0:
                        w = 1.0
                    elif d >= fade1:
                        w = 0.0
                    else:
                        tt = (d - fade0) / (fade1 - fade0)
                        w = 1 - tt * tt * (3 - 2 * tt)
                if ub < UB[j, i]:
                    UB[j, i] = ub
                if w > 0 and lb > LB[j, i]:
                    LB[j, i] = lb
                if w > WT[j, i]:
                    WT[j, i] = w
    out = h.copy()
    for j in range(nz):
        for i in range(nx):
            v = h[j, i]
            w = WT[j, i]
            if LB[j, i] > -1e8:
                tgt = v if v > LB[j, i] else LB[j, i]
                v = v + (tgt - v) * w
            if UB[j, i] < 1e8:
                ubv = UB[j, i]
                # inside cones: cap fully; cap fades with w except the hard footprint cap
                if w >= 0.999 or v <= ubv:
                    if v > ubv:
                        v = ubv
                else:
                    v = v + (min(v, ubv) - v) * w
            out[j, i] = v
    return out


@njit(cache=True)
def hard_cap_kernel(h, xs, zs, segs, clear, extra):
    """Guarantee: inside every non-bridge footprint (+extra) terrain <= surface - clear."""
    nz, nx = h.shape
    dx = xs[1] - xs[0]
    out = h
    for k in range(segs.shape[0]):
        if segs[k, 9] > 0.5:
            continue
        x0, y0, z0, b0 = segs[k, 0], segs[k, 1], segs[k, 2], segs[k, 3]
        x1, y1, z1, b1 = segs[k, 4], segs[k, 5], segs[k, 6], segs[k, 7]
        hf = segs[k, 8]
        reach = hf + extra
        i0 = max(0, int((min(x0, x1) - reach - xs[0]) / dx))
        i1 = min(nx - 1, int((max(x0, x1) + reach - xs[0]) / dx) + 1)
        j0 = max(0, int((min(z0, z1) - reach - zs[0]) / dx))
        j1 = min(nz - 1, int((max(z0, z1) + reach - zs[0]) / dx) + 1)
        sx = x1 - x0
        sz = z1 - z0
        L2 = sx * sx + sz * sz
        Ls = math.sqrt(L2) if L2 > 0 else 1.0
        tx = sx / Ls
        tz = sz / Ls
        for j in range(j0, j1 + 1):
            pz = zs[j]
            for i in range(i0, i1 + 1):
                px = xs[i]
                t = ((px - x0) * sx + (pz - z0) * sz) / L2 if L2 > 0 else 0.0
                if t < 0:
                    t = 0.0
                elif t > 1:
                    t = 1.0
                qx = x0 + t * sx
                qz = z0 + t * sz
                ddx = px - qx
                ddz = pz - qz
                dist = math.sqrt(ddx * ddx + ddz * ddz)
                if dist > reach:
                    continue
                u = ddx * (-tz) + ddz * tx
                y = y0 + t * (y1 - y0)
                bank = b0 + t * (b1 - b0)
                # the surface extrapolated with the bank across the extra margin is a plane, so
                # bilinear interpolation of capped texels stays below it
                cap = y + bank * u - clear
                if out[j, i] > cap:
                    out[j, i] = cap
    return out


# ----------------------------------------------------------------------------- far backdrop


def far_procedural(seed: int) -> np.ndarray:
    """Far heightmap (1024^2, 32 m) from the same macro design plus coarse ridged noise."""
    xs = grid_coords(L.FAR["min"], L.FAR["size"], L.FAR["res"])
    h = macro_grid(xs, xs)
    h = add_noise(h, xs, xs, None, seed, finest=64.0)
    return soft_clamp(h)


def soft_clamp(h: np.ndarray, lo: float = -95.0, top: float = 2200.0, hi: float = 2390.0) -> np.ndarray:
    span = hi - top
    over = h > top
    h = h.copy()
    h[over] = top + span * np.tanh((h[over] - top) / span)
    return np.maximum(h, lo)


# ----------------------------------------------------------------------------- corridor conform (macro terrain follows the roads)


@njit(cache=True)
def _conform_kernel(h, xs, segs, starts, ends, offset):
    """segs rows: [x0, y0, z0, x1, y1, z1, fw, Lc, skip]; chunks given by [starts[c], ends[c]).
    Partition-of-unity blend of each chunk's nearest road height (y - offset) with weight
    w = 1 - smoothstep(fw + 2, fw + 2 + Lc, d)."""
    n = h.shape[0]
    dx = xs[1] - xs[0]
    num = np.zeros((n, n))
    den = np.zeros((n, n))
    wmax = np.zeros((n, n))
    for c in range(starts.shape[0]):
        a, b = starts[c], ends[c]
        reach = 0.0
        x0 = 1e18
        x1 = -1e18
        z0 = 1e18
        z1 = -1e18
        for k in range(a, b):
            r = segs[k, 6] + 2.0 + segs[k, 7]
            if r > reach:
                reach = r
            x0 = min(x0, segs[k, 0], segs[k, 3])
            x1 = max(x1, segs[k, 0], segs[k, 3])
            z0 = min(z0, segs[k, 2], segs[k, 5])
            z1 = max(z1, segs[k, 2], segs[k, 5])
        i0 = max(0, int((x0 - reach - xs[0]) / dx))
        i1 = min(n - 1, int((x1 + reach - xs[0]) / dx) + 1)
        j0 = max(0, int((z0 - reach - xs[0]) / dx))
        j1 = min(n - 1, int((z1 + reach - xs[0]) / dx) + 1)
        for j in range(j0, j1 + 1):
            pz = xs[j]
            for i in range(i0, i1 + 1):
                px = xs[i]
                best = 1e18
                by = 0.0
                bfw = 0.0
                bL = 0.0
                bskip = 0.0
                for k in range(a, b):
                    ax, ay, az = segs[k, 0], segs[k, 1], segs[k, 2]
                    bx, by_, bz = segs[k, 3], segs[k, 4], segs[k, 5]
                    sx = bx - ax
                    sz = bz - az
                    L2 = sx * sx + sz * sz
                    t = ((px - ax) * sx + (pz - az) * sz) / L2 if L2 > 0 else 0.0
                    if t < 0:
                        t = 0.0
                    elif t > 1:
                        t = 1.0
                    d = math.sqrt((px - ax - t * sx) ** 2 + (pz - az - t * sz) ** 2)
                    if d < best:
                        best = d
                        by = ay + t * (by_ - ay)
                        bfw = segs[k, 6]
                        bL = segs[k, 7]
                        bskip = segs[k, 8]
                if bskip > 0.5:
                    continue
                e0 = bfw + 2.0
                e1 = e0 + bL
                if best >= e1:
                    continue
                if best <= e0:
                    w = 1.0
                else:
                    tt = (best - e0) / (e1 - e0)
                    w = 1.0 - tt * tt * (3 - 2 * tt)
                num[j, i] += w * (by - offset)
                den[j, i] += w
                if w > wmax[j, i]:
                    wmax[j, i] = w
    out = h.copy()
    for j in range(n):
        for i in range(n):
            if den[j, i] > 0:
                tgt = num[j, i] / den[j, i]
                out[j, i] = h[j, i] + wmax[j, i] * (tgt - h[j, i])
    return out


def conform_to_roads(h: np.ndarray, xs: np.ndarray, routes: dict, sampler, chunk_m: float = 160.0) -> np.ndarray:
    """Pull the macro terrain toward the road profiles so roads sit on natural-looking benches."""
    rows, starts, ends = [], [], []
    for r in routes.values():
        fw = r.spec["width"] / 2 + r.spec["shoulder"] + 0.5
        t = sampler(r.xz[:, 0], r.xz[:, 1])
        mism = np.abs(r.y - t)
        skip = np.zeros(len(r.xz), dtype=bool)
        for (i0, i1) in r.bridges:
            # leave forced bridge spans (gorge, river) and a margin alone
            skip[max(0, i0 - 4):min(len(skip), i1 + 5)] = True
        n = len(r.xz)
        per = max(4, int(chunk_m / 2.0))
        for c0 in range(0, n - 1, per):
            c1 = min(n - 1, c0 + per)
            starts.append(len(rows))
            for k in range(c0, c1):
                m = max(mism[k], mism[k + 1])
                Lc = min(220.0, 25.0 + 3.5 * m)  # gentle side slopes: big mismatches blend over up to 220 m
                rows.append((r.xz[k, 0], r.y[k], r.xz[k, 1], r.xz[k + 1, 0], r.y[k + 1], r.xz[k + 1, 1], fw, Lc,
                             1.0 if (skip[k] or skip[k + 1]) else 0.0))
            ends.append(len(rows))
    segs = np.array(rows, dtype=np.float64)
    return _conform_kernel(h, xs, segs, np.array(starts, dtype=np.int64), np.array(ends, dtype=np.int64), 0.6)
