"""Challenges: 8 timed routes (medals from a speed-profile model), 6 speed traps on long straights,
12 viewpoints and fast-travel points -> challenges.json (architecture 5.6)."""
from __future__ import annotations

import math

import numpy as np

import layout as L
from placements import frame

G = 9.81
MASS = 1550.0
POWER = 500 * 745.7          # W
CDA = 0.68                   # m^2
RHO = 1.2
ROLL = 0.015
A_LAT = 8.5                  # lateral limit, m/s^2 (asphalt)
A_BRAKE = 9.0
V_TOP = 82.0                 # ~295 km/h

# (id, name, node path, start trim m, end trim m)
ROUTES = [
    ("r1", "Kaltenjoch Climb", ["C", "U1", "J1", "L", "H"], 30.0, 0.0),
    ("r2", "Seewand Sprint", ["E", "A"], 40.0, 30.0),
    ("r3", "Hofstetten Run", ["E", "F", "T1", "T2", "T3", "G"], 40.0, 10.0),
    ("r4", "Steinbogen Crossing", ["J1", "F", "E"], 30.0, 30.0),
    ("r5", "Mirrenwald Rally", ["K", "M", "L"], 30.0, 20.0),
    ("r6", "Vellen Shore Run", ["A", "N", "K", "B1", "B2", "C2", "C", "D1", "E"], 30.0, 30.0),
    ("r7", "Kaltenjoch Descent", ["H", "G"], 20.0, 20.0),
    ("r8", "Grauspitz Ascent", ["L", "H", "V"], 30.0, 15.0),
]

TRAP_NAMES = ["Hofstetten Straight", "Viaduct Flyer", "Lakeside Mile", "Seewand Dash", "Kornfeld Run",
              "Ramp Rocket", "Mirren Sprint", "Gorge Gate"]


def _edge_between(edges, a: str, b: str):
    best = None
    for e in edges:
        if (e.start, e.end) == (a, b) or (e.start, e.end) == (b, a):
            if best is None or e.s[-1] < best.s[-1]:
                best = e
    return best


def route_path(edges, nodes: list[str]) -> tuple[np.ndarray, np.ndarray, list[str]]:
    """Concatenate edges along the node path -> (xyz (n,3), widths per sample, kinds per sample)."""
    pts = []
    wid = []
    kinds = []
    for a, b in zip(nodes[:-1], nodes[1:]):
        e = _edge_between(edges, a, b)
        if e is None:
            raise ValueError(f"no road between {a} and {b}")
        xyz = np.stack([e.xz[:, 0], e.y, e.xz[:, 1]], axis=1)
        if e.start != a:
            xyz = xyz[::-1]
        if pts:
            xyz = xyz[1:]
        pts.append(xyz)
        wid.append(np.full(len(xyz), e.width))
        kinds += [e.kind] * len(xyz)
    return np.concatenate(pts), np.concatenate(wid), kinds


def trim(xyz: np.ndarray, start: float, end: float) -> tuple[np.ndarray, int, int]:
    d = np.hypot(np.diff(xyz[:, 0]), np.diff(xyz[:, 2]))
    cum = np.concatenate([[0.0], np.cumsum(d)])
    i0 = int(np.searchsorted(cum, start))
    i1 = int(np.searchsorted(cum, cum[-1] - end))
    i1 = max(i1, i0 + 2)
    return xyz[i0:i1 + 1], i0, i1


