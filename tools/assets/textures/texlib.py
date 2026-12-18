"""Shared helpers for Tarnwald's texture and sky processing (Task 4a).

Pure NumPy/Pillow/OpenEXR: these scripts don't need Blender, so they don't import
tools/blender/common.py (which imports bpy). Downloads use the same cache layout and
User-Agent as common.py (assets-src/cache/polyhaven/<id>/..., assets-src/cache/ambientcg/...).

Run any script here with the project venv:
    .venv/bin/python tools/assets/textures/<script>.py
"""
from __future__ import annotations

import hashlib
import io
import json
import shutil
import ssl
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
CACHE = ROOT / "assets-src" / "cache"
PREVIEWS = ROOT / "assets-src" / "previews"
DATA = ROOT / "public" / "data"
FRAGMENT = DATA / "manifests" / "textures.json"
UA = {"User-Agent": "tarnwald-asset-build/1.0"}  # Poly Haven rejects urllib's default agent

Image.MAX_IMAGE_PIXELS = None


# ----------------------------------------------------------------------------------------------
# Downloads (CC0 only: Poly Haven, ambientCG), cached under assets-src/cache/
# ----------------------------------------------------------------------------------------------

def _tls_context() -> ssl.SSLContext | None:
    """None (the default) except on macOS, where certifi's CA bundle is added: a python.org Python has no CA
    certificates of its own until its "Install Certificates" step, and every download would fail."""
    if sys.platform != "darwin":
        return None
    ctx = ssl.create_default_context()
    try:
        import certifi
        ctx.load_verify_locations(certifi.where())
    except ImportError:
        pass
    return ctx


def fetch(url: str, dest: Path, md5: str | None = None) -> Path:
    dest = Path(dest)
    if dest.exists() and dest.stat().st_size > 0:
        if not md5 or hashlib.md5(dest.read_bytes()).hexdigest() == md5:
            return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300, context=_tls_context()) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
            tmp.replace(dest)
            return dest
        except Exception as e:  # network hiccup: back off and retry
            if attempt == 4:
                raise RuntimeError(f"download failed: {url}: {e}") from e
            time.sleep(2 ** attempt)
    return dest


def fetch_json(url: str, cache_name: str):
    path = CACHE / "api" / cache_name
    if not path.exists():
        fetch(url, path)
    return json.loads(path.read_text())


def polyhaven_files(asset_id: str) -> dict:
    return fetch_json(f"https://api.polyhaven.com/files/{asset_id}", f"polyhaven_files_{asset_id}.json")


def polyhaven_info(asset_id: str) -> dict:
    return fetch_json(f"https://api.polyhaven.com/info/{asset_id}", f"polyhaven_info_{asset_id}.json")


def polyhaven_map(asset_id: str, key: str, res: str = "2k", fmts=("exr", "png", "jpg")) -> Path | None:
    """One map of a Poly Haven texture (key: Diffuse, nor_gl, arm, AO, Rough, Displacement...)."""
    files = polyhaven_files(asset_id)
    if key not in files or res not in files[key]:
        return None
    variants = files[key][res]
    for fmt in fmts:
        if fmt in variants:
            f = variants[fmt]
            return fetch(f["url"], CACHE / "polyhaven" / asset_id / res / Path(f["url"]).name, f.get("md5"))
    return None


def polyhaven_hdri(asset_id: str, res: str = "8k", fmt: str = "exr") -> Path:
    f = polyhaven_files(asset_id)["hdri"][res][fmt]
    return fetch(f["url"], CACHE / "polyhaven" / asset_id / Path(f["url"]).name, f.get("md5"))


def ambientcg_material(asset_id: str, res: str = "2K", fmt: str = "PNG") -> Path:
    """Download and unzip an ambientCG material; returns the folder with its maps."""
    name = f"{asset_id}_{res}-{fmt}"
    folder = CACHE / "ambientcg" / name
    if folder.exists() and any(folder.iterdir()):
        return folder
    z = fetch(f"https://ambientcg.com/get?file={name}.zip", CACHE / "ambientcg" / f"{name}.zip")
    with zipfile.ZipFile(z) as zf:
        zf.extractall(folder)
    return folder


# ----------------------------------------------------------------------------------------------
# Image I/O
# ----------------------------------------------------------------------------------------------

