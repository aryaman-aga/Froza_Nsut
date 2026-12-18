"""Interior of the Ravelle GT (plan Task 5, Step 4): replaces build_car.placeholder_interior().

    build_interior(M, log)

Everything hangs under the `Interior` empty except the steering wheel's rim/spokes/hub, which hang under the
`SteeringWheel` pivot (hub 0.37/0.86/0.16, column tilted 22 deg about X; local +Z forward along the column).
Parts are heightfield cages (`hf_box`) smoothed with Catmull-Clark and applied, so cushions, bolsters and the
dash read soft rather than boxy. Heights near the windscreen and roof are clamped to the body's outer surface
(ray casts against Body and Glass) so nothing pokes through the glass.

Left-hand drive: the driver sits on +X (eye CAM_Cockpit 0.37/1.06/-0.30). Cabin tub (body.py): floor y 0.20,
side walls x +-0.80, firewall z 0.56, rear wall z -1.02.

Materials: Interior_Leather (seat bolsters, dash top, rim, armrests), Interior_Alcantara (seat inserts with
stitched channels, door inserts, carpet, headliner), Interior_Carbon (seat shells, console plate, dash strip),
Interior_Plastic (lower dash, console, column, door cards), GaugeScreen (2:1, UV 0..1, faces the driver).
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from geom import apply_all, b2g, empty_at, gv, mesh_from_arrays, new_object, parent_keep

ALC_TILE = 0.24          # metres per UV unit of the Alcantara/leather maps (textures.py)
HUB = (0.37, 0.86, 0.16)
COLUMN_DEG = 22.0


# ----------------------------------------------------------------------------------------------
# Helpers
# ----------------------------------------------------------------------------------------------

def support(vals, e=0.012):
    """Add support loops just inside both ends so subdivision keeps the outline."""
    v = list(vals)
    s = 1 if v[-1] > v[0] else -1
    return [v[0], v[0] + s * e] + v[1:-1] + [v[-1] - s * e, v[-1]]


def hf_box(name, us, vs, top, base, mapf, uv_scale=1.0 / ALC_TILE, uv_offset=(0.0, 0.0)):
    """Closed cage between a top heightfield and a base over the (u, v) grid; mapf(u, v, h) -> game xyz."""
    us = np.asarray(us, float)
    vs = np.asarray(vs, float)
    nu, nv = len(us), len(vs)
    top = np.broadcast_to(np.asarray(top, float), (nu, nv))
    base = np.broadcast_to(np.asarray(base, float), (nu, nv))
    T = [mapf(us[i], vs[j], top[i, j]) for i in range(nu) for j in range(nv)]
    B = [mapf(us[i], vs[j], base[i, j]) for i in range(nu) for j in range(nv)]
    V = np.array(T + B, float)
    UVp = [(us[i] * uv_scale + uv_offset[0], vs[j] * uv_scale + uv_offset[1]) for i in range(nu) for j in range(nv)] * 2
    t = lambda i, j: i * nv + j
    b = lambda i, j: nu * nv + i * nv + j
    F = []
    for i in range(nu - 1):
        for j in range(nv - 1):
            F.append((t(i, j), t(i + 1, j), t(i + 1, j + 1), t(i, j + 1)))
            F.append((b(i, j), b(i, j + 1), b(i + 1, j + 1), b(i + 1, j)))
    ring = [(i, 0) for i in range(nu)] + [(nu - 1, j) for j in range(1, nv)] + \
           [(i, nv - 1) for i in range(nu - 2, -1, -1)] + [(0, j) for j in range(nv - 2, 0, -1)]
    for k in range(len(ring)):
        p, q = ring[k], ring[(k + 1) % len(ring)]
        F.append((t(*p), b(*p), b(*q), t(*q)))
    uvs = [UVp[i] for f in F for i in f]
    me = mesh_from_arrays(name, V, F, uvs=uvs)
    ob = new_object(name, me)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return ob


def subdivide(ob, levels=2):
    m = ob.modifiers.new("subd", "SUBSURF")
    m.levels = levels
    m.render_levels = levels
    m.uv_smooth = "PRESERVE_CORNERS"
    apply_all(ob)
    ob.data.shade_smooth()
    return ob


def assign(ob, mats, fn):
    """fn(centre_game (n,3), normal_game (n,3)) -> material index per face."""
    me = ob.data
    me.materials.clear()
    for m in mats:
        me.materials.append(m)
    n = len(me.polygons)
    c = np.zeros(n * 3)
    nn = np.zeros(n * 3)
    me.polygons.foreach_get("center", c)
    me.polygons.foreach_get("normal", nn)
    mw = np.array(ob.matrix_world)
    R = mw[:3, :3]
    cw = c.reshape(-1, 3) @ R.T + mw[:3, 3]
    nw = nn.reshape(-1, 3) @ R.T
    idx = np.asarray(fn(b2g(cw), b2g(nw)), np.int32)
    me.polygons.foreach_set("material_index", np.broadcast_to(idx, (n,)).astype(np.int32).copy())
    me.update()


def mat1(ob, m):
    ob.data.materials.clear()
    ob.data.materials.append(m)
    return ob


class Shell:
    """Ray queries against the body and glass (game coords)."""

    def __init__(self):
        dg = bpy.context.evaluated_depsgraph_get()
        self.trees = [BVHTree.FromObject(bpy.data.objects[n], dg) for n in ("Body", "Glass") if n in bpy.data.objects]

    def top(self, x, z, y0=3.0):
        """Outer surface height seen from above."""
        best = None
        for t in self.trees:
            h = t.ray_cast(gv(x, y0, z), Vector((0, 0, -1)), 5.0)
            if h[0] is not None and (best is None or h[0].z > best):
                best = h[0].z
        return best if best is not None else 9.0

    def hit(self, origin, direction):
        best = None
        for t in self.trees:
            h = t.ray_cast(gv(*origin), Vector((direction[0], -direction[2], direction[1])), 5.0)
            if h[0] is not None and (best is None or h[3] < best[1]):
                best = (h, h[3])
        if best is None:
            return None
        h = best[0]
        return np.array([h[0].x, h[0].z, -h[0].y]), np.array([h[1].x, h[1].z, -h[1].y])


def interp(keys, x):
    k = np.asarray(keys, float)
    return float(np.interp(x, k[:, 0], k[:, 1]))


# ----------------------------------------------------------------------------------------------
# Parts
# ----------------------------------------------------------------------------------------------

def dashboard(M, S, parts):
    xs = support(list(np.linspace(-0.786, 0.786, 17)), 0.015)
    zs = support([0.27, 0.31, 0.36, 0.44, 0.52, 0.60, 0.62], 0.012)
    prof = [(0.27, 0.855), (0.282, 0.872), (0.31, 0.888), (0.36, 0.896), (0.44, 0.899), (0.52, 0.892), (0.60, 0.875), (0.62, 0.86)]
    top = np.array([[min(interp(prof, z), S.top(x, z) - 0.03) for z in zs] for x in xs])
    dash = hf_box("DashTop", xs, zs, top, 0.66, lambda u, v, h: (u, h, v))
    subdivide(dash, 2)
    assign(dash, [M["Interior_Leather"], M["Interior_Plastic"]], lambda c, n: np.where(n[:, 1] > 0.55, 0, 1))
    parts.append(dash)

    # Knee panel: driver-facing surface slanting forward as it goes down.
    ys = support([0.46, 0.54, 0.62, 0.70], 0.012)
    face = [(0.46, 0.43), (0.54, 0.37), (0.62, 0.32), (0.70, 0.29)]
    knee = hf_box("DashLower", xs, ys, np.array([[interp(face, y) for y in ys] for _ in xs]), 0.60, lambda u, v, h: (u, v, h))
    subdivide(knee, 1)
    mat1(knee, M["Interior_Plastic"])
    parts.append(knee)

    # Carbon strip across the passenger side of the dash face.
    xs2 = support(list(np.linspace(-0.74, -0.06, 7)), 0.01)
    strip = hf_box("DashCarbon", xs2, support([0.765, 0.80], 0.006), 0.268, 0.30, lambda u, v, h: (u, v, h))
    subdivide(strip, 1)
    mat1(strip, M["Interior_Carbon"])
    parts.append(strip)

    # Centre stack down to the tunnel, with a glossy screen and two vent slots.
    xs3 = support(list(np.linspace(-0.15, 0.15, 5)), 0.012)
    ys3 = support([0.22, 0.35, 0.50, 0.65, 0.80, 0.86], 0.012)
    face3 = [(0.22, 0.47), (0.35, 0.40), (0.50, 0.345), (0.65, 0.315), (0.80, 0.295), (0.86, 0.29)]
    stack = hf_box("CentreStack", xs3, ys3, np.array([[interp(face3, y) for y in ys3] for _ in xs3]), 0.60, lambda u, v, h: (u, v, h))
    subdivide(stack, 1)
    mat1(stack, M["Interior_Plastic"])
    parts.append(stack)
    scr = hf_box("CentreScreen", support([-0.12, 0.12], 0.006), support([0.69, 0.80], 0.006),
                 np.array([[interp(face3, y) - 0.016 for y in support([0.69, 0.80], 0.006)] for _ in range(4)]),
                 np.array([[interp(face3, y) + 0.01 for y in support([0.69, 0.80], 0.006)] for _ in range(4)]),
                 lambda u, v, h: (u, v, h))
    subdivide(scr, 1)
    mat1(scr, M["Trim_Black"])
    parts.append(scr)
    for k, y in enumerate((0.615, 0.655)):
        vent = hf_box(f"StackVent{k}", support([-0.11, 0.11], 0.005), support([y - 0.012, y + 0.012], 0.004),
                      interp(face3, y) - 0.008, interp(face3, y) + 0.01, lambda u, v, h: (u, v, h))
        subdivide(vent, 1)
        mat1(vent, M["Chrome"])
        parts.append(vent)

    # Round outboard vents.
    from lights import _disc
    for side in (1, -1):
        c = (side * 0.67, 0.815, 0.268)
        parts.append(_disc(f"VentRing_{side}", c, (0, 0.15, -1), 0.034, 0.029, M["Chrome"], n=40))
        parts.append(_disc(f"VentCore_{side}", (c[0], c[1] + 0.0013, c[2] + 0.008), (0, 0.15, -1), 0.030, 0.0, M["Trim_Black"], n=40))


def gauge_cluster(M, S, parts):
    cx, cy, cz = 0.37, 0.913, 0.305
    w, h, tilt = 0.24, 0.12, math.radians(12)
    up = np.array([0, math.cos(tilt), math.sin(tilt)])      # top leans away from the driver
    right = np.array([-1.0, 0, 0])                           # driver's right is -X
    c = np.array([cx, cy, cz])
    BL, BR = c - right * w / 2 - up * h / 2, c + right * w / 2 - up * h / 2
    TR, TL = c + right * w / 2 + up * h / 2, c - right * w / 2 + up * h / 2
    me = mesh_from_arrays("GaugeScreen", np.array([BL, BR, TR, TL]), [(0, 1, 2, 3)], uvs=[(0, 0), (1, 0), (1, 1), (0, 1)], smooth=False)
    gs = new_object("GaugeScreen", me, materials=[M["GaugeScreen"]])
    parts.append(gs)
    # Bezel behind the screen.
    nrm = np.cross(right, up)                               # towards the driver (-z)
    bz = lambda u, v, hh: tuple(c + right * u + up * v - nrm * hh)
    bez = hf_box("GaugeBezel", support([-0.132, 0.132], 0.006), support([-0.070, 0.070], 0.006), 0.002, 0.03, bz)
    subdivide(bez, 1)
    mat1(bez, M["Trim_Black"])
    parts.append(bez)
    # Binnacle cowl: a soft hood over the display, clamped under the windscreen.
    xs = support(list(np.linspace(cx - 0.17, cx + 0.17, 7)), 0.012)
    zs = support([0.272, 0.30, 0.34, 0.40, 0.46], 0.01)
    prof = [(0.272, 0.982), (0.30, 0.993), (0.34, 0.99), (0.40, 0.955), (0.46, 0.905)]
    top = np.array([[min(interp(prof, z) - 0.03 * ((x - cx) / 0.17) ** 4, S.top(x, z) - 0.03) for z in zs] for x in xs])
    base = np.array([[0.977 if z < 0.345 else 0.85 for z in zs] for x in xs])
    hood = hf_box("Binnacle", xs, zs, top, base, lambda u, v, hh: (u, hh, v))
    subdivide(hood, 2)
    assign(hood, [M["Interior_Leather"], M["Interior_Alcantara"]], lambda c_, n: np.where(n[:, 1] > 0.2, 0, 1))
    parts.append(hood)


def steering(M, parts_static):
    sw = Matrix.Translation(gv(*HUB)) @ Matrix.Rotation(math.radians(COLUMN_DEG), 4, "X")
    swe = empty_at("SteeringWheel", gv(*HUB))
    swe.matrix_world = sw
    meshes = []

    # Rim: elliptical tube, slightly flattened at the bottom.
    N, K = 72, 14
    R, ar, az, zr = 0.182, 0.0165, 0.014, -0.035
    th = np.linspace(0, 2 * math.pi, N, endpoint=False)
    ph = np.linspace(0, 2 * math.pi, K, endpoint=False)
    V = []
    for t in th:
        rr = R * (1 - 0.06 * max(0.0, -math.sin(t)) ** 6)
        d = np.array([math.cos(t), math.sin(t), 0])
        for p in ph:
            V.append(d * (rr + ar * math.cos(p)) + np.array([0, 0, zr + az * math.sin(p)]))
    F = [(i * K + j, ((i + 1) % N) * K + j, ((i + 1) % N) * K + (j + 1) % K, i * K + (j + 1) % K) for i in range(N) for j in range(K)]
    uvs = []
    for f in F:
        for idx in f:
            i, j = divmod(idx, K)
            uvs.append((th[i] * R / ALC_TILE * 2, ph[j] * 0.02 / ALC_TILE))
    me = mesh_from_arrays("SteeringRim", np.array(V), F, uvs=uvs)
    rim = new_object("SteeringRim", me, materials=[M["Interior_Leather"]])
    meshes.append(rim)

    # Hub pad (soft rounded box) facing the driver.
    hu = support(list(np.linspace(-0.064, 0.064, 5)), 0.012)
    hv = support(list(np.linspace(-0.05, 0.044, 5)), 0.012)
    dome = np.array([[-0.046 + 0.012 * ((u / 0.064) ** 2 + (v / 0.05) ** 2) / 2 for v in hv] for u in hu])
    hub = hf_box("SteeringHub", hu, hv, dome, 0.0, lambda u, v, h: (u, v, h))
    subdivide(hub, 2)
    mat1(hub, M["Interior_Plastic"])
    meshes.append(hub)
    # Spokes: left, right (horizontal) and a twin lower spoke.
    for k, (a0, a1, wdt) in enumerate(((0.0, 0.0, 0.040), (math.pi, math.pi, 0.040), (-math.pi / 2 - 0.22, -math.pi / 2 - 0.22, 0.022),
                                       (-math.pi / 2 + 0.22, -math.pi / 2 + 0.22, 0.022))):
        d = np.array([math.cos(a0), math.sin(a0), 0])
        n_ = np.array([-d[1], d[0], 0])
        r0 = 0.055 if k < 2 else 0.045

        def mp(u, v, h, d=d, n_=n_, r0=r0):
            t = (u - r0) / (R - r0)
            return tuple(d * u + n_ * v * (1 - 0.35 * t) + np.array([0, 0, -0.012 - 0.02 * t + h]))
        sp = hf_box(f"Spoke{k}", support(list(np.linspace(r0, R - 0.004, 5)), 0.008), support([-wdt / 2, wdt / 2], 0.005), -0.007, 0.007, mp)
        subdivide(sp, 1)
        mat1(sp, M["Rim"] if k < 2 else M["Interior_Carbon"])
        meshes.append(sp)
    for ob in meshes:
        ob.matrix_world = sw
        parent_keep(ob, swe)

    # Column shroud and shift paddles (static, under Interior).
    n = 28
    ring = [(0.045 * math.cos(2 * math.pi * i / n), 0.042 * math.sin(2 * math.pi * i / n)) for i in range(n)]
    V = [(x, y, z) for z in (0.0, 0.10, 0.26) for x, y in ring]
    V = [(x * (1.0 if z < 0.2 else 1.25), y * (1.0 if z < 0.2 else 1.35), z) for x, y, z in V]
    F = [(a * n + i, a * n + (i + 1) % n, (a + 1) * n + (i + 1) % n, (a + 1) * n + i) for a in range(2) for i in range(n)]
    F.append(tuple(range(n))[::-1])
    col = new_object("SteeringColumn", mesh_from_arrays("SteeringColumn", np.array(V), F), materials=[M["Interior_Plastic"]])
    col.matrix_world = sw
    parts_static.append(col)
    for s in (1, -1):
        def mp(u, v, h, s=s):
            return (s * (0.065 + u), v - 0.01 * (u / 0.11) ** 2, 0.03 + h)
        pad = hf_box(f"Paddle_{s}", support(list(np.linspace(0.0, 0.11, 4)), 0.008), support([-0.03, 0.03], 0.008), -0.003, 0.003, mp)
        subdivide(pad, 1)
        mat1(pad, M["Rim"])
        pad.matrix_world = sw
        parts_static.append(pad)
    return swe


def seat(M, side, parts):
    cx = side * 0.37

    # Cushion: bolsters raised, thigh support at the front.
    us = support([-0.26, -0.20, -0.15, -0.08, 0.0, 0.08, 0.15, 0.20, 0.26], 0.014)
    zs = support([0.17, 0.10, 0.0, -0.10, -0.20, -0.28], 0.014)
    bol = [(0.0, 0.0), (0.12, 0.0), (0.155, 0.012), (0.20, 0.06), (0.245, 0.075), (0.26, 0.07)]
    lon = [(-0.28, -0.012), (-0.20, -0.02), (-0.10, -0.012), (0.0, 0.0), (0.10, 0.018), (0.17, 0.0)]
    top = np.array([[0.385 + interp(bol, abs(u)) + interp(lon, z) - (0.02 if z > 0.15 else 0) for z in zs] for u in us])
    cus = hf_box(f"SeatCushion_{side}", us, zs, top, 0.27, lambda u, v, h: (cx + u, h, v))
    subdivide(cus, 2)
    assign(cus, [M["Interior_Alcantara"], M["Interior_Leather"]],
           lambda c, n: np.where((np.abs(c[:, 0] - cx) < 0.135) & (n[:, 1] > 0.6), 0, 1))
    parts.append(cus)
    frame = hf_box(f"SeatFrame_{side}", support([-0.21, 0.21], 0.01), support([0.12, -0.25], 0.01), 0.28, 0.205, lambda u, v, h: (cx + u, h, v))
    subdivide(frame, 1)
    mat1(frame, M["Interior_Plastic"])
    parts.append(frame)

    # Backrest with an integrated headrest, reclined 22 deg; shell in carbon.
    rec = math.radians(22)
    o = np.array([cx, 0.36, -0.275])
    upv = np.array([0, math.cos(rec), -math.sin(rec)])
    fwd = np.array([0, math.sin(rec), math.cos(rec)])
    vs = support([0.0, 0.08, 0.2, 0.32, 0.44, 0.54, 0.60, 0.66, 0.76, 0.86], 0.014)
    width = [(0.0, 0.27), (0.44, 0.265), (0.54, 0.235), (0.60, 0.16), (0.66, 0.135), (0.86, 0.13)]
    us = support(list(np.linspace(-1, 1, 9)), 0.05)
    side_b = [(0.0, 0.0), (0.5, 0.0), (0.62, 0.02), (0.78, 0.07), (0.92, 0.075), (1.0, 0.06)]
    lumbar = [(0.0, 0.0), (0.12, 0.02), (0.25, 0.012), (0.5, 0.0), (0.86, 0.0)]

    def thick(u, v):
        bolster = interp(side_b, abs(u)) * (1.0 - min(1.0, max(0.0, (v - 0.40) / 0.2)))
        return 0.085 + bolster + interp(lumbar, v) + (0.025 if v > 0.62 else 0.0)

    top = np.array([[thick(u, v) for v in vs] for u in us])

    def mp(u, v, h):
        return tuple(o + upv * v + fwd * h + np.array([u * interp(width, v), 0, 0]))
    back = hf_box(f"SeatBack_{side}", us, vs, top, -0.02, mp)
    subdivide(back, 2)
    assign(back, [M["Interior_Alcantara"], M["Interior_Leather"], M["Interior_Carbon"]],
           lambda c, n: np.where((c - o) @ fwd < 0.03, 2, np.where((np.abs(c[:, 0] - cx) < 0.115) & (n @ fwd > 0.6), 0, 1)))
    parts.append(back)


def door_cards(M, parts):
    zs = support([-0.98, -0.6, -0.3, 0.0, 0.25, 0.52], 0.015)
    ys = support([0.22, 0.40, 0.55, 0.60, 0.65, 0.70, 0.80, 0.86, 0.89], 0.012)
    arm = lambda z, y: (0.06 if (-0.62 < z < 0.18 and 0.56 < y < 0.66) else 0.0)
    for s in (1, -1):
        top = np.array([[0.022 + arm(z, y) + (0.02 if 0.79 < y < 0.88 else 0.0) for y in ys] for z in zs])
        card = hf_box(f"DoorCard_{s}", zs, ys, top, -0.004, lambda u, v, h, s=s: (s * (0.797 - h), v, u))
        subdivide(card, 1)
        assign(card, [M["Interior_Plastic"], M["Interior_Leather"], M["Interior_Alcantara"]],
               lambda c, n: np.where((c[:, 1] > 0.585) & (c[:, 1] < 0.665) & (c[:, 2] > -0.6) & (c[:, 2] < 0.16), 1,
                                     np.where((c[:, 1] > 0.69) & (c[:, 1] < 0.785) & (np.abs(n[:, 0]) > 0.8), 2, 0)))
        parts.append(card)
        h = hf_box(f"DoorHandle_{s}", support([0.18, 0.31], 0.008), support([0.722, 0.742], 0.005), 0.018, -0.004,
                   lambda u, v, hh, s=s: (s * (0.775 - hh), v, u))
        subdivide(h, 1)
        mat1(h, M["Chrome"])
        parts.append(h)


def console(M, parts):
    xs = support(list(np.linspace(-0.12, 0.12, 5)), 0.012)
    zs = support([-0.74, -0.60, -0.40, -0.34, -0.1, 0.15, 0.30, 0.46], 0.012)
    prof = [(-0.74, 0.585), (-0.40, 0.59), (-0.34, 0.53), (-0.1, 0.515), (0.15, 0.52), (0.30, 0.53), (0.46, 0.55)]
    top = np.array([[interp(prof, z) - 0.012 * (x / 0.12) ** 2 for z in zs] for x in xs])
    con = hf_box("Console", xs, zs, top, 0.20, lambda u, v, h: (u, h, v))
    subdivide(con, 1)
    assign(con, [M["Interior_Plastic"], M["Interior_Leather"]], lambda c, n: np.where((c[:, 2] < -0.37) & (n[:, 1] > 0.5), 1, 0))
    parts.append(con)
    xs2 = support(list(np.linspace(-0.095, 0.095, 3)), 0.008)
    zs2 = support([-0.30, 0.0, 0.26], 0.008)
    t2 = np.array([[interp(prof, z) + 0.006 for z in zs2] for _ in xs2])
    plate = hf_box("ConsolePlate", xs2, zs2, t2, t2 - 0.012, lambda u, v, h: (u, h, v))
    subdivide(plate, 1)
    mat1(plate, M["Interior_Carbon"])
    parts.append(plate)
    knob = hf_box("Selector", support([-0.022, 0.022], 0.008), support([-0.10, -0.03], 0.01),
                  np.array([[0.585, 0.59, 0.59, 0.575]] * 4), 0.52, lambda u, v, h: (u, h, v))
    subdivide(knob, 2)
    mat1(knob, M["Interior_Leather"])
    parts.append(knob)
    from lights import _disc
    parts.append(_disc("SelectorRing", (0, 0.528, -0.065), (0, 1, 0), 0.05, 0.034, M["Chrome"], n=40))


def floor_and_pedals(M, parts):
    xs = np.linspace(-0.79, 0.79, 9)
    zs = [-1.0, -0.5, 0.0, 0.38, 0.47, 0.56]
    ys = [0.204, 0.204, 0.204, 0.204, 0.30, 0.50]
    V = [(x, y, z) for x in xs for z, y in zip(zs, ys)]
    nz = len(zs)
    F = [(i * nz + j, i * nz + j + 1, (i + 1) * nz + j + 1, (i + 1) * nz + j) for i in range(len(xs) - 1) for j in range(nz - 1)]
    uvs = [(V[k][0] / ALC_TILE, 0.125 + V[k][2] * 0.035) for f in F for k in f]
    me = mesh_from_arrays("Carpet", np.array(V), F, uvs=uvs)
    carpet = new_object("Carpet", me, materials=[M["Interior_Alcantara"]])
    bm = bmesh.new()
    bm.from_mesh(me)
    for f in bm.faces:
        f.normal_update()
    if sum(f.normal.z for f in bm.faces) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    parts.append(carpet)

    # Pedals: brake, throttle (floor hinged), footrest. Brushed aluminium pads.
    def pad(name, x, y, z, w, h, tilt_deg):
        t = math.radians(tilt_deg)
        upv = np.array([0, math.cos(t), math.sin(t)])
        nrm = np.array([0, -math.sin(t), math.cos(t)])
        c = np.array([x, y, z])
        ob = hf_box(name, support([-w / 2, w / 2], 0.006), support([-h / 2, h / 2], 0.006), -0.006, 0.006,
                    lambda u, v, hh: tuple(c + np.array([u, 0, 0]) + upv * v + nrm * hh))
        subdivide(ob, 1)
        return mat1(ob, M["Rim"])
    parts.append(pad("PedalBrake", 0.30, 0.33, 0.40, 0.085, 0.065, 30))
    parts.append(pad("PedalThrottle", 0.46, 0.30, 0.445, 0.05, 0.13, 38))
    parts.append(pad("FootRest", 0.66, 0.31, 0.445, 0.07, 0.14, 38))
    arm = hf_box("BrakeArm", support([0.29, 0.31], 0.003), support([0.36, 0.62], 0.01), 0.42, 0.44, lambda u, v, h: (u, v, h + (v - 0.36) * 0.35))
    mat1(arm, M["Trim_Black"])
    parts.append(arm)


def rear_mirror(M, S, parts):
    zc = 0.20
    yt = min(1.12, S.top(0.0, zc) - 0.02)
    h = hf_box("RearMirror", support(list(np.linspace(-0.125, 0.125, 5)), 0.012), support([yt - 0.062, yt], 0.01),
               np.array([[0.175] * 4] * 7), 0.202, lambda u, v, hh: (u * (1 - 0.15 * ((v - yt + 0.031) / 0.031) ** 2), v, hh))
    subdivide(h, 2)
    mat1(h, M["Interior_Plastic"])
    parts.append(h)
    face = hf_box("RearMirrorGlass", support([-0.112, 0.112], 0.006), support([yt - 0.054, yt - 0.008], 0.006), 0.172, 0.178,
                  lambda u, v, hh: (u, v, hh))
    subdivide(face, 1)
    mat1(face, M["Chrome"])
    parts.append(face)
    stem = hf_box("RearMirrorStem", support([-0.012, 0.012], 0.004), support([yt - 0.01, S.top(0.0, 0.17) + 0.005], 0.006), 0.18, 0.20,
                  lambda u, v, hh: (u, v, hh))
    mat1(stem, M["Interior_Plastic"])
    parts.append(stem)


def body_uvs():
    """Body carries the headliner/cavity in Interior_Alcantara, which is normal-mapped: give it UVs that stay
    in the seam-free band of the map (v 0.125 +- 0.05)."""
    ob = bpy.data.objects.get("Body")
    if ob is None:
        return
    me = ob.data
    n = len(me.vertices)
    co = np.zeros(n * 3)
    me.vertices.foreach_get("co", co)
    g = b2g(co.reshape(-1, 3))
    li = np.zeros(len(me.loops), np.int64)
    me.loops.foreach_get("vertex_index", li)
    p = g[li]
    uv = np.stack([(p[:, 0] + p[:, 2]) / ALC_TILE, 0.125 + p[:, 1] * 0.035], 1)
    layer = me.uv_layers.new(name="UVMap") if not me.uv_layers else me.uv_layers[0]
    layer.data.foreach_set("uv", uv.reshape(-1))


# ----------------------------------------------------------------------------------------------

def build_interior(M, log=print):
    S = Shell()
    root = empty_at("Interior", gv(0, 0, 0))
    parts = []
    dashboard(M, S, parts)
    gauge_cluster(M, S, parts)
    swe = steering(M, parts)
    for side in (1, -1):
        seat(M, side, parts)
    door_cards(M, parts)
    console(M, parts)
    floor_and_pedals(M, parts)
    rear_mirror(M, S, parts)
    for ob in parts:
        parent_keep(ob, root)
    body_uvs()
    tris = sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in parts) + \
        sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in swe.children)
    log(f"interior: {len(parts)} parts + steering wheel ({len(swe.children)} meshes), {tris} triangles")
    return root
