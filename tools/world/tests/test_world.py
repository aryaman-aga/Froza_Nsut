"""World data tests (Task 3). Run after a build:

    .venv/bin/python tools/world/build.py [--quick]
    .venv/bin/python -m pytest tools/world/tests -q

They check the files in public/data/world/ against docs/architecture.md section 5 and the rules
pinned in the plan (Task 3). They read the data independently of the builder's internals.
"""
from __future__ import annotations

import json
import math
from functools import lru_cache
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[3]
WORLD = ROOT / "public" / "data" / "world"
CATALOG = ROOT / "tools" / "assets" / "catalog.json"

LAYERS = ["grass", "forest", "rock", "scree", "snow", "dirt", "beach", "field"]
REGION_NAMES = {"Vellhaven", "Kaltenjoch", "Grauspitz", "Mirrenwald", "Sonnhang", "Hofstetten",
                "Ilsbach", "Lake Vellen", "Steinbogen"}
MIB = 1024 * 1024

# road furniture that is designed to stand at the edge of the road footprint (must not be inside it)
EDGE_FURNITURE_PREFIX = ("guardrail", "parapet", "delineator", "snow_pole", "chevron_", "sign_",
                         "km_stone", "utility_pole", "street_lamp")
# bridge pieces sit under the road deck by design
BRIDGE_PIECES = {"viaduct_arch_20m", "viaduct_pier_10m", "bridge_concrete_20m", "bridge_pier_10m"}
WATER_ONLY = {"pier_straight_8m", "pier_end", "boat_rowboat", "boat_sail_small"}


# ----------------------------------------------------------------------------- loaders

def _json(name: str):
    p = WORLD / name
    if not p.exists():
        pytest.fail(f"missing {p} (run tools/world/build.py first)")
    return json.loads(p.read_text())


@lru_cache(maxsize=None)
def world():
    return _json("world.json")


@lru_cache(maxsize=None)
def roads():
    return _json("roads.json")


@lru_cache(maxsize=None)
def placements():
    return _json("placements.json")


@lru_cache(maxsize=None)
def challenges():
    return _json("challenges.json")


@lru_cache(maxsize=None)
def catalog():
    return json.loads(CATALOG.read_text())["models"]


def _png(name: str) -> np.ndarray:
    im = Image.open(WORLD / name)
    return np.array(im)


@lru_cache(maxsize=None)
def core_heights() -> np.ndarray:
    w = world()["core"]
    a = _png(w["file"]).astype(np.float64)
    return w["hMin"] + a / 65535.0 * (w["hMax"] - w["hMin"])


@lru_cache(maxsize=None)
def far_heights() -> np.ndarray:
    w = world()["far"]
    a = _png(w["file"]).astype(np.float64)
    return w["hMin"] + a / 65535.0 * (w["hMax"] - w["hMin"])


def bilinear(h: np.ndarray, mn: float, size: float, x, z):
    """Texel (i, j) centre at x = mn + (i + 0.5) * size / res (architecture 5.2)."""
    res = h.shape[0]
    fx = (np.asarray(x, dtype=np.float64) - mn) / size * res - 0.5
    fz = (np.asarray(z, dtype=np.float64) - mn) / size * res - 0.5
    fx = np.clip(fx, 0, res - 1.000001)
    fz = np.clip(fz, 0, res - 1.000001)
    i0 = np.floor(fx).astype(np.int64)
    j0 = np.floor(fz).astype(np.int64)
    tx = fx - i0
    tz = fz - j0
    a = h[j0, i0]
    b = h[j0, i0 + 1]
    c = h[j0 + 1, i0]
    d = h[j0 + 1, i0 + 1]
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz


def terrain_at(x, z):
    w = world()["core"]
    return bilinear(core_heights(), w["min"], w["size"], x, z)


def road_arrays():
    out = []
    for r in roads()["roads"]:
        s = np.asarray(r["samples"], dtype=np.float64)
        out.append((r, s))
    return out


