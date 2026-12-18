"""Static placements: buildings, harbour, bridge pieces and road furniture -> placements.json
(architecture 5.5). Rotation: rotY = heading of the model's front (+Z); heading = atan2(dx, dz)."""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

import layout as L
from util import point_in_poly, quat_yaw_pitch_roll

ROOT = Path(__file__).resolve().parents[2]
CATALOG = json.loads((ROOT / "tools" / "assets" / "catalog.json").read_text())["models"]


EDGE_FURNITURE = ("guardrail", "parapet", "delineator", "snow_pole", "chevron_", "sign_", "km_stone",
                  "utility_pole", "street_lamp")
BRIDGE_PIECES = {"viaduct_arch_20m", "viaduct_pier_10m", "bridge_concrete_20m", "bridge_pier_10m"}


def heading_of(dx: float, dz: float) -> float:
    return math.atan2(dx, dz)


class RoadQuery:
    """Exact distance from points to road centrelines (KD-tree on samples + segment projection)."""

    def __init__(self, edges):
        self.edges = edges
        pts, eid, idx = [], [], []
        for k, e in enumerate(edges):
            pts.append(e.xz)
            eid.append(np.full(len(e.xz), k))
            idx.append(np.arange(len(e.xz)))
        self.tree = cKDTree(np.concatenate(pts))
        self.eid = np.concatenate(eid)
        self.idx = np.concatenate(idx)

    def clearance(self, x: float, z: float, k: int = 10) -> float:
        """Distance from (x, z) to the nearest road footprint edge (negative inside a footprint)."""
        dd, ii = self.tree.query([x, z], k=k)
        best = math.inf
        for d0, i in zip(np.atleast_1d(dd), np.atleast_1d(ii)):
            if d0 - 8.0 > best:
                continue
            e = self.edges[self.eid[i]]
            j = self.idx[i]
            for a in (j - 1, j):
                if a < 0 or a + 1 >= len(e.xz):
                    continue
                p0, p1 = e.xz[a], e.xz[a + 1]
                v = p1 - p0
                L2 = float(v @ v)
                t = 0.0 if L2 == 0 else min(1.0, max(0.0, ((x - p0[0]) * v[0] + (z - p0[1]) * v[1]) / L2))
                d = math.hypot(x - p0[0] - t * v[0], z - p0[1] - t * v[1]) - e.footprint
                best = min(best, d)
        return best

    def rect_clearance(self, x, z, w, d, rot) -> float:
        c, s = math.cos(rot), math.sin(rot)
        best = math.inf
        for fx in (-0.5, -0.25, 0.0, 0.25, 0.5):
            for fz in (-0.5, -0.25, 0.0, 0.25, 0.5):
                lx, lz = fx * w, fz * d
                best = min(best, self.clearance(x + lx * c + lz * s, z - lx * s + lz * c))
        return best


class Placer:
    def __init__(self, edges, hsample, rq: RoadQuery):
        self.items: list[dict] = []
        self.oriented: list[dict] = []
        self.edges = edges
        self.h = hsample            # final terrain sampler (x, z arrays -> heights)
        self.rq = rq
        self.circles: list[tuple[float, float, float]] = []   # occupied discs (x, z, r)
        self.pads: list[tuple] = []                           # (x, z, hw, hd, rot, height)

    # ---------------------------------------------------------------- primitives
    def ground(self, x, z) -> float:
        return float(self.h(np.array([x]), np.array([z]))[0])

    def item(self, asset, x, y, z, rot, scale=1.0, variant=0, occupy=None):
        assert asset in CATALOG, asset
        self.items.append({"asset": asset, "x": round(float(x), 3), "y": round(float(y), 3), "z": round(float(z), 3),
                           "rotY": round(float(rot), 4), "scale": round(float(scale), 3), "variant": int(variant)})
        if occupy:
            self.circles.append((x, z, occupy))

    def orient(self, asset, x, y, z, yaw, pitch=0.0, roll=0.0, scale=1.0, check=True):
        assert asset in CATALOG, asset
        if check and asset not in BRIDGE_PIECES:
            need = 0.02 if asset.startswith(EDGE_FURNITURE) else 1.02
            if self.rq.clearance(x, z) < need:
                return False
        q = quat_yaw_pitch_roll(yaw, pitch, roll)
        self.oriented.append({"asset": asset, "p": [round(float(x), 3), round(float(y), 3), round(float(z), 3)],
                              "q": [round(float(v), 6) for v in q], "scale": round(float(scale), 3)})
        return True

    def free(self, x, z, r) -> bool:
        for cx, cz, cr in self.circles:
            if (x - cx) ** 2 + (z - cz) ** 2 < (r + cr) ** 2:
                return False
        return True


