"""Ravelle GT body: lofted lower body + greenhouse (game coords: +Y up, front +Z, +X = car's left).

The lower body is a loft along z through 9 rails (key curves) from the bottom centre round the side to
the top centre; its ends collapse onto the centre plane with a superellipse plan-view rounding and are
then sculpted in side view by smooth warps. The greenhouse is a second loft whose ends collapse in
height (windshield and fastback backlight dive under the hood and deck). Both are watertight solids,
unioned, then cut with booleans (wheel wells, cabin cavity, window openings, details).

Dimensions (plan Task 5): length 4.55 (z +2.31 .. -2.24), width 1.95, height 1.25, wheelbase 2.62,
axles at z = ±1.31, wheel radius 0.345.
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np

from geom import (pchip, smoothstep, smootherstep, set_grid_normals, loft_sections, mirror_grid, grid_faces, mesh_from_arrays, new_object,
                  closed_loft_mesh, boolean, recalc_normals, prism, chaikin, g2b)

Z_FRONT = 2.31
Z_REAR = -2.24
AXLE_F = 1.31
AXLE_R = -1.31
WHEEL_R = 0.345
ARCH_R = 0.378

# ----------------------------------------------------------------------------------------------
# Lower body rails. Each: x keyframes over Zc (multiplied by the end rounding), y keyframes over Zc,
# and plan-view superellipse exponents (front, rear) for the end rounding.
# ----------------------------------------------------------------------------------------------
ZF0, ZR0 = 1.88, -1.86          # end-rounding starts
FRONT_SQUARE = 0.8              # added to every rail's front superellipse exponent: squarer nose corners

LOWER_RAILS = [
    # R0 bottom centre
    dict(x=[(0, 0.0)], y=[(2.31, 0.175), (2.12, 0.15), (1.7, 0.135), (0.0, 0.125), (-1.5, 0.13), (-1.9, 0.175), (-2.24, 0.27)], p=(2.2, 2.2)),
    # R1 floor edge
    dict(x=[(1.9, 0.58), (1.0, 0.64), (0.0, 0.70), (-1.0, 0.68), (-1.9, 0.60)],
         y=[(2.31, 0.18), (2.12, 0.155), (1.7, 0.14), (0.0, 0.13), (-1.5, 0.135), (-1.9, 0.18), (-2.24, 0.275)], p=(2.4, 2.4)),
    # R2 rocker lower corner / bumper lower corner
    dict(x=[(1.9, 0.80), (1.31, 0.84), (0.6, 0.868), (0.0, 0.874), (-0.6, 0.874), (-1.31, 0.86), (-1.9, 0.81)],
         y=[(2.31, 0.20), (2.0, 0.19), (1.31, 0.175), (0.6, 0.16), (0.0, 0.158), (-0.9, 0.165), (-1.31, 0.19), (-2.0, 0.24), (-2.24, 0.29)], p=(2.6, 2.5)),
    # R3 sill top / lower bumper (mild crease: rocker line)
    dict(x=[(1.9, 0.85), (1.31, 0.905), (0.6, 0.904), (0.0, 0.904), (-0.6, 0.907), (-1.31, 0.93), (-1.9, 0.875)],
         y=[(2.31, 0.30), (2.0, 0.30), (1.31, 0.31), (0.0, 0.30), (-1.31, 0.33), (-2.0, 0.35), (-2.24, 0.37)], p=(2.8, 2.6)),
    # R4 widest line (fender flare / door bulge / haunch)
    dict(x=[(1.88, 0.865), (1.6, 0.935), (1.31, 0.966), (0.95, 0.948), (0.6, 0.929), (0.0, 0.925), (-0.5, 0.932), (-0.95, 0.962), (-1.31, 0.975), (-1.62, 0.962), (-1.86, 0.915)],
         y=[(2.31, 0.47), (2.0, 0.50), (1.31, 0.52), (0.6, 0.54), (0.0, 0.55), (-0.9, 0.57), (-1.31, 0.585), (-2.0, 0.59), (-2.24, 0.58)], p=(2.6, 2.5)),
    # R5 shoulder crease
    dict(x=[(1.88, 0.845), (1.6, 0.918), (1.31, 0.950), (0.95, 0.940), (0.6, 0.925), (0.0, 0.921), (-0.5, 0.928), (-0.95, 0.955), (-1.31, 0.964), (-1.62, 0.952), (-1.86, 0.905)],
         y=[(2.31, 0.58), (2.0, 0.672), (1.75, 0.715), (1.31, 0.735), (0.6, 0.75), (0.0, 0.76), (-0.9, 0.778), (-1.31, 0.79), (-2.0, 0.79), (-2.24, 0.785)], p=(2.5, 2.5)),
    # R6 fender crest / belt edge / haunch top
    dict(x=[(1.88, 0.80), (1.6, 0.875), (1.31, 0.895), (0.95, 0.889), (0.6, 0.872), (0.0, 0.866), (-0.6, 0.874), (-0.95, 0.893), (-1.31, 0.908), (-1.62, 0.898), (-1.86, 0.86)],
         y=[(2.31, 0.65), (2.0, 0.728), (1.75, 0.79), (1.31, 0.815), (0.95, 0.832), (0.6, 0.862), (0.3, 0.874), (0.0, 0.877), (-0.9, 0.881), (-1.31, 0.878), (-1.7, 0.885), (-2.0, 0.89), (-2.24, 0.893)], p=(2.3, 2.4)),
    # R7 hood edge / belt ledge / deck edge
    dict(x=[(1.88, 0.62), (1.6, 0.685), (1.31, 0.71), (0.95, 0.735), (0.6, 0.785), (0.0, 0.80), (-0.6, 0.795), (-0.95, 0.775), (-1.31, 0.75), (-1.62, 0.72), (-1.86, 0.65)],
         y=[(2.31, 0.68), (2.0, 0.74), (1.75, 0.788), (1.31, 0.80), (0.95, 0.828), (0.6, 0.862), (0.3, 0.874), (0.0, 0.876), (-0.9, 0.878), (-1.31, 0.89), (-2.0, 0.908), (-2.24, 0.912)], p=(2.1, 2.2)),
    # R8 top centre (hood centre / cabin / deck)
    dict(x=[(0, 0.0)],
         y=[(2.31, 0.70), (2.15, 0.74), (1.97, 0.765), (1.6, 0.795), (1.31, 0.808), (1.0, 0.838), (0.62, 0.884), (0.3, 0.895), (0.0, 0.90), (-0.9, 0.905), (-1.31, 0.912), (-1.92, 0.925), (-2.24, 0.93)], p=(2.0, 2.0)),
]
LOWER_SEGS = [7, 3, 7, 8, 9, 6, 4, 11]      # samples per segment R0->R1 ... R7->R8
LOWER_CREASE = [False, True, False, True, False, True, False, False, False]
LOWER_TENSION = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.55, 1.0, 1.0]

# Side-view sculpting of the ends: shift along z as a function of height (front: backwards).
FRONT_LEAN = [(0.10, 0.045), (0.17, 0.035), (0.25, 0.02), (0.33, 0.008), (0.42, 0.001), (0.47, 0.0), (0.54, 0.008), (0.60, 0.030), (0.65, 0.060), (0.70, 0.098), (0.76, 0.118), (1.0, 0.12)]
REAR_LEAN = [(0.10, 0.125), (0.20, 0.11), (0.30, 0.085), (0.40, 0.068), (0.52, 0.057), (0.65, 0.048), (0.78, 0.036), (0.86, 0.024), (0.91, 0.01), (0.95, 0.0), (1.1, 0.0)]


def _stations(n_front=30, n_mid=112, n_rear=26, p_station=2.5):
    """Station centre z values and end-rounding parameter t (0 = rounding start, 1 = tip)."""
    th = np.linspace(0.0, math.pi / 2, n_front + 1)[::-1]   # tip first
    tf = np.sin(th) ** (2 / p_station)
    zf = ZF0 + (Z_FRONT - ZF0) * tf
    zm = np.linspace(ZF0, ZR0, n_mid + 2)[1:-1]
    th = np.linspace(0.0, math.pi / 2, n_rear + 1)
    tr = np.sin(th) ** (2 / p_station)
    zr = ZR0 + (Z_REAR - ZR0) * tr
    Zc = np.concatenate([zf, zm, zr])
    t_front = np.concatenate([tf, np.zeros(n_mid), np.zeros(n_rear + 1)])
    t_rear = np.concatenate([np.zeros(n_front + 1), np.zeros(n_mid), tr])
    return Zc, t_front, t_rear


def lower_keys(Zc, t_front, t_rear, rails=LOWER_RAILS):
    ns = len(Zc)
    K = np.zeros((ns, len(rails), 3))
    for k, r in enumerate(rails):
        xk = sorted(r["x"])
        if len(xk) > 1:
            # Continue the plan-view rails to the very ends with a gentle inward drift: a spline
            # clamped beyond its last key leaves a slope kink that shows as a ring in reflections.
            if xk[-1][0] < Z_FRONT - 1e-6:
                xk.append((Z_FRONT, xk[-1][1] - 0.03))
            if xk[0][0] > Z_REAR + 1e-6:
                xk.insert(0, (Z_REAR, xk[0][1] - 0.03))
        x = pchip(xk)(Zc) if len(xk) > 1 else np.full(ns, xk[0][1])
        pf, pr = r["p"]
        pf += FRONT_SQUARE
        ef = np.where(t_front > 0, (1 - np.clip(t_front, 0, 1) ** pf) ** (1 / pf), 1.0)
        er = np.where(t_rear > 0, (1 - np.clip(t_rear, 0, 1) ** pr) ** (1 / pr), 1.0)
        K[:, k, 0] = x * ef * er
        K[:, k, 1] = pchip(r["y"])(Zc)
        K[:, k, 2] = Zc
    return K


def warp_ends(P, front_lean=FRONT_LEAN, rear_lean=REAR_LEAN):
    """Lean the front face back above the bumper nose and tuck the tail under the ducktail lip."""
    P = P.copy()
    y, z = P[..., 1], P[..., 2]
    wf = smootherstep(1.62, Z_FRONT, z)
    wr = smootherstep(-1.64, Z_REAR, z)
    P[..., 2] = z - pchip(front_lean)(y) * wf + pchip(rear_lean)(y) * wr
    return P


def lower_surface():
    """Half grid (ns, nv, 3) of the lower body (x >= 0), rows from bottom centre to top centre."""
    Zc, tf, tr = _stations()
    K = lower_keys(Zc, tf, tr)
    P, key_rows = loft_sections(K, LOWER_SEGS, crease=LOWER_CREASE, tension=LOWER_TENSION)
    return warp_ends(P), key_rows


def solid_from_half(name, P, weld=1e-6, cap=False):
    ring = mirror_grid(P)
    if cap:
        me = closed_loft_mesh(name, ring)
    else:
        ns, nr, _ = ring.shape
        me = mesh_from_arrays(name, ring.reshape(-1, 3), grid_faces(ns, nr, close_v=True))
    ob = new_object(name, me)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=weld)
    # Degenerate faces at the collapsed tip line (two vertices merged) become triangles or vanish.
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-7)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    me.shade_smooth()
    me.update()
    return ob


# ----------------------------------------------------------------------------------------------
# Greenhouse rails: G0 bottom centre, G1 bottom outer, G2 side base, G3 rail (A-pillar / roof rail /
# C-pillar top), G4 roof outer, G5 roof centre. Keyframes over Zg (front tip +0.84 .. rear tip -2.02).
# ----------------------------------------------------------------------------------------------
GZ_F, GZ_R = 0.84, -2.02
GH_RAILS = {
    "G2x": [(0.84, 0.74), (0.5, 0.768), (0.05, 0.79), (-0.35, 0.80), (-0.8, 0.795), (-1.2, 0.775), (-1.55, 0.745), (-1.8, 0.70), (-2.02, 0.62)],
    "G2y": [(0.84, 0.78), (0.62, 0.81), (0.5, 0.85), (0.3, 0.872), (-1.2, 0.882), (-1.55, 0.888), (-1.8, 0.88), (-2.02, 0.79)],
    "G3x": [(0.84, 0.725), (0.5, 0.732), (0.05, 0.645), (-0.35, 0.668), (-0.8, 0.66), (-1.2, 0.625), (-1.55, 0.59), (-1.8, 0.555), (-2.02, 0.50)],
    "G3y": [(0.84, 0.785), (0.62, 0.83), (0.5, 0.885), (0.05, 1.176), (-0.35, 1.198), (-0.8, 1.178), (-1.2, 1.10), (-1.55, 0.99), (-1.8, 0.92), (-2.02, 0.79)],
    "G4x": [(0.84, 0.60), (0.62, 0.60), (0.5, 0.60), (0.05, 0.56), (-0.35, 0.59), (-0.8, 0.58), (-1.2, 0.545), (-1.55, 0.50), (-1.8, 0.465), (-2.02, 0.42)],
    "G4y": [(0.84, 0.79), (0.62, 0.862), (0.5, 0.91), (0.05, 1.188), (-0.35, 1.215), (-0.8, 1.200), (-1.2, 1.126), (-1.55, 1.024), (-1.8, 0.935), (-2.02, 0.795)],
    "G5y": [(0.84, 0.79), (0.62, 0.874), (0.5, 0.928), (0.05, 1.212), (-0.35, 1.242), (-0.8, 1.232), (-1.2, 1.155), (-1.55, 1.045), (-1.8, 0.955), (-2.02, 0.80)],
}
GH_SEGS = [6, 4, 10, 4, 9]
GH_CREASE = [False, True, True, False, False, False]
GH_TENSION = [1.0, 1.0, 1.0, 1.0, 0.6, 1.0]


def greenhouse_surface(inset=0.0, bottom=None, ns=80):
    """Half grid of the greenhouse. inset > 0 shrinks it (cabin cavity)."""
    th = np.linspace(0, math.pi, ns)
    Zg = GZ_R + (GZ_F - GZ_R) * (1 - (np.cos(th) * 0.86 + (1 - 2 * np.linspace(0, 1, ns)) * 0.14 + 1) / 2)
    Zg = np.sort(Zg)[::-1]
    f = {k: pchip(v)(Zg) for k, v in GH_RAILS.items()}
    if bottom is None:
        yb = np.full(ns, 0.78)
    else:
        yb = pchip(bottom)(Zg)
    shrink_end = 0.0
    if inset:
        # Pull the collapsed ends inwards a little so the cavity never pierces the hood or deck.
        shrink_end = inset * 1.2
    g2x = f["G2x"] - inset
    g3x = f["G3x"] - inset
    g4x = f["G4x"] - inset * 0.6
    g3y = f["G3y"] - inset * 0.8
    g4y = f["G4y"] - inset
    g5y = f["G5y"] - inset
    g2y = np.minimum(f["G2y"], g3y - 0.004)
    K = np.zeros((ns, 6, 3))
    K[:, 0] = np.stack([np.zeros(ns), yb, Zg], 1)
    K[:, 1] = np.stack([g2x, yb, Zg], 1)
    K[:, 2] = np.stack([g2x, np.maximum(g2y, yb + 0.004), Zg], 1)
    K[:, 3] = np.stack([g3x, np.maximum(g3y, yb + 0.008), Zg], 1)
    K[:, 4] = np.stack([g4x, np.maximum(g4y, yb + 0.010), Zg], 1)
    K[:, 5] = np.stack([np.zeros(ns), np.maximum(g5y, yb + 0.012), Zg], 1)
    if shrink_end:
        K[:, :, 2] = np.clip(K[:, :, 2], GZ_R + shrink_end, GZ_F - shrink_end)
    P, rows = loft_sections(K, GH_SEGS, crease=GH_CREASE, tension=GH_TENSION)
    return P, rows


# ----------------------------------------------------------------------------------------------
# Cutters
# ----------------------------------------------------------------------------------------------

def cylinder_x(name, cz, cy, r, x0, x1, n=96):
    pts = [(cz + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]
    return prism(name, pts, "x", x0, x1)


def _rail(name):
    return pchip(GH_RAILS[name])


def dlo_outline():
    """Side window daylight opening in side view (z, y), left side. Follows the A-pillar and roof rail
    (G3) at a frame width below it; bottom just above the belt ledge."""
    g3y = _rail("G3y")
    pts = []
    z_front, z_top0, z_top1, z_tail = 0.44, 0.04, -0.98, -1.31
    belt = lambda z: 0.893 + 0.004 * (-z if z < 0 else 0) / 1.3
    for z in np.linspace(z_front, z_top0, 10):          # A-pillar edge (frame ~4 cm)
        pts.append((z, float(g3y(z)) - 0.042))
    for z in np.linspace(z_top0, z_top1, 14)[1:]:        # under the roof rail (frame ~2.8 cm)
        pts.append((z, float(g3y(z)) - 0.024))
    for z in np.linspace(z_top1, z_tail, 8)[1:]:         # tail: top edge sweeps down to the belt
        t = (z - z_top1) / (z_tail - z_top1)
        pts.append((z, float(g3y(z)) - 0.024 - t ** 1.6 * (float(g3y(z)) - 0.024 - belt(z))))
    for z in np.linspace(z_tail, z_front, 12)[1:-1]:     # beltline
        pts.append((z, belt(z)))
    return chaikin(pts, iters=2, closed=True)


def windshield_outline():
    """Top-view (x, z) footprint of the windshield opening (cut vertically): between the A-pillars'
    inner edges, behind the cowl intersection, up to the header."""
    g3x = _rail("G3x")
    pts = []
    n = 20
    for i in range(n + 1):                               # front edge, right -> left
        x = -0.66 + 1.32 * i / n
        pts.append((x, 0.600 - 0.115 * (x / 0.66) ** 2))
    for z in np.linspace(0.47, 0.085, 10):               # left pillar inner edge
        pts.append((float(g3x(z)) - 0.050, z))
    pts += [(0.36, 0.062), (0.0, 0.056), (-0.36, 0.062)]  # header
    for z in np.linspace(0.085, 0.47, 10):               # right pillar
        pts.append((-(float(g3x(z)) - 0.050), z))
    return chaikin(pts, iters=2, closed=True)


def backlight_outline():
    g4x = _rail("G4x")
    pts = []
    zs = np.linspace(-0.80, -1.76, 14)
    for z in zs:
        pts.append((float(g4x(z)) - 0.025, z))
    pts += [(0.0, -1.79)]
    for z in zs[::-1]:
        pts.append((-(float(g4x(z)) - 0.025), z))
    pts += [(0.0, -0.775)]
    return chaikin(pts, iters=2, closed=True)


def tub_outline_top():
    return [(-0.80, 0.56), (-0.80, -1.02), (0.80, -1.02), (0.80, 0.56)]


# ----------------------------------------------------------------------------------------------
# Build
# ----------------------------------------------------------------------------------------------

def build_body(M, log=print, details=None):
    """Returns dict(body=obj, glass=obj, refs=[lower_ref, green_ref])."""
    P, key_rows = lower_surface()
    lower = solid_from_half("LowerSolid", P)
    G, g_rows = greenhouse_surface()
    green = solid_from_half("GreenSolid", G, cap=True)
    lower.data.materials.append(M["Paint"])
    green.data.materials.append(M["Paint"])
    # Reference copies for smooth normals (kept hidden; removed by the caller).
    ref_lower = lower.copy(); ref_lower.data = lower.data.copy(); ref_lower.name = "REF_lower"
    ref_green = green.copy(); ref_green.data = green.data.copy(); ref_green.name = "REF_green"
    for r in (ref_lower, ref_green):
        bpy.context.scene.collection.objects.link(r)
        r.hide_render = True
    n1 = set_grid_normals(ref_lower, P, [key_rows[k] for k, c in enumerate(LOWER_CREASE) if c])
    n2 = set_grid_normals(ref_green, G, [g_rows[k] for k, c in enumerate(GH_CREASE) if c])
    log(f"reference grid normals: {n1} + {n2} loops")
    log(f"lower {len(lower.data.polygons)} faces, greenhouse {len(green.data.polygons)} faces")

    body = boolean(lower, green, "UNION")
    body.name = "BodyShell"
    log(f"union -> {len(body.data.polygons)} faces")

    # Wheel wells (liner material on the cutter walls).
    coll = bpy.data.collections.new("cut_arches")
    bpy.context.scene.collection.children.link(coll)
    for cz in (AXLE_F, AXLE_R):
        for side in (1, -1):
            x0, x1 = (0.56, 1.3) if side > 0 else (-1.3, -0.56)
            c = cylinder_x(f"arch_{cz}_{side}", cz, WHEEL_R, ARCH_R, x0, x1)
            c.data.materials.append(M["Trim_Black"])
            for o in c.users_collection:
                o.objects.unlink(c)
            coll.objects.link(c)
    boolean(body, coll, "DIFFERENCE")
    log(f"arches -> {len(body.data.polygons)} faces")

    # Cabin cavity: inset greenhouse + tub.
    Gi, _ = greenhouse_surface(inset=0.034, bottom=[(0.84, 0.74), (-0.95, 0.70), (-1.15, 0.89), (-1.55, 0.875), (-1.85, 0.80), (-2.02, 0.74)])
    cav = solid_from_half("Cavity", Gi, cap=True)
    cav.data.materials.append(M["Interior_Alcantara"])
    tub = prism("Tub", [(x, z) for x, z in tub_outline_top()], "y", 0.36, 0.95)
    tub.data.materials.append(M["Interior_Plastic"])
    tub2 = prism("Tub2", [(-0.70, 0.56), (-0.70, -1.0), (0.70, -1.0), (0.70, 0.56)], "y", 0.20, 0.40)
    tub2.data.materials.append(M["Interior_Plastic"])
    coll = bpy.data.collections.new("cut_cabin")
    bpy.context.scene.collection.children.link(coll)
    for c in (cav, tub, tub2):
        for o in c.users_collection:
            o.objects.unlink(c)
        coll.objects.link(c)
    boolean(body, coll, "DIFFERENCE")
    log(f"cabin -> {len(body.data.polygons)} faces")

    # Window openings (rims get the black trim material).
    coll = bpy.data.collections.new("cut_windows")
    bpy.context.scene.collection.children.link(coll)
    dlo = dlo_outline()
    for side in (1, -1):
        x0, x1 = (0.45, 1.3) if side > 0 else (-1.3, -0.45)
        c = prism(f"dlo_{side}", dlo, "x", x0, x1)
        c.data.materials.append(M["Trim_Black"])
        for o in c.users_collection:
            o.objects.unlink(c)
        coll.objects.link(c)
    for nm, outline, lo in (("ws", windshield_outline(), 0.86), ("bl", backlight_outline(), 0.935)):
        c = prism(nm, outline, "y", lo, 1.6)
        c.data.materials.append(M["Trim_Black"])
        for o in c.users_collection:
            o.objects.unlink(c)
        coll.objects.link(c)
    boolean(body, coll, "DIFFERENCE")
    log(f"windows -> {len(body.data.polygons)} faces")

    if details:
        details(body, (ref_lower, ref_green))

    glass = build_glass(M, log)
    return dict(body=body, glass=glass, refs=(ref_lower, ref_green))


def _grow(outline, d):
    P = np.asarray(outline, float)
    c = P.mean(axis=0)
    v = P - c
    n = np.linalg.norm(v, axis=1, keepdims=True)
    return c + v * (1 + d / np.maximum(n, 1e-6))


def build_glass(M, log=print):
    """Glass panes: the greenhouse skin offset 4 mm inwards, clipped to the openings, outer sheet only."""
    from mathutils.bvhtree import BVHTree
    from geom import join
    G, _ = greenhouse_surface(inset=0.004)
    G2, _ = greenhouse_surface(inset=0.010)
    outer_ref = solid_from_half("GlassRef", G, cap=True)
    bvh = BVHTree.FromObject(outer_ref, bpy.context.evaluated_depsgraph_get())
    dlo = dlo_outline()
    clips = []
    for side in (1, -1):
        x0, x1 = (0.45, 1.3) if side > 0 else (-1.3, -0.45)
        clips.append(("x", _grow(dlo, 0.008), x0, x1))
    clips.append(("y", _grow(windshield_outline(), 0.008), 0.86, 1.6))
    clips.append(("y", _grow(backlight_outline(), 0.008), 0.935, 1.6))
    panes = []
    for i, (axis, outline, lo, hi) in enumerate(clips):
        slab = solid_from_half(f"GlassSlab{i}", G, cap=True)
        inner = solid_from_half(f"GlassIn{i}", G2, cap=True)
        boolean(slab, inner, "DIFFERENCE")
        boolean(slab, prism(f"gclip{i}", outline, axis, lo, hi), "INTERSECT")
        panes.append(slab)
    glass = join(panes, "GlassPanes")
    bm = bmesh.new()
    bm.from_mesh(glass.data)
    kill = []
    for f in bm.faces:
        loc, nrm, idx, dist = bvh.find_nearest(f.calc_center_median())
        if idx is None or dist > 0.0015:
            kill.append(f)
    bmesh.ops.delete(bm, geom=kill, context="FACES")
    bm.to_mesh(glass.data)
    bm.free()
    me = outer_ref.data
    bpy.data.objects.remove(outer_ref)
    bpy.data.meshes.remove(me)
    glass.data.materials.clear()
    glass.data.materials.append(M["Glass"])
    glass.data.polygons.foreach_set("material_index", np.zeros(len(glass.data.polygons), np.int32))
    glass.data.shade_smooth()
    log(f"glass {len(glass.data.polygons)} faces")
    return glass