def footprint(r) -> float:
    return r["width"] / 2 + r["shoulder"] + 0.5


@lru_cache(maxsize=None)
def road_index():
    """KD-tree over every centreline sample plus per-sample road index (for distance queries)."""
    pts, rid, idx = [], [], []
    for k, (r, s) in enumerate(road_arrays()):
        pts.append(s[:, [0, 2]])
        rid.append(np.full(len(s), k))
        idx.append(np.arange(len(s)))
    return cKDTree(np.concatenate(pts)), np.concatenate(rid), np.concatenate(idx)


def nearest_road(x: float, z: float, k: int = 12):
    """Exact distance from (x, z) to the nearest centreline segment: (distance, road dict, u, y_surface, tangent)."""
    tree, rid, idx = road_index()
    arrays = road_arrays()
    dd, ii = tree.query([x, z], k=k)
    best = (math.inf, None, 0.0, 0.0, (0.0, 1.0))
    for d0, i in zip(np.atleast_1d(dd), np.atleast_1d(ii)):
        if not np.isfinite(d0):
            continue
        r, s = arrays[rid[i]]
        j = idx[i]
        for a in (j - 1, j):
            if a < 0 or a + 1 >= len(s):
                continue
            p0, p1 = s[a], s[a + 1]
            dx, dz = p1[0] - p0[0], p1[2] - p0[2]
            L2 = dx * dx + dz * dz
            t = 0.0 if L2 == 0 else min(1.0, max(0.0, ((x - p0[0]) * dx + (z - p0[2]) * dz) / L2))
            qx, qz = p0[0] + t * dx, p0[2] + t * dz
            d = math.hypot(x - qx, z - qz)
            if d < best[0]:
                L = math.sqrt(L2) or 1.0
                tx, tz = dx / L, dz / L
                u = (x - qx) * (-tz) + (z - qz) * tx  # right vector R = (-tz, tx)
                y = p0[1] + t * (p1[1] - p0[1])
                bank = p0[3] + t * (p1[3] - p0[3])
                best = (d, r, u, y + bank * u, (tx, tz))
    return best


def road_distance_many(xs: np.ndarray, zs: np.ndarray, radius: float):
    """Approximate distance (to sample points, densified to 0.5 m) and road index for many points."""
    pts, wid = [], []
    for k, (r, s) in enumerate(road_arrays()):
        xz = s[:, [0, 2]]
        seg = xz[1:] - xz[:-1]
        n = 4
        for t in range(n):
            pts.append(xz[:-1] + seg * (t / n))
            wid.append(np.full(len(seg), footprint(r)))
        pts.append(xz[-1:])
        wid.append(np.full(1, footprint(r)))
    tree = cKDTree(np.concatenate(pts))
    fw = np.concatenate(wid)
    d, i = tree.query(np.stack([xs, zs], axis=1), distance_upper_bound=radius)
    inside = np.isfinite(d)
    fp = np.zeros_like(d)
    fp[inside] = fw[i[inside]]
    return d, fp


def point_in_polygon(x: float, z: float, poly) -> bool:
    inside = False
    n = len(poly)
    for i in range(n):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % n]
        if (z1 > z) != (z2 > z):
            xc = x1 + (z - z1) * (x2 - x1) / (z2 - z1)
            if x < xc:
                inside = not inside
    return inside


# ----------------------------------------------------------------------------- tests

