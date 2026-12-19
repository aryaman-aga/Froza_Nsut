"""Sky presets from Poly Haven "pure sky" HDRIs (8k EXR, CC0): background, radiance and sun.

    .venv/bin/python tools/assets/textures/skies.py [--only golden,midday,overcast]

Per preset (architecture section 6, plan Task 4a):
  public/data/sky/<preset>/env.png   RGBE equirect 2048x1024 (rows +90..-90 deg), sun removed
  public/data/sky/<preset>/bg.jpg    upper hemisphere 8192x2048 (zenith..horizon), sRGB(L'/(1+L')), L' = L*2^exposure, q90
  public/data/sky/<preset>/sun.json  {direction, color, illuminance, exposure, ...}
and the `sky` section of public/data/manifests/textures.json.

Method:
  1. Find the sun (brightest point; for overcast the centre of the brightest smoothed glow).
  2. Grow a disc around it until its rim is below a few times the median sky luminance (the sun's
     aureole goes with the sun), then in-paint the disc with a harmonic (Laplace) fill from its rim.
  3. The removed energy is the sun: illuminance = sum(excess luminance * pixel solid angle), colour =
     excess RGB normalised to max 1, direction = excess-weighted centroid.
  4. Rotate in yaw (whole-column shift, exact) so the sun sits where the map wants it: golden toward
     the south-west (over the lake from Vellhaven), midday toward the south.
  5. The pure-sky files mirror the sky below the horizon (a fake calm-water reflection with a second
     sun in it). For image-based lighting in a valley that is wrong, so the lower hemisphere becomes
     sunlit ground (albedo ~0.09, green-brown), hazing into the horizon colour over the last 4 degrees.
  6. exposure = log2(0.8*pi / E), E = illuminance*max(sin(sun elevation), 0) + horizontal sky irradiance.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pack"))
import texlib as T  # noqa: E402
from pngio import write_png  # noqa: E402

PRESETS = {
    # heading = atan2(x, z): 0 = toward +Z (south), -90 = west. Golden: south-west, over the lake.
    "golden": dict(source="qwantani_late_afternoon_puresky", heading=-45.0, mode="disc",
                   r_min=2.5, r_max=7.0, k_p99=12.0, k_mean=5.0),
    "midday": dict(source="kloofendal_48d_partly_cloudy_puresky", heading=-12.0, mode="disc",
                   r_min=2.5, r_max=7.0, k_p99=12.0, k_mean=5.0),
    "overcast": dict(source="kloofendal_overcast_puresky", heading=-30.0, mode="glow",
                     r_min=10.0, r_max=10.0, k_p99=1e9, k_mean=1e9),
}
GROUND_ALBEDO = np.array([0.080, 0.092, 0.058], np.float32)  # sunlit valley floor: meadow, forest, rock
GROUND_SUNLIT = 0.75          # fraction of the horizontal irradiance the average ground patch receives
HAZE_DEG = 4.0
ENV_W, ENV_H = 2048, 1024


# ----------------------------------------------------------------------------------------------
# Geometry (architecture equirect convention)
# ----------------------------------------------------------------------------------------------

def row_elevation(h: int) -> np.ndarray:
    """Elevation (radians) of each row centre, row 0 at the top (+90 deg)."""
    return np.radians(90.0 - (np.arange(h) + 0.5) * 180.0 / h)


def col_azimuth(w: int) -> np.ndarray:
    """phi (radians) of each column centre: u = (c + 0.5)/w, phi = (u - 0.5) * 2 pi."""
    return ((np.arange(w) + 0.5) / w - 0.5) * 2 * np.pi


def direction(phi: float, theta: float) -> np.ndarray:
    return np.array([math.cos(phi) * math.cos(theta), math.sin(theta), math.sin(phi) * math.cos(theta)])


def pixel_solid_angle(h: int, w: int) -> np.ndarray:
    return ((2 * np.pi / w) * (np.pi / h) * np.cos(row_elevation(h))).astype(np.float64)


# ----------------------------------------------------------------------------------------------
# Harmonic in-painting (coarse-to-fine Jacobi)
# ----------------------------------------------------------------------------------------------

def harmonic_fill(img: np.ndarray, unknown: np.ndarray) -> np.ndarray:
    """Fill img (h, w, c) where `unknown` is True with the solution of Laplace's equation whose
    boundary values are the known pixels around it. The unknown region must not touch the border."""
    def down(v, k):
        h, w = k.shape
        h2, w2 = h // 2 * 2, w // 2 * 2
        v, k = v[:h2, :w2], k[:h2, :w2]
        kk = k[0::2, 0::2] + k[1::2, 0::2] + k[0::2, 1::2] + k[1::2, 1::2]
        vv = (v[0::2, 0::2] * k[0::2, 0::2, None] + v[1::2, 0::2] * k[1::2, 0::2, None]
              + v[0::2, 1::2] * k[0::2, 1::2, None] + v[1::2, 1::2] * k[1::2, 1::2, None])
        vv = vv / np.maximum(kk, 1e-9)[..., None]
        return vv.astype(np.float32), (kk > 0).astype(np.float32)

    def jacobi(v, k, iters):
        m = k < 0.5
        for _ in range(iters):
            avg = 0.25 * (np.roll(v, 1, 0) + np.roll(v, -1, 0) + np.roll(v, 1, 1) + np.roll(v, -1, 1))
            v[m] = avg[m]
        return v

    known = (~unknown).astype(np.float32)
    levels = [(img.astype(np.float32).copy(), known)]
    while min(levels[-1][1].shape) > 24 and (levels[-1][1] < 0.5).any():
        levels.append(down(*levels[-1]))
    v, k = levels[-1]
    m = k < 0.5
    if m.any():
        v[m] = v[~m].mean(0)
    v = jacobi(v, k, 600)
    for lv in range(len(levels) - 2, -1, -1):
        fv, fk = levels[lv]
        up = np.repeat(np.repeat(v, 2, 0), 2, 1)
        pad_h, pad_w = fv.shape[0] - up.shape[0], fv.shape[1] - up.shape[1]
        if pad_h or pad_w:
            up = np.pad(up, ((0, pad_h), (0, pad_w), (0, 0)), mode="edge")
        fm = fk < 0.5
        fv = fv.copy()
        fv[fm] = up[fm]
        v = jacobi(fv, fk, 150 if lv > 0 else 300)
    return v


# ----------------------------------------------------------------------------------------------
# Sun extraction
# ----------------------------------------------------------------------------------------------

def find_sun(lum: np.ndarray, mode: str) -> tuple[int, int]:
    """Row, column of the sun centre in a full-resolution luminance image (upper hemisphere)."""
    h, w = lum.shape
    f = 8
    small = lum[: h // 2].reshape(h // 2 // f, f, w // f, f).mean((1, 3))
    sigma = 0.6 if mode == "disc" else 3.0 * (small.shape[0] * 2) / 180.0  # glow: ~3 deg
    sm = T.gaussian_wrap(small, sigma)
    r, c = np.unravel_index(np.argmax(sm), sm.shape)
    r, c = r * f + f // 2, c * f + f // 2
    if mode == "disc":  # refine: centroid of the brightest pixels within ~1 deg
        rad = int(round(w / 360.0 * 1.0))
        r0, r1 = max(r - rad, 0), min(r + rad + 1, h // 2)
        cols = np.arange(c - rad, c + rad + 1) % w
        win = lum[r0:r1][:, cols]
        thr = 0.5 * win.max()
        wgt = np.maximum(win - thr, 0)
        rr, cc = np.mgrid[r0:r1, 0:len(cols)]
        r = int(round((rr * wgt).sum() / wgt.sum()))
        c = int(cols[int(round((cc * wgt).sum() / wgt.sum()))])
    return int(r), int(c)


def extract_sun(img: np.ndarray, cfg: dict, log) -> dict:
    """Remove the sun from img (in place, full-res equirect, sun column already centred) and return its
    measurements. img: (H, W, 3) float32 linear radiance."""
    h, w = img.shape[:2]
    lum = T.luminance(img)
    r_s, c_s = find_sun(lum, cfg["mode"])
    theta = row_elevation(h)
    phi = col_azimuth(w)
    d_sun = direction(phi[c_s], theta[r_s])
    med = float(np.median(lum[: h // 2: 4, ::4]))

    # Local patch around the sun, big enough for r_max (+margin).
    px_per_deg = w / 360.0
    rmax = cfg["r_max"]
    half_r = int(math.ceil((rmax + 1.5) * px_per_deg))
    stretch = 1.0 / max(math.cos(theta[r_s]) - math.sin(math.radians(rmax + 1.5)), 0.2)
    half_c = int(math.ceil((rmax + 1.5) * px_per_deg * stretch))
    r0, r1 = max(r_s - half_r, 0), min(r_s + half_r + 1, h)
    c0, c1 = c_s - half_c, c_s + half_c + 1
    assert c0 >= 0 and c1 <= w, "sun must be centred before extraction"
    th = theta[r0:r1][:, None]
    ph = phi[c0:c1][None, :]
    dirs = np.stack([np.cos(ph) * np.cos(th), np.broadcast_to(np.sin(th), (r1 - r0, c1 - c0)), np.sin(ph) * np.cos(th)], -1)
    ang = np.degrees(np.arccos(np.clip(dirs @ d_sun, -1, 1)))
    plum = lum[r0:r1, c0:c1]

    # Radius: grow until the rim is below k x the median sky.
    radius = cfg["r_min"]
    r_try = cfg["r_min"]
    while r_try <= rmax:
        ring = plum[(ang >= r_try) & (ang < r_try + 0.25)]
        radius = r_try
        if ring.size and np.percentile(ring, 99) < cfg["k_p99"] * med and ring.mean() < cfg["k_mean"] * med:
            break
        r_try += 0.25
    unknown = ang < radius
    patch = img[r0:r1, c0:c1].copy()
    filled = harmonic_fill(patch, unknown)
    excess = (patch - filled) * unknown[..., None]
    dom = pixel_solid_angle(h, w)[r0:r1][:, None]
    e_rgb = (excess * dom[..., None]).reshape(-1, 3).sum(0)
    e_lum = float(T.luminance(e_rgb[None, :].astype(np.float32))[0])
    pos = np.maximum(T.luminance(excess), 0) * dom
    centroid = (dirs * pos[..., None]).reshape(-1, 3).sum(0)
    centroid /= np.linalg.norm(centroid)
    img[r0:r1, c0:c1] = np.where(unknown[..., None], filled, patch)
    col = np.maximum(e_rgb, 1e-6)
    col = col / col.max()
    log(f"  sun at row {r_s} col {c_s}: elevation {math.degrees(theta[r_s]):.2f} deg, removal radius {radius:.2f} deg, "
        f"median sky {med:.4g}, sun illuminance {e_lum:.4g}, colour {np.round(col, 3).tolist()}")
    return {"direction": centroid, "color": col, "illuminance": max(e_lum, 1e-6), "radius_deg": radius,
            "median_sky": med, "row": r_s, "col": c_s}


# ----------------------------------------------------------------------------------------------
# Encoding
# ----------------------------------------------------------------------------------------------

def encode_rgbe(rgb: np.ndarray) -> np.ndarray:
    """Linear RGB -> RGBE uint8 such that value = rgb * 2^(e - 136) (architecture section 2)."""
    v = np.maximum(rgb.astype(np.float64), 0.0)
    m = v.max(-1)
    out = np.zeros(v.shape[:-1] + (4,), np.uint8)
    ok = m > 2.0 ** -120
    f, ex = np.frexp(m[ok])                                  # m = f * 2^ex, f in [0.5, 1)
    ex = ex.astype(np.int64)
    mant = np.rint(v[ok] * np.ldexp(1.0, 8 - ex)[:, None])  # max channel -> f * 256 in [128, 256]
    over = mant.max(-1) > 255
    ex = np.where(over, ex + 1, ex)
    mant = np.where(over[:, None], np.rint(v[ok] * np.ldexp(1.0, 8 - ex)[:, None]), mant)
    out[ok, :3] = np.clip(mant, 0, 255).astype(np.uint8)
    out[ok, 3] = np.clip(ex + 128, 1, 255).astype(np.uint8)
    return out


def decode_rgbe(rgba: np.ndarray) -> np.ndarray:
    e = rgba[..., 3].astype(np.int32)
    s = np.where(e == 0, 0.0, np.ldexp(1.0, e - 136))
    return rgba[..., :3].astype(np.float64) * s[..., None]


def box_down(img: np.ndarray, f: int) -> np.ndarray:
    h, w, c = img.shape
    return img.reshape(h // f, f, w // f, f, c).mean((1, 3))


def sky_irradiance(env: np.ndarray) -> float:
    """Cosine-weighted irradiance on a horizontal plane from the upper hemisphere (luminance)."""
    h, w = env.shape[:2]
    lum = T.luminance(env[: h // 2].astype(np.float32)).astype(np.float64)
    theta = row_elevation(h)[: h // 2]
    wgt = pixel_solid_angle(h, w)[: h // 2] * np.sin(theta)
    return float((lum * wgt[:, None]).sum())


def replace_ground(img: np.ndarray, e_total: float) -> None:
    """Lower hemisphere -> sunlit valley ground hazing into the horizon colour (in place)."""
    h, w = img.shape[:2]
    theta = np.degrees(row_elevation(h))
    ground = GROUND_ALBEDO * (GROUND_SUNLIT * e_total / math.pi)
    horizon = img[h // 2 - 1].copy()  # last row above the horizon, per column
    for r in range(h // 2, h):
        t = theta[r]
        wgt = max(0.0, 1.0 + t / HAZE_DEG) ** 2
        img[r] = ground[None, :] * (1 - wgt) + horizon * wgt


# ----------------------------------------------------------------------------------------------

def build(preset: str, log=print) -> dict:
    cfg = PRESETS[preset]
    t0 = time.time()
    src = T.polyhaven_hdri(cfg["source"], "8k", "exr")
    img = T.read_exr(src)[..., :3].astype(np.float32)
    img = np.ascontiguousarray(img)
    h, w = img.shape[:2]
    assert (w, h) == (8192, 4096), (w, h)
    log(f"{preset}: {cfg['source']} {w}x{h} loaded in {time.time() - t0:.0f}s")

    # Centre the sun column first (exact whole-column roll), extract, then roll to the target heading.
    lum = T.luminance(img)
    _, c_s = find_sun(lum, cfg["mode"])
    del lum
    shift1 = w // 2 - c_s
    img = np.roll(img, shift1, axis=1)
    sun = extract_sun(img, cfg, log)
    phi_sun = math.atan2(sun["direction"][2], sun["direction"][0])
    phi_target = math.radians(90.0 - cfg["heading"])
    shift2 = int(round((phi_target - phi_sun) / (2 * math.pi) * w))
    img = np.roll(img, shift2, axis=1)
    dphi = shift2 * 2 * math.pi / w
    d = sun["direction"]
    cphi, sphi = math.cos(dphi), math.sin(dphi)
    d = np.array([d[0] * cphi - d[2] * sphi, d[1], d[0] * sphi + d[2] * cphi])
    d /= np.linalg.norm(d)

    env_up = box_down(img[: h // 2], 4)
    e_sky = sky_irradiance(np.concatenate([env_up, env_up[::-1]], 0))
    e_total = sun["illuminance"] * max(d[1], 0.0) + e_sky
    exposure = math.log2(0.8 * math.pi / e_total)
    replace_ground(img, e_total)
    env = box_down(img, 4)

    out = T.DATA / "sky" / preset
    out.mkdir(parents=True, exist_ok=True)
    env_bytes = write_png(out / "env.png", encode_rgbe(env), {"encoding": "rgbe", "decode": "rgb*2^(a-136)"})
    up = img[: h // 2] * (2.0 ** exposure)
    bg = T.linear_to_srgb(up / (1.0 + up))
    Image.fromarray(T.to_u8(bg)).save(out / "bg.jpg", quality=90, optimize=True)
    sun_json = {
        "direction": [round(float(x), 6) for x in d],
        "color": [round(float(x), 5) for x in sun["color"]],
        "illuminance": round(float(sun["illuminance"]), 5),
        "exposure": round(float(exposure), 5),
        "elevationDeg": round(math.degrees(math.asin(d[1])), 3),
        "headingDeg": round(math.degrees(math.atan2(d[0], d[2])), 3),
        "skyIrradiance": round(e_sky, 5),
        "removedRadiusDeg": sun["radius_deg"],
        "source": f"polyhaven:{cfg['source']} (CC0)",
    }
    (out / "sun.json").write_text(json.dumps(sun_json, indent=1) + "\n")
    entry = {"background": f"sky/{preset}/bg.jpg", "radiance": f"sky/{preset}/env.png",
             "sun": {k: sun_json[k] for k in ("direction", "color", "illuminance", "exposure")}}
    T.update_fragment("sky", {preset: entry})
    log(f"  {preset}: elevation {sun_json['elevationDeg']} deg, heading {sun_json['headingDeg']} deg, "
        f"E_sun {sun['illuminance'] * max(d[1], 0):.4g} + E_sky {e_sky:.4g}, exposure {exposure:.3f}; "
        f"env.png {env_bytes // 1024} KiB, bg.jpg {(out / 'bg.jpg').stat().st_size // 1024} KiB, {time.time() - t0:.0f}s")
    preview(preset, img, d, exposure)
    return sun_json


def tonemap(lin: np.ndarray) -> np.ndarray:
    x = np.maximum(lin, 0) * 0.9
    tm = np.clip((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1)
    return T.to_u8(T.linear_to_srgb(tm))


def preview(preset: str, img: np.ndarray, d: np.ndarray, exposure: float) -> None:
    """Decoded bg.jpg (tone-mapped) with the sun position and compass marks, plus a 75-degree view
    toward the sun from the ground with an analytic sun disc."""
    folder = T.PREVIEWS / "sky"
    folder.mkdir(parents=True, exist_ok=True)
    bg = np.asarray(Image.open(T.DATA / "sky" / preset / "bg.jpg"), dtype=np.float32) / 255.0
    c = np.minimum(T.srgb_to_linear(bg), 0.9999)
    lin = c / (1 - c)  # already exposed (L' = L * 2^exposure)
    small = box_down(lin, 4)  # 2048x512
    im = Image.fromarray(tonemap(small))
    dr = ImageDraw.Draw(im)
    w, h = im.size
    phi = math.atan2(d[2], d[0])
    th = math.asin(d[1])
    x = ((phi / (2 * math.pi)) + 0.5) * w
    y = (1 - th / (math.pi / 2)) * h
    dr.ellipse([x - 9, y - 9, x + 9, y + 9], outline=(255, 40, 40), width=2)
    for name, heading in (("S", 0), ("W", -90), ("N", 180), ("E", 90)):
        ph = math.radians(90 - heading)
        ph = (ph + math.pi) % (2 * math.pi) - math.pi
        xx = (ph / (2 * math.pi) + 0.5) * w
        dr.text((xx - 4, h - 16), name, fill=(255, 255, 0))
    dr.text((6, 6), f"{preset}: sun elev {math.degrees(th):.1f} deg, heading {math.degrees(math.atan2(d[0], d[2])):.0f} deg, exposure {exposure:.2f}", fill=(255, 255, 255))
    im.save(folder / f"{preset}_bg.jpg", quality=88)

    # Perspective view toward the sun (camera at the sun's azimuth, pitched up a little).
    W, H, fov = 960, 540, 75.0
    yaw = math.atan2(d[0], d[2])
    pitch = min(max(th - math.radians(10), math.radians(5)), math.radians(50))
    fwd = np.array([math.sin(yaw) * math.cos(pitch), math.sin(pitch), math.cos(yaw) * math.cos(pitch)])
    right = np.cross(fwd, [0, 1, 0]); right /= np.linalg.norm(right)
    upv = np.cross(right, fwd)
    tan = math.tan(math.radians(fov) / 2)
    ys, xs = np.mgrid[0:H, 0:W]
    px = (2 * (xs + 0.5) / W - 1) * tan * W / H
    py = (1 - 2 * (ys + 0.5) / H) * tan
    rays = fwd[None, None] + px[..., None] * right[None, None] + py[..., None] * upv[None, None]
    rays /= np.linalg.norm(rays, axis=-1, keepdims=True)
    el = np.arcsin(np.clip(rays[..., 1], -1, 1))
    az = np.arctan2(rays[..., 2], rays[..., 0])
    hh, ww = lin.shape[:2]
    cc = np.clip(((az / (2 * np.pi) + 0.5) * ww).astype(int), 0, ww - 1)
    rr = np.clip(((1 - el / (np.pi / 2)) * hh).astype(int), 0, hh - 1)
    view = lin[rr, cc].copy()
    view[el < 0] = np.array([0.05, 0.055, 0.04]) * (2 ** 0)  # ground placeholder
    cosang = rays @ d
    disc = cosang > math.cos(math.radians(0.27))
    view[disc] = 200.0
    Image.fromarray(tonemap(view)).save(folder / f"{preset}_view.jpg", quality=88)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    only = [s for s in a.only.split(",") if s] or list(PRESETS)
    for p in only:
        build(p)


if __name__ == "__main__":
    main()
