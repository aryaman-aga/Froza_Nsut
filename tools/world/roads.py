"""Road network: fillet-arc centrelines from layout control points, junction nodes, grade-limited
vertical profiles, superelevation, bridges, barriers -> roads.json (architecture 5.4).

Conventions: u (lateral) positive to the right of increasing s; right vector R = (-tz, tx);
heading = atan2(tx, tz); heading increases for left turns; bank = rise per metre toward +u, so a
left turn (outside on the right) has bank > 0.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
from scipy.ndimage import gaussian_filter1d

import layout as L
from util import bilinear_many

SPACING = 2.0
HAIRPIN_R = 25.0        # samples tighter than this count as hairpin
G_ASPHALT = 0.095
G_HAIRPIN = 0.113
G_LOOSE = 0.130
CLEAR = 0.30            # terrain below road surface inside footprints (test needs 0.15)


@dataclass
class Route:
    key: str
    spec: dict
    xz: np.ndarray                     # (n, 2) samples
    s: np.ndarray                      # cumulative arc length
    y: np.ndarray | None = None
    bank: np.ndarray | None = None
    nodes: dict = field(default_factory=dict)   # node name -> sample index
    bridges: list = field(default_factory=list)  # [(i0, i1)] sample index ranges (forced)
    curv: np.ndarray | None = None


# ----------------------------------------------------------------------------- planar geometry


def fillet_path(pts: list[tuple[float, float, float]], step: float = 0.5) -> np.ndarray:
    """Lines joined by circular arcs of the given corner radius at each interior vertex."""
    P = np.array([(p[0], p[1]) for p in pts], dtype=np.float64)
    R = np.array([p[2] for p in pts], dtype=np.float64)
    n = len(P)
    if n == 2:
        return _line(P[0], P[1], step)
    d_in = np.zeros((n, 2))
    d_out = np.zeros((n, 2))
    T = np.zeros(n)
    theta = np.zeros(n)
    for i in range(1, n - 1):
        a = P[i] - P[i - 1]
        b = P[i + 1] - P[i]
        a /= np.linalg.norm(a)
        b /= np.linalg.norm(b)
        d_in[i], d_out[i] = a, b
        c = float(np.clip(a @ b, -1, 1))
        theta[i] = math.acos(c)
        T[i] = R[i] * math.tan(theta[i] / 2) if theta[i] > 1e-6 else 0.0
    # shrink radii where tangent lengths overlap
    for _ in range(50):
        ok = True
        for i in range(n - 1):
            seg = float(np.linalg.norm(P[i + 1] - P[i]))
            if T[i] + T[i + 1] > seg * 0.98:
                f = seg * 0.98 / (T[i] + T[i + 1])
                for k in (i, i + 1):
                    if 0 < k < n - 1:
                        T[k] *= f
                        R[k] *= f
                ok = False
        if ok:
            break
    out = [P[0][None, :]]
    cur = P[0]
    for i in range(1, n - 1):
        a0 = P[i] - d_in[i] * T[i]
        out.append(_line(cur, a0, step)[1:])
        if T[i] > 1e-6:
            out.append(_arc(a0, P[i], d_in[i], d_out[i], R[i], theta[i], step)[1:])
            cur = P[i] + d_out[i] * T[i]
        else:
            cur = a0
    out.append(_line(cur, P[-1], step)[1:])
    path = np.concatenate([o for o in out if len(o)], axis=0)
    # drop duplicates
    keep = np.concatenate([[True], np.hypot(*np.diff(path, axis=0).T) > 1e-6])
    return path[keep]


def _line(a, b, step):
    L_ = float(np.linalg.norm(b - a))
    n = max(1, int(math.ceil(L_ / step)))
    t = np.linspace(0, 1, n + 1)[:, None]
    return a[None, :] * (1 - t) + b[None, :] * t


def _arc(a0, v, din, dout, r, theta, step):
    cross = din[0] * dout[1] - din[1] * dout[0]
    # left turn (heading increasing) when cross < 0 (x,z coordinates): centre on the left = (tz, -tx)
    if cross < 0:
        nrm = np.array([din[1], -din[0]])
        sgn = 1.0
    else:
        nrm = np.array([-din[1], din[0]])
        sgn = -1.0
    c = a0 + nrm * r
    v0 = a0 - c
    ang0 = math.atan2(v0[1], v0[0])
    # rotate by theta in the direction that follows din
    n = max(2, int(math.ceil(r * theta / step)))
    out = []
    for k in range(n + 1):
        t = k / n
        # determine direction: d/dt of c + r(cos, sin) must align with din at t=0
        ang = ang0 + t * theta * _arc_dir(v0, din)
        out.append(c + r * np.array([math.cos(ang), math.sin(ang)]))
    return np.array(out)


def _arc_dir(v0, din):
    # derivative of (cos a, sin a) at a0 is (-sin, cos) * dir; pick dir so it matches din
    tang = np.array([-v0[1], v0[0]])
    return 1.0 if tang @ din > 0 else -1.0


def resample_uniform(path: np.ndarray, spacing: float = SPACING) -> tuple[np.ndarray, np.ndarray]:
    d = np.hypot(*np.diff(path, axis=0).T)
    cum = np.concatenate([[0.0], np.cumsum(d)])
    total = cum[-1]
    n = max(1, int(round(total / spacing)))
    s = np.linspace(0, total, n + 1)
    xz = np.stack([np.interp(s, cum, path[:, 0]), np.interp(s, cum, path[:, 1])], axis=1)
    # recompute actual arc length of the resampled chord polyline
    dd = np.hypot(*np.diff(xz, axis=0).T)
    return xz, np.concatenate([[0.0], np.cumsum(dd)])


def signed_curvature(xz: np.ndarray, s: np.ndarray) -> np.ndarray:
    tx = np.gradient(xz[:, 0], s)
    tz = np.gradient(xz[:, 1], s)
    hdg = np.unwrap(np.arctan2(tx, tz))
    return np.gradient(hdg, s)


def radius3(xz: np.ndarray) -> np.ndarray:
    a, b, c = xz[:-2], xz[1:-1], xz[2:]
    ab = np.hypot(*(b - a).T)
    bc = np.hypot(*(c - b).T)
    ca = np.hypot(*(a - c).T)
    cr = np.abs((b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0]))
    with np.errstate(divide="ignore", invalid="ignore"):
        R = ab * bc * ca / (2 * cr)
    R[~np.isfinite(R)] = 1e9
    return np.concatenate([[1e9], R, [1e9]])


# ----------------------------------------------------------------------------- network geometry


def build_geometry() -> tuple[dict[str, Route], dict[str, tuple[float, float]]]:
    """Sample every route and resolve junction nodes (xz). Returns routes and node xz."""
    node_xz: dict[str, tuple[float, float]] = dict(L.NODES_FIXED)
    routes: dict[str, Route] = {}
    pending = list(L.ROUTES)
    snaps_by_route: dict[str, list[str]] = {}
    for name, (rk, _, _) in L.NODES_SNAP.items():
        snaps_by_route.setdefault(rk, []).append(name)
    guard = 0
    while pending:
        guard += 1
        if guard > 100:
            raise RuntimeError("route dependencies cannot be resolved: " + ", ".join(r["key"] for r in pending))
        spec = pending.pop(0)
        ends = [spec["start"], spec["end"]]
        unresolved = [e for e in ends if e not in node_xz and e in L.NODES_SNAP]
        if unresolved:
            pending.append(spec)
            continue
        pts = [list(p) for p in spec["pts"]]
        for k, e in ((0, spec["start"]), (-1, spec["end"])):
            if e in node_xz:
                pts[k][0], pts[k][1] = node_xz[e]
                pts[k][2] = 0
        path = fillet_path([tuple(p) for p in pts])
        xz, s = resample_uniform(path)
        r = Route(spec["key"], spec, xz, s)
        r.nodes[spec["start"]] = 0
        r.nodes[spec["end"]] = len(xz) - 1
        if spec["start"] not in node_xz:
            node_xz[spec["start"]] = tuple(xz[0])
        if spec["end"] not in node_xz:
            node_xz[spec["end"]] = tuple(xz[-1])
        # snapped nodes on this route
        for name in snaps_by_route.get(spec["key"], []):
            _, x, z = L.NODES_SNAP[name]
            i = int(np.argmin(np.hypot(xz[:, 0] - x, xz[:, 1] - z)))
            i = min(max(i, 1), len(xz) - 2)
            r.nodes[name] = i
            node_xz[name] = (float(xz[i, 0]), float(xz[i, 1]))
        # forced bridges
        for (p0, p1) in spec.get("bridges", []):
            i0 = int(np.argmin(np.hypot(xz[:, 0] - p0[0], xz[:, 1] - p0[1])))
            i1 = int(np.argmin(np.hypot(xz[:, 0] - p1[0], xz[:, 1] - p1[1])))
            r.bridges.append((min(i0, i1), max(i0, i1)))
        routes[spec["key"]] = r
    # make sure end points of later routes coincide exactly with the node sample of the parent
    for r in routes.values():
        for name, i in r.nodes.items():
            r.xz[i] = node_xz[name]
        d = np.hypot(*np.diff(r.xz, axis=0).T)
        r.s = np.concatenate([[0.0], np.cumsum(d)])
        r.curv = signed_curvature(r.xz, r.s)
    return routes, node_xz


def route_lengths(routes: dict[str, Route]) -> dict[str, float]:
    return {k: float(r.s[-1]) for k, r in routes.items()}


# ----------------------------------------------------------------------------- vertical profiles


def _grade_limits(r: Route) -> np.ndarray:
    """Per-segment grade limit."""
    kind = r.spec["kind"]
    n = len(r.s)
    if kind in ("gravel", "dirt"):
        return np.full(n - 1, G_LOOSE)
    R = radius3(r.xz)
    tight = np.where(R < HAIRPIN_R - 3)[0]
    g = np.full(n - 1, G_ASPHALT)
    if len(tight):
        st = r.s[tight]
        mid = 0.5 * (r.s[:-1] + r.s[1:])
        j = np.searchsorted(st, mid)
        d = np.minimum(np.abs(mid - st[np.clip(j, 0, len(st) - 1)]), np.abs(mid - st[np.clip(j - 1, 0, len(st) - 1)]))
        g[d <= 24.0] = G_HAIRPIN
    return g


def _limit(y: np.ndarray, ds: np.ndarray, g: np.ndarray, fixed: dict[int, float]) -> np.ndarray:
    n = len(y)
    y = y.copy()
    cum = np.concatenate([[0.0], np.cumsum(ds * g)])  # cumulative allowed rise
    if fixed:
        lo = np.full(n, -1e9)
        hi = np.full(n, 1e9)
        for i, v in fixed.items():
            dist = np.abs(cum - cum[i])
            lo = np.maximum(lo, v - dist)
            hi = np.minimum(hi, v + dist)
        y = np.clip(y, lo, np.maximum(lo, hi))
    for i in range(1, n):
        m = g[i - 1] * ds[i - 1]
        y[i] = min(max(y[i], y[i - 1] - m), y[i - 1] + m)
    for i in range(n - 2, -1, -1):
        m = g[i] * ds[i]
        y[i] = min(max(y[i], y[i + 1] - m), y[i + 1] + m)
    for i, v in fixed.items():
        y[i] = v
    return y


def solve_profile(r: Route, terrain_sample, fixed: dict[int, float]) -> np.ndarray:
    xz = r.xz
    n = len(xz)
    ds = np.diff(r.s)
    spec = r.spec
    t = terrain_sample(xz[:, 0], xz[:, 1])
    # use the average across the carriageway so the road sits on the slope, not on its centre
    tx = np.gradient(xz[:, 0])
    tz = np.gradient(xz[:, 1])
    ln = np.hypot(tx, tz)
    rx, rz = -tz / ln, tx / ln
    hw = spec["width"] / 2
    tl = terrain_sample(xz[:, 0] - rx * hw, xz[:, 1] - rz * hw)
    tr = terrain_sample(xz[:, 0] + rx * hw, xz[:, 1] + rz * hw)
    t = 0.5 * t + 0.25 * (tl + tr) + 0.35
    sig = spec.get("smooth", 30) / SPACING
    t = gaussian_filter1d(t, sig, mode="nearest")
    if "min_y" in spec:
        t = np.maximum(t, spec["min_y"])
    for (i0, i1) in r.bridges:
        a, b = max(i0 - 3, 0), min(i1 + 3, n - 1)
        if spec.get("deck") is not None:
            t[a:b + 1] = spec["deck"]
        elif spec.get("viaduct"):
            lvl = max(t[a], t[b])
            t[a:b + 1] = lvl
        else:
            t[a:b + 1] = np.linspace(t[a], t[b], b - a + 1)
    g = _grade_limits(r)
    if spec.get("deck") is not None:
        fixed = dict(fixed)
        for (i0, i1) in r.bridges:
            for i in range(i0, i1 + 1):
                fixed[i] = spec["deck"]
    y = _limit(t, ds, g, fixed)
    for _ in range(3):
        ys = gaussian_filter1d(y, 6.0 / SPACING * 2.5, mode="nearest")
        # keep bridges straight in profile
        for (i0, i1) in r.bridges:
            a, b = max(i0 - 3, 0), min(i1 + 3, n - 1)
            ys[a:b + 1] = np.linspace(ys[a], ys[b], b - a + 1)
        y = _limit(ys, ds, g, fixed)
    return y


def compute_banks(r: Route, node_idx: list[int]) -> np.ndarray:
    k = gaussian_filter1d(r.curv, 4.0, mode="nearest")
    kind = r.spec["kind"]
    if kind in ("gravel", "dirt"):
        cap = 0.035
    elif r.spec["width"] <= 5.0:
        cap = 0.025
    else:
        cap = 0.07
    b = np.clip(k * 8.0, -cap, cap)
    R = radius3(r.xz)
    hp = R < HAIRPIN_R + 5
    b[hp] = np.clip(b[hp], -0.025, 0.025)
    b = gaussian_filter1d(b, 5.0, mode="nearest")
    # taper to 0 near junction nodes and ends
    w = np.ones(len(b))
    for i in node_idx:
        d = np.abs(r.s - r.s[i])
        w = np.minimum(w, np.clip((d - 6.0) / 18.0, 0.0, 1.0))
    b *= w
    b[hp] = np.clip(b[hp], -0.028, 0.028)
    return np.clip(b, -0.069, 0.069)


def solve_all(routes: dict[str, Route], terrain_sample) -> dict[str, float]:
    node_y: dict[str, float] = {}
    for spec in L.ROUTES:
        r = routes[spec["key"]]
        fixed = {i: node_y[nm] for nm, i in r.nodes.items() if nm in node_y}
        r.y = solve_profile(r, terrain_sample, fixed)
        for nm, i in r.nodes.items():
            if nm not in node_y:
                node_y[nm] = float(r.y[i])
    for r in routes.values():
        r.bank = compute_banks(r, list(r.nodes.values()))
    return node_y


def profile_report(routes: dict[str, Route]) -> list[str]:
    out = []
    for k, r in routes.items():
        ds = np.diff(r.s)
        gr = np.abs(np.diff(r.y)) / ds
        out.append(f"{k:11s} L={r.s[-1]:7.0f} m  y {r.y.min():6.1f}..{r.y.max():6.1f}  max grade {gr.max()*100:5.1f}%  "
                   f"minR {radius3(r.xz).min():6.1f}")
    return out


# ----------------------------------------------------------------------------- bridges and barriers


def find_bridges(r: Route, terrain_sample, lake_mask_sample) -> list[tuple[int, int]]:
    """Forced spans plus spans with fill > 8 m or water below; each extended to whole 20 m pieces."""
    n = len(r.xz)
    t = terrain_sample(r.xz[:, 0], r.xz[:, 1])
    fill = r.y - t
    need = (fill > 8.0) | (t < -0.3)
    for (i0, i1) in r.bridges:
        need[i0:i1 + 1] = True
    spans = _runs(need)
    out = []
    for i0, i1 in spans:
        s0, s1 = r.s[i0], r.s[i1]
        # pad 6 m, round to 20 m pieces centred
        s0 -= 6.0
        s1 += 6.0
        Lb = s1 - s0
        Ln = max(20.0, math.ceil(Lb / 20.0) * 20.0)
        c = 0.5 * (s0 + s1)
        s0, s1 = c - Ln / 2, c + Ln / 2
        s0 = max(s0, 0.0)
        s1 = min(s1, r.s[-1])
        out.append((s0, s1))
    # merge overlapping
    out.sort()
    merged = []
    for a, b in out:
        if merged and a <= merged[-1][1] + 10.0:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    return merged


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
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


def find_barriers(r: Route, terrain_sample, bridges_s: list[tuple[float, float]], lake_dist_sample) -> dict:
    """Guardrails/parapets where the ground falls away beside the road or water is close."""
    spec = r.spec
    if spec["kind"] in ("cobble",) or spec["width"] <= 5.0 or spec["kind"] == "dirt":
        return {"left": [], "right": []}
    xz = r.xz
    tx = np.gradient(xz[:, 0])
    tz = np.gradient(xz[:, 1])
    ln = np.hypot(tx, tz)
    rx, rz = -tz / ln, tx / ln
    fw = spec["width"] / 2 + spec["shoulder"] + 0.5
    kind = "parapet" if spec["key"] in ("pass", "grauspitz") else "guardrail"
    out = {}
    on_bridge = np.zeros(len(xz), dtype=bool)
    for s0, s1 in bridges_s:
        on_bridge |= (r.s >= s0 - 2) & (r.s <= s1 + 2)
    for side, sg in (("left", -1.0), ("right", 1.0)):
        u = sg * (fw + 5.0)
        tt = terrain_sample(xz[:, 0] + rx * u, xz[:, 1] + rz * u)
        surf = r.y + r.bank * sg * fw
        drop = surf - tt
        u2 = sg * (fw + 12.0)
        tt2 = terrain_sample(xz[:, 0] + rx * u2, xz[:, 1] + rz * u2)
        drop2 = surf - tt2
        need = (drop > 2.2) | (drop2 > 6.0) | (lake_dist_sample(xz[:, 0] + rx * u, xz[:, 1] + rz * u) < 14.0)
        need &= ~on_bridge
        need = _close_gaps(need, 12)
        runs = []
        for i0, i1 in _runs(need):
            s0 = max(0.0, r.s[i0] - 6.0)
            s1 = min(r.s[-1], r.s[i1] + 6.0)
            if s1 - s0 < 24.0:
                continue
            # don't run into a bridge span
            for b0, b1 in bridges_s:
                if s0 < b0 < s1:
                    s1 = min(s1, b0 - 1.0)
                if s0 < b1 < s1:
                    s0 = max(s0, b1 + 1.0)
            if s1 - s0 >= 16.0:
                runs.append([round(float(s0), 2), round(float(s1), 2), kind])
        out[side] = runs
    return out


def _close_gaps(mask: np.ndarray, gap: int) -> np.ndarray:
    m = mask.copy()
    idx = np.where(mask)[0]
    for a, b in zip(idx[:-1], idx[1:]):
        if 1 < b - a <= gap:
            m[a:b] = True
    return m


# ----------------------------------------------------------------------------- edges / output


@dataclass
class Edge:
    id: int
    route: str
    name: str
    kind: str
    width: float
    shoulder: float
    markings: str
    xz: np.ndarray
    y: np.ndarray
    bank: np.ndarray
    s: np.ndarray
    start: str
    end: str
    bridges: list = field(default_factory=list)
    barriers: dict = field(default_factory=lambda: {"left": [], "right": []})

    @property
    def footprint(self) -> float:
        return self.width / 2 + self.shoulder + 0.5


def split_edges(routes: dict[str, Route]) -> list[Edge]:
    edges: list[Edge] = []
    for spec in L.ROUTES:
        r = routes[spec["key"]]
        cuts = sorted(set(r.nodes.values()))
        names = {i: nm for nm, i in r.nodes.items()}
        for a, b in zip(cuts[:-1], cuts[1:]):
            if b - a < 2:
                continue
            xz = r.xz[a:b + 1].copy()
            s = r.s[a:b + 1] - r.s[a]
            e = Edge(len(edges), spec["key"], spec["name"], spec["kind"], spec["width"], spec["shoulder"],
                     spec["markings"], xz, r.y[a:b + 1].copy(), r.bank[a:b + 1].copy(), s, names[a], names[b])
            edges.append(e)
    return edges


def edges_to_json(edges: list[Edge], node_xz: dict, node_y: dict) -> dict:
    names = sorted({e.start for e in edges} | {e.end for e in edges}, key=lambda n: (len(n), n))
    nid = {nm: i for i, nm in enumerate(names)}
    nodes = []
    for nm in names:
        x, z = node_xz[nm]
        nodes.append({"id": nid[nm], "name": nm, "x": round(float(x), 3), "y": round(float(node_y[nm]), 3),
                      "z": round(float(z), 3), "roads": [e.id for e in edges if nm in (e.start, e.end)]})
    roads = []
    for e in edges:
        samples = np.stack([e.xz[:, 0], e.y, e.xz[:, 1], e.bank], axis=1)
        roads.append({
            "id": e.id, "name": e.name, "kind": e.kind, "width": e.width, "shoulder": e.shoulder,
            "markings": e.markings,
            "samples": [[round(float(a), 3), round(float(b), 3), round(float(c), 3), round(float(d), 4)]
                        for a, b, c, d in samples],
            "bridges": [[round(float(a), 2), round(float(b), 2)] for a, b in e.bridges],
            "barriers": e.barriers,
            "startNode": nid[e.start], "endNode": nid[e.end],
        })
    return {"version": 1, "sampleSpacing": SPACING, "roads": roads, "nodes": nodes}


def carve_segments(edges: list[Edge]) -> np.ndarray:
    """Rows [x0, y0, z0, bank0, x1, y1, z1, bank1, half_footprint, is_bridge] for the carving kernels."""
    rows = []
    for e in edges:
        br = np.zeros(len(e.s) - 1, dtype=bool)
        mid = 0.5 * (e.s[:-1] + e.s[1:])
        for s0, s1 in e.bridges:
            br |= (mid >= s0) & (mid <= s1)
        seg = np.stack([e.xz[:-1, 0], e.y[:-1], e.xz[:-1, 1], e.bank[:-1],
                        e.xz[1:, 0], e.y[1:], e.xz[1:, 1], e.bank[1:],
                        np.full(len(br), e.footprint), br.astype(np.float64)], axis=1)
        rows.append(seg)
    return np.concatenate(rows, axis=0)


def make_sampler(h: np.ndarray, mn: float, size: float):
    def f(x, z):
        return bilinear_many(h, mn, size, np.ascontiguousarray(x, dtype=np.float64),
                             np.ascontiguousarray(z, dtype=np.float64))
    return f
