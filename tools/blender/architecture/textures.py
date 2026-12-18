"""Photo textures for the architecture kit (Poly Haven, CC0), processed for the game.

Every kit material shares these sets, so the kit carries each texture once:

    <name>_albedo.png  sRGB, 1024², low-frequency lighting/stains flattened (large-scale variation comes
                       from per-vertex colour in world space instead, so it never repeats), mean calibrated
    <name>_normal.png  OpenGL convention (green = +Y), 1024²
    <name>_arm.png     R = AO, G = roughness, B = metalness, 1024²

Run on its own to (re)build the cache:  .venv/bin/python tools/blender/architecture/textures.py
Outputs go to assets-src/cache/architecture/tex/ (git-ignored; rebuilt from the downloads).
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import CACHE, polyhaven_texture  # noqa: E402

TEX = CACHE / "architecture" / "tex"
RES = 1024

# name: Poly Haven id, real-world size of one tile (m), target linear mean luminance of the albedo
# (None = keep), saturation multiplier, roughness range remap (lo, hi) applied to the scan's roughness.
PHOTO = {
    "plaster":          dict(src="painted_plaster_wall",   size=2.0, lum=0.60, sat=0.35, rough=(0.80, 0.95)),
    "timber":           dict(src="wood_plank_wall",        size=1.0, lum=0.038, sat=1.05, rough=(0.55, 0.85)),
    "timber_weathered": dict(src="old_planks_02",          size=2.0, lum=0.13, sat=0.9, rough=(0.70, 0.92)),
    "stone":            dict(src="castle_wall_varriation", size=2.0, lum=0.19, sat=0.85, rough=(0.75, 0.95)),
    "stone_block":      dict(src="stone_wall_04",          size=1.7, lum=0.21, sat=0.7, rough=(0.72, 0.95)),
    "roof_shingle":     dict(src="roof_slates_02",         size=3.0, lum=0.13, sat=0.8, rough=(0.70, 0.92)),
    "roof_slate":       dict(src="grey_roof_tiles_02",     size=1.5, lum=0.085, sat=0.6, rough=(0.55, 0.85)),
    "concrete":         dict(src="concrete_slab_wall",     size=2.3, lum=0.30, sat=0.5, rough=(0.80, 0.95)),
}


def srgb_to_lin(c):
    c = np.asarray(c, np.float32)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(c):
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def load(path: Path, mode="RGB") -> np.ndarray:
    return np.asarray(Image.open(path).convert(mode), np.float32) / 255.0


def save(arr: np.ndarray, path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    a = np.clip(np.round(arr * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(a).save(path, optimize=False, compress_level=6)
    return path


def resize(arr: np.ndarray, res: int) -> np.ndarray:
    if arr.shape[0] == res and arr.shape[1] == res:
        return arr
    chans = [arr[..., i] for i in range(arr.shape[2])] if arr.ndim == 3 else [arr]
    out = [np.asarray(Image.fromarray(c.astype(np.float32), "F").resize((res, res), Image.LANCZOS)) for c in chans]
    return np.stack(out, -1) if arr.ndim == 3 else out[0]


def luminance(lin: np.ndarray) -> np.ndarray:
    return lin[..., 0] * 0.2126 + lin[..., 1] * 0.7152 + lin[..., 2] * 0.0722


def flatten(lin: np.ndarray, sigma_frac: float = 0.12, strength: float = 0.85) -> np.ndarray:
    """Divide out low-frequency luminance (baked light, big stains) while keeping the mean."""
    lum = luminance(lin)
    blur = ndimage.gaussian_filter(lum, sigma=lin.shape[0] * sigma_frac, mode="wrap")
    ratio = (lum.mean() / np.maximum(blur, 1e-4)) ** strength
    return lin * ratio[..., None]


def calibrate(lin: np.ndarray, lum_target: float | None, sat: float) -> np.ndarray:
    lum = luminance(lin)
    if sat != 1.0:
        lin = lum[..., None] + (lin - lum[..., None]) * sat
    if lum_target is not None:
        lin = lin * (lum_target / max(luminance(lin).mean(), 1e-5))
    return np.clip(lin, 0.0, 1.0)


def renorm_normal(n: np.ndarray) -> np.ndarray:
    v = n * 2.0 - 1.0
    v /= np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-6)
    return v * 0.5 + 0.5


def build_photo(name: str, force: bool = False) -> dict[str, Path]:
    spec = PHOTO[name]
    out = {k: TEX / f"{name}_{k}.png" for k in ("albedo", "normal", "arm")}
    if not force and all(p.exists() for p in out.values()):
        return out
    maps = polyhaven_texture(spec["src"], "2k", maps=("Diffuse", "nor_gl", "arm"), fmt="jpg")
    alb = srgb_to_lin(load(maps["Diffuse"]))
    alb = flatten(alb)
    alb = calibrate(alb, spec["lum"], spec["sat"])
    save(lin_to_srgb(resize(alb, RES)), out["albedo"])
    nrm = renorm_normal(resize(load(maps["nor_gl"]), RES))
    save(nrm, out["normal"])
    arm = resize(load(maps["arm"]), RES)
    lo, hi = spec["rough"]
    r = arm[..., 1]
    r = (r - r.min()) / max(r.max() - r.min(), 1e-4)
    arm[..., 1] = lo + (hi - lo) * r
    arm[..., 2] = 0.0
    save(arm, out["arm"])
    return out


def build_all(force: bool = False) -> dict[str, dict[str, Path]]:
    return {n: build_photo(n, force) for n in PHOTO}


if __name__ == "__main__":
    force = "--force" in sys.argv
    for n, paths in build_all(force).items():
        a = load(paths["albedo"])
        print(f"{n:18s} albedo mean lin lum {luminance(srgb_to_lin(a)).mean():.3f}  rough {load(paths['arm'])[..., 1].mean():.2f}")