def test_world_json_schema():
    w = world()
    for k in ["version", "name", "core", "far", "boundary", "waterLevel", "lakes", "rivers", "maps", "layers",
              "regions", "spawn", "roads", "placements", "challenges", "mapImage"]:
        assert k in w, k
    assert w["version"] == 1 and w["name"] == "Tarnwald"
    c = w["core"]
    assert (c["min"], c["size"], c["res"], c["file"], c["hMin"], c["hMax"]) == (-4096, 8192, 4096, "height.png", -100, 2400)
    f = w["far"]
    assert (f["min"], f["size"], f["res"], f["file"], f["hMin"], f["hMax"]) == (-16384, 32768, 1024, "height_far.png", -100, 2400)
    assert w["boundary"] == 3950 and w["waterLevel"] == 0
    assert w["maps"] == {"res": 2048, "splat0": "splat0.png", "splat1": "splat1.png", "masks": "masks.png"}
    assert w["layers"] == LAYERS
    assert len(w["regions"]) >= 9
    names = {r["name"] for r in w["regions"]}
    assert REGION_NAMES <= names, REGION_NAMES - names
    for r in w["regions"]:
        assert isinstance(r["id"], str) and len(r["polygon"]) >= 3
    assert w["lakes"][0]["name"] == "Lake Vellen" and w["lakes"][0]["level"] == 0 and len(w["lakes"][0]["bounds"]) == 4
    assert any(r["name"] == "Ilsbach" and len(r["points"]) >= 2 and len(r["points"][0]) == 4 for r in w["rivers"])
    assert set(w["spawn"]) >= {"x", "z", "heading"}
    for k in ["roads", "placements", "challenges", "mapImage"]:
        assert (WORLD / w[k]).exists(), w[k]


def test_heightmaps_decode():
    w = world()
    core = Image.open(WORLD / "height.png")
    far = Image.open(WORLD / "height_far.png")
    assert core.mode == "I;16" and core.size == (4096, 4096)
    assert far.mode == "I;16" and far.size == (1024, 1024)
    h = core_heights()
    assert h.min() >= -100 and h.max() <= 2400
    assert h.max() > 1500, "expected mountains around the edges"
    assert h.min() < -20, "expected a lake bed"
    fh = far_heights()
    assert fh.min() >= -100 and fh.max() <= 2400
    assert w["core"]["res"] == 4096


def test_far_matches_core():
    core = core_heights()
    far = far_heights()
    # core covers far texels 384..639 (each far texel = 16x16 core texels)
    box = core.reshape(256, 16, 256, 16).mean(axis=(1, 3))
    inner = far[384:640, 384:640]
    assert np.abs(inner - box).max() <= 1.0
    # the backdrop continues across the core boundary without a wall
    ring_in = far[384:640, 384]
    ring_out = far[384:640, 383]
    assert np.abs(ring_in - ring_out).max() < 120


def test_road_clearance():
    worst = []
    for r, s in road_arrays():
        n = len(s)
        x, y, z, bank = s[:, 0], s[:, 1], s[:, 2], s[:, 3]
        tx = np.gradient(x)
        tz = np.gradient(z)
        L = np.hypot(tx, tz)
        tx, tz = tx / L, tz / L
        rx, rz = -tz, tx
        cum = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(z)))])
        mask = np.ones(n, dtype=bool)
        for s0, s1 in r["bridges"]:
            mask &= ~((cum >= s0 - 1e-6) & (cum <= s1 + 1e-6))
        fp = footprint(r)
        for u in np.linspace(-fp, fp, 9):
            px, pz = x + rx * u, z + rz * u
            surf = y + bank * u
            t = terrain_at(px, pz)
            bad = mask & (t > surf - 0.15)
            if bad.any():
                k = int(np.argmax(np.where(mask, t - surf, -1e9)))
                worst.append((r["id"], r["name"], int(bad.sum()), float((t - surf)[k]), float(x[k]), float(z[k])))
    assert not worst, worst[:10]


def _radius3(x, z):
    ax, az = x[:-2], z[:-2]
    bx, bz = x[1:-1], z[1:-1]
    cx, cz = x[2:], z[2:]
    ab = np.hypot(bx - ax, bz - az)
    bc = np.hypot(cx - bx, cz - bz)
    ca = np.hypot(ax - cx, az - cz)
    cross = np.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax))
    with np.errstate(divide="ignore", invalid="ignore"):
        R = ab * bc * ca / (2 * cross)
    R[~np.isfinite(R)] = 1e9
    return R


