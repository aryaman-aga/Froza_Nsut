"""Alcina 1600 body (Task 16d): an original 1960s 2+2 coupe. GAME coordinates (x left, y up, z front).

Lower body: a loft through nine rails (bottom centre round the side to the top centre), mirrored and closed
at both ends by a plan-view superellipse rounding plus a side-view "lean" warp. Booleans cut the wheel wells,
the cabin tub, the low oval grille recess and the shallow headlamp scoops. The greenhouse is lofted between
the opening's outline on the body (B) and the roof-edge outline (R); its bands are the windscreen, A-pillar,
door glass, B-post, quarter glass, C-pillar and backlight, so the thin pillars have exact edges.

Dimensions (src/core/cars.json): L 4.08 (z +1.975 .. -2.105 incl. bumpers), W 1.58, H 1.31, wheelbase 2.35,
track 1.31 / 1.28, wheel radius 0.300.
"""
from __future__ import annotations

import math

import bpy
import numpy as np

import geo
from geo import interp, smoothstep

Z_NOSE = 1.935          # sheet-metal tip (bumper blade reaches 1.975)
Z_TAIL = -2.065         # (rear bumper reaches -2.105)
ZF0, ZR0 = 1.40, -1.56  # plan-view end rounding starts
PF, PR = 3.0, 3.2       # superellipse exponents (front, rear)
AXLE = 1.175
WHEEL_R = 0.300
ARCH_R = 0.345
ARCH_Y = 0.312
HALF_W = 0.79

# Rails: (x keys over z, y keys over z). x is the half-width before the end rounding.
RAILS = [
    # R0 keel (bottom centre)
    dict(x=[(0, 0.0)], y=[(1.935, 0.30), (1.80, 0.235), (1.55, 0.20), (1.0, 0.185), (0.0, 0.18), (-1.0, 0.18),
                          (-1.6, 0.195), (-1.9, 0.25), (-2.065, 0.33)]),
    # R1 floor edge
    dict(x=[(0, 0.60)], y=[(1.935, 0.305), (1.80, 0.24), (1.55, 0.205), (1.0, 0.19), (0.0, 0.185), (-1.0, 0.185),
                           (-1.6, 0.20), (-1.9, 0.255), (-2.065, 0.335)]),
    # R2 sill / apron lower corner
    dict(x=[(1.935, 0.70), (1.4, 0.745), (0.0, 0.755), (-1.4, 0.752), (-2.065, 0.72)],
         y=[(1.935, 0.335), (1.75, 0.27), (1.5, 0.228), (1.0, 0.208), (0.0, 0.203), (-1.0, 0.207), (-1.5, 0.232),
            (-1.85, 0.282), (-2.065, 0.365)]),
    # R3 lower side
    dict(x=[(1.935, 0.752), (1.4, 0.773), (0.0, 0.783), (-1.4, 0.784), (-2.065, 0.766)],
         y=[(1.935, 0.405), (1.7, 0.36), (1.4, 0.315), (0.0, 0.302), (-1.4, 0.322), (-1.8, 0.37), (-2.065, 0.43)]),
    # R4 widest
    dict(x=[(1.935, 0.772), (1.4, 0.786), (0.3, 0.79), (-1.2, 0.79), (-2.065, 0.781)],
         y=[(1.935, 0.50), (0.0, 0.52), (-2.065, 0.535)]),
    # R5 swage line (soft crease along the flank)
    dict(x=[(1.935, 0.763), (1.4, 0.779), (0.3, 0.785), (-1.2, 0.786), (-2.065, 0.774)],
         y=[(1.935, 0.645), (1.2, 0.675), (0.0, 0.695), (-1.2, 0.712), (-2.065, 0.718)]),
    # R6 shoulder / belt edge
    dict(x=[(1.935, 0.722), (1.4, 0.748), (0.3, 0.756), (-1.2, 0.758), (-2.065, 0.738)],
         y=[(1.935, 0.735), (1.75, 0.765), (1.45, 0.786), (1.0, 0.80), (0.55, 0.826), (0.0, 0.852), (-0.8, 0.864),
            (-1.6, 0.87), (-1.9, 0.864), (-2.065, 0.845)]),
    # R7 top edge (fender crown / deck edge)
    dict(x=[(1.935, 0.615), (1.4, 0.668), (0.6, 0.70), (0.0, 0.715), (-1.2, 0.715), (-2.065, 0.64)],
         y=None),
    # R8 top centre
    dict(x=[(0, 0.0)], y=None),
]
SEGS = [4, 3, 4, 4, 4, 5, 3, 9]  # profile samples per rail segment at res 1.0
CROWN_R7 = [(1.935, 0.004), (1.0, 0.008), (0.0, 0.008), (-2.065, 0.006)]
CROWN_R8 = [(1.935, -0.012), (1.75, 0.006), (1.45, 0.018), (1.0, 0.024), (0.62, 0.016), (0.4, 0.006), (0.0, 0.004),
            (-1.45, 0.006), (-1.65, 0.016), (-2.065, 0.012)]