def speed_profile(xyz: np.ndarray, kinds: list[str], v0: float = 0.0) -> tuple[np.ndarray, float]:
    """Speed (m/s) at each sample and total time (s) for the model car."""
    d = np.hypot(np.diff(xyz[:, 0]), np.diff(xyz[:, 2]))
    n = len(xyz)
    tx = np.gradient(xyz[:, 0])
    tz = np.gradient(xyz[:, 2])
    hdg = np.unwrap(np.arctan2(tx, tz))
    cum = np.concatenate([[0.0], np.cumsum(d)])
    k = np.abs(np.gradient(hdg, cum))
    # smooth curvature a little (the driver takes a line wider than the centreline)
    from scipy.ndimage import gaussian_filter1d
    k = gaussian_filter1d(k, 3.0)
    mu = np.array([0.72 if kd in ("gravel", "dirt") else 0.92 if kd == "cobble" else 1.0 for kd in kinds])
    vmax = np.minimum(V_TOP, np.sqrt(A_LAT * mu / np.maximum(k, 1e-6)))
    grade = np.concatenate([np.diff(xyz[:, 1]) / np.maximum(d, 1e-6), [0.0]])
    v = np.minimum(vmax, 1e9)
    # forward (acceleration)
    vf = np.empty(n)
    vf[0] = min(v0, vmax[0])
    for i in range(n - 1):
        vv = max(vf[i], 1.0)
        a_eng = min(POWER / (MASS * vv), 0.95 * G * mu[i])
        a = a_eng - 0.5 * RHO * CDA * vv * vv / MASS - ROLL * G - G * grade[i]
        vf[i + 1] = min(vmax[i + 1], math.sqrt(max(vf[i] ** 2 + 2 * a * d[i], 0.0)))
    # backward (braking)
    vb = vf.copy()
    for i in range(n - 2, -1, -1):
        b = A_BRAKE * mu[i] + G * grade[i]
        vb[i] = min(vb[i], math.sqrt(max(vb[i + 1] ** 2 + 2 * max(b, 2.0) * d[i], 0.0)))
    vm = 0.5 * (vb[:-1] + vb[1:])
    t = float(np.sum(d / np.maximum(vm, 0.5)))
    return vb, t


def make_routes(edges) -> list[dict]:
    out = []
    for rid, name, nodes, st, en in ROUTES:
        xyz, wid, kinds = route_path(edges, nodes)
        xyz2, i0, i1 = trim(xyz, st, en)
        kinds2 = kinds[i0:i1 + 1]
        wid2 = wid[i0:i1 + 1]
        v, t = speed_profile(xyz2, kinds2)
        d = np.hypot(np.diff(xyz2[:, 0]), np.diff(xyz2[:, 2]))
        cum = np.concatenate([[0.0], np.cumsum(d)])
        length = float(cum[-1])
        ncp = max(3, int(round(length / 550.0)))
        cps = []
        for k in range(1, ncp + 1):
            s = length * k / ncp
            j = min(int(np.searchsorted(cum, s)), len(xyz2) - 1)
            j2 = min(j + 1, len(xyz2) - 1)
            j1 = max(j2 - 2, 0)
            hd = math.atan2(xyz2[j2, 0] - xyz2[j1, 0], xyz2[j2, 2] - xyz2[j1, 2])
            cps.append({"x": round(float(xyz2[j, 0]), 2), "y": round(float(xyz2[j, 1]), 2),
                        "z": round(float(xyz2[j, 2]), 2), "heading": round(hd, 4),
                        "width": round(float(wid2[j]) + 5.0, 1)})
        hd0 = math.atan2(xyz2[2, 0] - xyz2[0, 0], xyz2[2, 2] - xyz2[0, 2])
        out.append({
            "id": rid, "name": name,
            "path": [[round(float(a), 2), round(float(b), 2), round(float(c), 2)] for a, b, c in xyz2[::2]] +
                    ([[round(float(xyz2[-1, 0]), 2), round(float(xyz2[-1, 1]), 2), round(float(xyz2[-1, 2]), 2)]]
                     if (len(xyz2) - 1) % 2 else []),
            "checkpoints": cps,
            "start": {"x": round(float(xyz2[0, 0]), 2), "y": round(float(xyz2[0, 1]), 2),
                      "z": round(float(xyz2[0, 2]), 2), "heading": round(hd0, 4)},
            "medals": {"gold": round(t * 1.08, 1), "silver": round(t * 1.18, 1), "bronze": round(t * 1.32, 1)},
            "lengthM": round(length, 1),
            "modelTime": round(t, 2),
        })
    return out