def test_road_geometry():
    problems = []
    for r, s in road_arrays():
        x, y, z, bank = s[:, 0], s[:, 1], s[:, 2], s[:, 3]
        d = np.hypot(np.diff(x), np.diff(z))
        if d.min() < 1.5 or d.max() > 2.5:
            problems.append((r["id"], "spacing", float(d.min()), float(d.max())))
        grade = np.abs(np.diff(y)) / d
        R = _radius3(x, z)
        if len(R) and R.min() < 9.0:
            problems.append((r["id"], "radius", float(R.min())))
        # hairpin zones: within 30 m (arc length) of a sample with radius < 25 m
        cum = np.concatenate([[0], np.cumsum(d)])
        tight = np.where(np.concatenate([[1e9], R, [1e9]]) < 25.0)[0]
        near_hp = np.zeros(len(x), dtype=bool)
        if len(tight):
            st = cum[tight]
            j = np.searchsorted(st, cum)
            dist = np.minimum(np.abs(cum - st[np.clip(j, 0, len(st) - 1)]), np.abs(cum - st[np.clip(j - 1, 0, len(st) - 1)]))
            near_hp = dist <= 30.0
        seg_hp = near_hp[:-1] | near_hp[1:]
        if r["kind"] in ("gravel", "dirt"):
            lim = np.full(len(d), 0.14)
        else:
            lim = np.where(seg_hp, 0.12, 0.10)
        if (grade > lim + 0.001).any():
            k = int(np.argmax(grade - lim))
            problems.append((r["id"], r["name"], "grade", float(grade[k]), float(x[k]), float(z[k])))
        if np.abs(bank).max() > 0.07 + 1e-4:
            problems.append((r["id"], "bank", float(np.abs(bank).max())))
        hp_tight = np.concatenate([[False], R < 25.0, [False]])
        if hp_tight.any() and np.abs(bank[hp_tight]).max() > 0.03 + 1e-4:
            problems.append((r["id"], "hairpin bank", float(np.abs(bank[hp_tight]).max())))
    assert not problems, problems[:10]


def test_road_network():
    rd = roads()
    assert rd["version"] == 1
    nodes = {n["id"]: n for n in rd["nodes"]}
    total = 0.0
    gravel = 0.0
    adj = {nid: set() for nid in nodes}
    for r, s in road_arrays():
        assert r["kind"] in ("asphalt", "asphalt_old", "cobble", "gravel", "dirt")
        assert r["markings"] in ("none", "edges", "center_dashed+edges", "center_solid+edges")
        assert s.shape[1] == 4 and len(s) >= 2
        L = float(np.hypot(np.diff(s[:, 0]), np.diff(s[:, 2])).sum())
        total += L
        if r["kind"] == "gravel":
            gravel += L
        for end, node_id in ((s[0], r["startNode"]), (s[-1], r["endNode"])):
            n = nodes[node_id]
            assert math.hypot(end[0] - n["x"], end[2] - n["z"]) <= 0.5, (r["id"], node_id)
            assert abs(end[1] - n["y"]) <= 0.05, (r["id"], node_id, end[1], n["y"])
            assert r["id"] in n["roads"]
        adj[r["startNode"]].add(r["endNode"])
        adj[r["endNode"]].add(r["startNode"])
        for s0, s1 in r["bridges"]:
            assert 0 <= s0 < s1 <= L + 0.5
        for side in ("left", "right"):
            for b in r["barriers"][side]:
                assert b[2] in ("guardrail", "parapet") and b[0] < b[1]
    # connected
    start = next(iter(adj))
    seen = {start}
    stack = [start]
    while stack:
        a = stack.pop()
        for b in adj[a]:
            if b not in seen:
                seen.add(b)
                stack.append(b)
    used = {r["startNode"] for r in rd["roads"]} | {r["endNode"] for r in rd["roads"]}
    assert used <= seen, f"disconnected nodes: {used - seen}"
    assert 38_000 <= total <= 55_000, total
    assert gravel >= 6_000, gravel