# Side-view lean of the ends: z shift (m) toward the body centre as a function of height.
LEAN_F = [(0.10, 0.15), (0.24, 0.09), (0.33, 0.04), (0.41, 0.008), (0.46, 0.0), (0.56, 0.004), (0.64, 0.015),
          (0.70, 0.032), (0.74, 0.06), (0.78, 0.09), (1.0, 0.11)]
LEAN_R = [(0.10, 0.14), (0.25, 0.10), (0.35, 0.045), (0.43, 0.01), (0.50, 0.0), (0.62, 0.0), (0.72, 0.008),
          (0.80, 0.025), (0.86, 0.05), (1.0, 0.06)]


def _rail_xy(k, z):
    r = RAILS[k]
    x = interp(r["x"], z)
    if k == 7:
        y = interp(RAILS[6]["y"], z) + interp(CROWN_R7, z)
    elif k == 8:
        y = interp(RAILS[6]["y"], z) + interp(CROWN_R7, z) + interp(CROWN_R8, z)
    else:
        y = interp(r["y"], z)
    return x, y


def _stations(res):
    """z (pre-lean), plan factor f, front weight wf, rear weight wr for every station (rear to front)."""
    nf = max(4, int(round(26 * res)))
    nr = max(4, int(round(24 * res)))
    nm = max(6, int(round(92 * res)))
    # rear: theta from tip (pi/2) to start (0)
    th = np.linspace(math.pi / 2, 0, nr + 1)
    tr = np.sin(th) ** (2 / PR)
    fr = np.cos(th) ** (2 / PR)
    zr = ZR0 + (Z_TAIL - ZR0) * tr
    zm = np.linspace(ZR0, ZF0, nm + 2)[1:-1]
    th = np.linspace(0, math.pi / 2, nf + 1)
    tf = np.sin(th) ** (2 / PF)
    ff = np.cos(th) ** (2 / PF)
    zf = ZF0 + (Z_NOSE - ZF0) * tf
    z = np.concatenate([zr, zm, zf])
    f = np.concatenate([fr, np.ones(nm), ff])
    wr = np.concatenate([tr, np.zeros(nm), np.zeros(nf + 1)])
    wf = np.concatenate([np.zeros(nr + 1), np.zeros(nm), tf])
    return z, f, wf, wr


def _catmull(P0, P1, P2, P3, t, alpha=0.5):
    """Centripetal Catmull-Rom between P1 and P2 for parameters t in [0,1] (arrays broadcast over stations)."""
    def tj(ti, Pi, Pj):
        return ti + np.maximum(np.linalg.norm(Pj - Pi, axis=-1), 1e-6) ** alpha
    t0 = np.zeros(P0.shape[:-1])
    t1 = tj(t0, P0, P1)
    t2 = tj(t1, P1, P2)
    t3 = tj(t2, P2, P3)
    tt = t1[..., None] + (t2 - t1)[..., None] * t[None, :]  # (ns, m)
    def lerp(Pa, Pb, ta, tb):
        wa = ((tb[..., None] - tt) / (tb - ta)[..., None])[..., None]
        wb = ((tt - ta[..., None]) / (tb - ta)[..., None])[..., None]
        return wa * Pa[:, None, :] + wb * Pb[:, None, :]
    A1 = lerp(P0, P1, t0, t1)
    A2 = lerp(P1, P2, t1, t2)
    A3 = lerp(P2, P3, t2, t3)
    B1 = (((t2[..., None] - tt) / (t2 - t0)[..., None])[..., None] * A1 + ((tt - t0[..., None]) / (t2 - t0)[..., None])[..., None] * A2)
    B2 = (((t3[..., None] - tt) / (t3 - t1)[..., None])[..., None] * A2 + ((tt - t1[..., None]) / (t3 - t1)[..., None])[..., None] * A3)
    C = (((t2[..., None] - tt) / (t2 - t1)[..., None])[..., None] * B1 + ((tt - t1[..., None]) / (t2 - t1)[..., None])[..., None] * B2)
    return C