# ----------------------------------------------------------------------------- frames along edges


def frame(e, s: float):
    """Position, unit tangent, y, bank and grade at arc length s along edge e."""
    s = min(max(s, 0.0), float(e.s[-1]))
    i = int(np.searchsorted(e.s, s, side="right") - 1)
    i = min(max(i, 0), len(e.s) - 2)
    t = (s - e.s[i]) / max(e.s[i + 1] - e.s[i], 1e-9)
    p = e.xz[i] * (1 - t) + e.xz[i + 1] * t
    v = e.xz[i + 1] - e.xz[i]
    ln = float(np.hypot(*v))
    tx, tz = v[0] / ln, v[1] / ln
    y = e.y[i] * (1 - t) + e.y[i + 1] * t
    bank = e.bank[i] * (1 - t) + e.bank[i + 1] * t
    grade = (e.y[i + 1] - e.y[i]) / ln
    return float(p[0]), float(p[1]), tx, tz, float(y), float(bank), float(grade)


def offset_point(e, s, u):
    x, z, tx, tz, y, bank, grade = frame(e, s)
    rx, rz = -tz, tx
    return x + rx * u, z + rz * u, y + bank * u, tx, tz, grade


def offset_polyline(e, u: float, s0: float, s1: float, step: float = 1.0) -> np.ndarray:
    ss = np.arange(s0, s1 + 1e-6, step)
    if len(ss) < 2:
        ss = np.array([s0, s1])
    pts = [offset_point(e, s, u)[:3] for s in ss]
    return np.array(pts)  # x, z, y


def chain_along(poly: np.ndarray, seg_len: float):
    """Split an offset polyline (x, z, y) into consecutive chords of seg_len; yields (centre, yaw, pitch)."""
    d = np.hypot(np.diff(poly[:, 0]), np.diff(poly[:, 1]))
    cum = np.concatenate([[0.0], np.cumsum(d)])
    n = int(cum[-1] // seg_len)
    out = []
    for k in range(n):
        a, b = k * seg_len, (k + 1) * seg_len
        pa = np.array([np.interp(a, cum, poly[:, c]) for c in range(3)])
        pb = np.array([np.interp(b, cum, poly[:, c]) for c in range(3)])
        dx, dz, dy = pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]
        yaw = math.atan2(dx, dz)
        pitch = -math.atan2(dy, math.hypot(dx, dz))
        out.append(((pa + pb) / 2, yaw, pitch))
    return out


# ----------------------------------------------------------------------------- bridges


def place_bridges(P: Placer):
    for e in P.edges:
        for s0, s1 in e.bridges:
            viaduct = e.route == "connector" and s1 - s0 > 100
            piece = "viaduct_arch_20m" if viaduct else "bridge_concrete_20m"
            pier = "viaduct_pier_10m" if viaduct else "bridge_pier_10m"
            n = max(1, int(round((s1 - s0) / 20.0)))
            for k in range(n):
                sc = s0 + 10 + 20 * k
                x, z, tx, tz, y, bank, grade = frame(e, sc)
                P.orient(piece, x, y, z, math.atan2(tx, tz), -math.atan(grade))
            # piers under interior joints (and the ends when the ground is far below)
            for k in range(0, n + 1):
                sj = s0 + 20 * k
                x, z, tx, tz, y, bank, grade = frame(e, sj)
                g = P.ground(x, z)
                top = y - (12.0 if viaduct else 1.6)
                if g > top - 1.0:
                    continue
                if k in (0, n) and g > top - 6.0:
                    continue
                yaw = math.atan2(tx, tz)
                t = top
                while t > g - 0.5:
                    P.item(pier, x, t, z, yaw)
                    t -= 10.0
                    if top - t > 120:
                        break


# ----------------------------------------------------------------------------- barriers and road furniture