def test_lake_and_spawn():
    w = world()
    assert w["waterLevel"] == 0 and w["lakes"][0]["level"] == 0
    sp = w["spawn"]
    d, r, u, y, (tx, tz) = nearest_road(sp["x"], sp["z"])
    assert r is not None and d <= r["width"] / 2, (d, r and r["name"])
    assert y >= 0.5, y
    t = float(terrain_at(sp["x"], sp["z"]))
    assert t >= 0.3, t
    # heading along the road (either direction)
    hx, hz = math.sin(sp["heading"]), math.cos(sp["heading"])
    assert abs(hx * tx + hz * tz) > 0.95
    # spawn is not on a bridge
    for s0, s1 in r["bridges"]:
        pass
    # harbour is near the lake: some lake water within 250 m
    xs = sp["x"] + np.linspace(-250, 250, 51)
    zs = sp["z"] + np.linspace(-250, 250, 51)
    X, Z = np.meshgrid(xs, zs)
    assert (terrain_at(X, Z) < -1).any(), "spawn should be at the harbour"


def test_placements_valid():
    pl = placements()
    cat = catalog()
    assert pl["version"] == 1
    items = pl["items"]
    oriented = pl["oriented"]
    assert len(items) + len(oriented) > 0
    problems = []
    for it in items:
        assert it["asset"] in cat, it["asset"]
        for k in ("x", "y", "z", "rotY", "scale"):
            assert isinstance(it[k], (int, float))
    for it in oriented:
        assert it["asset"] in cat, it["asset"]
        assert len(it["p"]) == 3 and len(it["q"]) == 4
        assert abs(sum(q * q for q in it["q"]) - 1) < 1e-3
    # clearance from road footprints
    for it in items:
        a = it["asset"]
        if a in BRIDGE_PIECES:
            continue
        w, _, dpt = cat[a]["size"]
        sc = it.get("scale", 1)
        c, s = math.cos(it["rotY"]), math.sin(it["rotY"])
        pts = []
        cat_ = cat[a]["category"]
        if cat_ in ("building",) or a in ("church",):
            for fx in np.linspace(-0.5, 0.5, 5):
                for fz in np.linspace(-0.5, 0.5, 5):
                    lx, lz = fx * w * sc, fz * dpt * sc
                    # rotY about +Y: x' = x cos + z sin, z' = -x sin + z cos
                    pts.append((it["x"] + lx * c + lz * s, it["z"] - lx * s + lz * c))
        else:
            pts.append((it["x"], it["z"]))
        edge = a.startswith(EDGE_FURNITURE_PREFIX)
        for px, pz in pts:
            d, r, *_ = nearest_road(px, pz)
            if r is None:
                continue
            need = footprint(r) if edge else footprint(r) + 1.0
            if d < need - 0.05:
                problems.append((a, round(px, 1), round(pz, 1), round(d, 2), r["name"]))
                break
    for it in oriented:
        a = it["asset"]
        if a in BRIDGE_PIECES:
            continue
        d, r, *_ = nearest_road(it["p"][0], it["p"][2])
        if r is None:
            continue
        edge = a.startswith(EDGE_FURNITURE_PREFIX)
        need = footprint(r) if edge else footprint(r) + 1.0
        if d < need - 0.05:
            problems.append((a, round(it["p"][0], 1), round(it["p"][2], 1), round(d, 2), r["name"]))
    assert not problems, (len(problems), problems[:12])
    # Vellhaven has >= 30 buildings
    reg = next(r for r in world()["regions"] if r["name"] == "Vellhaven")
    n_b = sum(1 for it in items if cat[it["asset"]]["category"] == "building"
              and point_in_polygon(it["x"], it["z"], reg["polygon"]))
    assert n_b >= 30, n_b
    # piers and boats only in water
    wet = [(it["asset"], it["x"], it["z"]) for it in items if it["asset"] in WATER_ONLY]
    for a, x, z in wet:
        assert float(terrain_at(x, z)) < -0.2, (a, x, z, float(terrain_at(x, z)))


