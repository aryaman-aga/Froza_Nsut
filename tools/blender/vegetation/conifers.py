"""Poly Haven conifers (fir/pine trees, young trees and saplings) -> game trees.

The scans carry every needle as its own little card (0.4-7 million triangles). We keep the real wood
(trunk decimated per LOD; branches pruned to their largest pieces, never collapse-decimated, which turns thin
tubes into fins) and replace the needles with baked spray cards:

  1. Needle elements (connected components with < 40 triangles) are grouped by the twig stem they grow on
     (nearest stem component): one LOD0 cluster = one real twig with all its needles.
  2. LOD1/LOD2 merge neighbouring twigs into fewer, larger clusters (k-means, y weighted x2 so clusters follow
     the branch layers), sized from the triangle budget.
  3. Every cluster becomes a crossed pair of cards: a horizontal-ish one in its PCA plane (e1, e2) and one
     through its main axis (e1, e3), so the crown keeps its coverage from the side (the player's view) as well as
     from above. Representative clusters per LOD are rendered with Cycles (orthographic, emission = source
     texture, alpha-clipped needles) from the top and from the side into a 2048 atlas (colour+alpha and a
     tangent-space normal pass); each card uses the template view with the closest aspect ratio.
  4. Atlas albedo is calibrated to measured conifer needle reflectance; far-LOD bands get thicker alpha.
  5. Per-card vertex colour = crown ambient occlusion from a needle-density voxel grid (+ slight variation);
     vertex normals blend the card normal with an ellipsoidal crown normal; _WIND written on every vertex.
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import bpy
import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vegtools as vt  # noqa: E402
from gltf_np import Gltf  # noqa: E402

common = vt.common

# Linear albedo target for needles (spruce/fir needle reflectance ~0.03-0.04 red/blue, ~0.08-0.09 green).
NEEDLE_ALBEDO = (0.050, 0.085, 0.038)

# budget: triangles per LOD (kept ~3 % under check_assets BUDGETS); trunk: trunk triangles per LOD;
# branches: branch triangles per LOD (largest pieces kept).
SPECS = {
    "tree_fir": dict(asset="fir_tree_01", node="fir_tree_01_a_LOD0", wind=0.8,
                     budget=(43500, 8700, 2420), trunk=(4000, 600, 110), branches=(7000, 1100, 0)),
    "tree_pine": dict(asset="pine_tree_01", node="pine_tree_01_a_LOD0", wind=0.8,
                      budget=(43500, 8700, 2420), trunk=(4000, 600, 110), branches=(7000, 1100, 0)),
    "tree_fir_young": dict(asset="fir_sapling_medium", node="fir_sapling_medium_c_LOD0", wind=0.8,
                           budget=(43500, 8700, 2420), trunk=(2500, 500, 100), branches=(2500, 600, 0)),
    "tree_pine_young": dict(asset="pine_sapling_medium", node="pine_sapling_medium_c_LOD0", wind=0.8,
                            budget=(43500, 8700, 2420), trunk=(2500, 500, 100), branches=(2500, 600, 0)),
    "tree_fir_sapling": dict(asset="fir_sapling", node="fir_sapling_a", wind=0.6,
                             budget=(8700, 2420), trunk=(500, 120), branches=(400, 0), atlas=1024),
    "tree_pine_sapling": dict(asset="pine_sapling_small", node="pine_sapling_small_a", wind=0.6,
                              budget=(8700, 2420), trunk=(500, 120), branches=(400, 0), atlas=1024),
}


def tex_info(g: Gltf, mat_name: str):
    """(base image path, normal image path, uv transform, alphaMode) of a glTF material."""
    for m in g.j["materials"]:
        if m.get("name") != mat_name:
            continue
        pb = m.get("pbrMetallicRoughness", {})

        def img(ti):
            if not ti:
                return None, None
            t = g.j["textures"][ti["index"]]
            uri = g.j["images"][t["source"]]["uri"]
            tr = ti.get("extensions", {}).get("KHR_texture_transform")
            return g.path.parent / uri, tr

        base, tr = img(pb.get("baseColorTexture"))
        nor, _ = img(m.get("normalTexture"))
        return base, nor, tr, m.get("alphaMode")
    return None, None, None, None


def apply_uv_transform(uv: np.ndarray, tr) -> np.ndarray:
    uv = uv.astype(np.float64)
    if tr:
        uv = uv * np.array(tr.get("scale", [1, 1])) + np.array(tr.get("offset", [0, 0]))
    return np.stack([uv[:, 0], 1.0 - uv[:, 1]], 1)  # glTF (v down) -> Blender (v up)


def classify(name: str) -> str:
    n = name.lower()
    if "twig" in n or "leaf" in n or "leaves" in n or "needle" in n:
        return "foliage"
    if "dead" in n:
        return "dead"
    if "trunk" in n:
        return "trunk"
    return "branch"


def find_twig_maps(asset: str, base: Path) -> tuple[Path, Path | None]:
    """Colour and alpha images for the foliage template render (PNG with real alpha preferred)."""
    folder = base.parent
    d = folder / f"{asset}_twig_diff_2k.png"
    a = folder / f"{asset}_twig_alpha_2k.png"
    if d.exists():
        from PIL import Image
        im = Image.open(d)
        if im.mode == "RGBA" and np.asarray(im)[..., 3].min() < 200:
            return d, None
        return d, (a if a.exists() else None)
    return base, (a if a.exists() else None)


def prune_components(P: np.ndarray, F: np.ndarray, target: int) -> np.ndarray:
    """Face mask keeping the largest connected pieces (by bbox diagonal) up to ~target triangles."""
    if target <= 0:
        return np.zeros(len(F), bool)
    if len(F) <= target:
        return np.ones(len(F), bool)
    _, inv = np.unique(np.round(P, 4), axis=0, return_inverse=True)
    inv = inv.ravel()
    F2 = inv[F]
    nc, lab = vt.components(F2, inv.max() + 1)
    Pw = np.zeros((inv.max() + 1, 3))
    Pw[inv] = P
    mn = np.full((nc, 3), 1e9)
    mx = np.full((nc, 3), -1e9)
    np.minimum.at(mn, lab, Pw)
    np.maximum.at(mx, lab, Pw)
    diag = np.linalg.norm(mx - mn, axis=1)
    tl = lab[F2[:, 0]]
    tpc = np.bincount(tl, minlength=nc)
    keep = np.zeros(nc, bool)
    tot = 0
    for c in np.argsort(-diag):
        if tot + tpc[c] > target and tot > 0:
            continue
        keep[c] = True
        tot += tpc[c]
        if tot >= target * 0.97:
            break
    return keep[tl]


def main_stem_mask(P: np.ndarray, F: np.ndarray) -> np.ndarray:
    """Faces of the main stem: the connected piece that starts lowest and reaches highest."""
    _, inv = np.unique(np.round(P, 4), axis=0, return_inverse=True)
    inv = inv.ravel()
    F2 = inv[F]
    nc, lab = vt.components(F2, inv.max() + 1)
    if nc == 1:
        return np.ones(len(F), bool)
    Pw = np.zeros((inv.max() + 1, 3))
    Pw[inv] = P
    ymin = np.full(nc, 1e9)
    ymax = np.full(nc, -1e9)
    np.minimum.at(ymin, lab, Pw[:, 1])
    np.maximum.at(ymax, lab, Pw[:, 1])
    main = int(np.argmax((ymax - ymin) - 3.0 * (ymin - ymin.min())))
    return lab[F2[:, 0]] == main


def build(model_id: str) -> dict:
    t0 = time.time()
    spec = SPECS[model_id]
    cat = vt.CATALOG[model_id]["category"]
    asset = spec["asset"]
    gpath = common.polyhaven_model(asset, "2k")
    try:
        common.polyhaven_texture(asset, "2k", maps=("twig_alpha", "twig_diff"), fmt="png")
    except Exception as e:  # noqa: BLE001
        vt.log("no png twig maps:", e)
    g = Gltf(gpath)
    nlod = len(spec["budget"])
    rng = np.random.default_rng(sum(map(ord, model_id)))

    # ------------------------------------------------------------------ load and classify primitives
    wood = []
    fol = None
    for name, prim in g.primitives(spec["node"]):
        kind = classify(name)
        d = g.load(prim, keys=("POSITION", "NORMAL", "TEXCOORD_0"))
        base, nor, tr, _ = tex_info(g, name)
        if kind == "foliage":
            if fol is not None:
                off = len(fol["P"])
                fol["P"] = np.concatenate([fol["P"], d["POSITION"]])
                fol["N"] = np.concatenate([fol["N"], d["NORMAL"]])
                fol["UVg"] = np.concatenate([fol["UVg"], d["TEXCOORD_0"]])
                fol["F"] = np.concatenate([fol["F"], d["indices"] + off])
            else:
                fol = dict(P=d["POSITION"].astype(np.float64), N=d["NORMAL"].astype(np.float64),
                           UVg=d["TEXCOORD_0"].astype(np.float64), F=d["indices"], base=base, tr=tr)
        else:
            uv = d.get("TEXCOORD_0")
            if uv is None:
                P = d["POSITION"]
                uv = np.stack([np.arctan2(P[:, 0], P[:, 2]) / (2 * np.pi) + 0.5, P[:, 1] / 2.0], 1)
                tr = None
            wood.append(dict(kind=kind, P=d["POSITION"].astype(np.float64), UV=apply_uv_transform(uv, tr),
                             F=d["indices"], base=base, nor=nor))
    assert fol is not None, "no foliage primitive"
    if not any(w["kind"] == "trunk" for w in wood):   # saplings: the main stem lives in the branch mesh
        for w in wood:
            if w["kind"] == "branch":
                w["kind"] = "trunk"
    # a "trunk" mesh holding several pieces (young trees, saplings): main stem = trunk, the rest = branches
    extra = []
    for w in wood:
        if w["kind"] == "trunk":
            mstem = main_stem_mask(w["P"], w["F"])
            if not mstem.all():
                extra.append(dict(w, F=w["F"][~mstem], kind="branch"))
                w["F"] = w["F"][mstem]
    wood.extend(extra)

    allwood = np.concatenate([w["P"] for w in wood])
    low = allwood[allwood[:, 1] < allwood[:, 1].min() + 0.3]
    origin = np.array([np.median(low[:, 0]), 0.0, np.median(low[:, 2])])
    for w in wood:
        w["P"] = w["P"] - origin
    fol["P"] = fol["P"] - origin
    H = max(fol["P"][:, 1].max(), (allwood - origin)[:, 1].max())
    vt.log(model_id, f"height {H:.2f} m, foliage tris {len(fol['F'])}, wood {[(w['kind'], len(w['F'])) for w in wood]}")

    # ------------------------------------------------------------------ needles vs stems, twig groups
    nc, lab = vt.components(fol["F"], len(fol["P"]))
    tri_lab = lab[fol["F"][:, 0]]
    tpc = np.bincount(tri_lab, minlength=nc)
    is_stem = tpc >= 40
    cnt_v = np.bincount(lab, minlength=nc)
    comp_center = np.stack([np.bincount(lab, weights=fol["P"][:, k], minlength=nc) for k in range(3)], 1) / np.maximum(cnt_v, 1)[:, None]
    needle_comps = np.where(~is_stem & (tpc > 0))[0]
    stem_comps = np.where(is_stem)[0]
    group_of_comp = np.full(nc, -1, np.int64)
    if len(stem_comps) >= 30:
        sv = np.where(is_stem[lab])[0]
        _, nn = cKDTree(fol["P"][sv]).query(comp_center[needle_comps], k=1)
        group_of_comp[needle_comps] = lab[sv[nn]]
        group_of_comp[stem_comps] = stem_comps
        _, inv = np.unique(group_of_comp[group_of_comp >= 0], return_inverse=True)
        group_of_comp[group_of_comp >= 0] = inv
    else:
        group_of_comp[needle_comps] = vt.kmeans(comp_center[needle_comps] * np.array([1.0, 2.0, 1.0]), 2000)
    ng = int(group_of_comp.max()) + 1
    tri_group = group_of_comp[tri_lab]
    needle_count = np.bincount(group_of_comp[needle_comps], minlength=ng)
    vt.log(f"elements: {len(needle_comps)} needle, {len(stem_comps)} stem -> {ng} twig groups, "
           f"needles/group median {np.median(needle_count):.0f}")

    trunk_pts = np.concatenate([w["P"][np.unique(w["F"])] for w in wood if w["kind"] == "trunk"])

    def axis_at(y):
        sel = np.abs(trunk_pts[:, 1] - y) < 0.5
        if sel.sum() < 10:
            return np.array([0.0, 0.0])
        return np.median(trunk_pts[sel][:, [0, 2]], 0)

    # ------------------------------------------------------------------ wood per LOD (sets the card budget)
    wood_lod = []
    for li in range(nlod):
        parts = []
        for w in wood:
            if w["kind"] == "trunk" and spec["trunk"][li] > 0:
                parts.append((w, np.ones(len(w["F"]), bool), spec["trunk"][li]))
        br = [w for w in wood if w["kind"] != "trunk"]
        if br and spec["branches"][li] > 0:
            tot = sum(len(w["F"]) for w in br)
            for w in br:
                tgt = int(spec["branches"][li] * len(w["F"]) / tot)
                parts.append((w, prune_components(w["P"], w["F"], tgt), None))
        wood_lod.append(parts)
    wood_tris = [sum(min(t, int(m.sum())) if t else int(m.sum()) for (_, m, t) in parts) for parts in wood_lod]

    # ------------------------------------------------------------------ clusters per LOD (crossed cards: 4 tris each)
    tri_center = fol["P"][fol["F"]].mean(1)
    fidx = np.where(tri_group >= 0)[0]
    gcent = np.stack([np.bincount(tri_group[fidx], weights=tri_center[fidx, k], minlength=ng) for k in range(3)], 1)
    gcent /= np.maximum(np.bincount(tri_group[fidx], minlength=ng), 1)[:, None]
    lod_clusters = []
    for li in range(nlod):
        K = max(50, (spec["budget"][li] - wood_tris[li]) // 4)
        if K >= ng:
            lod_clusters.append(np.arange(ng))
        else:
            lod_clusters.append(vt.kmeans(gcent * np.array([1.0, 2.0, 1.0]), K, w=needle_count + 1, seed=li + 1))
        vt.log(f"LOD{li}: wood {wood_tris[li]} tris, {lod_clusters[-1].max() + 1} clusters")

    up = np.array([0.0, 1.0, 0.0])
    frames_lod, tris_lod = [], []
    for li in range(nlod):
        cl_of_tri = lod_clusters[li][tri_group[fidx]]
        order = np.argsort(cl_of_tri, kind="stable")
        K = lod_clusters[li].max() + 1
        starts = np.searchsorted(cl_of_tri[order], np.arange(K + 1))
        tris = fidx[order]
        tris_lod.append((tris, starts))
        frames = []
        for k in range(K):
            tk = tris[starts[k]:starts[k + 1]]
            if len(tk) < 2:
                frames.append(None)
                continue
            pts = fol["P"][fol["F"][tk].ravel()]
            c = pts.mean(0)
            ax = axis_at(c[1])
            out = np.array([c[0] - ax[0], 0.0, c[2] - ax[1]])
            out /= max(np.linalg.norm(out), 1e-6)
            f = vt.pca_frame(pts, up=up, axis_hint=out, trim=(1.5, 98.5))
            e = f[4]
            if e[1] - e[0] < 1e-3 or e[3] - e[2] < 1e-3:
                frames.append(None)
                continue
            if e[5] - e[4] < 0.35 * (e[3] - e[2]):   # keep the side card from being a sliver
                mid = (e[5] + e[4]) / 2
                hh = 0.175 * (e[3] - e[2])
                e = e.copy()
                e[4], e[5] = mid - hh, mid + hh
                f = (f[0], f[1], f[2], f[3], e)
            frames.append(f)
        frames_lod.append(frames)

    # ------------------------------------------------------------------ atlas: two views per template
    atlas_px = spec.get("atlas", 2048)
    sc = atlas_px / 2048
    atlas = vt.Atlas(atlas_px)
    color_src, alpha_src = find_twig_maps(asset, fol["base"])
    UVfol = apply_uv_transform(fol["UVg"], fol["tr"])
    band_specs = [(512, 128, 12), (512, 192, 8), (256, 192, 8)][:nlod]
    lod_tpl, band_rows = [], []
    for li in range(nlod):
        frames = frames_lod[li]
        valid = [k for k, f in enumerate(frames) if f is not None]
        ext = np.array([frames[k][4] for k in valid])
        asp_top = (ext[:, 1] - ext[:, 0]) / (ext[:, 3] - ext[:, 2])
        asp_side = (ext[:, 1] - ext[:, 0]) / (ext[:, 5] - ext[:, 4])
        size = ext[:, 1] - ext[:, 0]
        cw, ch, ntpl = band_specs[li]
        ntpl = min(ntpl, len(valid))
        vt.log(f"LOD{li} aspect top p50 {np.median(asp_top):.2f} side p50 {np.median(asp_side):.2f}, size p50 {np.median(size):.2f} m")
        picks = []
        med = np.median(size)
        for q in (np.arange(ntpl) + 0.5) / ntpl:
            target = np.quantile(asp_top, q)
            score = np.abs(np.log(asp_top / target)) + 0.6 * np.abs(np.log(size / med))
            for cidx in np.argsort(score):
                if valid[cidx] not in picks:
                    picks.append(valid[cidx])
                    break
        y0 = atlas.y
        cells = atlas.band(int(cw * sc), int(ch * sc), 2 * len(picks))
        band_rows.append((y0, atlas.y))
        tris, starts = tris_lod[li]
        tpls = []
        for j, k in enumerate(picks):
            o, e1, e2, e3, ex = frames[k]
            tk = tris[starts[k]:starts[k + 1]]
            vids, inv = np.unique(fol["F"][tk].ravel(), return_inverse=True)
            rects = []
            for view, (A, B, C) in enumerate(((e1, e2, e3), (e1, e3, -e2))):
                M = np.stack([A, B, C], 1)
                Pl = (fol["P"][vids] - o) @ M
                Nl = fol["N"][vids] @ M
                ext_v = np.array([ex[0], ex[1], ex[2], ex[3]]) if view == 0 else np.array([ex[0], ex[1], ex[4], ex[5]])
                rect, _ = atlas.add(cells[2 * j + view], Pl, Nl, UVfol[vids], inv.reshape(-1, 3), ext_v)
                rects.append(rect)
            tpls.append(dict(top=rects[0], side=rects[1], asp_top=(ex[1] - ex[0]) / (ex[3] - ex[2]),
                             asp_side=(ex[1] - ex[0]) / (ex[5] - ex[4])))
        lod_tpl.append(tpls)
    vt.log(f"atlas: {sum(len(x) for x in lod_tpl)} templates x 2 views, rows {atlas.y}/{atlas_px}; rendering")
    raw_c = vt.VCACHE / "atlas" / f"{model_id}_raw_color.png"
    raw_n = vt.VCACHE / "atlas" / f"{model_id}_raw_normal.png"
    atlas.render(raw_c, raw_n, [dict(color=color_src, alpha=alpha_src)], samples=16)
    alb = vt.VCACHE / "atlas" / f"{model_id}_foliage.png"
    nrm = vt.VCACHE / "atlas" / f"{model_id}_foliage_n.png"
    soft = [(band_rows[0][0], band_rows[0][1], 0.0, 1.0)]
    if nlod >= 2:
        soft.append((band_rows[1][0], band_rows[1][1], 1.0 * sc, 1.35))
    if nlod >= 3:
        soft.append((band_rows[2][0], band_rows[2][1], 1.3 * sc, 1.5))
    vt.finish_atlas(raw_c, raw_n, alb, nrm, bands=soft, target_mean=spec.get("albedo", NEEDLE_ALBEDO))
    nrm_small = vt.resized(nrm, atlas_px // 2)

    # ------------------------------------------------------------------ Blender scene
    common.reset_scene()
    roots = []
    needle_pts = comp_center[needle_comps]
    lo, hi = np.percentile(needle_pts, 1, axis=0), np.percentile(needle_pts, 99, axis=0)
    ccen = (lo + hi) / 2
    crad = np.maximum((hi - lo) / 2, 0.15)
    cell = float(np.clip(H / 60, 0.05, 0.3))
    idx = np.floor((needle_pts - needle_pts.min(0)) / cell).astype(int)
    occ = np.unique(idx, axis=0, return_counts=True)[1]
    mean_dens = occ.mean() / cell ** 3
    sigma = 1.3 / (mean_dens * float(crad[[0, 2]].mean()))
    rmax = max(np.linalg.norm(fol["P"][:, [0, 2]], axis=1).max(), 0.3)

    wood_mats = {}
    for w in wood:
        key = (str(w["base"]), w["kind"] == "trunk")
        if key not in wood_mats:
            bimg = vt.resized(w["base"], 1024) if w["base"] else None
            nimg = vt.resized(w["nor"], 1024) if w["nor"] else None
            wood_mats[key] = vt.material(f"{model_id}_{'trunk' if key[1] else 'bark'}", base=bimg, normal=nimg,
                                         roughness=0.9, double_sided=not key[1], specular=0.3)
    fmat = vt.material(f"{model_id}_needles", base=alb, normal=nrm_small, roughness=0.6, alpha_mask=True,
                       double_sided=True, vertex_color=True, specular=0.45)

    for li in range(nlod):
        lod = common.empty(f"LOD{li}")
        roots.append(lod)
        groups = {}
        for (w, mask, tgt) in wood_lod[li]:
            groups.setdefault((str(w["base"]), w["kind"] == "trunk"), []).append((w, mask, tgt))
        for key, parts in groups.items():
            Ps, Fs, UVs, off = [], [], [], 0
            for (w, mask, _) in parts:
                Fm = w["F"][mask]
                if not len(Fm):
                    continue
                vids, inv = np.unique(Fm.ravel(), return_inverse=True)
                Ps.append(w["P"][vids])
                UVs.append(w["UV"][vids])
                Fs.append(inv.reshape(-1, 3) + off)
                off += len(vids)
            if not Ps:
                continue
            P = np.concatenate(Ps)
            UV = np.concatenate(UVs)
            F = np.concatenate(Fs)
            h = np.clip(P[:, 1] / H, 0, 1)
            r = np.linalg.norm(P[:, [0, 2]], axis=1) / rmax
            W = np.stack([np.clip(h ** 1.6 + 0.3 * r * h, 0, 1), np.zeros(len(P)), np.zeros(len(P))], 1)
            name = f"{model_id}_LOD{li}_{'trunk' if key[1] else 'bark'}"
            ob = vt.mesh_object(name, P, F, uv=UV, wind=W, material=wood_mats[key], parent=lod)
            vt.merge_by_distance(ob, 1e-4)
            got = vt.decimate(ob, parts[0][2]) if key[1] else common.triangle_count(ob)
            vt.log(f"LOD{li} {name.split('_')[-1]}: {got} tris")
        frames = frames_lod[li]
        tpls = lod_tpl[li]
        ta = np.array([t["asp_top"] for t in tpls])
        ts = np.array([t["asp_side"] for t in tpls])
        sel, rects_top, rects_side = [], [], []
        for f in frames:
            if f is None:
                continue
            e = f[4]
            at = (e[1] - e[0]) / (e[3] - e[2])
            as_ = (e[1] - e[0]) / (e[5] - e[4])
            score = np.abs(np.log(ta / at)) + 0.5 * np.abs(np.log(ts / as_)) + rng.random(len(ta)) * 0.3
            t = tpls[int(np.argmin(score))]
            sel.append(f)
            rects_top.append(t["top"])
            rects_side.append(t["side"])
        flip = rng.random(len(sel)) < 0.5
        V, F, UV, cid, apar = vt.crossed_cards(sel, rects_top, rects_side, flip_b=flip, bend=0.05 if li == 0 else 0.03)
        gn = vt.card_normals_from_faces(V, F)
        ell = (V - ccen) / crad ** 2
        ell /= np.maximum(np.linalg.norm(ell, axis=1, keepdims=True), 1e-9)
        gn = np.where((np.sum(gn * ell, 1) < 0)[:, None], -gn, gn)
        Nn = 0.4 * gn + 0.6 * ell
        Nn /= np.maximum(np.linalg.norm(Nn, axis=1, keepdims=True), 1e-9)
        ao = vt.density_ao(V, needle_pts, None, cell=cell, sigma=sigma, max_dist=min(5.0, H * 0.45), ndirs=20)
        ao = 0.28 + 0.72 * ao
        var = 0.9 + 0.16 * rng.random(len(sel))
        warm = 1.0 + 0.06 * (rng.random(len(sel)) - 0.5)
        col = np.stack([ao * var[cid] * warm[cid], ao * var[cid], ao * var[cid] / warm[cid]], 1)
        h = np.clip(V[:, 1] / H, 0, 1)
        r = np.linalg.norm(V[:, [0, 2]], axis=1) / rmax
        phase = rng.random(len(sel))[cid]
        W = np.stack([np.clip(h ** 1.6 + 0.3 * r * h, 0, 1), 0.35 + 0.65 * apar, phase], 1)
        vt.mesh_object(f"{model_id}_LOD{li}_needles", V, F, uv=UV, normals=Nn, wind=W, color=col, material=fmat, parent=lod)
        vt.log(f"LOD{li} cards: {len(sel)} clusters -> {len(F)} tris; AO mean {ao.mean():.2f} min {ao.min():.2f}")

    # ------------------------------------------------------------------ colliders, bounds, export
    tr = trunk_pts[(trunk_pts[:, 1] > 0.8) & (trunk_pts[:, 1] < 1.2)]
    if cat == "shrub" or len(tr) < 10:
        tr = trunk_pts[trunk_pts[:, 1] < 0.3]
    cxz = np.median(tr[:, [0, 2]], 0)
    rad = float(np.percentile(np.linalg.norm(tr[:, [0, 2]] - cxz, axis=1), 80))
    colliders = [{"type": "cylinder", "radius": round(max(rad, 0.03), 3),
                  "height": 8 if cat == "tree" else round(float(min(8, H)), 2),
                  "offset": [round(float(cxz[0]), 3), 0, round(float(cxz[1]), 3)]}]
    bounds = vt.bounds_g(list(roots[0].children))
    vt.BLEND_DIR.mkdir(parents=True, exist_ok=True)
    common.save_blend(vt.BLEND_DIR / f"{model_id}.blend")
    stats = vt.export_and_optimize(model_id, roots, max_texture=atlas_px, quality=88)
    entry = vt.model_entry(model_id, [r.name for r in roots], colliders, bounds, True, spec["wind"])
    vt.write_entry(model_id, entry)
    vt.log(model_id, f"done in {time.time() - t0:.0f} s; collider r={rad:.3f}; bounds {bounds}")
    return stats


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("ids", nargs="+")
    a = ap.parse_args()
    for mid in a.ids:
        build(mid)