def make_speed_traps(edges) -> list[dict]:
    from roads import radius3
    cands = []
    for e in edges:
        if e.kind != "asphalt" or e.width < 6.0:
            continue
        R = radius3(e.xz)
        straight = R > 700
        # runs of straight-ish samples
        i = 0
        n = len(straight)
        while i < n:
            if straight[i]:
                j = i
                while j + 1 < n and straight[j + 1]:
                    j += 1
                Lr = e.s[j] - e.s[i]
                if Lr >= 260:
                    cands.append((Lr, e, e.s[i], e.s[j]))
                i = j + 1
            else:
                i += 1
    cands.sort(key=lambda c: -c[0])
    traps = []
    used_routes = {}
    for Lr, e, s0, s1 in cands:
        if len(traps) >= 6:
            break
        if used_routes.get(e.route, 0) >= 2:
            continue
        s = s0 + 0.7 * (s1 - s0)
        x, z, tx, tz, y, bank, grade = frame(e, s)
        if any(math.hypot(x - t["x"], z - t["z"]) < 600 for t in traps):
            continue
        # achievable speed: accelerate from 90 km/h at the run start over 0.7 L (+ whatever came before)
        xyz = np.stack([e.xz[:, 0], e.y, e.xz[:, 1]], axis=1)
        v, _ = speed_profile(xyz, [e.kind] * len(xyz), v0=20.0)
        j = int(np.searchsorted(e.s, s))
        vk = float(v[min(j, len(v) - 1)]) * 3.6
        top = max(100.0, min(260.0, vk))
        stars = [int(round(top * f / 5.0) * 5) for f in (0.62, 0.78, 0.92)]
        traps.append({"id": f"s{len(traps) + 1}", "name": TRAP_NAMES[len(traps)], "x": round(x, 2), "y": round(y, 2),
                      "z": round(z, 2), "heading": round(math.atan2(tx, tz), 4), "radius": 10.0, "stars": stars})
        used_routes[e.route] = used_routes.get(e.route, 0) + 1
    return traps


def nearest_on_roads(edges, x, z, kinds=None):
    best = (1e18, None, 0.0)
    for e in edges:
        if kinds and e.kind not in kinds:
            continue
        d = np.hypot(e.xz[:, 0] - x, e.xz[:, 1] - z)
        i = int(np.argmin(d))
        if d[i] < best[0]:
            best = (float(d[i]), e, float(e.s[i]))
    return best


def make_viewpoints(edges, hsample) -> list[dict]:
    out = []
    for vid, name, (x, z), (lx, lz) in L.VIEWPOINTS:
        d, e, s = nearest_on_roads(edges, x, z)
        px, pz, tx, tz, y, bank, grade = frame(e, s)
        # stand at the roadside on the side facing the view
        rx, rz = -tz, tx
        side = 1.0 if (lx - px) * rx + (lz - pz) * rz > 0 else -1.0
        u = side * (e.footprint + 3.0)
        vx, vz = px + rx * u, pz + rz * u
        vy = float(hsample(np.array([vx]), np.array([vz]))[0]) + 1.6
        ly = float(hsample(np.array([lx]), np.array([lz]))[0])
        out.append({"id": vid, "name": name, "x": round(vx, 2), "y": round(max(vy, y + 1.2), 2), "z": round(vz, 2),
                    "lookAt": [round(lx, 1), round(max(ly, 0.0) + 30.0, 1), round(lz, 1)], "radius": 25.0,
                    "_edge": e.id, "_s": s, "_side": side})
    return out


def make_fast_travel(edges, spawn: dict, viewpoints: list[dict]) -> list[dict]:
    ft = [{"id": "harbor", "name": "Vellhaven harbour", "x": spawn["x"], "y": spawn["y"], "z": spawn["z"],
           "heading": spawn["heading"], "alwaysUnlocked": True}]
    for v in viewpoints:
        e = next(e for e in edges if e.id == v["_edge"])
        px, pz, tx, tz, y, bank, grade = frame(e, v["_s"])
        ft.append({"id": v["id"], "name": v["name"], "x": round(px, 2), "y": round(y, 2), "z": round(pz, 2),
                   "heading": round(math.atan2(tx, tz), 4), "alwaysUnlocked": False})
    return ft


def make_spawn(edges) -> dict:
    """Vellhaven harbour: on the promenade by the piers, heading east along it."""
    d, e, s = nearest_on_roads(edges, -560.0, 784.0, kinds=("cobble",))
    px, pz, tx, tz, y, bank, grade = frame(e, s)
    return {"x": round(px, 2), "y": round(y, 2), "z": round(pz, 2), "heading": round(math.atan2(tx, tz), 4)}


def build(edges, hsample) -> tuple[dict, dict]:
    spawn = make_spawn(edges)
    routes = make_routes(edges)
    traps = make_speed_traps(edges)
    vps = make_viewpoints(edges, hsample)
    ft = make_fast_travel(edges, spawn, vps)
    for v in vps:
        for k in ("_edge", "_s", "_side"):
            v.pop(k)
    return {"version": 1, "routes": routes, "speedTraps": traps, "viewpoints": vps, "fastTravel": ft}, spawn
