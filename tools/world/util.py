"""Geometry, sampling and noise helpers for the world builder (numba-compiled hot loops).

Grid convention everywhere (architecture 5.2): a square grid of `res` texels covering
[mn, mn + size]^2; texel (i, j) (column i, row j) sits at x = mn + (i + 0.5) * size / res,
z = mn + (j + 0.5) * size / res. Arrays are indexed [j, i] (row = z).
"""
from __future__ import annotations

import math

import numpy as np
from numba import njit, prange  # noqa: F401  (prange kept for optional parallel use)

# ----------------------------------------------------------------------------- grids


def grid_coords(mn: float, size: float, res: int) -> np.ndarray:
    return mn + (np.arange(res, dtype=np.float64) + 0.5) * (size / res)


@njit(cache=True)
def bilinear1(h, mn, size, x, z):
    res = h.shape[0]
    fx = (x - mn) / size * res - 0.5
    fz = (z - mn) / size * res - 0.5
    if fx < 0.0:
        fx = 0.0
    if fz < 0.0:
        fz = 0.0
    if fx > res - 1.000001:
        fx = res - 1.000001
    if fz > res - 1.000001:
        fz = res - 1.000001
    i0 = int(fx)
    j0 = int(fz)
    tx = fx - i0
    tz = fz - j0
    a = h[j0, i0]
    b = h[j0, i0 + 1]
    c = h[j0 + 1, i0]
    d = h[j0 + 1, i0 + 1]
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz


@njit(cache=True)
def bilinear_many(h, mn, size, xs, zs):
    out = np.empty(xs.shape[0], dtype=np.float64)
    for k in range(xs.shape[0]):
        out[k] = bilinear1(h, mn, size, xs[k], zs[k])
    return out


def resample(h: np.ndarray, mn: float, size: float, res_out: int, order: int = 3) -> np.ndarray:
    """Resample a cell-centred grid covering [mn, mn+size]^2 to res_out^2 (same coverage)."""
    from scipy.ndimage import map_coordinates

    res_in = h.shape[0]
    c = (np.arange(res_out) + 0.5) * (res_in / res_out) - 0.5
    J, I = np.meshgrid(c, c, indexing="ij")
    return map_coordinates(h, [J, I], order=order, mode="nearest").astype(h.dtype)


def box_down(h: np.ndarray, f: int) -> np.ndarray:
    n = h.shape[0] // f
    return h.reshape(n, f, n, f).mean(axis=(1, 3))


