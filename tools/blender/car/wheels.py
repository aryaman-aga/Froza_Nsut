"""Wheels: tyre (revolved profile with tread grooves; UVs for the sidewall/tread atlas), twin-spoke
concave rim, ventilated disc with hat, caliper. Built in wheel-local game coords (axle along x, outer
face +x for the car's left side) and parented to the pivots of the contract:

    Wheel_XX (empty at the wheel centre, car axes)
      Wheel_XX_Spin (empty, same pose)  -> Tyre_XX, Rim_XX, Disc_XX meshes
      Caliper_XX (mesh, does not spin)

Right-side wheels: spinning parts are the left parts turned 180 deg about the vertical axis (a proper
rotation: sidewall lettering stays readable); the caliper is mirrored in x (applied, no negative scale).
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np

from geom import mesh_from_arrays, new_object, gv

R_TYRE = 0.345
R_RIM = 0.254            # 20 in
WHEELS = {               # centre (game), tyre width, disc radius, caliper angle (deg, 0 = +z/forward, 90 = up)
    "FL": ((0.825, 0.345, 1.31), 0.255, 0.190, 160.0),
    "FR": ((-0.825, 0.345, 1.31), 0.255, 0.190, 160.0),
    "RL": ((0.81, 0.345, -1.31), 0.285, 0.180, 25.0),
    "RR": ((-0.81, 0.345, -1.31), 0.285, 0.180, 25.0),
}
N_AROUND = 72


def revolve(profile, n=N_AROUND, uv=None, closed_profile=False):
    """profile: list of (r, x). Returns verts (n*m, 3) in wheel-local game coords, quad faces, loop uvs.
    Angle phi measured in the (z, y) plane: y = r sin(phi), z = r cos(phi).
    uv(col, row) -> (u, v) with col in [0, n] (unwrapped: col n is the seam at 2 pi) and row the profile index."""
    P = np.asarray(profile, float)
    m = len(P)
    phi = np.linspace(0, 2 * math.pi, n, endpoint=False)
    V = np.zeros((n, m, 3))
    V[..., 0] = P[None, :, 1]
    V[..., 1] = P[None, :, 0] * np.sin(phi)[:, None]
    V[..., 2] = P[None, :, 0] * np.cos(phi)[:, None]
    faces, uvs = [], []
    mm = m if closed_profile else m - 1
    for i in range(n):
        i1 = (i + 1) % n
        for j in range(mm):
            j1 = (j + 1) % m
            faces.append((i * m + j, i * m + j1, i1 * m + j1, i1 * m + j))
            if uv is not None:
                uvs.extend([uv(i, j), uv(i, j1), uv(i + 1, j1), uv(i + 1, j)])
    return V.reshape(-1, 3), faces, (uvs if uv is not None else None)


# ----------------------------------------------------------------------------------------------
# Tyre
# ----------------------------------------------------------------------------------------------

def tyre_profile(W):
    h = W / 2
    side = [(0.266, -h + 0.013), (0.276, -h + 0.004), (0.282, -h - 0.002), (0.296, -h - 0.005), (0.312, -h - 0.006),
            (0.326, -h - 0.002), (0.336, -h + 0.008), (0.342, -h + 0.020), (0.3448, -h + 0.034)]
    tread = []
    x0, x1 = -h + 0.034, h - 0.034
    grooves = [0.18, 0.40, 0.62, 0.84] if W > 0.27 else [0.20, 0.44, 0.68]
    gw, gd = 0.0095, 0.0075
    xs = [x0]
    for g in grooves:
        xg = x0 + (x1 - x0) * g
        tread += [(R_TYRE, xg - gw / 2 - 0.0012), (R_TYRE - 0.0012, xg - gw / 2), (R_TYRE - gd, xg - gw / 2 + 0.0008),
                  (R_TYRE - gd, xg + gw / 2 - 0.0008), (R_TYRE - 0.0012, xg + gw / 2), (R_TYRE, xg + gw / 2 + 0.0012)]
    out_side = [(r, -x) for r, x in side[::-1]]
    # Rim protector rib on the outer sidewall near the bead.
    out_side = out_side[:-3] + [(0.279, h + 0.006), (0.272, h + 0.006), (0.266, h - 0.013)]
    return side + tread + out_side, len(side), len(side) + len(tread)


def build_tyre(name, W, mat):
    prof, n_in, n_tread_end = tyre_profile(W)
    P = np.asarray(prof)
    # UV atlas: left half (u 0..0.5) = sidewall disc (planar), right half (u 0.5..1) = tread strip
    # (u across the width, v around the circumference, 6 repeats).
    REPEAT = 6
    n = N_AROUND

    def uv(col, row):
        r, x = P[row]
        ang = 2 * math.pi * col / n
        if n_in - 1 <= row <= n_tread_end:      # tread band (shoulder to shoulder)
            return (0.5 + 0.5 * float(np.clip((x + W / 2) / W, 0, 1)), col / n * REPEAT)
        # sidewall disc in the left half; outer side as seen from +x, inner side mirrored
        s = -1.0 if x > 0 else 1.0
        return (0.25 + 0.25 * (r / 0.36) * math.sin(ang) * s, 0.5 + 0.5 * (r / 0.36) * math.cos(ang))

    V, F, UV = revolve(prof, uv=uv)
    me = mesh_from_arrays(name, V, F, uvs=UV)
    ob = new_object(name, me, materials=[mat])
    return ob


# ----------------------------------------------------------------------------------------------
# Rim
# ----------------------------------------------------------------------------------------------

def rim_barrel_profile(W):
    h = W / 2
    return [
        (0.255, -h - 0.004), (0.262, -h + 0.002), (0.258, -h + 0.010), (0.240, -h + 0.014),     # inner lip
        (0.236, -h + 0.022), (0.236, h - 0.035),                                               # barrel
        (0.244, h - 0.028), (0.252, h - 0.020), (0.262, h - 0.010), (0.2635, h - 0.003),       # outer lip
        (0.2605, h + 0.0035), (0.2525, h + 0.0045), (0.2445, h + 0.001), (0.2385, h - 0.006),  # lip face
        (0.2335, h - 0.015), (0.2300, h - 0.022),
    ]


def spoke_mesh(W, n_spokes=10, pair_gap_deg=8.5):
    """Twin-spoke concave face: 5 pairs. Each spoke is a swept rounded section from hub to rim."""
    h = W / 2
    verts, faces = [], []
    r0, r1 = 0.072, 0.236
    steps = 12
    sec = [(-0.5, 0.0), (-0.5, 0.78), (-0.43, 0.97), (-0.36, 1.0), (0.36, 1.0), (0.43, 0.97), (0.5, 0.78), (0.5, 0.0)]  # (w, depth): flat machined face, chamfered edges
    for p in range(n_spokes // 2):
        for s in (-1, 1):
            base_ang = 2 * math.pi * p / (n_spokes // 2) + math.pi / 2
            idx0 = len(verts)
            for k in range(steps + 1):
                t = k / steps
                r = r0 + (r1 - r0) * t
                # concave face: x at the spoke's front surface
                xf = h - 0.054 + 0.042 * (t ** 1.25) - 0.003 * math.sin(math.pi * t)
                depth = 0.028 - 0.010 * t + 0.010 * max(0, t - 0.88) / 0.12
                width = 0.036 - 0.011 * t + 0.018 * max(0.0, t - 0.84) ** 1.5 / 0.16 ** 1.5
                # twin spokes converge at the hub and split towards the rim
                gap = math.radians(pair_gap_deg) * (0.35 + 0.65 * t)
                ang = base_ang + s * gap / 2 * (1.0 if r > 0 else 0)
                c, sn = math.cos(ang), math.sin(ang)
                tang = np.array([-sn, c])   # in (z, y)
                rad = np.array([c, sn])
                for (w, d) in sec:
                    zy = rad * r + tang * (w * width)
                    x = xf - depth * (1 - d)
                    verts.append((x, zy[1], zy[0]))
            m = len(sec)
            for k in range(steps):
                for j in range(m - 1):
                    a = idx0 + k * m + j
                    faces.append((a, a + 1, a + m + 1, a + m))
                # back face of the spoke (closing the section)
                a = idx0 + k * m
                faces.append((a + m - 1, a, a + m, a + 2 * m - 1))
            # hub-side cap
            faces.append(tuple(idx0 + j for j in range(m))[::-1])
    return np.array(verts), faces


def hub_profile(W):
    h = W / 2
    return [(0.0, h - 0.052), (0.028, h - 0.052), (0.033, h - 0.055), (0.036, h - 0.062), (0.050, h - 0.068),
            (0.078, h - 0.074), (0.084, h - 0.080), (0.086, h - 0.100), (0.086, h - 0.125)]


def build_rim(name, W, M):
    V1, F1, _ = revolve(rim_barrel_profile(W))
    V2, F2 = spoke_mesh(W)
    V3, F3, _ = revolve(hub_profile(W), n=48)
    verts = np.vstack([V1, V2, V3])
    o2, o3 = len(V1), len(V1) + len(V2)
    faces = list(F1) + [tuple(i + o2 for i in f) for f in F2] + [tuple(i + o3 for i in f) for f in F3]
    me = mesh_from_arrays(name, verts, faces)
    ob = new_object(name, me, materials=[M["Rim"]])
    _fix_normals(ob)
    me.set_sharp_from_angle(angle=math.radians(50))
    # Lug bolts + centre cap emblem ring (chrome).
    bolts = []
    h = W / 2
    for i in range(5):
        a = 2 * math.pi * i / 5 + math.pi / 2
        prof = [(0.0, h - 0.060), (0.007, h - 0.060), (0.0085, h - 0.063), (0.0085, h - 0.075)]
        Vb, Fb, _ = revolve(prof, n=12)
        # move the bolt (revolved around the wheel axis) to its circle: rotate about its own axis = translate
        Vb[:, 1] += 0.056 * math.sin(a)
        Vb[:, 2] += 0.056 * math.cos(a)
        bolts.append((Vb, Fb))
    Vc, Fc, _ = revolve([(0.0, h - 0.050), (0.022, h - 0.050), (0.026, h - 0.052), (0.027, h - 0.056)], n=32)
    bolts.append((Vc, Fc))
    verts, faces = [], []
    for Vb, Fb in bolts:
        o = len(verts)
        verts.extend(Vb.tolist())
        faces.extend(tuple(i + o for i in f) for f in Fb)
    me2 = mesh_from_arrays(name + "_bolts", np.array(verts), faces)
    ob2 = new_object(name + "_bolts", me2, materials=[M["Chrome"]])
    _fix_normals(ob2)
    return ob, ob2


# ----------------------------------------------------------------------------------------------
# Brakes
# ----------------------------------------------------------------------------------------------

def build_disc(name, W, r_out, M):
    xd = -0.012
    t = 0.017
    r_in = r_out - 0.072
    prof = [(r_in, xd - t), (r_out - 0.002, xd - t), (r_out, xd - t + 0.002), (r_out, xd + t - 0.002),
            (r_out - 0.002, xd + t), (r_in, xd + t), (r_in - 0.012, xd + t + 0.004), (0.094, xd + t + 0.006),
            (0.090, W / 2 - 0.11), (0.084, W / 2 - 0.118)]

    P = np.asarray(prof)

    def uv(col, row):
        r, x = P[row]
        ang = 2 * math.pi * col / 64
        return (0.5 + 0.5 * r / 0.2 * math.cos(ang), 0.5 + 0.5 * r / 0.2 * math.sin(ang))

    V, F, UV = revolve(prof, n=64, uv=uv)
    me = mesh_from_arrays(name, V, F, uvs=UV)
    ob = new_object(name, me, materials=[M["Disc"]])
    _fix_normals(ob)
    me.set_sharp_from_angle(angle=math.radians(40))
    return ob


def build_caliper(name, r_disc, ang_deg, M):
    """Caliper body straddling the disc edge: an arc block (bevelled)."""
    xd = -0.012
    span = math.radians(28)
    a0 = math.radians(ang_deg)
    n = 14
    r_in, r_out = r_disc - 0.062, r_disc + 0.026
    x_in, x_out = xd - 0.046, xd + 0.044
    sec = [(r_in, x_in), (r_out, x_in), (r_out, x_out), (r_in + 0.012, x_out), (r_in, x_out - 0.010)]
    verts, faces = [], []
    for k in range(n + 1):
        a = a0 - span + 2 * span * k / n
        # slight pinch toward the ends (rounded silhouette)
        pinch = 1.0 - 0.10 * (2 * k / n - 1) ** 4
        for (r, x) in sec:
            rr = r_disc - 0.02 + (r - (r_disc - 0.02)) * pinch
            verts.append((x, rr * math.sin(a), rr * math.cos(a)))
    m = len(sec)
    for k in range(n):
        for j in range(m):
            j1 = (j + 1) % m
            faces.append((k * m + j, k * m + j1, (k + 1) * m + j1, (k + 1) * m + j))
    faces.append(tuple(range(m))[::-1])
    faces.append(tuple(n * m + j for j in range(m)))
    me = mesh_from_arrays(name, np.array(verts), faces, smooth=False)
    ob = new_object(name, me, materials=[M["Caliper"]])
    _fix_normals(ob)
    bev = ob.modifiers.new("bev", "BEVEL")
    bev.width = 0.007
    bev.segments = 3
    bev.limit_method = "ANGLE"
    bev.angle_limit = math.radians(35)
    from geom import apply_all
    apply_all(ob)
    ob.data.shade_smooth()
    ob.data.set_sharp_from_angle(angle=math.radians(45))
    return ob


def _fix_normals(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()


def _rotate_y180(ob):
    """Turn mesh data 180 deg about the vertical axis (game y = Blender Z): (x, y, z) -> (-x, y, -z)."""
    me = ob.data
    co = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    co[:, 0] *= -1   # Blender X
    co[:, 1] *= -1   # Blender Y (= -game z)
    me.vertices.foreach_set("co", co.reshape(-1))
    me.update()


def _mirror_x(ob):
    me = ob.data
    co = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    co[:, 0] *= -1
    me.vertices.foreach_set("co", co.reshape(-1))
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    me.update()


def build_wheels(M, root=None, log=print):
    from geom import empty_at
    out = {}
    for key, (c, W, r_disc, cal_ang) in WHEELS.items():
        right = key.endswith("R")
        piv = empty_at(f"Wheel_{key}", gv(*c), parent=root)
        spin = empty_at(f"Wheel_{key}_Spin", gv(*c), parent=piv)
        tyre = build_tyre(f"Tyre_{key}", W, M["Rubber"])
        rim, bolts = build_rim(f"Rim_{key}", W, M)
        disc = build_disc(f"Disc_{key}", W, r_disc, M)
        cal = build_caliper(f"Caliper_{key}", r_disc, cal_ang, M)
        if right:
            for o in (tyre, rim, bolts, disc):
                _rotate_y180(o)
            _mirror_x(cal)
        for o in (tyre, rim, bolts, disc):
            o.parent = spin
            o.matrix_parent_inverse.identity()
            o.location = (0, 0, 0)
        cal.parent = piv
        cal.matrix_parent_inverse.identity()
        cal.location = (0, 0, 0)
        out[key] = dict(pivot=piv, spin=spin, tyre=tyre, rim=rim, disc=disc, caliper=cal)
    log("wheels built")
    return out