def body_grid(res=1.0):
    """Left half (x >= 0) of the lower body: (n_stations, n_profile, 3) GAME points, rear to front, keel to top."""
    z, f, wf, wr = _stations(res)
    ns = len(z)
    Q = np.zeros((ns, 9, 2))
    for k in range(9):
        x, y = _rail_xy(k, z)
        Q[:, k, 0] = x * f
        Q[:, k, 1] = y
    # ghost points mirrored across the centre plane
    G0 = Q[:, 1].copy(); G0[:, 0] *= -1
    G9 = Q[:, 7].copy(); G9[:, 0] *= -1
    Qe = np.concatenate([G0[:, None], Q, G9[:, None]], axis=1)  # (ns, 11, 2)
    segs = [max(1, int(round(s * res))) for s in SEGS]
    cols = []
    for k in range(8):
        m = segs[k]
        t = np.linspace(0, 1, m, endpoint=False)
        C = _catmull(Qe[:, k], Qe[:, k + 1], Qe[:, k + 2], Qe[:, k + 3], t)
        cols.append(C)
    cols.append(Q[:, 8][:, None, :])
    S = np.concatenate(cols, axis=1)  # (ns, np, 2)
    S[:, :, 0] = np.maximum(S[:, :, 0], 0.0)
    S[:, 0, 0] = 0.0
    S[:, -1, 0] = 0.0
    npf = S.shape[1]
    Gr = np.zeros((ns, npf, 3))
    Gr[:, :, 0] = S[:, :, 0]
    Gr[:, :, 1] = S[:, :, 1]
    lf = interp(LEAN_F, S[:, :, 1])
    lr = interp(LEAN_R, S[:, :, 1])
    Gr[:, :, 2] = z[:, None] - lf * (wf[:, None] ** 1.6) + lr * (wr[:, None] ** 1.6)
    return Gr


def shell_mesh(res=1.0, name="BodyShell"):
    """Closed, watertight lower body (both halves). Returns object (identity transform) and the grid."""
    G = body_grid(res)
    ns, npf, _ = G.shape
    V = G.reshape(-1, 3)
    F = geo.grid_faces(ns, npf, flip=True)
    V2, F2 = geo.mirror_x(V, F)
    me = geo.mesh(name, V2, F2)
    ob = geo.obj(name, me)
    geo.merge_close(ob, 1e-6)
    geo.recalc_outside(ob)
    return ob, G


# ----------------------------------------------------------------------------------------------
# Greenhouse outlines (plan view, left half) and roof surface
# ----------------------------------------------------------------------------------------------

def roof_y(x, z):
    """Roof surface height (outer skin)."""
    x = np.asarray(x, float)
    z = np.asarray(z, float)
    return 1.31 - 0.13 * (z + 0.50) ** 2 - 0.236 * x ** 2


# Keypoints (x, z): base outline on the body (B) and roof-edge outline (R).
B_KEYS = [(0.0, 0.575), (0.632, 0.492), (0.695, 0.445), (0.706, -0.60), (0.706, -0.625), (0.700, -1.06),
          (0.598, -1.462), (0.0, -1.572)]
R_KEYS = [(0.0, -0.05), (0.552, -0.128), (0.588, -0.172), (0.600, -0.60), (0.600, -0.625), (0.592, -0.862),
          (0.535, -0.985), (0.0, -1.045)]
BANDS = ["windscreen", "a_pillar", "door_glass", "b_post", "quarter_glass", "c_pillar", "backlight"]


def _seg_curve(P0, P1, kind, n):
    """Plan-view curve from P0 to P1 (x, z) with n samples (inclusive)."""
    P0 = np.asarray(P0, float)
    P1 = np.asarray(P1, float)
    t = np.linspace(0, 1, n)
    if kind == "front":      # from centre (x=0) to the corner: z drops with x^2.2
        x = P0[0] + (P1[0] - P0[0]) * t
        z = P0[1] + (P1[1] - P0[1]) * (t ** 2.2)
        return np.stack([x, z], 1)
    if kind == "rear":       # from the corner to the centre
        x = P0[0] + (P1[0] - P0[0]) * t
        u = 1 - t
        z = P1[1] + (P0[1] - P1[1]) * (u ** 2.2)
        return np.stack([x, z], 1)
    # side / corner: gentle bow outward (+x) for long side segments
    x = P0[0] + (P1[0] - P0[0]) * t
    z = P0[1] + (P1[1] - P0[1]) * t
    if kind == "side":
        x = x + 0.006 * np.sin(np.pi * t)
    return np.stack([x, z], 1)