def smoothstep(e0, e1, x):
    t = np.clip((np.asarray(x, dtype=np.float64) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


@njit(cache=True)
def smoothstep1(e0, e1, x):
    t = (x - e0) / (e1 - e0)
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return t * t * (3.0 - 2.0 * t)


@njit(cache=True)
def smin1(a, b, k):
    """Polynomial smooth minimum (max deviation k/4)."""
    if k <= 0.0:
        return min(a, b)
    h = 0.5 + 0.5 * (b - a) / k
    if h < 0.0:
        h = 0.0
    elif h > 1.0:
        h = 1.0
    return b * (1.0 - h) + a * h - k * h * (1.0 - h)


# ----------------------------------------------------------------------------- polygons / polylines


@njit(cache=True)
def point_in_poly(x, z, poly):
    inside = False
    n = poly.shape[0]
    j = n - 1
    for i in range(n):
        xi, zi = poly[i, 0], poly[i, 1]
        xj, zj = poly[j, 0], poly[j, 1]
        if (zi > z) != (zj > z):
            xc = xi + (z - zi) * (xj - xi) / (zj - zi)
            if x < xc:
                inside = not inside
        j = i
    return inside


@njit(cache=True)
def seg_dist(px, pz, ax, az, bx, bz):
    dx = bx - ax
    dz = bz - az
    L2 = dx * dx + dz * dz
    t = 0.0
    if L2 > 0:
        t = ((px - ax) * dx + (pz - az) * dz) / L2
        if t < 0.0:
            t = 0.0
        elif t > 1.0:
            t = 1.0
    qx = ax + t * dx
    qz = az + t * dz
    return math.sqrt((px - qx) ** 2 + (pz - qz) ** 2), t


@njit(cache=True)
def polygon_sdf_grid(poly, xs, zs):
    """Signed distance (negative inside) from every grid point to a closed polygon."""
    nz, nx = zs.shape[0], xs.shape[0]
    out = np.empty((nz, nx), dtype=np.float64)
    n = poly.shape[0]
    for j in range(nz):
        z = zs[j]
        for i in range(nx):
            x = xs[i]
            best = 1e18
            for k in range(n):
                k2 = (k + 1) % n
                d, _ = seg_dist(x, z, poly[k, 0], poly[k, 1], poly[k2, 0], poly[k2, 1])
                if d < best:
                    best = d
            if point_in_poly(x, z, poly):
                best = -best
            out[j, i] = best
    return out


def polygon_mask(poly, xs, zs) -> np.ndarray:
    return _polygon_mask(np.asarray(poly, dtype=np.float64), xs, zs)


@njit(cache=True)
def _polygon_mask(poly, xs, zs):
    nz, nx = zs.shape[0], xs.shape[0]
    out = np.zeros((nz, nx), dtype=np.bool_)
    # scanline fill
    n = poly.shape[0]
    xsec = np.empty(n, dtype=np.float64)
    for j in range(nz):
        z = zs[j]
        m = 0
        for k in range(n):
            k2 = (k + 1) % n
            z1, z2 = poly[k, 1], poly[k2, 1]
            if (z1 > z) != (z2 > z):
                xsec[m] = poly[k, 0] + (z - z1) * (poly[k2, 0] - poly[k, 0]) / (z2 - z1)
                m += 1
        xs_sorted = np.sort(xsec[:m])
        for q in range(0, m - 1, 2):
            a, b = xs_sorted[q], xs_sorted[q + 1]
            for i in range(nx):
                if a <= xs[i] < b:
                    out[j, i] = True
    return out


def polyline_length(p: np.ndarray) -> float:
    return float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum())


def resample_polyline(p: np.ndarray, spacing: float) -> np.ndarray:
    """Uniform resampling of an (n, k) polyline (first two columns = x, z) to ~spacing."""
    d = np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1]))
    cum = np.concatenate([[0.0], np.cumsum(d)])
    L = cum[-1]
    n = max(1, int(round(L / spacing)))
    s = np.linspace(0, L, n + 1)
    return np.stack([np.interp(s, cum, p[:, c]) for c in range(p.shape[1])], axis=1)


# ----------------------------------------------------------------------------- distance fields to polylines with per-vertex params


@njit(cache=True)
def polyline_field(pts, xs, zs, maxd):
    """For every grid point: distance to the polyline, interpolated vertex index (segment + t),
    and signed side (+1 right of the direction of travel, -1 left). Points farther than maxd get
    distance = 1e9."""
    nz, nx = zs.shape[0], xs.shape[0]
    dist = np.full((nz, nx), 1e9)
    pos = np.zeros((nz, nx))
    side = np.zeros((nz, nx))
    n = pts.shape[0]
    for k in range(n - 1):
        ax, az, bx, bz = pts[k, 0], pts[k, 1], pts[k + 1, 0], pts[k + 1, 1]
        x0 = min(ax, bx) - maxd
        x1 = max(ax, bx) + maxd
        z0 = min(az, bz) - maxd
        z1 = max(az, bz) + maxd
        dx = xs[1] - xs[0]
        i0 = max(0, int((x0 - xs[0]) / dx))
        i1 = min(nx - 1, int((x1 - xs[0]) / dx) + 1)
        j0 = max(0, int((z0 - zs[0]) / dx))
        j1 = min(nz - 1, int((z1 - zs[0]) / dx) + 1)
        tx = bx - ax
        tz = bz - az
        for j in range(j0, j1 + 1):
            z = zs[j]
            for i in range(i0, i1 + 1):
                x = xs[i]
                d, t = seg_dist(x, z, ax, az, bx, bz)
                if d < dist[j, i]:
                    dist[j, i] = d
                    pos[j, i] = k + t
                    # right vector R = (-tz, tx)
                    s = (x - ax) * (-tz) + (z - az) * tx
                    side[j, i] = 1.0 if s >= 0 else -1.0
    return dist, pos, side


@njit(cache=True)
def interp_vertex(vals, pos):
    k = int(pos)
    n = vals.shape[0]
    if k >= n - 1:
        return vals[n - 1]
    t = pos - k
    return vals[k] * (1 - t) + vals[k + 1] * t


# ----------------------------------------------------------------------------- noise (Perlin gradient noise)