def place_barriers(P: Placer):
    for e in P.edges:
        for side, sg in (("left", -1.0), ("right", 1.0)):
            for s0, s1, kind in e.barriers[side]:
                u = sg * (e.footprint + 0.45)
                poly = offset_polyline(e, u, s0, s1, 1.0)
                asset = "guardrail_4m" if kind == "guardrail" else "parapet_4m"
                segs = chain_along(poly, 4.0)
                for (c, yaw, pitch) in segs:
                    P.orient(asset, c[0], c[2] - 0.2, c[1], yaw, pitch)
                if kind == "guardrail" and segs:
                    for (c, yaw, pitch), flip in ((segs[0], math.pi), (segs[-1], 0.0)):
                        dx, dz = math.sin(yaw), math.cos(yaw)
                        off = 2.75 if flip == 0.0 else -2.75
                        P.orient("guardrail_end", c[0] + dx * off, c[2] - 0.2, c[1] + dz * off, yaw + flip, 0.0)


def _barrier_at(e, side: str, s: float) -> bool:
    return any(a - 4 <= s <= b + 4 for a, b, _ in e.barriers[side])


def _on_bridge(e, s: float) -> bool:
    return any(a - 3 <= s <= b + 3 for a, b in e.bridges)


def place_posts(P: Placer, village_poly):
    """Delineators (every 50 m, rural asphalt, both sides), snow poles (every 25 m above 600 m),
    km stones (every km on the main routes)."""
    vp = np.array(village_poly, dtype=np.float64)
    km_acc = {}
    for e in P.edges:
        rural = e.kind in ("asphalt", "asphalt_old") and e.width >= 6.0
        if not rural and e.kind != "gravel":
            continue
        for side, sg in (("left", -1.0), ("right", 1.0)):
            s = 12.0 if side == "right" else 37.0
            while s < e.s[-1] - 10:
                x, z, y, tx, tz, grade = offset_point(e, s, sg * (e.footprint + 0.2))
                if point_in_poly(x, z, vp) or _on_bridge(e, s) or _barrier_at(e, side, s):
                    s += 25.0
                    continue
                high = y > 600.0
                if high:
                    P.orient("snow_pole", x, y - 0.15, z, math.atan2(tx, tz) + (math.pi if sg < 0 else 0.0))
                    s += 25.0
                elif rural:
                    P.orient("delineator", x, y - 0.15, z, math.atan2(tx, tz) + (math.pi if sg < 0 else 0.0))
                    s += 50.0
                else:
                    s += 50.0
        # km stones along the main asphalt routes
        if rural:
            base = km_acc.get(e.route, 0.0)
            k = math.ceil(base / 1000.0) * 1000.0
            while k - base < e.s[-1]:
                s = k - base
                if s > 5 and not _on_bridge(e, s):
                    x, z, y, tx, tz, grade = offset_point(e, s, e.footprint + 0.4)
                    P.orient("km_stone", x, y - 0.2, z, math.atan2(tz, -tx))
                k += 1000.0
            km_acc[e.route] = base + e.s[-1]