KINDS = ["front", "corner", "side", "side", "side", "corner", "rear"]


def band_counts(res):
    base = [14, 4, 16, 2, 8, 6, 14]
    return [max(2, int(round(b * res))) for b in base]


def outlines(surf, res=1.0):
    """Per band: (B samples (n,3), R samples (n,3)) in GAME coords. B y from the body surface."""
    out = []
    counts = band_counts(res)
    for i, kind in enumerate(KINDS):
        n = counts[i] + 1
        b = _seg_curve(B_KEYS[i], B_KEYS[i + 1], kind, n)
        r = _seg_curve(R_KEYS[i], R_KEYS[i + 1], kind, n)
        B3 = np.zeros((n, 3))
        R3 = np.zeros((n, 3))
        for j in range(n):
            loc, _ = surf.ray((b[j, 0], 2.5, b[j, 1]), (0, -1, 0), 5.0)
            B3[j] = (b[j, 0], loc[1] if loc is not None else 0.86, b[j, 1])
            R3[j] = (r[j, 0], float(roof_y(r[j, 0], r[j, 1])), r[j, 1])
        out.append((B3, R3))
    return out


BULGE = {"windscreen": 0.018, "a_pillar": 0.016, "door_glass": 0.014, "b_post": 0.014, "quarter_glass": 0.014,
         "c_pillar": 0.02, "backlight": 0.026}


def band_surface(B3, R3, nh, bulge, inset=0.0):
    """Ruled surface B->R with an outward bulge (sin profile) and optional inset (m) along -outward."""
    n = len(B3)
    h = np.linspace(0, 1, nh)
    M = 0.5 * (B3 + R3)
    T = np.gradient(M[:, [0, 2]], axis=0)
    out = np.stack([T[:, 1], -T[:, 0]], 1)  # rotate tangent: for a curve running forward-to-back on the left
    out = geo.norm(out)
    # make sure "out" points away from the centre line (x>0 side) or forward/back at the ends
    cen = np.stack([np.zeros(n), np.full(n, -0.48)], 1)
    flip = np.sum(out * (M[:, [0, 2]] - cen), axis=1) < 0
    out[flip] *= -1
    O3 = np.stack([out[:, 0], np.zeros(n), out[:, 1]], 1)
    P = B3[:, None, :] * (1 - h)[None, :, None] + R3[:, None, :] * h[None, :, None]
    b = bulge * np.sin(np.pi * h)
    P = P + O3[:, None, :] * (b[None, :, None] - inset)
    return P, O3


