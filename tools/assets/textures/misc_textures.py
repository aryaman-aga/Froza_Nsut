"""Procedural tileable textures for the runtime (all generated here, no downloads).

    .venv/bin/python tools/assets/textures/misc_textures.py

  water_normal_a.webp  1024^2 tangent-space normal (OpenGL, green = toward image row 0) of an 8 m patch
                       of wind waves from a directional Phillips spectrum (wind toward +u, rotated 25 deg)
  water_normal_b.webp  1024^2 normal of a 2.5 m patch of short choppy waves, wind 115 deg off map a
  noise.webp           256^2 RGBA: R value noise (8 cells), G value noise (16 cells, the finer octave),
                       B blue noise (void-and-cluster rank, uniform 0..255), A cellular (Worley F1,
                       16 cells; 1 at feature points' far edges, mapped to 1..255 so alpha is never 0)
  cloud_shadow.webp    1024^2 soft cloud cover in R (= G = B): 255 = under a cloud, 0 = clear sky;
                       ~45 % coverage, soft edges
Every map tiles exactly (built on periodic grids). Lossless WebP for noise and the water normals
(their channels are independent data; lossy WebP's chroma subsampling would mix them) and for the
mostly flat cloud map.
Writes the `textures` section of public/data/manifests/textures.json.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from numba import njit
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import texlib as T  # noqa: E402

OUT = "textures/misc/"


# ----------------------------------------------------------------------------------------------
# Water normals from a wave spectrum
# ----------------------------------------------------------------------------------------------

def wave_normals(n: int, size_m: float, wind_deg: float, wind_speed: float, rms_slope: float,
                 seed: int, spread: float = 2.0, small_cut_m: float = 0.01) -> np.ndarray:
    rng = np.random.default_rng(seed)
    k1 = np.fft.fftfreq(n, d=size_m / n) * 2 * np.pi          # rad/m along columns (u)
    kx, ky = np.meshgrid(k1, k1)                                # ky along rows (downward)
    k = np.sqrt(kx * kx + ky * ky)
    k[0, 0] = 1.0
    g = 9.81
    L = wind_speed ** 2 / g                                     # largest wave from the wind
    wd = np.array([math.cos(math.radians(wind_deg)), -math.sin(math.radians(wind_deg))])  # image up = -row
    cosang = (kx * wd[0] + ky * wd[1]) / k
    dirf = np.abs(cosang) ** spread * np.where(cosang > 0, 1.0, 0.25)  # waves mostly travel downwind
    P = np.exp(-1.0 / (k * L) ** 2) / k ** 4 * dirf * np.exp(-(k * small_cut_m) ** 2)
    P[0, 0] = 0.0
    H = np.sqrt(P / 2) * (rng.standard_normal((n, n)) + 1j * rng.standard_normal((n, n)))
    sx = np.real(np.fft.ifft2(1j * kx * H))                     # dh/du (metres per metre)
    sy = np.real(np.fft.ifft2(1j * ky * H))                     # dh/d(row direction)
    s = rms_slope / math.sqrt(float((sx ** 2 + sy ** 2).mean()))
    sx, sy = sx * s, sy * s
    # tangent space: x = +u (right), y = image up (= -row), z = out of the surface
    nrm = np.stack([-sx, sy, np.ones_like(sx)], -1)
    nrm /= np.linalg.norm(nrm, axis=-1, keepdims=True)
    return (nrm * 0.5 + 0.5).astype(np.float32)


# ----------------------------------------------------------------------------------------------
# Noise
# ----------------------------------------------------------------------------------------------

def value_noise(n: int, cells: int, seed: int) -> np.ndarray:
    """Tileable value noise: a random lattice, each value spread over its cell and smoothed with a
    periodic Gaussian (sigma ~ half a cell): smooth, isotropic, no plateaus or ringing. 0..1."""
    rng = np.random.default_rng(seed)
    lat = rng.random((cells, cells))
    c = n // cells
    v = T.gaussian_wrap(np.kron(lat, np.ones((c, c))).astype(np.float32), 0.5 * c)
    v = np.roll(v, (-(c // 2), -(c // 2)), axis=(0, 1))  # lattice values at cell corners
    return (v - v.min()) / (v.max() - v.min())


def worley(n: int, cells: int, seed: int) -> np.ndarray:
    """Tileable cellular noise: distance to the nearest jittered feature point (F1), normalised."""
    rng = np.random.default_rng(seed)
    jit = rng.random((cells, cells, 2))
    yy, xx = np.mgrid[0:n, 0:n]
    px = (xx + 0.5) / n * cells
    py = (yy + 0.5) / n * cells
    cx, cy = np.floor(px).astype(int), np.floor(py).astype(int)
    best = np.full((n, n), 1e9)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            gx, gy = cx + dx, cy + dy
            fx = gx + jit[gy % cells, gx % cells, 0]
            fy = gy + jit[gy % cells, gx % cells, 1]
            best = np.minimum(best, np.hypot(px - fx, py - fy))
    return best / best.max()


@njit(cache=True)
def _void_and_cluster(n: int, sigma: float, seed: int) -> np.ndarray:
    np.random.seed(seed)
    N = n * n
    rad = int(math.ceil(3.5 * sigma))
    ks = 2 * rad + 1
    kern = np.empty((ks, ks))
    for i in range(ks):
        for j in range(ks):
            d2 = (i - rad) ** 2 + (j - rad) ** 2
            kern[i, j] = math.exp(-d2 / (2 * sigma * sigma))
    ones = np.zeros(N, np.bool_)
    energy = np.zeros(N)

    def splat(idx, sign):
        y, x = idx // n, idx % n
        for i in range(ks):
            yy = (y + i - rad) % n
            for j in range(ks):
                xx = (x + j - rad) % n
                energy[yy * n + xx] += sign * kern[i, j]

    m0 = N // 10
    count = 0
    while count < m0:
        idx = np.random.randint(0, N)
        if not ones[idx]:
            ones[idx] = True
            splat(idx, 1.0)
            count += 1

    def tightest():  # max energy among ones
        best, bi = -1e30, -1
        for i in range(N):
            if ones[i] and energy[i] > best:
                best, bi = energy[i], i
        return bi

    def largest_void():  # min energy among zeros
        best, bi = 1e30, -1
        for i in range(N):
            if (not ones[i]) and energy[i] < best:
                best, bi = energy[i], i
        return bi

    for _ in range(10 * N):  # relax the initial pattern
        c = tightest()
        ones[c] = False
        splat(c, -1.0)
        v = largest_void()
        ones[v] = True
        splat(v, 1.0)
        if v == c:
            break
    rank = np.full(N, -1, np.int64)
    # phase 1: rank the initial points by removing tightest clusters (on a copy)
    ones_ibp = ones.copy()
    energy_ibp = energy.copy()
    for r in range(m0 - 1, -1, -1):
        c = tightest()
        ones[c] = False
        splat(c, -1.0)
        rank[c] = r
    ones[:] = ones_ibp
    energy[:] = energy_ibp
    # phases 2 and 3: fill the largest voids
    for r in range(m0, N):
        v = largest_void()
        ones[v] = True
        splat(v, 1.0)
        rank[v] = r
    return rank.reshape(n, n)


def blue_noise(n: int = 256, seed: int = 7) -> np.ndarray:
    rank = _void_and_cluster(n, 1.9, seed)
    return (rank.astype(np.float64) + 0.5) / (n * n)


# ----------------------------------------------------------------------------------------------
# Clouds
# ----------------------------------------------------------------------------------------------

def cloud_cover(n: int, seed: int, coverage: float = 0.42, softness: float = 0.45) -> np.ndarray:
    """Soft cumulus-like cover: low-frequency spectral noise thresholded with a wide smooth edge."""
    rng = np.random.default_rng(seed)
    f = np.fft.fftfreq(n) * n
    fx, fy = np.meshgrid(f, f)
    r = np.sqrt(fx * fx + fy * fy)
    r[0, 0] = 1
    amp = r ** -1.7 * np.exp(-(r / 90.0) ** 2)
    amp[0, 0] = 0
    amp[r < 2.5] *= 0.35                           # no tile-sized blobs: about 6-12 clouds per repeat
    noise = np.real(np.fft.ifft2(amp * np.exp(2j * np.pi * rng.random((n, n)))))
    noise = (noise - noise.mean()) / noise.std()
    thr = np.quantile(noise, 1 - coverage)
    c = np.clip((noise - (thr - softness)) / (2 * softness), 0, 1)
    c = c * c * (3 - 2 * c)
    core = np.clip((noise - thr) / 1.2, 0, 1)        # thicker toward the middle of each cloud
    c = np.clip(c * (0.7 + 0.3 * core), 0, 1)
    # The map is exactly periodic; put the image border where the cover is calm (a wrap row that
    # happens to cut many cloud edges would look like a seam to the seam check, though it is not one).
    dr = np.abs(c - np.roll(c, 1, 0)).mean(1)
    dc = np.abs(c - np.roll(c, 1, 1)).mean(0)
    return np.roll(c, (-int(np.argmin(dr)), -int(np.argmin(dc))), axis=(0, 1))


def main() -> None:
    entries = {}
    a = wave_normals(1024, 8.0, 25.0, 6.0, 0.13, seed=11, spread=2.0, small_cut_m=0.012)
    b = wave_normals(1024, 2.5, 140.0, 3.0, 0.09, seed=23, spread=1.0, small_cut_m=0.004)
    for name, nm in (("water_normal_a", a), ("water_normal_b", b)):
        size = T.write_webp(T.DATA / f"{OUT}{name}.webp", T.to_u8(nm), lossless=True, quality=100)
        print(name, size // 1024, "KiB", "seam", round(T.seam_ratio(T.to_u8(nm).astype(np.float32)), 2))
        entries[name] = f"{OUT}{name}.webp"

    r = value_noise(256, 8, 1)
    g = value_noise(256, 16, 2)
    bn = blue_noise(256, 7)
    cel = worley(256, 16, 3)
    rgba = np.stack([T.to_u8(r), T.to_u8(g), T.to_u8(bn), (1 + np.rint(cel * 254)).astype(np.uint8)], -1)
    size = T.write_webp(T.DATA / f"{OUT}noise.webp", rgba, lossless=True, quality=100)
    dec = T.read_webp(T.DATA / f"{OUT}noise.webp")
    assert np.array_equal(dec, rgba), "noise.webp must be lossless"
    print("noise", size // 1024, "KiB")
    entries["noise"] = f"{OUT}noise.webp"

    cc = cloud_cover(1024, 5)
    # Lossless: the map is mostly flat, so lossy block noise would dominate its few gradients (and the wrap).
    size = T.write_webp(T.DATA / f"{OUT}cloud_shadow.webp", T.to_u8(np.repeat(cc[..., None], 3, -1)), lossless=True, quality=100)
    print("cloud_shadow", size // 1024, "KiB", "coverage", round(float((cc > 0.5).mean()), 3))
    entries["cloud_shadow"] = f"{OUT}cloud_shadow.webp"
    T.update_fragment("textures", entries)

    # previews
    folder = T.PREVIEWS / "textures" / "misc"
    folder.mkdir(parents=True, exist_ok=True)
    sheet = Image.new("RGB", (512 * 4, 512 * 2))
    sheet.paste(T.tile_preview(T.to_u8(a), 2, 512), (0, 0))
    sheet.paste(T.tile_preview(T.to_u8(b), 2, 512), (512, 0))
    sheet.paste(T.tile_preview(T.to_u8(np.repeat(cc[..., None], 3, -1)), 2, 512), (1024, 0))
    sheet.paste(_water_shaded(a, b), (1536, 0))
    for i in range(4):
        sheet.paste(T.tile_preview(np.repeat(rgba[..., i:i + 1], 3, -1), 2, 512), (512 * i, 512))
    sheet.save(folder / "misc_sheet.jpg", quality=88)


def _water_shaded(a: np.ndarray, b: np.ndarray) -> Image.Image:
    """Quick look: combined normals lit by a low sun (specular glint) from a grazing view-ish angle."""
    n = (a * 2 - 1)[:512, :512] + (T.downsample2(b * 2 - 1) if b.shape[0] == 1024 else b)[:512, :512] * 0.6
    n[..., 2] = 1.0
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    L = np.array([0.3, 0.6, 0.74]); L /= np.linalg.norm(L)
    V = np.array([0.0, 0.0, 1.0])
    Hh = (L + V) / np.linalg.norm(L + V)
    spec = np.clip(n @ Hh, 0, 1) ** 300 * 4
    fres = 0.02 + 0.98 * (1 - np.clip(n @ V, 0, 1)) ** 5
    col = np.array([0.02, 0.05, 0.07]) + fres[..., None] * np.array([0.5, 0.6, 0.75]) + spec[..., None]
    return Image.fromarray(T.to_u8(T.linear_to_srgb(np.clip(col, 0, 1))))


if __name__ == "__main__":
    main()
