#!/usr/bin/env python
"""Tarnwald world builder -> public/data/world/ (architecture section 5).

    .venv/bin/python tools/world/build.py            # full build (erosion etc.), run under tools/cpu.sh
    .venv/bin/python tools/world/build.py --quick    # fast build: no erosion, coarser noise
    options: --out DIR, --no-previews, --seed N

Pipeline: route geometry -> macro terrain (1024^2) -> noise (+ erosion) at 2048^2 -> 4096^2 detail ->
far backdrop + edge blend -> river -> road profiles -> bridges/barriers -> buildings + pads -> road
carving -> quantise -> maps/masks/map image -> placements -> challenges -> files (+ previews).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from scipy.ndimage import gaussian_filter1d

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "tools" / "pack"))

import layout as L  # noqa: E402
import terrain as T  # noqa: E402
import roads as R  # noqa: E402
import maps as M  # noqa: E402
import placements as P  # noqa: E402
import challenges as C  # noqa: E402
from pngio import write_png  # noqa: E402
from util import grid_coords, resample, smoothstep, bilinear_many, box_down, resample_polyline  # noqa: E402

T0 = time.time()


def log(msg: str) -> None:
    print(f"[build {time.time() - T0:7.1f}s] {msg}", flush=True)


def route_proxies(routes):
    return [SimpleNamespace(xz=r.xz, footprint=r.spec["width"] / 2 + r.spec["shoulder"] + 0.5, kind=r.spec["kind"])
            for r in routes.values()]


def river_points(h: np.ndarray) -> np.ndarray:
    """Ilsbach polyline with water surface heights (monotone downstream, 0 at the lake) and widths."""
    p = np.array(L.RIVER["pts"], dtype=np.float64)
    p = resample_polyline(p, 10.0)
    mn, size = L.CORE["min"], L.CORE["size"]
    t = bilinear_many(h, mn, size, p[:, 0].copy(), p[:, 1].copy())
    # use the minimum of the terrain across the channel so the surface sits in the valley bottom
    tt = gaussian_filter1d(t, 2.0)
    y = np.empty(len(p))
    y[0] = tt[0] - 1.2
    d = np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1]))
    for i in range(1, len(p)):
        y[i] = min(tt[i] - 1.0, y[i - 1] - 0.0008 * d[i - 1])
    y = np.maximum(y, 0.0)
    # widths: basin, gorge (z between -150 and 900), mouth
    z = p[:, 1]
    w = np.where(z < -150, L.RIVER["width_valley"], L.RIVER["width_gorge"])
    w = np.where(z > 880, L.RIVER["width_mouth"], w)
    w = gaussian_filter1d(w, 3.0)
    return np.stack([p[:, 0], y, p[:, 1], w], axis=1)


def edge_bridges(routes, edges, sampler):
    """Bridge spans per route mapped onto its edges (in edge arc length)."""
    for key, r in routes.items():
        spans = R.find_bridges(r, sampler, None)
        r.bridge_s = spans
    for e in edges:
        r = routes[e.route]
        # edge covers route arc length [S0, S1]
        i0 = int(np.argmin(np.hypot(r.xz[:, 0] - e.xz[0, 0], r.xz[:, 1] - e.xz[0, 1])))
        S0 = r.s[i0]
        S1 = S0 + e.s[-1]
        for a, b in r.bridge_s:
            a2, b2 = max(a, S0), min(b, S1)
            if b2 - a2 > 4.0:
                e.bridges.append((a2 - S0, b2 - S0))


def edge_barriers(edges, sampler, lake_dist):
    for e in edges:
        spec = {"kind": e.kind, "width": e.width, "shoulder": e.shoulder, "key": e.route}
        obj = SimpleNamespace(spec=spec, xz=e.xz, y=e.y, bank=e.bank, s=e.s)
        e.barriers = R.find_barriers(obj, sampler, e.bridges, lake_dist)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--out", default=str(ROOT / "public" / "data" / "world"))
    ap.add_argument("--no-previews", action="store_true")
    ap.add_argument("--seed", type=int, default=L.SEED)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    seed = args.seed
    quick = args.quick
    rng = np.random.default_rng(seed)
    cat = P.CATALOG

    # ------------------------------------------------------------------ geometry
    routes, node_xz = R.build_geometry()
    log("routes: " + ", ".join(f"{k} {r.s[-1]:.0f} m" for k, r in routes.items()))

    # ------------------------------------------------------------------ terrain
    mn, size = float(L.CORE["min"]), float(L.CORE["size"])
    xs1 = grid_coords(mn, size, 1024)
    h1 = T.macro_grid(xs1, xs1)
    log(f"macro 1024^2: {h1.min():.0f}..{h1.max():.0f} m")
    h2 = resample(h1, mn, size, 2048, order=3)
    xs2 = grid_coords(mn, size, 2048)
    # road profiles on the smooth macro terrain, then the macro terrain follows the roads
    node_y = R.solve_all(routes, R.make_sampler(h2, mn, size))
    for line in R.profile_report(routes):
        log(line)
    h2 = T.conform_to_roads(h2, xs2, routes, R.make_sampler(h2, mn, size))
    log("macro conformed to road corridors")
    rd, rfw, _ = M._road_dist(np.array([(r.xz[a, 0], r.xz[a, 1], r.xz[a + 1, 0], r.xz[a + 1, 1], p.footprint, 0)
                                        for r, p in zip(routes.values(), route_proxies(routes))
                                        for a in range(len(r.xz) - 1)], dtype=np.float64), xs2, 200.0)
    # Wide calm zone: hills start ~180 m out, so roads run on benches instead of in trenches.
    atten2 = smoothstep(rfw + 6.0, rfw + 180.0, rd)
    h2 = T.add_noise(h2, xs2, xs2, atten2, seed, finest=8.0 if not quick else 16.0)
    log(f"noise 2048^2: {h2.min():.0f}..{h2.max():.0f} m")
    if not quick:
        protect = 0.25 + 0.75 * atten2
        protect = protect * np.where(h2 < 0, 0.2, 1.0)
        h2 = T.erode(h2, 4.0, 900_000, protect, seed)
        h2 = T.cliff_bands(h2, xs2, xs2, seed)
    h4 = resample(h2, mn, size, 4096, order=3)
    xs4 = grid_coords(mn, size, 4096)
    atten4 = resample(atten2, mn, size, 4096, order=1)
    h4 = T.fine_detail(h4, xs4, xs4, atten4, seed)
    del h2
    log("detail 4096^2 done")

    # far backdrop and the blend band at the core edge
    far = T.far_procedural(seed)
    farup = bilinear_far(far, xs4)
    X4 = np.maximum(np.abs(xs4)[None, :], np.abs(xs4)[:, None])
    band = smoothstep(3780.0, 4080.0, X4)
    h4 = h4 * (1 - band) + farup * band
    del farup, X4, band
    log("far backdrop + edge blend done")

    # no stray ponds on land; lake bed stays under water
    sdf1 = T.lake_sdf(xs1, xs1)
    h4 = T.land_floor(h4, xs4, xs4, sdf1, xs1)

    # river
    rp = river_points(h4)
    h4 = T.carve_river(h4, xs4, xs4, rp)
    log(f"river: {len(rp)} points, surface {rp[:, 1].max():.0f}..{rp[:, 1].min():.0f} m")

    # ------------------------------------------------------------------ roads
    sampler = R.make_sampler(h4, mn, size)
    edges = R.split_edges(routes)
    edge_bridges(routes, edges, sampler)
    log(f"edges: {len(edges)}; bridges: " + ", ".join(f"{e.route}:{a:.0f}-{b:.0f}" for e in edges for a, b in e.bridges))

    # ------------------------------------------------------------------ buildings + pads, then carve
    regions = {rid: poly for rid, _, poly in L.REGIONS}
    pre_sampler = R.make_sampler(h4, mn, size)
    placer = P.place_all(edges, pre_sampler, rng, regions, node_xz)
    log(f"buildings: {sum(1 for it in placer.items if cat[it['asset']]['category'] == 'building')} "
        f"(pads {len(placer.pads)})")
    h4 = T.flatten_pads(h4, xs4, xs4, placer.pads)
    segs = R.carve_segments(edges)
    h4 = carve(h4, xs4, segs)
    log("roads carved")

    # ------------------------------------------------------------------ quantise
    hmin, hmax = L.CORE["hMin"], L.CORE["hMax"]
    h4 = np.clip(h4, hmin + 0.5, hmax - 0.5)
    q = np.round((h4 - hmin) / (hmax - hmin) * 65535.0).astype(np.uint16)
    hq = hmin + q.astype(np.float64) / 65535.0 * (hmax - hmin)
    farq_f = far.copy()
    farq_f[384:640, 384:640] = box_down(hq, 16)
    farq_f = np.clip(farq_f, hmin + 0.5, hmax - 0.5)
    fq = np.round((farq_f - hmin) / (hmax - hmin) * 65535.0).astype(np.uint16)
    final = R.make_sampler(hq, mn, size)

    # barriers need the final terrain; furniture after
    lake_poly = np.array(L.LAKE, dtype=np.float64)
    lake_dist = make_lake_dist(hq)
    edge_barriers(edges, final, lake_dist)
    placer.h = final
    P.place_furniture(placer, regions)
    log(f"placements: {len(placer.items)} items, {len(placer.oriented)} oriented")

    # ------------------------------------------------------------------ maps
    mres = M.build_maps(hq, edges, rp, placer.items, cat, seed, L.REGIONS, quick=quick)
    log("maps done")

    # ------------------------------------------------------------------ challenges
    ch, spawn = C.build(edges, final)
    log(f"challenges: {len(ch['routes'])} routes, {len(ch['speedTraps'])} traps, {len(ch['viewpoints'])} viewpoints")

    # ------------------------------------------------------------------ write
    road_json = R.edges_to_json(edges, node_xz, node_y)
    world = {
        "version": 1, "name": "Tarnwald",
        "core": {k: L.CORE[k] for k in ("min", "size", "res", "file", "hMin", "hMax")},
        "far": {k: L.FAR[k] for k in ("min", "size", "res", "file", "hMin", "hMax")},
        "boundary": L.BOUNDARY, "waterLevel": 0,
        "lakes": [{"name": L.LAKE_NAME, "level": 0, "bounds": [float(lake_poly[:, 0].min()), float(lake_poly[:, 1].min()),
                                                                 float(lake_poly[:, 0].max()), float(lake_poly[:, 1].max())]}],
        "rivers": [{"name": L.RIVER["name"],
                    "points": [[round(float(a), 2), round(float(b), 3), round(float(c), 2), round(float(d), 2)]
                               for a, b, c, d in rp]}],
        "maps": {"res": L.MAP_RES, "splat0": "splat0.png", "splat1": "splat1.png", "masks": "masks.png"},
        "layers": M.LAYERS,
        "regions": [{"id": rid, "name": name, "polygon": [[float(x), float(z)] for x, z in poly]}
                    for rid, name, poly in L.REGIONS],
        "spawn": {"x": spawn["x"], "z": spawn["z"], "heading": spawn["heading"]},
        "roads": "roads.json", "placements": "placements.json", "challenges": "challenges.json",
        "mapImage": "map.webp",
    }
    sizes = {}
    sizes["height.png"] = write_png(out / "height.png", q, text={"kind": "height", "hMin": str(hmin), "hMax": str(hmax)})
    sizes["height_far.png"] = write_png(out / "height_far.png", fq, text={"kind": "height", "hMin": str(hmin), "hMax": str(hmax)})
    sizes["splat0.png"] = write_png(out / "splat0.png", mres["splat0"], text={"kind": "splat", "layers": ",".join(M.LAYERS[:4])})
    sizes["splat1.png"] = write_png(out / "splat1.png", mres["splat1"], text={"kind": "splat", "layers": ",".join(M.LAYERS[4:])})
    sizes["masks.png"] = write_png(out / "masks.png", mres["masks"], text={"kind": "masks", "channels": "forest,wetness,variation,allowed"})
    M.map_image(mres, edges, rp, out / "map.webp")
    for name, obj in (("world.json", world), ("roads.json", road_json), ("placements.json", P.to_json(placer)),
                      ("challenges.json", ch)):
        (out / name).write_text(json.dumps(obj, separators=(",", ":")))
    tot = 0
    for p in sorted(out.iterdir()):
        tot += p.stat().st_size
        log(f"  {p.name:18s} {p.stat().st_size / 1048576:7.2f} MiB")
    log(f"total {tot / 1048576:.2f} MiB")

    if not args.no_previews:
        import preview
        preview.all_previews(out, ROOT / "assets-src" / "previews" / "world")
        log("previews done")
    log("done")
    return 0


def bilinear_far(far: np.ndarray, xs4: np.ndarray) -> np.ndarray:
    """Far heights (32 m grid) bilinearly sampled on the core grid."""
    from scipy.ndimage import map_coordinates
    f = (xs4 - L.FAR["min"]) / L.FAR["size"] * L.FAR["res"] - 0.5
    J, I = np.meshgrid(f, f, indexing="ij")
    return map_coordinates(far, [J, I], order=1, mode="nearest")


def carve(h4, xs4, segs):
    h = T.carve_roads_kernel(h4, xs4, xs4, segs, R.CLEAR, 1.8, math.tan(math.radians(40)),
                             math.tan(math.radians(32)), 10.0, 28.0)
    h = T.hard_cap_kernel(h, xs4, xs4, segs, R.CLEAR, 0.0)
    h = T.hard_cap_kernel(h, xs4, xs4, segs, 0.18, 2.9)
    return h


def make_lake_dist(hq: np.ndarray):
    """Sampler: approximate distance (m) to open water (terrain < -0.3) at any point."""
    from scipy.ndimage import distance_transform_edt
    small = box_down(hq, 4)  # 1024^2, 8 m
    water = small < -0.3
    d = distance_transform_edt(~water) * 8.0
    mn, size = float(L.CORE["min"]), float(L.CORE["size"])

    def f(x, z):
        return bilinear_many(d, mn, size, np.ascontiguousarray(x, dtype=np.float64), np.ascontiguousarray(z, dtype=np.float64))
    return f


if __name__ == "__main__":
    sys.exit(main())
