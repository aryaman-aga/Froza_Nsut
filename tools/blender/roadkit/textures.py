"""Textures for the road-furniture kit (Task 6b).

* Photo-scanned CC0 sets from Poly Haven (1k: albedo, OpenGL normal, ARM): stone wall, weathered wood,
  concrete, bark. ambientCG downloads are blocked from the build container, so where Poly Haven has no
  fitting set (galvanised zinc, hay, log end grain, painted metal) the maps are generated here with numpy:
  tileable, physically plausible albedo means, and normal maps derived from a height field.
* Generated maps are cached under assets-src/cache/roadkit/tex/ (version suffix in the file name).

Every function returns a dict {"albedo": Path, "normal": Path, "arm": Path} (ARM = AO, roughness, metal).
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import CACHE, polyhaven_texture  # noqa: E402

TEX = CACHE / "roadkit" / "tex"
VERSION = "v5"


# ----------------------------------------------------------------------------------------------
# Poly Haven sets
# ----------------------------------------------------------------------------------------------

POLYHAVEN = {
    "stone": "stone_wall",          # irregular grey limestone, tight mortar: alpine road parapets
    "wood": "rough_wood",           # silver-grey weathered timber: fences, benches, tables
    "concrete": "concrete_floor_worn_001",
    "bark": "pine_bark",
}


def polyhaven_set(key: str, res: str = "1k") -> dict[str, Path]:
    pid = POLYHAVEN[key]
    files = polyhaven_texture(pid, res=res, maps=("Diffuse", "nor_gl", "arm"), fmt="jpg")
    out = {"albedo": files["Diffuse"], "normal": files["nor_gl"], "arm": files["arm"]}
    return out


# ----------------------------------------------------------------------------------------------
# Noise helpers (periodic: every generated map tiles seamlessly)
# ----------------------------------------------------------------------------------------------

def pnoise(n: int, sx: float, sy: float | None = None, seed: int = 0) -> np.ndarray:
    """Periodic Gaussian-filtered white noise, std 1. sx/sy = filter sigma in pixels."""
    sy = sx if sy is None else sy
    rng = np.random.default_rng(seed)
    w = rng.standard_normal((n, n))
    f = np.fft.fft2(w)
    kx = np.fft.fftfreq(n)[None, :]
    ky = np.fft.fftfreq(n)[:, None]
    g = np.exp(-2 * np.pi ** 2 * ((sx * kx) ** 2 + (sy * ky) ** 2))
    out = np.real(np.fft.ifft2(f * g))
    return (out - out.mean()) / (out.std() + 1e-9)


def voronoi_cells(n: int, count: int, seed: int = 0) -> np.ndarray:
    """Periodic Voronoi cell ids (n x n)."""
    from scipy.spatial import cKDTree
    rng = np.random.default_rng(seed)
    pts = rng.uniform(0, n, size=(count, 2))
    tree = cKDTree(pts, boxsize=n)
    yy, xx = np.mgrid[0:n, 0:n]
    _, idx = tree.query(np.stack([xx.ravel() + 0.5, yy.ravel() + 0.5], 1) % n)
    return idx.reshape(n, n)


def normal_from_height(h: np.ndarray, strength: float, wrap: bool = True) -> np.ndarray:
    """OpenGL normal map (green = +Y = up in the image) from a height field (pixels as units * strength)."""
    if wrap:
        gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
        gy_down = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5
    else:
        gy_down, gx = np.gradient(h)
    nx = -gx * strength
    ny = gy_down * strength      # -(d h / d y_up) = + d h / d y_down
    nz = np.ones_like(h)
    L = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack([nx / L, ny / L, nz / L], -1)
    return np.clip((rgb * 0.5 + 0.5) * 255 + 0.5, 0, 255).astype(np.uint8)


def to_srgb8(lin: np.ndarray) -> np.ndarray:
    lin = np.clip(lin, 0, 1)
    s = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
    return np.clip(s * 255 + 0.5, 0, 255).astype(np.uint8)


def save_rgb(arr: np.ndarray, path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(arr).save(path, optimize=False, compress_level=4)
    return path


def arm_image(ao, rough, metal) -> np.ndarray:
    return np.stack([np.clip(np.asarray(x) * 255 + 0.5, 0, 255).astype(np.uint8) * np.ones_like(rough, dtype=np.uint8)
                     for x in (ao, rough, metal)], -1)


def _paths(name: str) -> dict[str, Path]:
    return {k: TEX / f"{name}_{VERSION}_{k}.png" for k in ("albedo", "normal", "arm")}


def _cached(name: str) -> dict[str, Path] | None:
    p = _paths(name)
    return p if all(v.exists() for v in p.values()) else None


# ----------------------------------------------------------------------------------------------
# Galvanised steel (hot-dip zinc, weathered): guardrails, sign posts, brackets
# ----------------------------------------------------------------------------------------------

def galvanized(n: int = 1024) -> dict[str, Path]:
    """1 m tile. Dull zinc grey with mottled patina, faint spangle, white-rust specks and grime streaks."""
    if (c := _cached("galv")):
        return c
    low = pnoise(n, 60, seed=1)                  # 6 cm blotches
    mid = pnoise(n, 14, seed=2)
    fine = pnoise(n, 2.5, seed=3)
    cells = voronoi_cells(n, 9000, seed=4)
    rng = np.random.default_rng(5)
    spang = rng.uniform(-1, 1, cells.max() + 1)[cells]
    streak = pnoise(n, 2.0, 90, seed=6)          # vertical run-off streaks (v = across a beam = down)
    specks = np.clip(pnoise(n, 3.0, seed=7) - 2.3, 0, None)      # sparse white-rust spots
    dark = np.clip(pnoise(n, 5.0, seed=8) - 2.0, 0, None)
    # linear albedo around 0.42 (sRGB ~172): weathered zinc. Aged galvanising is a fairly even dull grey:
    # keep blotches subtle; the zinc patina makes it only partly metallic (shaded faces stay mid grey).
    a = 0.42 * (1 + 0.045 * low + 0.03 * mid + 0.03 * spang + 0.02 * fine - 0.04 * np.clip(streak, 0, None))
    a = a + 0.15 * specks - 0.05 * dark
    rgb = np.stack([a * 0.985, a * 0.995, a * 1.01], -1)
    rough = np.clip(0.52 + 0.035 * low + 0.03 * mid + 0.03 * spang + 0.2 * specks + 0.05 * np.clip(streak, 0, None), 0.35, 0.85)
    metal = np.clip(0.72 - 1.0 * specks - 0.08 * np.clip(low - 1.2, 0, None), 0.4, 0.85)
    ao = np.ones_like(a)
    h = 0.6 * spang + 0.4 * fine + 0.8 * low
    p = _paths("galv")
    save_rgb(to_srgb8(rgb), p["albedo"])
    save_rgb(normal_from_height(h, 0.35), p["normal"])
    save_rgb(arm_image(ao, rough, metal), p["arm"])
    return p


# ----------------------------------------------------------------------------------------------
# Painted metal grunge (greyscale albedo; tinted by the material's base-colour factor)
# ----------------------------------------------------------------------------------------------

def paint(n: int = 1024) -> dict[str, Path]:
    """1 m tile. Powder-coat/enamel: faint orange peel, wear and dust; albedo ~0.9 grey x tint."""
    if (c := _cached("paint")):
        return c
    low = pnoise(n, 80, seed=11)
    mid = pnoise(n, 10, seed=12)
    peel = pnoise(n, 1.6, seed=13)
    dust = np.clip(pnoise(n, 25, 140, seed=14), 0, None)       # vertical grime
    chips = np.clip(pnoise(n, 2.2, seed=15) - 2.6, 0, None)
    a = 0.86 * (1 + 0.03 * low + 0.015 * mid) - 0.06 * dust
    a = a * (1 - 0.6 * np.clip(chips * 3, 0, 1))
    rgb = np.stack([a, a, a], -1)
    rough = np.clip(0.38 + 0.05 * low + 0.03 * mid + 0.12 * dust + 0.3 * np.clip(chips * 3, 0, 1), 0.2, 0.9)
    metal = np.clip(np.clip(chips * 3, 0, 1) * 0.8, 0, 1)
    p = _paths("paint")
    save_rgb(to_srgb8(rgb), p["albedo"])
    save_rgb(normal_from_height(0.5 * peel - 2.0 * np.clip(chips * 3, 0, 1), 0.6), p["normal"])
    save_rgb(arm_image(np.ones_like(a), rough, metal), p["arm"])
    return p


# ----------------------------------------------------------------------------------------------
# Hay (net-wrapped round bale): side (strands along the circumference) and end (spiral layers)
# ----------------------------------------------------------------------------------------------

def _hay_colour(rng):
    t = rng.random()
    if t < 0.62:      # golden
        h, s, v = rng.uniform(38, 48), rng.uniform(0.38, 0.62), rng.uniform(0.52, 0.86)
    elif t < 0.82:    # greenish hay
        h, s, v = rng.uniform(48, 62), rng.uniform(0.30, 0.50), rng.uniform(0.45, 0.72)
    else:             # weathered grey-brown
        h, s, v = rng.uniform(30, 42), rng.uniform(0.15, 0.32), rng.uniform(0.35, 0.62)
    import colorsys
    r, g, b = colorsys.hsv_to_rgb(h / 360, s, v)
    return (int(r * 255), int(g * 255), int(b * 255))


def hay(n: int = 1024) -> dict[str, dict[str, Path]]:
    side = _cached("hay_side")
    end = _cached("hay_end")
    if side and end:
        return {"side": side, "end": end}
    rng = np.random.default_rng(21)
    # --- side: u tiles (circumference), v covers the bale height once
    img = Image.new("RGB", (n, n), (58, 47, 26))
    hgt = Image.new("L", (n, n), 0)
    di, dh = ImageDraw.Draw(img), ImageDraw.Draw(hgt)
    count = 42000
    for k in range(count):
        x, y = rng.uniform(0, n), rng.uniform(0, n)
        ang = rng.normal(0, 0.20)
        L = rng.uniform(18, 150)
        w = int(rng.choice([1, 1, 2, 2, 3]))
        col = _hay_colour(rng)
        hv = int(40 + 215 * k / count)
        # slight bend: 3-point polyline
        bend = rng.normal(0, 4)
        pts = [(x, y), (x + L * 0.5 * math.cos(ang), y + L * 0.5 * math.sin(ang) + bend),
               (x + L * math.cos(ang), y + L * math.sin(ang))]
        for dx in (-n, 0, n):
            q = [(px + dx, py) for (px, py) in pts]
            di.line(q, fill=col, width=w)
            dh.line(q, fill=hv, width=w)
    # net wrap: fine white diamond mesh, partly buried
    net = Image.new("L", (n, n), 0)
    dn = ImageDraw.Draw(net)
    sp = n / 22
    for i in range(-30, 60):
        for sgn in (-1, 1):
            x0 = i * sp
            pts = [(x0 + t * sgn * 0.6 * n / 1, t * n) for t in (0, 1)]
            for dx in (-n, 0, n):
                dn.line([(pts[0][0] + dx, pts[0][1]), (pts[1][0] + dx, pts[1][1])], fill=110, width=1)
    netm = np.asarray(net, np.float32) / 255 * np.clip(pnoise(n, 6, seed=22) * 0.8 + 0.4, 0, 1)
    a = np.asarray(img, np.float32) / 255
    a = a * (1 - netm[..., None]) + np.array([0.86, 0.85, 0.80]) * netm[..., None]
    # sun-bleach / weather variation
    a = a * (1 + 0.10 * pnoise(n, 70, seed=23)[..., None])
    hh = np.asarray(hgt.filter(ImageFilter.GaussianBlur(0.8)), np.float32) / 255
    side = _paths("hay_side")
    save_rgb(np.clip(a * 255, 0, 255).astype(np.uint8), side["albedo"])
    save_rgb(normal_from_height(hh * 6 + 2 * netm, 1.0), side["normal"])
    rough = np.clip(0.80 + 0.08 * pnoise(n, 20, seed=24) - 0.25 * netm, 0.4, 1)
    ao = np.clip(0.55 + 0.45 * hh, 0, 1)
    save_rgb(arm_image(ao, rough, np.zeros_like(rough)), side["arm"])

    # --- end: spiral layers, centre looser and darker
    img = Image.new("RGB", (n, n), (52, 42, 24))
    hgt = Image.new("L", (n, n), 0)
    di, dh = ImageDraw.Draw(img), ImageDraw.Draw(hgt)
    c = n / 2
    R = n * 0.5
    count = 36000
    for k in range(count):
        r = R * math.sqrt(rng.uniform(0.0, 1.0))
        r *= 1 + 0.015 * math.sin(r / R * 60)          # visible layering
        th = rng.uniform(0, 2 * math.pi)
        L = rng.uniform(15, 90)
        dth = L / max(r, 8)
        steps = 4
        rr = r + rng.normal(0, 2.5)
        pts = []
        for s in range(steps + 1):
            t = th + dth * s / steps
            rj = rr + (s / steps) * rng.normal(0, 3)
            pts.append((c + rj * math.cos(t), c + rj * math.sin(t)))
        col = _hay_colour(rng)
        f = 0.65 + 0.35 * min(1.0, r / (0.35 * R))
        col = tuple(int(v * f) for v in col)
        w = int(rng.choice([1, 1, 2, 2, 3]))
        di.line(pts, fill=col, width=w)
        dh.line(pts, fill=int(40 + 215 * k / count), width=w)
    a = np.asarray(img, np.float32) / 255 * (1 + 0.08 * pnoise(n, 50, seed=25)[..., None])
    hh = np.asarray(hgt.filter(ImageFilter.GaussianBlur(0.8)), np.float32) / 255
    end = _paths("hay_end")
    save_rgb(np.clip(a * 255, 0, 255).astype(np.uint8), end["albedo"])
    save_rgb(normal_from_height(hh * 6, 1.0, wrap=False), end["normal"])
    save_rgb(arm_image(np.clip(0.55 + 0.45 * hh, 0, 1), np.full_like(hh, 0.85), np.zeros_like(hh)), end["arm"])
    return {"side": side, "end": end}


# ----------------------------------------------------------------------------------------------
# Log end grain (2 x 2 variants of 512 px): fresh-cut spruce, rings, cracks, saw marks
# ----------------------------------------------------------------------------------------------

def log_ends(n: int = 1024) -> dict[str, Path]:
    if (c := _cached("logend")):
        return c
    t = n // 2
    alb = np.zeros((n, n, 3), np.float32)
    hgt = np.zeros((n, n), np.float32)
    rough = np.zeros((n, n), np.float32)
    yy, xx = np.mgrid[0:t, 0:t].astype(np.float32)
    for v in range(4):
        rng = np.random.default_rng(100 + v)
        cx, cy = t / 2 + rng.uniform(-30, 30), t / 2 + rng.uniform(-30, 30)
        dx, dy = xx - cx, yy - cy
        r = np.sqrt(dx * dx + dy * dy) / (t / 2)
        ang = np.arctan2(dy, dx)
        wob = 0.03 * np.sin(ang * 3 + rng.uniform(0, 6)) + 0.02 * np.sin(ang * 7 + rng.uniform(0, 6))
        rr = r * (1 + wob) + 0.004 * pnoise(t, 6, seed=200 + v)
        rings = rng.uniform(28, 40)
        # ring spacing narrows outward (slower growth): warp radius
        phase = rings * (np.clip(rr, 0, None) ** 0.85)
        frac = phase - np.floor(phase)
        late = np.clip((frac - 0.72) / 0.28, 0, 1) ** 1.5           # dark latewood band
        base = np.array([0.62, 0.50, 0.33]) if v % 2 else np.array([0.66, 0.53, 0.35])   # linear-ish cream
        col = base[None, None, :] * (1 - 0.30 * late[..., None])
        sap = np.clip((r - 0.72) / 0.2, 0, 1)[..., None]
        col = col * (1 + 0.10 * sap)
        heart = np.clip(1 - r / 0.25, 0, 1)[..., None]
        col = col * (1 - 0.12 * heart) + np.array([0.06, 0.03, 0.0]) * heart
        # radial checks (dark cracks) from the pith
        crack = np.zeros_like(r)
        for _ in range(rng.integers(2, 5)):
            a0 = rng.uniform(-np.pi, np.pi)
            da = np.angle(np.exp(1j * (ang - a0)))
            lenf = rng.uniform(0.35, 0.85)
            width = 0.012 * (1 - r)
            crack = np.maximum(crack, np.clip(1 - np.abs(da) * (r + 0.05) / (width + 1e-3), 0, 1) * (r < lenf))
        col = col * (1 - 0.65 * crack[..., None])
        # saw marks: faint parallel arcs
        saw = 0.04 * np.sin((xx * 0.8 + yy * 0.25 + 40 * np.sin(yy / 90)) * 0.35)
        col = col * (1 + saw[..., None])
        # weathering grey toward the rim + dirt
        grime = (0.15 * np.clip((r - 0.8) / 0.2, 0, 1) + 0.06 * np.clip(pnoise(t, 30, seed=300 + v), 0, None))[..., None]
        col = col * (1 - grime) + 0.25 * grime * np.array([0.6, 0.6, 0.6])
        oy, ox = (v // 2) * t, (v % 2) * t
        alb[oy:oy + t, ox:ox + t] = col
        hgt[oy:oy + t, ox:ox + t] = -0.6 * late - 3.0 * crack + 0.3 * saw
        rough[oy:oy + t, ox:ox + t] = 0.78 + 0.1 * late
    p = _paths("logend")
    save_rgb(to_srgb8(alb), p["albedo"])
    save_rgb(normal_from_height(hgt, 1.2, wrap=False), p["normal"])
    save_rgb(arm_image(np.ones_like(hgt), rough, np.zeros_like(hgt)), p["arm"])
    return p


def all_sets() -> dict[str, dict]:
    out = {k: polyhaven_set(k) for k in POLYHAVEN}
    out["galv"] = galvanized()
    out["paint"] = paint()
    h = hay()
    out["hay_side"], out["hay_end"] = h["side"], h["end"]
    out["logend"] = log_ends()
    return out


if __name__ == "__main__":
    import time
    t0 = time.time()
    s = all_sets()
    for k, v in s.items():
        print(k, {kk: str(vv.name) for kk, vv in v.items()})
    print(f"{time.time() - t0:.1f}s")