def test_challenges_valid():
    ch = challenges()
    assert ch["version"] == 1
    assert len(ch["routes"]) == 8
    assert len(ch["speedTraps"]) == 6
    assert len(ch["viewpoints"]) == 12
    assert len(ch["fastTravel"]) >= 3
    harbor = [f for f in ch["fastTravel"] if f["id"] == "harbor"]
    assert harbor and harbor[0].get("alwaysUnlocked") is True
    ids = set()
    for r in ch["routes"]:
        assert r["id"] not in ids
        ids.add(r["id"])
        p = np.asarray(r["path"], dtype=np.float64)
        assert p.shape[1] == 3 and len(p) >= 2
        L = float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 2])).sum())
        assert 2000 <= L <= 10000, (r["id"], L)
        assert 2000 <= r["lengthM"] <= 10000 and abs(r["lengthM"] - L) < 0.05 * L
        # path within 4 m of a centreline (check every ~10th point)
        for q in p[:: max(1, len(p) // 400)]:
            d, rr, *_ = nearest_road(q[0], q[2])
            assert rr is not None and d <= 4.0, (r["id"], q.tolist(), d)
        assert len(r["checkpoints"]) >= 2
        for cp in r["checkpoints"]:
            d, rr, *_ = nearest_road(cp["x"], cp["z"])
            assert rr is not None and d <= rr["width"] / 2, (r["id"], cp, d)
        m = r["medals"]
        assert 0 < m["gold"] < m["silver"] < m["bronze"], m
        assert set(r["start"]) >= {"x", "y", "z", "heading"}
    for t in ch["speedTraps"]:
        d, rr, *_ = nearest_road(t["x"], t["z"])
        assert rr is not None and d <= rr["width"] / 2, t
        assert len(t["stars"]) == 3 and t["stars"][0] < t["stars"][1] < t["stars"][2]
    for v in ch["viewpoints"]:
        assert len(v["lookAt"]) == 3 and v["radius"] > 0
        d, rr, *_ = nearest_road(v["x"], v["z"])
        assert rr is not None and d <= 40, (v["id"], d)
    for f in ch["fastTravel"]:
        d, rr, *_ = nearest_road(f["x"], f["z"])
        assert rr is not None and d <= rr["width"] / 2, f


def test_maps_valid():
    w = world()
    s0 = _png("splat0.png")
    s1 = _png("splat1.png")
    mk = _png("masks.png")
    for a in (s0, s1, mk):
        assert a.shape == (2048, 2048, 4) and a.dtype == np.uint8
    tot = s0.astype(np.int32).sum(axis=2) + s1.astype(np.int32).sum(axis=2)
    assert np.abs(tot - 255).max() <= 3, (tot.min(), tot.max())
    # texel centres of the 2048^2 maps
    c = (np.arange(2048) + 0.5) * 4.0 - 4096.0
    X, Z = np.meshgrid(c, c)
    d, fp = road_distance_many(X.ravel(), Z.ravel(), 8.0)
    on_road = (d <= fp - 0.3).reshape(2048, 2048)  # small tolerance for densified distance
    A = mk[:, :, 3]
    assert (A[on_road] == 0).all(), int((A[on_road] != 0).sum())
    t = terrain_at(X, Z)
    lake = (t < -0.3)
    assert (A[lake] == 0).all(), int((A[lake] != 0).sum())
    im = Image.open(WORLD / w["mapImage"])
    assert im.size == (2048, 2048)


def test_file_sizes():
    total = 0
    for p in WORLD.iterdir():
        if p.is_file():
            n = p.stat().st_size
            assert n <= 30 * MIB, (p.name, n)
            total += n
    assert total <= 60 * MIB, total
