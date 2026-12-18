"""Poly Haven rocks, cliffs, stumps, dead wood and dry branches -> game models (LOD0/LOD1).

Photoscans are read with gltf_np (no Blender import), scaled to the catalog's nominal size class where the
scan is much smaller (rocks are scale-ambiguous), welded, and collapse-decimated per LOD. The scan's own
colour/normal/ARM maps are kept (resized to the plan's caps), so the decimated LODs keep the surface detail.
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vegtools as vt  # noqa: E402
from gltf_np import Gltf  # noqa: E402
from conifers import apply_uv_transform, tex_info  # noqa: E402

common = vt.common

# lod: (LOD0, LOD1) triangle targets; tex: max texture px; rot: degrees about +Y (game frame)
SPECS = {
    "rock_moss_a": dict(asset="rock_moss_set_01", node="rock_moss_set_01_rock03", scale=1.0, desat=0.6),
    "rock_moss_b": dict(asset="rock_moss_set_01", node="rock_moss_set_01_rock06", scale=1.0, desat=0.6),
    "rock_moss_c": dict(asset="rock_moss_set_02", node="rock_moss_set_02_rock11", scale=1.15, desat=0.8),
    "boulder_a": dict(asset="boulder_01", node="boulder_01", scale=1.8, desat=0.45),
    "rock_a": dict(asset="rock_07", node="rock_07", scale=6.0, desat=0.4),
    # rock_09 is a flat slab: tilted up about its long axis and sunk, like a slab breaking out of the slope
    "rock_b": dict(asset="rock_09", node="rock_09_LOD0", scale=13.0, tilt=38.0, sink=0.12, desat=0.4),
    "cliff_a": dict(asset="rock_face_01", node="rock_face_01", scale=2.0, tex=2048, lod=(19400, 2900), dist=(60, 600), desat=0.7),
    "cliff_b": dict(asset="rock_face_02", node="rock_face_02", scale=3.5, tex=2048, lod=(19400, 2900), dist=(60, 600), desat=0.7),
    "stone_small": dict(asset="stone_01", node="stone_01", scale=2.5, lod=(2400, 580), cast=False, desat=0.45),
    "stump_a": dict(asset="tree_stump_01", node="tree_stump_01", scale=1.0, collider="stump"),
    "stump_b": dict(asset="tree_stump_02", node="tree_stump_02", scale=1.0, collider="stump"),
    "deadwood_trunk": dict(asset="dead_tree_trunk", node="dead_tree_trunk", scale=2.0, rot=90.0, collider="log"),
    # a loose pile of the three fallen branches (node, degrees about +Y, xz offset in m after scaling)
    "branches_dry": dict(asset="dry_branches_medium_01", scale=1.5, lod=(2400, 580), collider="none", cast=True,
                         parts=[("dry_branches_medium_01_a", 32.0, (0.0, 0.0)),
                                ("dry_branches_medium_01_b", -38.0, (0.32, 0.12)),
                                ("dry_branches_medium_01_c", 78.0, (-0.22, -0.42))]),
}


def build(model_id: str) -> dict:
    t0 = time.time()
    spec = SPECS[model_id]
    cat = vt.CATALOG[model_id]["category"]
    g = Gltf(common.polyhaven_model(spec["asset"], "2k"))
    Ps, Ns, UVs, Fs, mats = [], [], [], [], []
    off = 0
    for node, rot, (ox, oz) in spec.get("parts", [(spec.get("node"), spec.get("rot", 0.0), (0.0, 0.0))]):
        for name, prim in g.primitives(node):
            d = g.load(prim, keys=("POSITION", "NORMAL", "TEXCOORD_0"))
            base, nor, tr, _ = tex_info(g, name)
            Pp = d["POSITION"].astype(np.float64) * spec.get("scale", 1.0)
            if "parts" in spec:  # each piece centred, laid on the ground, then placed in the pile
                Pp[:, [0, 2]] -= (Pp[:, [0, 2]].min(0) + Pp[:, [0, 2]].max(0)) / 2
                Pp[:, 1] -= Pp[:, 1].min() + 0.01
            Pp = rot_y(Pp, rot) + np.array([ox, 0.0, oz])
            Ps.append(Pp)
            UVs.append(apply_uv_transform(d["TEXCOORD_0"], tr))
            Fs.append(d["indices"] + off)
            off += len(d["POSITION"])
            mats.append((name, base, nor))
    P = np.concatenate(Ps)
    UV = np.concatenate(UVs)
    F = np.concatenate(Fs)
    # scale/rotate done above; tilt about the long (Z) axis for slabs; centre the footprint on the origin;
    # ground = 0 (scan bases already sit at y ~ 0), tilted pieces are re-grounded and sunk.
    if spec.get("tilt"):
        a = np.radians(spec["tilt"])
        c, s = np.cos(a), np.sin(a)
        P = np.stack([c * P[:, 0] - s * P[:, 1], s * P[:, 0] + c * P[:, 1], P[:, 2]], 1)
        P[:, 1] -= P[:, 1].min() + spec.get("sink", 0.0)
    above = P[P[:, 1] > np.percentile(P[:, 1], 5)]
    lo, hi = above.min(0), above.max(0)
    P[:, 0] -= (lo[0] + hi[0]) / 2
    P[:, 2] -= (lo[2] + hi[2]) / 2
    H = P[:, 1].max()
    vt.log(model_id, f"{len(F)} tris, size {np.ptp(P[:, 0]):.2f} x {H:.2f} x {np.ptp(P[:, 2]):.2f} m (y min {P[:, 1].min():.2f})")

    common.reset_scene()
    name, base, nor = mats[0]
    arm = None
    if base is not None:
        cand = Path(str(base).replace("_diff_", "_arm_"))
        arm = cand if cand.exists() else None
    tex = spec.get("tex", 1024)
    base_r = vt.resized(base, tex) if base else None
    if base_r is not None and spec.get("desat"):
        base_r = desaturate_warm(base_r, spec["desat"])
    mat = vt.material(f"{model_id}_mat", base=base_r,
                      normal=vt.resized(nor, tex) if nor else None, arm=vt.resized(arm, tex) if arm else None,
                      roughness=0.85, double_sided=model_id == "branches_dry", specular=0.4)
    targets = spec.get("lod", (19400, 2900))
    roots = []
    src = vt.mesh_object(f"{model_id}_src", P, F, uv=UV, material=mat)
    vt.merge_by_distance(src, 1e-5)
    wind = cat in ("groundcover", "shrub")
    for li, tgt in enumerate(targets):
        lod = common.empty(f"LOD{li}")
        roots.append(lod)
        ob = vt.copy_object(src, f"{model_id}_LOD{li}", parent=lod)
        got = vt.decimate(ob, tgt)
        if wind:
            add_wind(ob, H, 0.0 if model_id == "stone_small" else 0.15)
        vt.log(f"LOD{li}: {got} tris")
    vt.bpy.data.objects.remove(src)

    # colliders (model space, axis-aligned)
    top = P[P[:, 1] > 0.02]
    lo, hi = top.min(0), top.max(0)
    kind = spec.get("collider", "box")
    if kind == "none" or cat == "groundcover":
        colliders = []
    elif kind == "stump":
        r = float(np.percentile(np.linalg.norm(top[:, [0, 2]], axis=1), 60))
        colliders = [{"type": "cylinder", "radius": round(r, 3), "height": round(float(hi[1]), 3), "offset": [0, 0, 0]}]
    else:
        w, d = (hi[0] - lo[0]) * 0.82, (hi[2] - lo[2]) * 0.82
        colliders = [{"type": "box", "size": [round(float(w), 3), round(float(hi[1]), 3), round(float(d), 3)],
                      "offset": [round(float((lo[0] + hi[0]) / 2), 3), round(float(hi[1] / 2), 3), round(float((lo[2] + hi[2]) / 2), 3)]}]
    bounds = vt.bounds_g(list(roots[0].children))
    common.save_blend(vt.BLEND_DIR / f"{model_id}.blend")
    stats = vt.export_and_optimize(model_id, roots, max_texture=tex, quality=86)
    entry = vt.model_entry(model_id, [r.name for r in roots], colliders, bounds, spec.get("cast", True), 0.0 if not wind or model_id == "stone_small" else 0.3)
    if spec.get("dist"):
        for l, dd in zip(entry["lods"], spec["dist"]):
            l["maxDistance"] = dd
    vt.write_entry(model_id, entry)
    vt.log(model_id, f"done in {time.time() - t0:.0f} s, colliders {colliders}")
    return stats


def desaturate_warm(src: Path, k: float) -> Path:
    """Scans of sandstone/granite come out red-orange; alpine limestone and gneiss read grey. Pull warm hues
    (red..orange, fading out by yellow-green so moss keeps its colour) toward their own luminance by factor k,
    in linear light so brightness is preserved."""
    from PIL import Image
    out = src.with_name(f"{src.stem}_ds{int(k * 100)}{src.suffix}")
    if out.exists() and out.stat().st_mtime >= src.stat().st_mtime:
        return out
    im = np.asarray(Image.open(src).convert("RGB")).astype(np.float32) / 255.0
    lin = np.where(im <= 0.04045, im / 12.92, ((im + 0.055) / 1.055) ** 2.4)
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
    mx, mn = lin.max(-1), lin.min(-1)
    d = np.maximum(mx - mn, 1e-6)
    hue = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60.0
    hue = np.where(hue > 300, hue - 360, hue)  # -60..300
    w = np.clip((62.0 - hue) / 22.0, 0, 1) * np.clip((hue + 40.0) / 20.0, 0, 1)  # 1 for -20..40 deg, 0 past 62
    L = (0.2126 * r + 0.7152 * g + 0.0722 * b)[..., None]
    f = (1.0 - w * (1.0 - k))[..., None]
    lin = L + (lin - L) * f
    srgb = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.clip(lin, 0, None) ** (1 / 2.4) - 0.055)
    Image.fromarray((np.clip(srgb, 0, 1) * 255 + 0.5).astype(np.uint8)).save(out, quality=92)
    return out


def rot_y(P: np.ndarray, deg: float) -> np.ndarray:
    """Rotate game-frame points about +Y by deg."""
    if not deg:
        return P
    a = np.radians(deg)
    c, s = np.cos(a), np.sin(a)
    return np.stack([c * P[:, 0] + s * P[:, 2], P[:, 1], -s * P[:, 0] + c * P[:, 2]], 1)


def add_wind(ob, H: float, amount: float):
    """_WIND for ground cover: sway grows with height above the ground."""
    me = ob.data
    co = np.zeros(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", co)
    z = co.reshape(-1, 3)[:, 2]
    h = np.clip(z / max(H, 1e-3), 0, 1)
    W = np.stack([h * amount, h * amount, np.full(len(z), 0.5)], 1).astype(np.float32)
    a = me.attributes.new("_WIND", "FLOAT_VECTOR", "POINT")
    a.data.foreach_set("vector", W.ravel())


if __name__ == "__main__":
    for mid in sys.argv[1:]:
        build(mid)