def make_perm(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    p = rng.permutation(256).astype(np.int64)
    return np.concatenate([p, p])


@njit(cache=True)
def _fade(t):
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


@njit(cache=True)
def _grad(h, x, y):
    g = h & 7
    if g == 0:
        return x + y
    elif g == 1:
        return -x + y
    elif g == 2:
        return x - y
    elif g == 3:
        return -x - y
    elif g == 4:
        return x
    elif g == 5:
        return -x
    elif g == 6:
        return y
    return -y


@njit(cache=True)
def perlin(x, y, perm):
    xi = math.floor(x)
    yi = math.floor(y)
    xf = x - xi
    yf = y - yi
    X = int(xi) & 255
    Y = int(yi) & 255
    u = _fade(xf)
    v = _fade(yf)
    aa = perm[perm[X] + Y]
    ab = perm[perm[X] + Y + 1]
    ba = perm[perm[X + 1] + Y]
    bb = perm[perm[X + 1] + Y + 1]
    x1 = _grad(aa, xf, yf) * (1 - u) + _grad(ba, xf - 1, yf) * u
    x2 = _grad(ab, xf, yf - 1) * (1 - u) + _grad(bb, xf - 1, yf - 1) * u
    return (x1 * (1 - v) + x2 * v)  # roughly in [-1, 1]


@njit(cache=True)
def fbm_grid(xs, zs, perm, wavelength, octaves, lacunarity, gain, warp, warp_wl):
    nz, nx = zs.shape[0], xs.shape[0]
    out = np.empty((nz, nx))
    for j in range(nz):
        for i in range(nx):
            x = xs[i]
            z = zs[j]
            if warp > 0:
                wx = perlin(x / warp_wl + 17.3, z / warp_wl + 5.1, perm)
                wz = perlin(x / warp_wl - 8.7, z / warp_wl + 31.9, perm)
                x += wx * warp
                z += wz * warp
            f = 1.0 / wavelength
            a = 1.0
            s = 0.0
            for o in range(octaves):
                s += a * perlin(x * f + o * 19.1, z * f - o * 7.3, perm)
                f *= lacunarity
                a *= gain
            out[j, i] = s
    return out


@njit(cache=True)
def ridged_grid(xs, zs, perm, wavelength, octaves, lacunarity, gain, warp, warp_wl):
    """Ridged multifractal (Musgrave-style), output roughly 0..1.6 (sharp ridges high)."""
    nz, nx = zs.shape[0], xs.shape[0]
    out = np.empty((nz, nx))
    for j in range(nz):
        for i in range(nx):
            x = xs[i]
            z = zs[j]
            if warp > 0:
                wx = perlin(x / warp_wl + 3.3, z / warp_wl + 9.1, perm)
                wz = perlin(x / warp_wl - 4.7, z / warp_wl + 1.9, perm)
                x += wx * warp
                z += wz * warp
            f = 1.0 / wavelength
            a = 1.0
            s = 0.0
            weight = 1.0
            for o in range(octaves):
                n = 1.0 - abs(perlin(x * f + o * 11.7, z * f + o * 3.1, perm) * 1.4)
                if n < 0:
                    n = 0.0
                n = n * n
                n *= weight
                weight = n * 2.0
                if weight > 1.0:
                    weight = 1.0
                s += n * a
                f *= lacunarity
                a *= gain
            out[j, i] = s
    return out


def value_noise_tile(res: int, cells: int, seed: int) -> np.ndarray:
    """Smooth tileable value noise in [0, 1] (for map variation)."""
    rng = np.random.default_rng(seed)
    g = rng.random((cells, cells))
    from scipy.ndimage import zoom

    return np.clip(zoom(np.pad(g, 2, mode="wrap"), res / cells, order=3)[2 * res // cells: 2 * res // cells + res,
                                                                       2 * res // cells: 2 * res // cells + res], 0, 1)


# ----------------------------------------------------------------------------- quaternions


def quat_yaw_pitch_roll(yaw: float, pitch: float = 0.0, roll: float = 0.0) -> tuple[float, float, float, float]:
    """Rotation = Ry(yaw) * Rx(pitch) * Rz(roll) as (x, y, z, w). Model front is +Z: yaw = heading;
    pitch positive tilts the front (+Z) down (rotation about +X), roll about the model's Z."""
    cy, sy = math.cos(yaw / 2), math.sin(yaw / 2)
    cp, sp = math.cos(pitch / 2), math.sin(pitch / 2)
    cr, sr = math.cos(roll / 2), math.sin(roll / 2)
    # q = qy * qx * qz
    qy = (0.0, sy, 0.0, cy)
    qx = (sp, 0.0, 0.0, cp)
    qz = (0.0, 0.0, sr, cr)
    return _qmul(_qmul(qy, qx), qz)


def _qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz)
