"""Turn a Poly Haven photo-scanned texture into a game PBR set (architecture section 6):

    <prefix>_albedo.webp  RGBA, RGB = sRGB albedo, A = height (1..255), q 88
    <prefix>_normal.webp  RGB tangent-space normal, OpenGL convention (green = +Y = toward image row 0), q 92
    <prefix>_arm.webp     RGB = ambient occlusion, roughness, metalness (0), q 90

Processing (all filters wrap, so the maps keep tiling):
  * albedo: sRGB -> linear, divide by a heavily blurred luminance (removes baked large-scale lighting
    and the tile-sized blotches that make repetition visible), calibrate the linear mean to a
    plausible real-world albedo, optional saturation/tint, soft shoulder, back to sRGB;
  * height: displacement, high-passed and normalised to the 0.5..99.5 percentiles;
  * normal: low-frequency tilt removed, optional strength, renormalised;
  * ARM: AO softened, roughness remapped into a plausible range, metalness 0.
Also writes previews: a 3x3 tiled albedo and a perspective "from the car" render (see render_ground).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

import texlib as T

SIZE = 2048


@dataclass
class SetSpec:
    name: str                     # layer / road kind
    source: str                   # Poly Haven texture id
    out: str                      # output prefix relative to public/data, e.g. "textures/terrain/grass"
    albedo: float                 # target linear mean luminance
    saturation: float = 1.0
    tint: tuple = (1.0, 1.0, 1.0)  # multiplied in linear space, renormalised to keep luminance
    flatten_sigma: float = 1 / 10  # blur sigma as a fraction of the texture width
    flatten: float = 1.0          # 0..1 strength of the low-frequency flattening
    chroma_flatten: float = 0.0   # 0..1: also even out low-frequency hue/saturation blotches
    normal_strength: float = 1.0
    normal_flatten_px: float = 64.0  # remove normal-map tilt at scales above ~2x this (px at 2048): kills tiling lines
    detail_contrast: float = 1.0  # scales albedo detail around its local mean (snow is nearly uniform in colour)
    despeckle: float = 0.0        # >0: in-paint small dark marks darker than local*(1-despeckle) (snow twigs)
    rough: tuple = (0.0, 1.0, 1.0, 0.0)  # (lo, hi, scale, offset): r' = clip(r*scale+offset, lo, hi)
    ao_strength: float = 0.7      # 0 = no AO, 1 = AO as scanned
    tile: float | None = None     # metres per repeat (default: the scan's real-world size)
    albedo_quality: int = 88      # plan: q 88; very smooth maps (snow) need more or block noise shows at the wrap
    notes: str = ""
    extra: dict = field(default_factory=dict)


def _fetch(spec: SetSpec) -> dict:
    src = spec.source
    maps = {
        "diffuse": T.polyhaven_map(src, "Diffuse", "4k", fmts=("jpg", "png")) or T.polyhaven_map(src, "Diffuse", "2k", fmts=("jpg", "png")),
        "normal": T.polyhaven_map(src, "nor_gl", "2k", fmts=("exr", "png", "jpg")),
        "arm": T.polyhaven_map(src, "arm", "2k", fmts=("exr", "png", "jpg")),
        "disp": T.polyhaven_map(src, "Displacement", "2k", fmts=("exr", "png", "jpg")),
    }
    if maps["arm"] is None:
        maps["ao"] = T.polyhaven_map(src, "AO", "2k", fmts=("exr", "png", "jpg"))
        maps["rough"] = T.polyhaven_map(src, "Rough", "2k", fmts=("exr", "png", "jpg"))
    return maps


def _tile_metres(spec: SetSpec) -> float:
    if spec.tile:
        return float(spec.tile)
    info = T.polyhaven_info(spec.source)
    dims = info.get("dimensions") or [2000, 2000]
    return round(float(dims[0]) / 1000.0, 3)


def build_albedo(spec: SetSpec, diffuse_srgb: np.ndarray) -> np.ndarray:
    lin = T.srgb_to_linear(diffuse_srgb[..., :3])
    lum = T.luminance(lin)
    mean = float(lum.mean())
    if spec.flatten > 0:
        blur = T.gaussian_wrap(lum, spec.flatten_sigma * lin.shape[1])
        factor = np.power(mean / np.maximum(blur, 1e-4), spec.flatten)
        lin = lin * factor[..., None]
    if spec.chroma_flatten > 0:
        # Even out low-frequency colour blotches: divide each channel's blurred chromaticity by the global one.
        lum = T.luminance(lin)
        chroma = lin / np.maximum(lum[..., None], 1e-5)
        cblur = T.gaussian_wrap(chroma, spec.flatten_sigma * lin.shape[1])
        cmean = chroma.reshape(-1, 3).mean(0)
        lin = lin * np.power(cmean / np.maximum(cblur, 1e-4), spec.chroma_flatten)
    if spec.detail_contrast != 1.0:
        local = T.gaussian_wrap(lin, 8.0)
        lin = np.maximum(local + (lin - local) * spec.detail_contrast, 0.0)
    tint = np.asarray(spec.tint, dtype=np.float32)
    tint = tint / float(T.luminance(tint[None, :])[0])
    lin = lin * tint
    if spec.saturation != 1.0:
        lum = T.luminance(lin)[..., None]
        lin = np.maximum(lum + (lin - lum) * spec.saturation, 0.0)
    # Calibrate the mean (a couple of passes because of the shoulder).
    for _ in range(3):
        lin = lin * (spec.albedo / max(float(T.luminance(lin).mean()), 1e-6))
        lin = _shoulder(lin)
    return T.linear_to_srgb(lin)


def _shoulder(lin: np.ndarray, knee: float = 0.85, top: float = 0.98) -> np.ndarray:
    """Soft clip above `knee` so calibration never hard-clips highlights (snow)."""
    x = np.maximum(lin - knee, 0.0)
    span = top - knee
    return np.where(lin > knee, knee + span * (1.0 - np.exp(-x / span)), lin).astype(np.float32)


def build_height(disp: np.ndarray) -> np.ndarray:
    h = disp[..., 0].astype(np.float32)
    h = h - 0.8 * T.gaussian_wrap(h, SIZE / 12)
    h = T.gaussian_wrap(h, 0.7)  # a touch of smoothing: same blend behaviour, ~15 % smaller alpha
    lo, hi = np.percentile(h, [0.5, 99.5])
    h = np.clip((h - lo) / max(hi - lo, 1e-6), 0.0, 1.0)
    return h


def build_normal(spec: SetSpec, nor: np.ndarray) -> np.ndarray:
    n = nor[..., :3].astype(np.float32) * 2.0 - 1.0
    # Remove low-frequency tilt (large-scale slope of the scanned patch shows as tile-sized shading).
    lowxy = T.gaussian_wrap(n[..., :2], spec.normal_flatten_px)
    n[..., :2] -= lowxy
    n[..., :2] *= spec.normal_strength
    n[..., 2] = np.maximum(n[..., 2], 0.05)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def build_arm(spec: SetSpec, arm: np.ndarray | None, ao: np.ndarray | None, rough: np.ndarray | None) -> np.ndarray:
    if arm is not None:
        a, r = arm[..., 0], arm[..., 1]
    else:
        a = ao[..., 0] if ao is not None else np.ones((SIZE, SIZE), np.float32)
        r = rough[..., 0] if rough is not None else np.full((SIZE, SIZE), 0.9, np.float32)
    a = 1.0 - spec.ao_strength * (1.0 - np.clip(a, 0, 1))
    lo, hi, scale, offset = spec.rough
    r = np.clip(r * scale + offset, lo, hi)
    return np.stack([a, r, np.zeros_like(a)], -1).astype(np.float32)


def _despeckle(strength: float, diffuse: np.ndarray, nor: np.ndarray, disp: np.ndarray):
    """In-paint small dark marks (twigs, dirt specks) that make repetition obvious on smooth materials:
    pixels darker than (1 - strength) x the local level are replaced by a normalised-convolution fill,
    in every map, so they stay consistent."""
    lum = T.luminance(diffuse[..., :3])
    local = T.gaussian_wrap(lum, 12.0)
    raw = (lum < local * (1.0 - strength)).astype(np.float32)

    def fill(a: np.ndarray, grow: float, radius: float) -> np.ndarray:
        mask = np.clip(T.gaussian_wrap(raw, grow) * 4.0, 0.0, 1.0)  # grow and soften
        keep = 1.0 - mask
        num = T.gaussian_wrap(a * keep[..., None], radius)
        den = T.gaussian_wrap(keep, radius)[..., None]
        return a * keep[..., None] + (num / np.maximum(den, 1e-3)) * mask[..., None]

    # The marks' relief (dents around twigs) is wider than their colour: grow the mask more there.
    return fill(diffuse, 3.0, 10.0), fill(nor, 10.0, 24.0), fill(disp, 10.0, 24.0)


def process(spec: SetSpec, section: str) -> dict:
    maps = _fetch(spec)
    diffuse = T.resize_to(T.read_image(maps["diffuse"]), SIZE)
    nor = T.resize_to(T.read_image(maps["normal"]), SIZE)
    disp = T.resize_to(T.read_image(maps["disp"]), SIZE) if maps.get("disp") else np.full((SIZE, SIZE, 1), 0.5, np.float32)
    armsrc = T.resize_to(T.read_image(maps["arm"]), SIZE) if maps.get("arm") else None
    ao = T.resize_to(T.read_image(maps["ao"]), SIZE) if maps.get("ao") else None
    rough = T.resize_to(T.read_image(maps["rough"]), SIZE) if maps.get("rough") else None

    if T.seam_ratio(diffuse) > 1.3:  # source does not tile well: blend every map the same way
        diffuse, nor, disp = T.make_seamless(diffuse), T.make_seamless(nor), T.make_seamless(disp)
        armsrc = T.make_seamless(armsrc) if armsrc is not None else None
        ao = T.make_seamless(ao) if ao is not None else None
        rough = T.make_seamless(rough) if rough is not None else None

    if spec.despeckle > 0:
        diffuse, nor, disp = _despeckle(spec.despeckle, diffuse, nor, disp)
    albedo = build_albedo(spec, diffuse)
    height = build_height(disp)
    normal = build_normal(spec, nor)
    arm = build_arm(spec, armsrc, ao, rough)

    rgba = np.concatenate([T.to_u8(albedo), (1 + np.rint(height * 254)).astype(np.uint8)[..., None]], -1)
    out = T.DATA / spec.out
    sizes = {
        "albedo": T.write_webp(f"{out}_albedo.webp", rgba, quality=spec.albedo_quality, alpha_quality=70),
        "normal": T.write_webp(f"{out}_normal.webp", T.to_u8(normal), quality=92),
        "arm": T.write_webp(f"{out}_arm.webp", T.to_u8(arm), quality=90),
    }
    tile = _tile_metres(spec)
    entry = {"albedo": f"{spec.out}_albedo.webp", "normal": f"{spec.out}_normal.webp",
             "arm": f"{spec.out}_arm.webp", "tile": tile}
    stats = {
        "source": f"polyhaven:{spec.source}", "tile": tile,
        "albedo_mean": round(float(T.luminance(T.srgb_to_linear(albedo)).mean()), 4),
        "rough_mean": round(float(arm[..., 1].mean()), 3), "ao_mean": round(float(arm[..., 0].mean()), 3),
        "seam": round(T.seam_ratio(rgba[..., :3].astype(np.float32)), 2),
        "kib": {k: v // 1024 for k, v in sizes.items()},
    }
    T.update_fragment(section, {spec.name: entry})
    return stats


# ----------------------------------------------------------------------------------------------
# Previews
# ----------------------------------------------------------------------------------------------

def _mips(img: np.ndarray) -> list[np.ndarray]:
    levels = [img.astype(np.float32)]
    while levels[-1].shape[0] > 1:
        levels.append(T.downsample2(levels[-1]))
    return levels


def _bilinear_wrap(img: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    x = u * w - 0.5
    y = v * h - 0.5
    x0 = np.floor(x).astype(np.int64)
    y0 = np.floor(y).astype(np.int64)
    fx = (x - x0)[..., None].astype(np.float32)
    fy = (y - y0)[..., None].astype(np.float32)
    x0 %= w
    y0 %= h
    x1 = (x0 + 1) % w
    y1 = (y0 + 1) % h
    return ((img[y0, x0] * (1 - fx) + img[y0, x1] * fx) * (1 - fy) + (img[y1, x0] * (1 - fx) + img[y1, x1] * fx) * fy)


def _sample(mips: list[np.ndarray], u: np.ndarray, v: np.ndarray, lod: np.ndarray) -> np.ndarray:
    lod = np.clip(lod, 0, len(mips) - 1)
    l0 = np.floor(lod).astype(np.int32)
    f = (lod - l0)[..., None].astype(np.float32)
    out = np.zeros(u.shape + (mips[0].shape[2],), np.float32)
    for lv in np.unique(l0):
        m = l0 == lv
        a = _bilinear_wrap(mips[lv], u[m], v[m])
        b = _bilinear_wrap(mips[min(lv + 1, len(mips) - 1)], u[m], v[m])
        out[m] = a * (1 - f[m]) + b * f[m]
    return out


def render_ground(albedo_u8: np.ndarray, normal_u8: np.ndarray, arm_u8: np.ndarray, tile: float,
                  size=(960, 540), eye=1.25, pitch_deg=-9.0, fov_deg=55.0, sun_elev=14.0, sun_az=-35.0,
                  ss=2, aniso=8.0) -> Image.Image:
    """Ray-cast a flat ground plane from a car's eye height with a low sun: what the textures look like
    at 1-50 m, with trilinear + (approximate) anisotropic filtering like the GPU. Returns sRGB image."""
    W, H = size[0] * ss, size[1] * ss
    alb = _mips(T.srgb_to_linear(albedo_u8[..., :3].astype(np.float32) / 255))
    nor = _mips(normal_u8[..., :3].astype(np.float32) / 255 * 2 - 1)
    arm = _mips(arm_u8[..., :3].astype(np.float32) / 255)
    tan_half = math.tan(math.radians(fov_deg) / 2)
    ys, xs = np.mgrid[0:H, 0:W].astype(np.float32)
    px = (2 * (xs + 0.5) / W - 1) * tan_half * W / H
    py = (1 - 2 * (ys + 0.5) / H) * tan_half
    cp, sp = math.cos(math.radians(pitch_deg)), math.sin(math.radians(pitch_deg))
    # camera looks along +z (world), x right... use world: forward f=(0,sp,cp), up=(0,cp,-sp), right=(1,0,0)
    dx, dy, dz = px, py * cp + sp, -py * sp + cp
    norm = np.sqrt(dx * dx + dy * dy + dz * dz)
    dx, dy, dz = dx / norm, dy / norm, dz / norm
    ground = dy < -1e-4
    t = np.where(ground, -eye / np.minimum(dy, -1e-4), 0)
    wx, wz = dx * t, dz * t
    u, v = wx / tile, wz / tile
    # texel footprint from screen-space derivatives
    dudx, dudy = np.gradient(u, axis=1), np.gradient(u, axis=0)
    dvdx, dvdy = np.gradient(v, axis=1), np.gradient(v, axis=0)
    lx = np.sqrt(dudx ** 2 + dvdx ** 2) * albedo_u8.shape[1]
    ly = np.sqrt(dudy ** 2 + dvdy ** 2) * albedo_u8.shape[1]
    major, minor = np.maximum(lx, ly), np.minimum(lx, ly)
    lod = np.log2(np.maximum(np.maximum(major / aniso, minor), 1e-6))
    img = np.zeros((H, W, 3), np.float32)
    g = ground
    ug, vg, lg = u[g], v[g], lod[g]
    a = _sample(alb, ug, vg, lg)
    n = _sample(nor, ug, vg, lg)
    r = _sample(arm, ug, vg, lg)
    # tangent space -> world: x = +X (u), y = image up = -Z, z = +Y
    nw = np.stack([n[:, 0], n[:, 2], -n[:, 1]], -1)
    nw /= np.linalg.norm(nw, axis=-1, keepdims=True)
    se, sa = math.radians(sun_elev), math.radians(sun_az)
    L = np.array([math.sin(sa) * math.cos(se), math.sin(se), math.cos(sa) * math.cos(se)], np.float32)
    V = -np.stack([dx[g], dy[g], dz[g]], -1)
    Hh = (L + V)
    Hh /= np.linalg.norm(Hh, axis=-1, keepdims=True)
    ndl = np.clip(nw @ L, 0, 1)
    ndv = np.clip((nw * V).sum(-1), 1e-3, 1)
    ndh = np.clip((nw * Hh).sum(-1), 0, 1)
    rough = np.clip(r[:, 1], 0.05, 1)
    alpha = rough * rough
    D = alpha ** 2 / (math.pi * ((ndh ** 2) * (alpha ** 2 - 1) + 1) ** 2)
    k = (rough + 1) ** 2 / 8
    G = (ndl / (ndl * (1 - k) + k)) * (ndv / (ndv * (1 - k) + k))
    F = 0.04 + 0.96 * (1 - np.clip((V * Hh).sum(-1), 0, 1)) ** 5
    spec = D * G * F / np.maximum(4 * ndl * ndv, 1e-3)
    sun = np.array([1.0, 0.78, 0.55], np.float32) * 3.2
    sky = np.array([0.32, 0.42, 0.62], np.float32) * 0.9
    ao = r[:, 0:1]
    col = a * (sun * ndl[:, None] / 1.0) + spec[:, None] * sun * ndl[:, None] + a * sky * ao * (0.6 + 0.4 * nw[:, 1:2])
    # simple aerial perspective
    fog = 1 - np.exp(-t[g] / 900.0)
    col = col * (1 - fog[:, None]) + np.array([0.55, 0.6, 0.7], np.float32) * fog[:, None]
    img[g] = col
    skyrow = np.clip(dy[~g], 0, 1)[:, None]
    img[~g] = np.array([0.75, 0.72, 0.68], np.float32) * (1 - skyrow) + np.array([0.3, 0.45, 0.8], np.float32) * skyrow
    img = img.reshape(size[1], ss, size[0], ss, 3).mean((1, 3))
    # tone map (ACES fit) and sRGB
    x = img * 0.9
    tm = np.clip((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1)
    return Image.fromarray(T.to_u8(T.linear_to_srgb(tm)))


def previews(spec: SetSpec, entry_tile: float, folder: Path) -> list[Path]:
    alb = T.read_webp(T.DATA / f"{spec.out}_albedo.webp")
    nor = T.read_webp(T.DATA / f"{spec.out}_normal.webp")
    arm = T.read_webp(T.DATA / f"{spec.out}_arm.webp")
    folder.mkdir(parents=True, exist_ok=True)
    p1 = folder / f"{spec.name}_3x3.jpg"
    T.tile_preview(alb, 3, 768).save(p1, quality=88)
    p2 = folder / f"{spec.name}_ground.jpg"
    im = render_ground(alb, nor, arm, entry_tile)
    ImageDraw.Draw(im).text((8, 8), f"{spec.name} ({spec.source}, {entry_tile} m/tile)", fill=(255, 255, 255))
    im.save(p2, quality=88)
    return [p1, p2]


def contact_sheet(paths: list[Path], out: Path, cols: int = 3, width: int = 480) -> Path:
    ims = [Image.open(p).convert("RGB") for p in paths]
    h = int(ims[0].height * width / ims[0].width)
    rows = (len(ims) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * width, rows * h))
    for i, im in enumerate(ims):
        sheet.paste(im.resize((width, h), Image.LANCZOS), ((i % cols) * width, (i // cols) * h))
    sheet.save(out, quality=86)
    return out


def run(specs: list[SetSpec], section: str, preview_dir: Path, only: list[str] | None = None) -> None:
    import json
    for spec in specs:
        if only and spec.name not in only:
            continue
        stats = process(spec, section)
        print(spec.name, json.dumps(stats), flush=True)
        previews(spec, stats["tile"], preview_dir)
    ground = [preview_dir / f"{s.name}_ground.jpg" for s in specs if (preview_dir / f"{s.name}_ground.jpg").exists()]
    if ground:
        contact_sheet(ground, preview_dir / f"{section}_ground_sheet.jpg")