def read_exr(path: Path | str) -> np.ndarray:
    """EXR -> float32 (H, W, C) with C = 1, 3 or 4 (RGB order)."""
    import OpenEXR
    with OpenEXR.File(str(path)) as f:
        ch = f.channels()
        if "RGBA" in ch:
            return np.asarray(ch["RGBA"].pixels, dtype=np.float32)
        if "RGB" in ch:
            return np.asarray(ch["RGB"].pixels, dtype=np.float32)
        if all(n in ch for n in ("R", "G", "B")):
            return np.stack([np.asarray(ch[n].pixels, dtype=np.float32) for n in ("R", "G", "B")], -1)
        for n in ("Y", "R", "L", "Z"):
            if n in ch:
                return np.asarray(ch[n].pixels, dtype=np.float32)[..., None]
        names = [n for n in ch.keys() if n != "A"] or list(ch.keys())
        arr = np.asarray(ch[names[0]].pixels, dtype=np.float32)
        return arr[..., None] if arr.ndim == 2 else arr


def read_image(path: Path | str) -> np.ndarray:
    """Any texture map -> float32 (H, W, C) in [0, 1] for 8/16-bit files (raw values for EXR).
    16-bit PNGs keep their precision (decoded with our own PNG reader when Pillow would truncate)."""
    path = Path(path)
    if path.suffix.lower() == ".exr":
        return read_exr(path)
    if path.suffix.lower() == ".png":
        import sys
        sys.path.insert(0, str(ROOT / "tools" / "pack"))
        from pngio import read_png  # handles 8/16-bit grey/RGB/RGBA exactly
        try:
            a, _ = read_png(path)
            a = np.asarray(a)
            scale = 65535.0 if a.dtype == np.uint16 else 255.0
            a = a.astype(np.float32) / scale
            return a[..., None] if a.ndim == 2 else a
        except Exception:
            pass
    with Image.open(path) as im:
        im.load()
        if im.mode in ("I;16", "I;16B", "I"):
            a = np.asarray(im, dtype=np.float32) / 65535.0
            return a[..., None]
        if im.mode not in ("L", "RGB", "RGBA"):
            im = im.convert("RGB")
        a = np.asarray(im, dtype=np.float32) / 255.0
        return a[..., None] if a.ndim == 2 else a


def to_u8(a: np.ndarray) -> np.ndarray:
    return np.clip(np.rint(np.asarray(a, dtype=np.float32) * 255.0), 0, 255).astype(np.uint8)


def write_webp(path: Path | str, arr: np.ndarray, quality: int = 90, lossless: bool = False,
               alpha_quality: int = 100, method: int = 6) -> int:
    """Write uint8 (H, W, 3|4) or float [0,1] array as WebP. RGB under alpha is kept exactly (exact=True)."""
    a = arr if arr.dtype == np.uint8 else to_u8(arr)
    if a.ndim == 2:
        a = np.repeat(a[..., None], 3, -1)
    mode = "RGBA" if a.shape[2] == 4 else "RGB"
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.fromarray(np.ascontiguousarray(a), mode)
    kw = dict(quality=quality, method=method, exact=True)
    if lossless:
        kw["lossless"] = True
    if mode == "RGBA":
        kw["alpha_quality"] = alpha_quality
    im.save(path, "WEBP", **kw)
    return path.stat().st_size


def read_webp(path: Path | str) -> np.ndarray:
    with Image.open(path) as im:
        im.load()
        return np.asarray(im)


# ----------------------------------------------------------------------------------------------
# Colour
# ----------------------------------------------------------------------------------------------

def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    c = np.asarray(c, dtype=np.float32)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def linear_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.clip(np.asarray(c, dtype=np.float32), 0.0, None)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055).astype(np.float32)


LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)


def luminance(rgb: np.ndarray) -> np.ndarray:
    return np.tensordot(rgb[..., :3], LUMA, axes=([-1], [0])).astype(np.float32)


# ----------------------------------------------------------------------------------------------
# Tileable filtering (everything wraps, so tiling survives processing)
# ----------------------------------------------------------------------------------------------