def place_curve_signs(P: Placer):
    """Chevrons on hairpins, hairpin warnings, curve warnings ~80 m before tight curves."""
    from roads import radius3
    for e in P.edges:
        if e.kind not in ("asphalt", "asphalt_old", "gravel") or e.width < 4.0:
            continue
        R = radius3(e.xz)
        k = np.gradient(np.unwrap(np.arctan2(np.gradient(e.xz[:, 0]), np.gradient(e.xz[:, 1]))))
        hp = R < 25
        # hairpin apexes: centres of runs of tight samples
        runs = _runs(hp)
        apexes = [(e.s[(a + b) // 2], 1.0 if k[(a + b) // 2] > 0 else -1.0) for a, b in runs if b - a >= 3]
        for sa, turn in apexes:
            # outside of the turn: left turn -> outside on the right (+u)
            out = turn
            for ds in (-14.0, -7.0, 0.0, 7.0, 14.0):
                s = sa + ds
                if s < 2 or s > e.s[-1] - 2:
                    continue
                x, z, y, tx, tz, grade = offset_point(e, s, out * (e.footprint + 0.9))
                # board faces the hairpin centre (toward -out*R)
                rx, rz = -tz * out, tx * out
                asset = "chevron_left" if turn > 0 else "chevron_right"
                P.orient(asset, x, y - 0.15, z, math.atan2(-rx, -rz))
        # warning signs before the first hairpin of a group (both directions)
        if apexes:
            groups = [apexes[0][0]]
            for sa, _ in apexes[1:]:
                if sa - groups[-1] > 600:
                    groups.append(sa)
            for sa in groups:
                _warn(P, e, sa - 130.0, +1, "sign_hairpins")
            last = apexes[-1][0]
            _warn(P, e, last + 130.0, -1, "sign_hairpins")
        # tight curves (radius < 60 m, not hairpins)
        tight = (R < 60) & ~hp
        for a, b in _runs(tight):
            if b - a < 4:
                continue
            sm = e.s[(a + b) // 2]
            turn = 1.0 if k[(a + b) // 2] > 0 else -1.0
            if any(abs(sm - sa) < 160 for sa, _ in apexes):
                continue
            _warn(P, e, e.s[a] - 80.0, +1, "sign_curve_left" if turn > 0 else "sign_curve_right")
            _warn(P, e, e.s[b] + 80.0, -1, "sign_curve_right" if turn > 0 else "sign_curve_left")


def _warn(P: Placer, e, s: float, direction: int, asset: str):
    """Sign on the right-hand side for traffic travelling in `direction` (+1 = increasing s), facing it."""
    if s < 5 or s > e.s[-1] - 5 or _on_bridge(e, s):
        return
    u = (e.footprint + 0.6) * (1 if direction > 0 else -1)
    x, z, y, tx, tz, grade = offset_point(e, s, u)
    yaw = math.atan2(-tx, -tz) if direction > 0 else math.atan2(tx, tz)
    P.orient(asset, x, y - 0.15, z, yaw)


def _runs(mask):
    out = []
    i = 0
    n = len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j + 1 < n and mask[j + 1]:
                j += 1
            out.append((i, j))
            i = j + 1
        else:
            i += 1
    return out


# ----------------------------------------------------------------------------- buildings


HOUSES = ["house_alpine_a", "house_alpine_b", "house_alpine_c", "house_alpine_d", "house_town_a", "house_town_b"]


def try_building(P: Placer, asset, x, z, rot, min_clear=1.6, max_slope_drop=4.5, pad=True, water_ok=False,
                 region=None) -> bool:
    w, h, d = CATALOG[asset]["size"]
    r = 0.5 * math.hypot(w, d)
    if not P.free(x, z, r * 0.92):
        return False
    if region is not None and not point_in_poly(x, z, region):
        return False
    if P.rq.rect_clearance(x, z, w, d, rot) < min_clear:
        return False
    c, s = math.cos(rot), math.sin(rot)
    hs = []
    for fx in (-0.5, 0.0, 0.5):
        for fz in (-0.5, 0.0, 0.5):
            lx, lz = fx * w, fz * d
            hs.append(P.ground(x + lx * c + lz * s, z - lx * s + lz * c))
    hs = np.array(hs)
    if not water_ok and hs.min() < 1.2:
        return False
    if hs.max() - hs.min() > max_slope_drop:
        return False
    y = float(np.median(hs)) if not water_ok else max(float(np.median(hs)), 1.0)
    P.item(asset, x, y, z, rot, occupy=r * 0.92)
    if pad:
        P.pads.append((x, z, w / 2 + 0.6, d / 2 + 0.6, rot, y - 0.05))
    return True


def place_village(P: Placer, rng, village_poly):
    vp = np.array(village_poly, dtype=np.float64)
    # specials first
    for asset, x, z, hdg in L.VILLAGE_SPECIAL:
        if asset == "fountain_village":
            continue
        rot = math.radians(hdg)
        ok = False
        for rr in (0, 4, 8, 12, 16, 20, 25, 30):
            for a in np.linspace(0, 2 * math.pi, 12, endpoint=False) if rr else [0.0]:
                if try_building(P, asset, x + rr * math.cos(a), z + rr * math.sin(a), rot, min_clear=1.8,
                                max_slope_drop=6.0):
                    ok = True
                    break
            if ok:
                break
        if not ok:
            print(f"[placements] could not place {asset}")
    # houses along village streets, facing the street
    core_s = np.array(L.VILLAGE_CORE, dtype=np.float64)
    streets = [e for e in P.edges if e.route in ("north", "promenade", "kirchgasse", "obergasse", "pass")]
    for e in streets:
        for side, sg in (("left", -1.0), ("right", 1.0)):
            s = 8.0 + rng.uniform(0, 8)
            while s < e.s[-1] - 8:
                x0, z0, tx, tz, y, bank, grade = frame(e, s)
                if not point_in_poly(x0, z0, core_s):
                    s += 15
                    continue
                asset = HOUSES[int(rng.integers(0, len(HOUSES)))] if rng.random() > 0.12 else "garage_shed"
                w, hh, d = CATALOG[asset]["size"]
                setback = rng.uniform(2.5, 7.0)
                u = sg * (e.footprint + 1.6 + setback + d / 2)
                rx, rz = -tz, tx
                x, z = x0 + rx * u, z0 + rz * u
                # face the road
                fx, fz = -rx * sg, -rz * sg
                rot = math.atan2(fx, fz) + rng.uniform(-0.06, 0.06)
                if try_building(P, asset, x, z, rot):
                    s += w + rng.uniform(4.0, 10.0)
                else:
                    s += 5.0
    # second row up the hill / back lanes: fill gaps inside the village core up to ~46 buildings
    n_now = sum(1 for it in P.items if CATALOG[it["asset"]]["category"] == "building"
                and point_in_poly(it["x"], it["z"], vp))
    core = np.array(L.VILLAGE_CORE, dtype=np.float64)
    xs = np.arange(core[:, 0].min(), core[:, 0].max(), 34.0)
    zs = np.arange(core[:, 1].min(), core[:, 1].max(), 30.0)
    cells = [(x, z) for x in xs for z in zs]
    rng.shuffle(cells)
    for x, z in cells:
        if n_now >= 46:
            break
        if True:
            jx, jz = x + rng.uniform(-6, 6), z + rng.uniform(-6, 6)
            if not point_in_poly(jx, jz, vp):
                continue
            asset = HOUSES[int(rng.integers(0, 4))]
            # face downhill (toward the lake, +z) with jitter
            rot = rng.uniform(-0.35, 0.35)
            if point_in_poly(jx, jz, core) and try_building(P, asset, jx, jz, rot, min_clear=3.0):
                n_now += 1


def place_harbour(P: Placer, rng):
    hb = L.HARBOUR
    # piers heading south into the lake from the quay
    for px in (-600.0, -520.0, -430.0):
        z = hb["quay_z"] + 2.0
        for k in range(3):
            zc = z + 4.0 + 8.0 * k
            if P.ground(px, zc) > -0.4:
                continue
            P.item("pier_straight_8m", px, 0.0, zc, 0.0)
        zc = z + 24.0 + 2.0
        if P.ground(px, zc) < -0.4:
            P.item("pier_end", px, 0.0, zc, 0.0)
        # boats moored alongside
        for k, side in ((0, -1), (1, 1), (2, -1)):
            bx = px + side * 3.4
            bz = z + 6 + 8 * k + rng.uniform(-1, 1)
            if P.ground(bx, bz) < -0.6:
                boat = "boat_rowboat" if rng.random() < 0.6 else "boat_sail_small"
                P.item(boat, bx, 0.0, bz, rng.uniform(-0.1, 0.1) + (0 if rng.random() < 0.5 else math.pi))
    # a few boats at anchor
    for k in range(5):
        bx, bz = -700 + rng.uniform(-150, 300), 880 + rng.uniform(0, 90)
        if P.ground(bx, bz) < -1.5:
            P.item("boat_sail_small" if k % 2 else "boat_rowboat", bx, 0.0, bz, rng.uniform(0, 2 * math.pi))
    # boathouses on the shore west of the harbour, front (water door) facing the lake (+z)
    for bx in (-760.0, -735.0, -700.0, -330.0, -300.0):
        for dz in (0.0, -4.0, 4.0, -8.0):
            z = _shore_z(P, bx) + dz
            asset = "boathouse_a" if int(bx) % 2 else "boathouse_b"
            if try_building(P, asset, bx, z, 0.0, min_clear=1.3, max_slope_drop=8.0, pad=False, water_ok=True):
                break


def _shore_z(P: Placer, x: float) -> float:
    """z of the north shoreline (terrain crossing 0) at x, searching south from the village."""
    for z in np.arange(700.0, 1000.0, 1.0):
        if P.ground(x, z) < 0.0:
            return float(z)
    return 800.0


def place_farms(P: Placer, rng, hof_poly):
    """Hofstetten farm clusters near the ends of the farm tracks and along the valley road."""
    spots = []
    for e in P.edges:
        if e.route.startswith("farm"):
            x, z, tx, tz, y, bank, grade = frame(e, e.s[-1])
            spots.append((x + tx * 25, z + tz * 25, math.atan2(-tx, -tz)))
    for e in P.edges:
        if e.route == "valley":
            for s in (e.s[-1] * 0.25, e.s[-1] * 0.7):
                x, z, tx, tz, y, bank, grade = frame(e, s)
                rx, rz = -tz, tx
                spots.append((x + rx * 45, z + rz * 45, math.atan2(-rx, -rz)))
    for (cx, cz, face) in spots:
        cluster = [("farmhouse_a" if rng.random() < 0.5 else "farmhouse_b", 0.0, 0.0),
                   ("barn_a" if rng.random() < 0.5 else "barn_b", 26.0, 6.0),
                   ("hay_barn", -20.0, 14.0)]
        c, s = math.cos(face), math.sin(face)
        for asset, lx, lz in cluster:
            for jit in range(12):
                jx = lx + rng.uniform(-6, 6) * (jit > 0)
                jz = lz + rng.uniform(-6, 6) * (jit > 0)
                x = cx + jx * c + jz * s
                z = cz - jx * s + jz * c
                if try_building(P, asset, x, z, face + rng.uniform(-0.08, 0.08), min_clear=2.0, max_slope_drop=5.0):
                    break


def place_meadow_barns(P: Placer, rng, poly, n: int, asset="hay_barn", max_h=900.0):
    placed = 0
    vp = np.array(poly, dtype=np.float64)
    xmin, xmax = vp[:, 0].min(), vp[:, 0].max()
    zmin, zmax = vp[:, 1].min(), vp[:, 1].max()
    for _ in range(400):
        if placed >= n:
            break
        x, z = rng.uniform(xmin, xmax), rng.uniform(zmin, zmax)
        if not point_in_poly(x, z, vp):
            continue
        g = P.ground(x, z)
        if g > max_h or g < 30:
            continue
        if P.rq.clearance(x, z) < 12:
            continue
        if try_building(P, asset, x, z, rng.uniform(0, 2 * math.pi), min_clear=8.0, max_slope_drop=3.5):
            placed += 1


def place_saddle(P: Placer, node_xz):
    hx, hz = node_xz["H"]
    for asset, dx, dz, rot in (("mountain_hut", 30.0, -45.0, math.pi * 0.75), ("chapel_wayside", -30.0, 25.0, 0.6)):
        for rr in (0, 6, 12, 18, 24, 32, 40):
            ok = False
            for a in (np.linspace(0, 2 * math.pi, 10, endpoint=False) if rr else [0.0]):
                if try_building(P, asset, hx + dx + rr * math.cos(a), hz + dz + rr * math.sin(a), rot,
                                min_clear=3.0, max_slope_drop=6.0):
                    ok = True
                    break
            if ok:
                break


def place_all(edges, hsample, rng, regions: dict, node_xz: dict) -> Placer:
    rq = RoadQuery(edges)
    P = Placer(edges, hsample, rq)
    place_bridges(P)
    place_village(P, rng, regions["vellhaven"])
    place_harbour(P, rng)
    place_farms(P, rng, regions["hofstetten"])
    place_meadow_barns(P, rng, regions["sonnhang"], 9)
    place_saddle(P, node_xz)
    return P


def place_furniture(P: Placer, regions: dict):
    """Road furniture after the terrain is final (heights from the carved terrain/roads)."""
    place_barriers(P)
    place_posts(P, regions["vellhaven"])
    place_curve_signs(P)


def to_json(P: Placer) -> dict:
    return {"version": 1, "items": P.items, "oriented": P.oriented}
