"""Checks for Task 4a outputs (terrain/road texture sets, misc textures, skies).

    .venv/bin/python -m pytest tools/assets/textures -q
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import texlib  # noqa: E402

DATA = texlib.DATA
LAYERS = ["grass", "forest", "rock", "scree", "snow", "dirt", "beach", "field"]
ROADS = ["asphalt", "asphalt_old", "cobble", "gravel", "dirt"]
MISC = ["water_normal_a", "water_normal_b", "noise", "cloud_shadow"]
SKY_ELEVATION = {"golden": (4.0, 15.0), "midday": (40.0, 65.0), "overcast": (0.0, 90.0)}
# Plan: plausible linear albedo means (others: our own choice, kept within a sane band).
ALBEDO_RANGE = {
    ("terrainLayers", "grass"): (0.06, 0.12), ("terrainLayers", "forest"): (0.05, 0.09),
    ("terrainLayers", "rock"): (0.12, 0.25), ("terrainLayers", "snow"): (0.70, 0.85),
    ("roadSurfaces", "asphalt"): (0.05, 0.09), ("roadSurfaces", "asphalt_old"): (0.05, 0.09),
    ("roadSurfaces", "gravel"): (0.15, 0.25),
}


def fragment() -> dict:
    assert texlib.FRAGMENT.exists(), f"{texlib.FRAGMENT} missing"
    return json.loads(texlib.FRAGMENT.read_text())


def texture_sets():
    f = fragment()
    for sec, names in (("terrainLayers", LAYERS), ("roadSurfaces", ROADS)):
        for n in names:
            if n in f.get(sec, {}):
                yield sec, n, f[sec][n]


def load(rel: str) -> np.ndarray:
    with Image.open(DATA / rel) as im:
        im.load()
        return np.asarray(im)


# ----------------------------------------------------------------------------------------------

def test_fragment_complete():
    f = fragment()
    assert sorted(f["terrainLayers"]) == sorted(LAYERS)
    assert sorted(f["roadSurfaces"]) == sorted(ROADS)
    for k in MISC:
        assert k in f["textures"], k
    assert sorted(f["sky"]) == ["golden", "midday", "overcast"]
    refs = []
    for sec in ("terrainLayers", "roadSurfaces"):
        for s in f[sec].values():
            assert s["tile"] > 0
            refs += [s["albedo"], s["normal"], s["arm"]]
    refs += list(f["textures"].values())
    for s in f["sky"].values():
        refs += [s["background"], s["radiance"]]
    for r in refs:
        assert (DATA / r).exists(), f"missing {r}"
        assert (DATA / r).stat().st_size < 30 * 1024 * 1024


def test_texture_sizes():
    for sec, name, s in texture_sets():
        for k in ("albedo", "normal", "arm"):
            with Image.open(DATA / s[k]) as im:
                assert im.size == (2048, 2048), (sec, name, k, im.size)
                if k == "albedo":
                    assert im.mode == "RGBA", (sec, name, im.mode)
                    a = np.asarray(im)[..., 3]
                    assert a.min() >= 1, "alpha 0 would let decoders drop RGB"
                    assert a.max() - a.min() > 64, "height in alpha should use the range"
    f = fragment()["textures"]
    sizes = {"water_normal_a": 1024, "water_normal_b": 1024, "noise": 256, "cloud_shadow": 1024}
    for k, n in sizes.items():
        with Image.open(DATA / f[k]) as im:
            assert im.size == (n, n), (k, im.size)
            if k == "noise":
                assert im.mode == "RGBA"
            assert n & (n - 1) == 0


def test_tiling_seams():
    for sec, name, s in texture_sets():
        for k in ("albedo", "normal"):
            r = texlib.seam_ratio(load(s[k]).astype(np.float32))
            assert r <= 1.5, f"{sec}.{name}.{k} seam ratio {r:.2f}"
    for k in MISC:
        r = texlib.seam_ratio(load(fragment()["textures"][k]).astype(np.float32))
        assert r <= 1.5, f"textures.{k} seam ratio {r:.2f}"


def test_albedo_calibration():
    for sec, name, s in texture_sets():
        rgb = texlib.srgb_to_linear(load(s["albedo"])[..., :3].astype(np.float32) / 255.0)
        mean = float(texlib.luminance(rgb).mean())
        lo, hi = ALBEDO_RANGE.get((sec, name), (0.04, 0.30))
        assert lo <= mean <= hi, f"{sec}.{name} linear albedo mean {mean:.3f} not in [{lo}, {hi}]"


def test_normals_and_arm():
    for sec, name, s in texture_sets():
        n = load(s["normal"]).astype(np.float32) / 255.0 * 2 - 1
        assert n[..., 2].mean() > 0.6, f"{sec}.{name}: normal map not tangent-space +Z"
        assert abs(n[..., 0].mean()) < 0.08 and abs(n[..., 1].mean()) < 0.08, f"{sec}.{name}: normal map tilted"
        length = np.sqrt((n[..., :3] ** 2).sum(-1))
        assert 0.9 < length.mean() < 1.1
        arm = load(s["arm"]).astype(np.float32) / 255.0
        assert arm[..., 2].mean() < 0.02, f"{sec}.{name}: metalness should be 0"
        assert 0.3 <= arm[..., 1].mean() <= 1.0, f"{sec}.{name}: roughness mean {arm[..., 1].mean():.2f}"
        assert arm[..., 0].mean() > 0.5, f"{sec}.{name}: AO too dark"


# ----------------------------------------------------------------------------------------------
# Skies (architecture section 6: equirect convention, RGBE env, bg.jpg upper hemisphere)

def decode_rgbe(rgba: np.ndarray) -> np.ndarray:
    e = rgba[..., 3].astype(np.int32)
    scale = np.where(e == 0, 0.0, np.ldexp(1.0, e - 136)).astype(np.float64)
    return rgba[..., :3].astype(np.float64) * scale[..., None]


def decode_bg(rgb: np.ndarray, exposure: float) -> np.ndarray:
    c = texlib.srgb_to_linear(rgb.astype(np.float32) / 255.0).astype(np.float64)
    c = np.minimum(c, 0.9999)
    return (c / (1.0 - c)) / (2.0 ** exposure)


def directions(h: int, w: int, top_deg: float, bottom_deg: float):
    u = (np.arange(w) + 0.5) / w
    phi = (u - 0.5) * 2 * np.pi
    theta = np.radians(top_deg + (np.arange(h) + 0.5) / h * (bottom_deg - top_deg))
    ct, st = np.cos(theta)[:, None], np.sin(theta)[:, None]
    return np.stack([np.cos(phi)[None, :] * ct, np.broadcast_to(st, (h, w)), np.sin(phi)[None, :] * ct], -1), theta


@pytest.mark.parametrize("preset", ["golden", "midday", "overcast"])
def test_sky_encoding(preset):
    entry = fragment()["sky"][preset]
    sun = entry["sun"]
    on_disk = json.loads((DATA / f"sky/{preset}/sun.json").read_text())
    for k in ("direction", "color", "illuminance", "exposure"):
        assert np.allclose(on_disk[k], sun[k], rtol=1e-4, atol=1e-6), k
    d = np.array(sun["direction"], dtype=np.float64)
    assert abs(np.linalg.norm(d) - 1) < 1e-4
    elev = math.degrees(math.asin(d[1]))
    lo, hi = SKY_ELEVATION[preset]
    assert lo <= elev <= hi, f"{preset} sun elevation {elev:.1f}"
    assert abs(max(sun["color"]) - 1) < 1e-4 and min(sun["color"]) > 0
    assert sun["illuminance"] > 0

    env_rgba = load(entry["radiance"])
    assert env_rgba.shape == (1024, 2048, 4)
    env = decode_rgbe(env_rgba)
    bg_rgb = load(entry["background"])
    assert bg_rgb.shape[:2] == (2048, 8192)
    bg = decode_bg(bg_rgb[..., :3], sun["exposure"])

    lum_env = env @ np.array([0.2126, 0.7152, 0.0722])
    lum_bg = bg @ np.array([0.2126, 0.7152, 0.0722])
    # Horizon rows: env row 511 (+0.09 deg) vs the bottom rows of bg (0 .. +0.18 deg).
    h_env = lum_env[511].mean()
    h_bg = lum_bg[-4:].mean()
    assert abs(h_bg / h_env - 1) <= 0.15, f"{preset}: horizon bg {h_bg:.4g} vs env {h_env:.4g}"
    # Mid-sky band agrees too (same exposure, same yaw).
    band_env = lum_env[256 - 16:256 + 16].mean()        # ~45 deg elevation
    band_bg = lum_bg[1024 - 64:1024 + 64].mean()
    assert abs(band_bg / band_env - 1) <= 0.15, f"{preset}: 45-degree band bg {band_bg:.4g} vs env {band_env:.4g}"

    # Sun removed: nothing within 2 deg of the sun exceeds 20x the median sky luminance.
    dirs, _ = directions(1024, 2048, 90.0, -90.0)
    cosang = dirs @ d
    near = cosang > math.cos(math.radians(2.0))
    upper = lum_env[:512]
    median = float(np.median(upper))
    assert near.any()
    assert lum_env[near].max() <= 20 * median, f"{preset}: sun not removed ({lum_env[near].max():.3g} vs median {median:.3g})"
    # Same in the background (bg covers the upper hemisphere only).
    dirs_bg, _ = directions(2048, 8192, 90.0, 0.0)
    near_bg = (dirs_bg @ d) > math.cos(math.radians(2.0))
    if near_bg.any():
        assert lum_bg[near_bg].max() <= 20 * median * 1.2, f"{preset}: sun still visible in bg.jpg"

    # Exposure follows the formula from the plan.
    _, theta = directions(1024, 2048, 90.0, -90.0)
    dom = (2 * np.pi / 2048) * (np.pi / 1024) * np.cos(theta)  # solid angle per pixel row
    w = (np.sin(theta) * dom)[:512]
    e_sky = float((lum_env[:512] * w[:, None]).sum())
    e_total = sun["illuminance"] * max(d[1], 0) + e_sky
    assert abs(sun["exposure"] - math.log2(0.8 * math.pi / e_total)) < 0.05


def test_sky_sun_azimuths():
    f = fragment()["sky"]
    g = np.array(f["golden"]["sun"]["direction"])
    assert g[0] < 0 and g[2] > 0, "golden sun should be south-west (x < 0, z > 0)"
    m = np.array(f["midday"]["sun"]["direction"])
    az = math.degrees(math.atan2(m[0], m[2]))  # heading convention: 0 = +Z (south)
    assert abs(az) < 30, f"midday sun should be toward the south (heading {az:.0f})"