def build_greenhouse(surf, M, res=1.0, interior=True, glass_inset=0.009):
    """Pillars + roof (Paint, with headliner inside), glass panels, chrome B-post and window trims."""
    ol = outlines(surf, res)
    nh = max(3, int(round(10 * res)))
    paint_parts, glass_parts, chrome_parts = [], [], []
    lining = []
    for i, name in enumerate(BANDS):
        B3, R3 = ol[i]
        P, O3 = band_surface(B3, R3, nh, BULGE[name])
        if name in ("windscreen", "door_glass", "quarter_glass", "backlight"):
            Pg, _ = band_surface(B3, R3, nh, BULGE[name], inset=glass_inset)
            glass_parts.append(Pg)
        elif name == "b_post":
            chrome_parts.append(P)
        else:
            paint_parts.append(P)
            if interior:
                Pi, _ = band_surface(B3, R3, nh, BULGE[name], inset=0.028)
                lining.append(Pi)
    objs = {}
    # --- glass (single object, both sides) ---
    V, F = [], []
    for P in glass_parts:
        n, m, _ = P.shape
        off = len(V)
        V.extend(P.reshape(-1, 3))
        F.extend(geo.grid_faces(n, m, flip=False, offset=off))
    V, F = geo.mirror_x(np.array(V), F)
    g = geo.obj("GlassPanels", geo.mesh("GlassPanels", V, F), mats=[M["Glass"]])
    geo.merge_close(g, 1e-6)
    objs["glass"] = g
    # --- pillars (outer paint + walls + inner lining) ---
    V, F, mi = [], [], []
    for k, P in enumerate(paint_parts):
        n, m, _ = P.shape
        off = len(V)
        V.extend(P.reshape(-1, 3))
        F.extend(geo.grid_faces(n, m, flip=False, offset=off)); mi += [0] * ((n - 1) * (m - 1))
        if interior:
            Pi = lining[k]
            off2 = len(V)
            V.extend(Pi.reshape(-1, 3))
            F.extend(geo.grid_faces(n, m, flip=True, offset=off2)); mi += [1] * ((n - 1) * (m - 1))
            # side walls along the glass edges (i = 0 and i = n-1), from outer to inner
            for i_edge, flip in ((0, True), (n - 1, False)):
                for j in range(m - 1):
                    a, b = off + i_edge * m + j, off + i_edge * m + j + 1
                    c, d = off2 + i_edge * m + j + 1, off2 + i_edge * m + j
                    F.append((a, b, c, d) if not flip else (d, c, b, a)); mi.append(1)
    # roof cap
    rV, rF, rmi = roof_cap(ol, res, interior)
    off = len(V)
    V.extend(rV)
    F.extend([tuple(i + off for i in f) for f in rF])
    mi += rmi
    V = np.array(V)
    nhalf = len(V)
    V2, F2 = geo.mirror_x(V, F)
    mi2 = mi + mi
    me = geo.mesh("Greenhouse", V2, F2, mat_idx=mi2)
    gh = geo.obj("Greenhouse", me, mats=[M["Paint"], M["Interior_Headliner"]])
    geo.merge_close(gh, 1e-6)
    objs["greenhouse"] = gh
    # --- chrome B-post (thin strip, both sides), as a shallow box ---
    V, F = [], []
    for P in chrome_parts:
        n, m, _ = P.shape
        off = len(V)
        V.extend(P.reshape(-1, 3))
        F.extend(geo.grid_faces(n, m, flip=False, offset=off))
    V, F = geo.mirror_x(np.array(V), F)
    bp = geo.obj("BPost", geo.mesh("BPost", V, F), mats=[M["Chrome"]])
    objs["bpost"] = bp
    objs["outlines"] = ol
    return objs


def roof_cap(ol, res, interior):
    """Roof skin inside R (left half): strips from each R sample toward the centre line."""
    R = np.concatenate([ol[i][1][:-1] if i < 6 else ol[i][1] for i in range(1, 7)], axis=0)
    # include the windscreen header (band 0's R) reversed so the cap spans from the front centre
    R = np.concatenate([ol[0][1][:-1], R], axis=0)  # front centre -> ... -> rear centre
    n = len(R)
    k = max(3, int(round(9 * res)))
    V, F, mi = [], [], []
    for lay, (dy, flip, mat) in enumerate(((0.0, False, 0), (-0.032, True, 1))):
        if lay == 1 and not interior:
            break
        off = len(V)
        for i in range(n):
            x0, z0 = R[i, 0], R[i, 2]
            for j in range(k):
                s = j / (k - 1)
                x = x0 * (1 - s)
                # pull the strip ends toward the roof's mid length so the fan isn't degenerate at the ends
                z = z0 + (np.clip(z0, -0.86, -0.17) - z0) * s
                y = float(roof_y(x, z)) + dy
                if lay == 1:
                    x = x * 0.985
                V.append((x, y, z))
        F.extend(geo.grid_faces(n, k, flip=flip, offset=off))
        mi += [mat] * ((n - 1) * (k - 1))
    return V, F, mi


# ----------------------------------------------------------------------------------------------
# Cutters
# ----------------------------------------------------------------------------------------------

def prism(name, outline_xz, y0, y1, mat=None):
    """Closed vertical prism over a CCW (seen from above) plan outline [(x, z), ...]."""
    P = np.asarray(outline_xz, float)
    n = len(P)
    V = [(x, y0, z) for x, z in P] + [(x, y1, z) for x, z in P]
    F = []
    for i in range(n):
        j = (i + 1) % n
        F.append((i, j, n + j, n + i))
    F.append(tuple(range(n))[::-1])
    F.append(tuple(range(n, 2 * n)))
    ob = geo.obj(name, geo.mesh(name, np.array(V), F, smooth=False), mats=[mat] if mat else [])
    geo.recalc_outside(ob)
    return ob


