"""Poly Haven shrubs and ground cover -> game models (LOD0 / LOD1).

Sources are small scanned/modelled plants (alpha-textured leaf geometry). Where the catalog's nominal size
is a clump rather than one small plant, several plants (or variants) are arranged into a natural clump
(sunflower layout, random turn and size). LOD0 keeps the source geometry when it fits the budget, else it
is rebuilt as rendered crossed cards (foliage.card_lods); LOD1 is always cards rendered from the real
geometry (fewer, larger cards with thickened alpha) so the plant keeps its silhouette and density.
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vegtools as vt  # noqa: E402
import foliage  # noqa: E402
from gltf_np import Gltf  # noqa: E402
from conifers import apply_uv_transform, tex_info  # noqa: E402

common = vt.common

# nodes: list of glTF nodes (each one plant); split: node holding a row of N separate plants
# clump: (radius m, count) arrangement; scale: uniform; cards: (LOD0 clusters or None = keep geometry, LOD1 clusters)
SPECS = {
    "shrub_a": dict(asset="shrub_01", split=("shrub_01_a", 9), scale=1.5, clump=(0.42, 9), cards=(2150, 600),
                    wind=0.6, budget=(9000, 2500)),
    "shrub_b": dict(asset="shrub_02", nodes=["shrub_02_a"], scale=1.0, cards=(None, 600), wind=0.6, budget=(9000, 2500)),
    "shrub_c": dict(asset="shrub_03", nodes=["shrub_03_a", "shrub_03_b", "shrub_03_c", "shrub_03_d"], scale=1.6,
                    clump=(0.3, 4), cards=(None, 600), wind=0.6, budget=(9000, 2500)),
    "shrub_d": dict(asset="shrub_04", split=("shrub_04", 4), scale=3.2, clump=(0.3, 4), cards=(2150, 600), wind=0.6,
                    budget=(9000, 2500)),
    "fern": dict(asset="fern_02", nodes=["fern_02_b"], scale=1.3, cards=(None, 140), wind=0.7, budget=(2500, 600)),
    "grass_tuft_a": dict(asset="grass_medium_01", nodes=["grass_medium_01_tall_a_LOD0", "grass_medium_01_tall_b_LOD0",
                                                         "grass_medium_01_tall_c_LOD0", "grass_medium_01_small_a_LOD0",
                                                         "grass_medium_01_small_b_LOD0"],
                         scale=1.25, clump=(0.14, 5), cards=(None, 140), wind=1.0, cast=False, budget=(2500, 600)),
    "grass_tuft_b": dict(asset="grass_medium_02", nodes=["grass_medium_02_e"], scale=1.25, cards=(None, 140), wind=1.0,
                         cast=False, budget=(2500, 600)),
    "flower_dandelion": dict(asset="dandelion_01", nodes=["dandelion_01_c_LOD0"], scale=1.5, cards=(None, 140), wind=1.0,
                             cast=False, budget=(2450, 600)),
    "flower_celandine": dict(asset="celandine_01", nodes=["celandine_01_a_LOD0", "celandine_01_b_LOD0", "celandine_01_e_LOD0"],
                             scale=1.0, clump=(0.12, 3), cards=(None, 140), wind=1.0, cast=False, budget=(2500, 600)),
}


def load_node(g: Gltf, node: str):
    out = []
    for name, prim in g.primitives(node):
        d = g.load(prim, keys=("POSITION", "NORMAL", "TEXCOORD_0"))
        base, nor, tr, mode = tex_info(g, name)
        out.append(dict(P=d["POSITION"].astype(np.float64), N=d["NORMAL"].astype(np.float64),
                        UV=apply_uv_transform(d["TEXCOORD_0"], tr), F=d["indices"], base=base, nor=nor, mat=name))
    P = np.concatenate([o["P"] for o in out])
    N = np.concatenate([o["N"] for o in out])
    UV = np.concatenate([o["UV"] for o in out])
    offs = np.cumsum([0] + [len(o["P"]) for o in out])
    F = np.concatenate([o["F"] + offs[i] for i, o in enumerate(out)])
    return dict(P=P, N=N, UV=UV, F=F, base=out[0]["base"], nor=out[0]["nor"])


def subset(m: dict, tri_mask: np.ndarray) -> dict:
    Fm = m["F"][tri_mask]
    vids, inv = np.unique(Fm.ravel(), return_inverse=True)
    return dict(P=m["P"][vids], N=m["N"][vids], UV=m["UV"][vids], F=inv.reshape(-1, 3), base=m["base"], nor=m["nor"])


def split_row(m: dict, n: int) -> list:
    """A node holding a row of n separate plants -> n plant meshes (by connected pieces, 1-D k-means on x)."""
    grp = foliage.leaf_groups(m["P"], m["F"], max_tris=10 ** 9)
    ng = grp.max() + 1
    tc = m["P"][m["F"]].mean(1)
    cnt = np.bincount(grp, minlength=ng).astype(float)
    cx = np.bincount(grp, weights=tc[:, 0], minlength=ng) / np.maximum(cnt, 1)
    lab = vt.kmeans(cx[:, None], n, w=cnt + 1, seed=2)
    plants = []
    for k in np.unique(lab):
        plants.append(subset(m, lab[grp] == k))
    return plants


def ground_plant(m: dict) -> dict:
    """Base of the plant (lowest points) to the origin, sunk 1 cm."""
    P = m["P"].copy()
    y0 = P[:, 1].min()
    low = P[P[:, 1] < y0 + 0.03 * max(np.ptp(P[:, 1]), 0.05)]
    c = np.median(low[:, [0, 2]], 0)
    P[:, 0] -= c[0]
    P[:, 2] -= c[1]
    P[:, 1] -= y0 + 0.01
    return {**m, "P": P}


def clump(plants: list, radius: float, count: int, seed: int = 7) -> dict:
    rng = np.random.default_rng(seed)
    Ps, Ns, UVs, Fs, off = [], [], [], [], 0
    order = list(range(len(plants)))
    for i in range(count):
        m = plants[order[i % len(plants)]]
        r = radius * np.sqrt((i + 0.5) / count) if count > 1 else 0.0
        th = i * 2.39996 + rng.uniform(-0.4, 0.4)
        a = rng.uniform(0, 2 * np.pi)
        s = rng.uniform(0.85, 1.1)
        c, sn = np.cos(a), np.sin(a)
        R = np.array([[c, 0, -sn], [0, 1, 0], [sn, 0, c]])
        Ps.append(m["P"] @ R.T * s + np.array([r * np.cos(th), 0.0, r * np.sin(th)]))
        Ns.append(m["N"] @ R.T)
        UVs.append(m["UV"])
        Fs.append(m["F"] + off)
        off += len(m["P"])
    return dict(P=np.concatenate(Ps), N=np.concatenate(Ns), UV=np.concatenate(UVs), F=np.concatenate(Fs),
                base=plants[0]["base"], nor=plants[0]["nor"])


def alpha_map(asset: str) -> Path | None:
    try:
        got = common.polyhaven_texture(asset, "2k", maps=("Alpha",), fmt="png")
    except Exception as e:  # noqa: BLE001
        vt.log(f"alpha map for {asset} unavailable: {e}")
        return None
    return got.get("Alpha")


def build(model_id: str) -> dict:
    t0 = time.time()
    spec = SPECS[model_id]
    cat = vt.CATALOG[model_id]["category"]
    g = Gltf(common.polyhaven_model(spec["asset"], "2k"))
    if "split" in spec:
        plants = split_row(load_node(g, spec["split"][0]), spec["split"][1])
    else:
        plants = [load_node(g, n) for n in spec["nodes"]]
    plants = [ground_plant(p) for p in plants]
    for p in plants:
        p["P"] = p["P"] * spec["scale"]
    if "clump" in spec:
        m = clump(plants, spec["clump"][0] * spec["scale"], spec["clump"][1])
    else:
        m = plants[0]
    P, N, UV, F = m["P"], m["N"], m["UV"], m["F"]
    lo, hi = P.min(0), P.max(0)
    P[:, 0] -= (lo[0] + hi[0]) / 2
    P[:, 2] -= (lo[2] + hi[2]) / 2
    H = float(P[:, 1].max())
    rmax = float(np.linalg.norm(P[:, [0, 2]], axis=1).max())
    vt.log(model_id, f"{len(F)} tris, size {np.ptp(P[:, 0]):.2f} x {H:.2f} x {np.ptp(P[:, 2]):.2f} m")

    alpha = alpha_map(spec["asset"])
    tex = 1024
    rgba = foliage.rgba_texture(m["base"], alpha, tex, f"{spec['asset']}_leaf")
    nor = vt.resized(m["nor"], 512) if m["nor"] else None
    grp = foliage.leaf_groups(P, F, max_tris=48)
    cards = list(spec["cards"])
    budget = spec["budget"]
    if cards[0] is None and len(F) > budget[0]:
        vt.log(f"source {len(F)} tris > LOD0 budget {budget[0]}: LOD0 decimated")
    alb, nrm, card_meshes = foliage.card_lods(
        model_id, P, N, UV, F, grp, cards, H, [dict(color=m["base"], alpha=alpha)], atlas_px=1024, albedo=None,
        ao_range=(0.5, 0.5), sway_pow=1.2, seed=5, ao_max_dist=max(H, 0.3))

    common.reset_scene()
    leaf_mat = vt.material(f"{model_id}_leaf", base=rgba, normal=nor, roughness=0.65, alpha_mask=True,
                           double_sided=True, vertex_color=True, specular=0.4)
    card_mat = vt.material(f"{model_id}_cards", base=alb, normal=nrm, roughness=0.65, alpha_mask=True,
                           double_sided=True, vertex_color=True, specular=0.4)
    cv = foliage.crown_volume(P, F, grp, H)
    roots = []
    for li in range(2):
        lod = common.empty(f"LOD{li}")
        roots.append(lod)
        cm = card_meshes[li]
        if cm is None:
            ao = vt.density_ao(P, cv["gpts"], cv["gw"], cell=cv["cell"], sigma=cv["sigma"], max_dist=max(H, 0.3), ndirs=20)
            ao = 0.5 + 0.5 * ao
            W = foliage.geometry_wind(P, F, grp, H, rmax, sway_pow=1.2)
            ob = vt.mesh_object(f"{model_id}_LOD{li}_leaves", P, F, uv=UV, normals=N, wind=W,
                                color=np.repeat(ao[:, None], 3, 1), material=leaf_mat, parent=lod)
            got = common.triangle_count(ob)
            if got > budget[li]:
                got = vt.decimate(ob, budget[li] - 20)
        else:
            vt.mesh_object(f"{model_id}_LOD{li}_cards", cm["V"], cm["F"], uv=cm["UV"], normals=cm["N"], wind=cm["W"],
                           color=cm["col"], material=card_mat, parent=lod)
            got = len(cm["F"])
        vt.log(f"LOD{li}: {got} tris")
    bounds = vt.bounds_g(list(roots[0].children))
    vt.BLEND_DIR.mkdir(parents=True, exist_ok=True)
    common.save_blend(vt.BLEND_DIR / f"{model_id}.blend")
    stats = vt.export_and_optimize(model_id, roots, max_texture=tex, quality=88)
    entry = vt.model_entry(model_id, [r.name for r in roots], [], bounds, spec.get("cast", True), spec["wind"])
    vt.write_entry(model_id, entry)
    vt.log(model_id, f"done in {time.time() - t0:.0f} s; bounds {bounds}")
    return stats


if __name__ == "__main__":
    for mid in sys.argv[1:]:
        build(mid)
