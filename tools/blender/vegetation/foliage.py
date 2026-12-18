"""Generic foliage -> game LOD cards, shared by plants, the small broadleaf tree and the procedural trees.

Input is a high-detail foliage triangle soup (real leaf / blade / needle geometry, alpha-textured or not)
grouped into small units (a leaf, a frond piece, a spray). For every card LOD the groups are k-means
clustered into K clusters; each cluster becomes two crossed quads (top view + side view) whose textures are
*rendered from the real geometry* into a shared atlas (a few representative templates per LOD, picked by
aspect ratio). Far LODs get fewer, larger cards with slightly thickened alpha so the crown keeps its
silhouette and density instead of thinning out. Per-vertex colour carries crown self-shadowing (density
AO); normals are bent toward a crown ellipsoid so cards light like a volume.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

import vegtools as vt

common = vt.common


def leaf_groups(P: np.ndarray, F: np.ndarray, max_tris: int = 96, seed: int = 1, weld: float = 1e-5) -> np.ndarray:
    """Group id per triangle: connected components of the welded mesh, big ones split by k-means of their
    triangle centres into pieces of ~max_tris triangles."""
    q = np.round(P / weld).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    inv = inv.ravel()
    nc, lab = vt.components(inv[F], inv.max() + 1)
    tri_lab = lab[inv[F[:, 0]]]
    tc = P[F].mean(1)
    grp = np.empty(len(F), np.int64)
    order = np.argsort(tri_lab, kind="stable")
    starts = np.searchsorted(tri_lab[order], np.arange(nc + 1))
    nxt = 0
    for c in range(nc):
        t = order[starts[c]:starts[c + 1]]
        if len(t) == 0:
            continue
        if len(t) <= max_tris:
            grp[t] = nxt
            nxt += 1
        else:
            k = int(np.ceil(len(t) / max_tris))
            lab2 = vt.kmeans(tc[t], k, seed=seed)
            _, lab2 = np.unique(lab2, return_inverse=True)
            grp[t] = nxt + lab2
            nxt += lab2.max() + 1
    return grp


def card_lods(model_id: str, P: np.ndarray, N: np.ndarray, UV: np.ndarray, F: np.ndarray, grp: np.ndarray,
              Ks: list, H: float, src_materials: list, atlas_px: int = 1024, albedo=None, mat_index=None,
              bands: list | None = None, soft=((0.0, 1.0), (1.0, 1.35), (1.3, 1.5)), axis=None,
              side_min: float = 0.35, y_weight: float = 2.0, ell_mix: float = 0.6, ao_range=(0.28, 0.72),
              bend=(0.05, 0.03, 0.03), sway_pow: float = 1.6, seed: int = 1, samples: int = 16,
              templates: list | None = None, ao_max_dist: float | None = None):
    """Ks: card clusters per LOD (None = this LOD is not built from cards). UV in Blender convention (v up).
    src_materials: Atlas.render materials (mat_index selects per triangle).
    axis: callable y -> (x, z) of the stem axis (outward hint for card orientation); default the origin.
    Returns (albedo_png, normal_png, [per LOD: dict(V, F, UV, N, col, W) or None])."""
    rng = np.random.default_rng(seed)
    card_lods_idx = [i for i, k in enumerate(Ks) if k]
    ng = int(grp.max()) + 1
    tri_center = P[F].mean(1)
    cnt = np.bincount(grp, minlength=ng).astype(np.float64)
    gcent = np.stack([np.bincount(grp, weights=tri_center[:, k], minlength=ng) for k in range(3)], 1) / np.maximum(cnt, 1)[:, None]
    valid_g = cnt > 0
    if axis is None:
        def axis(y):
            return (0.0, 0.0)

    # ---------------------------------------------------------------- clusters and card frames per LOD
    up = np.array([0.0, 1.0, 0.0])
    frames_lod, tris_lod = {}, {}
    for li in card_lods_idx:
        K = int(Ks[li])
        if K >= valid_g.sum():
            lab = np.cumsum(valid_g) - 1
        else:
            lab = np.full(ng, -1)
            lab[valid_g] = vt.kmeans(gcent[valid_g] * np.array([1.0, y_weight, 1.0]), K, w=cnt[valid_g] + 1, seed=li + seed)
        cl_of_tri = lab[grp]
        order = np.argsort(cl_of_tri, kind="stable")
        Kc = int(cl_of_tri.max()) + 1
        starts = np.searchsorted(cl_of_tri[order], np.arange(Kc + 1))
        tris_lod[li] = (order, starts)
        frames = []
        for k in range(Kc):
            tk = order[starts[k]:starts[k + 1]]
            if len(tk) < 1:
                frames.append(None)
                continue
            pts = P[F[tk].ravel()]
            c = pts.mean(0)
            ax = axis(c[1])
            out = np.array([c[0] - ax[0], 0.0, c[2] - ax[1]])
            if np.linalg.norm(out) < 1e-6:
                out = np.array([1.0, 0.0, 0.0])
            out /= np.linalg.norm(out)
            f = vt.pca_frame(pts, up=up, axis_hint=out, trim=(1.5, 98.5))
            e = f[4]
            if e[1] - e[0] < 1e-3 or e[3] - e[2] < 1e-3:
                frames.append(None)
                continue
            if e[5] - e[4] < side_min * (e[3] - e[2]):   # keep the side card from being a sliver
                mid = (e[5] + e[4]) / 2
                hh = side_min * 0.5 * (e[3] - e[2])
                e = e.copy()
                e[4], e[5] = mid - hh, mid + hh
                f = (f[0], f[1], f[2], f[3], e)
            frames.append(f)
        frames_lod[li] = frames
        vt.log(f"LOD{li}: {sum(f is not None for f in frames)} card clusters")

    # ---------------------------------------------------------------- atlas: two views per template
    sc = atlas_px / 2048
    atlas = vt.Atlas(atlas_px)
    if bands is None:
        bands = [(512, 128, 12), (512, 192, 8), (256, 192, 8)]
    if templates is None:
        templates = [b[2] for b in bands]
    lod_tpl, band_rows = {}, {}
    for bi, li in enumerate(card_lods_idx):
        frames = frames_lod[li]
        valid = [k for k, f in enumerate(frames) if f is not None]
        ext = np.array([frames[k][4] for k in valid])
        asp_top = (ext[:, 1] - ext[:, 0]) / (ext[:, 3] - ext[:, 2])
        size = ext[:, 1] - ext[:, 0]
        cw, ch, _ = bands[min(bi, len(bands) - 1)]
        ntpl = min(templates[min(bi, len(templates) - 1)], len(valid))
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
        band_rows[li] = (y0, atlas.y)
        order, starts = tris_lod[li]
        tpls = []
        for j, k in enumerate(picks):
            o, e1, e2, e3, ex = frames[k]
            tk = order[starts[k]:starts[k + 1]]
            vids, inv = np.unique(F[tk].ravel(), return_inverse=True)
            rects = []
            for view, (A, B, C) in enumerate(((e1, e2, e3), (e1, e3, -e2))):
                M = np.stack([A, B, C], 1)
                Pl = (P[vids] - o) @ M
                Nl = N[vids] @ M
                ext_v = np.array([ex[0], ex[1], ex[2], ex[3]]) if view == 0 else np.array([ex[0], ex[1], ex[4], ex[5]])
                rect, _ = atlas.add(cells[2 * j + view], Pl, Nl, UV[vids], inv.reshape(-1, 3), ext_v,
                                    mat_index=None if mat_index is None else mat_index[tk])
                rects.append(rect)
            tpls.append(dict(top=rects[0], side=rects[1], asp_top=(ex[1] - ex[0]) / (ex[3] - ex[2]),
                             asp_side=(ex[1] - ex[0]) / (ex[5] - ex[4])))
        lod_tpl[li] = tpls
    vt.log(f"atlas: {sum(len(x) for x in lod_tpl.values())} templates x 2 views, rows {atlas.y}/{atlas_px}; rendering")
    adir = vt.VCACHE / "atlas"
    adir.mkdir(parents=True, exist_ok=True)
    raw_c, raw_n = adir / f"{model_id}_raw_color.png", adir / f"{model_id}_raw_normal.png"
    atlas.render(raw_c, raw_n, src_materials, samples=samples)
    alb, nrm = adir / f"{model_id}_foliage.png", adir / f"{model_id}_foliage_n.png"
    sb = []
    for bi, li in enumerate(card_lods_idx):
        blur, gain = soft[min(li, len(soft) - 1)]
        sb.append((band_rows[li][0], band_rows[li][1], blur * sc, gain))
    vt.finish_atlas(raw_c, raw_n, alb, nrm, bands=sb, target_mean=albedo)
    nrm_small = vt.resized(nrm, max(256, atlas_px // 2))

    # ---------------------------------------------------------------- crown volume for normals / AO
    cv = crown_volume(P, F, grp, H)
    gpts, gw, cell, sigma, ccen, crad = cv["gpts"], cv["gw"], cv["cell"], cv["sigma"], cv["ccen"], cv["crad"]
    rmax = max(float(np.linalg.norm(P[:, [0, 2]], axis=1).max()), 0.1)

    out = []
    for li in range(len(Ks)):
        if not Ks[li]:
            out.append(None)
            continue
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
        V, Fc, UVc, cid, apar = vt.crossed_cards(sel, rects_top, rects_side, flip_b=flip, bend=bend[min(li, len(bend) - 1)])
        gn = vt.card_normals_from_faces(V, Fc)
        ell = (V - ccen) / crad ** 2
        ell /= np.maximum(np.linalg.norm(ell, axis=1, keepdims=True), 1e-9)
        gn = np.where((np.sum(gn * ell, 1) < 0)[:, None], -gn, gn)
        Nn = (1 - ell_mix) * gn + ell_mix * ell
        Nn /= np.maximum(np.linalg.norm(Nn, axis=1, keepdims=True), 1e-9)
        ao = vt.density_ao(V, gpts, gw, cell=cell, sigma=sigma, max_dist=ao_max_dist or min(5.0, H * 0.45), ndirs=20)
        ao = ao_range[0] + ao_range[1] * ao
        var = 0.9 + 0.16 * rng.random(len(sel))
        warm = 1.0 + 0.06 * (rng.random(len(sel)) - 0.5)
        col = np.stack([ao * var[cid] * warm[cid], ao * var[cid], ao * var[cid] / warm[cid]], 1)
        h = np.clip(V[:, 1] / H, 0, 1)
        r = np.linalg.norm(V[:, [0, 2]], axis=1) / rmax
        phase = rng.random(len(sel))[cid]
        W = np.stack([np.clip(h ** sway_pow + 0.3 * r * h, 0, 1), 0.35 + 0.65 * apar, phase], 1)
        out.append(dict(V=V, F=Fc, UV=UVc, N=Nn, col=col, W=W, ao_mean=float(ao.mean())))
        vt.log(f"LOD{li} cards: {len(sel)} clusters -> {len(Fc)} tris; AO mean {ao.mean():.2f} min {ao.min():.2f}")
    return alb, nrm_small, out


def crown_volume(P: np.ndarray, F: np.ndarray, grp: np.ndarray, H: float) -> dict:
    """Leaf-group centres, weights and the extinction scale used for density AO and crown-ellipsoid normals."""
    ng = int(grp.max()) + 1
    tri_center = P[F].mean(1)
    cnt = np.bincount(grp, minlength=ng).astype(np.float64)
    ok = cnt > 0
    gpts = np.stack([np.bincount(grp, weights=tri_center[:, k], minlength=ng) for k in range(3)], 1)[ok] / cnt[ok][:, None]
    gw = cnt[ok] / cnt[ok].mean()
    lo, hi = np.percentile(gpts, 1, axis=0), np.percentile(gpts, 99, axis=0)
    ccen = (lo + hi) / 2
    crad = np.maximum((hi - lo) / 2, 0.05)
    cell = float(np.clip(H / 60, 0.02, 0.3))
    idx = np.floor((gpts - gpts.min(0)) / cell).astype(int)
    occ = np.unique(idx, axis=0, return_counts=True)[1]
    mean_dens = occ.mean() / cell ** 3
    sigma = 1.3 / (mean_dens * float(crad[[0, 2]].mean()))
    return dict(gpts=gpts, gw=gw, cell=cell, sigma=sigma, ccen=ccen, crad=crad)


def geometry_wind(P: np.ndarray, F: np.ndarray, grp: np.ndarray, H: float, rmax: float, sway_pow: float = 1.6,
                  flutter: float = 1.0, seed: int = 3) -> np.ndarray:
    """_WIND for kept source geometry: sway from height, flutter = 1 on leaves, phase per group."""
    rng = np.random.default_rng(seed)
    ph = rng.random(int(grp.max()) + 1)
    vphase = np.zeros(len(P))
    vphase[F.ravel()] = np.repeat(ph[grp], 3)
    h = np.clip(P[:, 1] / max(H, 1e-3), 0, 1)
    r = np.linalg.norm(P[:, [0, 2]], axis=1) / max(rmax, 1e-3)
    return np.stack([np.clip(h ** sway_pow + 0.3 * r * h, 0, 1), np.full(len(P), flutter), vphase], 1)


def rgba_texture(diff: Path, alpha: Path | None, max_px: int, tag: str) -> Path:
    """Colour + separate alpha map -> one straight-alpha RGBA PNG (resized), colour bled into the cut-out
    texels so mipmaps don't fringe dark."""
    from PIL import Image
    out = vt.VCACHE / "tex" / f"{tag}_rgba_{max_px}.png"
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    c = Image.open(diff).convert("RGB")
    if c.width > max_px:
        c = c.resize((max_px, max_px * c.height // c.width), Image.LANCZOS)
    rgb = np.asarray(c).astype(np.float32) / 255.0
    if alpha is not None:
        a = Image.open(alpha).convert("L").resize(c.size, Image.LANCZOS)
        A = np.asarray(a).astype(np.float32) / 255.0
    else:
        A = np.ones(rgb.shape[:2], np.float32)
    rgb = vt._pushpull(rgb, (A > 0.5).astype(np.float32))
    Image.fromarray((np.concatenate([np.clip(rgb, 0, 1), A[..., None]], -1) * 255 + 0.5).astype(np.uint8), "RGBA").save(out)
    return out