def gaussian_wrap(a: np.ndarray, sigma: float) -> np.ndarray:
    """Periodic Gaussian blur via FFT (2D or 3D with channels last)."""
    a = np.asarray(a, dtype=np.float32)
    h, w = a.shape[:2]
    fy = np.fft.fftfreq(h)[:, None]
    fx = np.fft.rfftfreq(w)[None, :]
    g = np.exp(-2.0 * (np.pi * sigma) ** 2 * (fx * fx + fy * fy)).astype(np.float32)
    if a.ndim == 2:
        return np.fft.irfft2(np.fft.rfft2(a) * g, s=(h, w)).astype(np.float32)
    out = np.empty_like(a)
    for c in range(a.shape[2]):
        out[..., c] = np.fft.irfft2(np.fft.rfft2(a[..., c]) * g, s=(h, w))
    return out


def downsample2(a: np.ndarray) -> np.ndarray:
    """2x box downsample (keeps tiling exact for even sizes)."""
    h, w = a.shape[:2]
    a = a[: h // 2 * 2, : w // 2 * 2]
    return 0.25 * (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2])


def resize_to(a: np.ndarray, size: int) -> np.ndarray:
    """Resize a square float map to size x size (box halving, then Lanczos for any remainder)."""
    while a.shape[0] >= 2 * size and a.shape[1] >= 2 * size:
        a = downsample2(a)
    if a.shape[0] == size and a.shape[1] == size:
        return a.astype(np.float32)
    chans = [] if a.ndim == 3 else None
    if a.ndim == 2:
        return np.asarray(Image.fromarray(a.astype(np.float32), "F").resize((size, size), Image.LANCZOS), dtype=np.float32)
    for c in range(a.shape[2]):
        chans.append(np.asarray(Image.fromarray(a[..., c].astype(np.float32), "F").resize((size, size), Image.LANCZOS), dtype=np.float32))
    return np.stack(chans, -1)


def seam_ratio(img: np.ndarray) -> float:
    """Mean abs difference across the wrap edges divided by the mean neighbour difference inside.
    A seamless texture gives ~1; the plan's test requires <= 1.5."""
    a = np.asarray(img, dtype=np.float32)
    if a.ndim == 3:
        a = a[..., :3].mean(-1)
    inside_x = np.abs(a[:, 1:] - a[:, :-1]).mean()
    inside_y = np.abs(a[1:, :] - a[:-1, :]).mean()
    edge_x = np.abs(a[:, 0] - a[:, -1]).mean()
    edge_y = np.abs(a[0, :] - a[-1, :]).mean()
    return float(max(edge_x / max(inside_x, 1e-9), edge_y / max(inside_y, 1e-9)))


def make_seamless(a: np.ndarray, border: float = 0.12) -> np.ndarray:
    """Hide wrap seams by cross-fading with a half-shifted copy near the edges (only used when a
    source does not tile). Works on (H, W, C) float arrays."""
    h, w = a.shape[:2]
    shifted = np.roll(a, (h // 2, w // 2), axis=(0, 1))
    y = np.minimum(np.arange(h), h - 1 - np.arange(h)) / (border * h)
    x = np.minimum(np.arange(w), w - 1 - np.arange(w)) / (border * w)
    m = np.clip(np.minimum(y[:, None], x[None, :]), 0, 1)
    m = m * m * (3 - 2 * m)
    if a.ndim == 3:
        m = m[..., None]
    return (a * m + shifted * (1 - m)).astype(np.float32)


def tile_preview(rgb_u8: np.ndarray, n: int = 3, size: int = 768) -> Image.Image:
    im = Image.fromarray(np.ascontiguousarray(rgb_u8[..., :3]))
    im = im.resize((size // n, size // n), Image.LANCZOS)
    out = Image.new("RGB", (size // n * n, size // n * n))
    for i in range(n):
        for j in range(n):
            out.paste(im, (i * (size // n), j * (size // n)))
    return out


def load_fragment() -> dict:
    if FRAGMENT.exists():
        return json.loads(FRAGMENT.read_text())
    return {"terrainLayers": {}, "roadSurfaces": {}, "textures": {}, "sky": {}}


def update_fragment(section: str, entries: dict) -> None:
    """Merge entries into one section of public/data/manifests/textures.json (atomic replace)."""
    frag = load_fragment()
    for k in ("terrainLayers", "roadSurfaces", "textures", "sky"):
        frag.setdefault(k, {})
    frag[section].update(entries)
    FRAGMENT.parent.mkdir(parents=True, exist_ok=True)
    tmp = FRAGMENT.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(frag, indent=1) + "\n")
    tmp.replace(FRAGMENT)