def cyl_x(name, cx_from, cx_to, cy, cz, r, n=72, mat=None):
    """Closed cylinder along X (game) from x=cx_from to cx_to centred at (cy, cz)."""
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    ring = np.stack([np.zeros(n), cy + r * np.sin(a), cz + r * np.cos(a)], 1)
    V = np.concatenate([ring + [cx_from, 0, 0], ring + [cx_to, 0, 0]])
    F = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    F.append(tuple(range(n)))
    F.append(tuple(range(n, 2 * n))[::-1])
    ob = geo.obj(name, geo.mesh(name, V, F, smooth=False), mats=[mat] if mat else [])
    geo.recalc_outside(ob)
    return ob


def cyl_z(name, cx, cy, z0, z1, rx, ry=None, n=48, p=2.0, mat=None):
    """Closed (super)elliptic cylinder along Z."""
    ry = rx if ry is None else ry
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    c, s = np.cos(a), np.sin(a)
    ex = np.sign(c) * np.abs(c) ** (2 / p)
    ey = np.sign(s) * np.abs(s) ** (2 / p)
    ring = np.stack([cx + rx * ex, cy + ry * ey, np.zeros(n)], 1)
    V = np.concatenate([ring + [0, 0, z0], ring + [0, 0, z1]])
    F = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    F.append(tuple(range(n))[::-1])
    F.append(tuple(range(n, 2 * n)))
    ob = geo.obj(name, geo.mesh(name, V, F, smooth=False), mats=[mat] if mat else [])
    geo.recalc_outside(ob)
    return ob


def cabin_outline_upper(ol):
    """Closed plan outline (both sides) of the base outline B, slightly enlarged so the cut meets the glass."""
    left = np.concatenate([ol[i][0][:-1] if i < 6 else ol[i][0] for i in range(7)], axis=0)[:, [0, 2]]
    right = left[::-1].copy()
    right[:, 0] *= -1
    loop = np.concatenate([left[1:-1], right[1:-1]], axis=0)  # front centre is shared: drop duplicates
    loop = np.concatenate([[left[0]], left[1:-1], [left[-1]], right[1:-1]])
    # CCW seen from above in GAME (x left, z front)... order: front centre -> left side -> rear centre -> right side
    return loop


def cabin_outline_lower():
    """Footwell + seat pan + rear seat between the wheelhouses (left half mirrored)."""
    half = [(0.0, 0.80), (0.55, 0.79), (0.66, 0.72), (0.69, 0.55), (0.70, -0.70), (0.66, -0.78), (0.41, -0.80),
            (0.40, -0.86), (0.40, -1.36), (0.36, -1.44), (0.0, -1.46)]
    right = [(-x, z) for x, z in reversed(half[1:-1])]
    return half + right


def cut_body(body, ol, M, res=1.0, cabin=True, grille=True, scoops=True):
    """Booleans on the closed shell: wheel wells, cabin tub, grille recess, headlamp scoops."""
    nseg = max(24, int(round(72 * res)))
    for zc in (AXLE, -AXLE):
        r = ARCH_R if zc > 0 else ARCH_R + 0.005
        for side in (1, -1):
            x0, x1 = (0.40, 1.3) if side > 0 else (-1.3, -0.40)
            c = cyl_x("cut_well", x0, x1, ARCH_Y, zc, r, n=nseg, mat=M["Trim_Black"])
            geo.boolean(body, c, solver=SOLVER)
    if cabin:
        up = prism("cut_cabin_up", cabin_outline_upper(ol), 0.70, 1.8, mat=M["Interior_Plastic"])
        geo.boolean(body, up, solver=SOLVER)
        lo = prism("cut_cabin_lo", cabin_outline_lower(), 0.26, 0.72, mat=M["Interior_Plastic"])
        geo.boolean(body, lo, solver=SOLVER)
    if grille:
        g = cyl_z("cut_grille", 0.0, GRILLE_Y, 1.80, 2.4, GRILLE_RX, GRILLE_RY, n=max(24, int(64 * res)), p=2.6,
                  mat=M["Trim_Black"])
        geo.boolean(body, g, solver=SOLVER)
    if scoops:
        for side in (1, -1):
            s = cyl_z("cut_scoop", side * HEAD_X, HEAD_Y, HEAD_Z - 0.035, 2.4, SCOOP_R, n=max(20, int(48 * res)),
                      mat=M["Paint"])
            geo.boolean(body, s, solver=SOLVER)
    return body


SOLVER = "EXACT"
GRILLE_Y, GRILLE_RX, GRILLE_RY = 0.528, 0.315, 0.066
HEAD_X, HEAD_Y, HEAD_R = 0.565, 0.638, 0.088
SCOOP_R = 0.112
HEAD_Z = 1.80   # lamp face plane (refined from the surface in lights.py)
