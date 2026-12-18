"""Body details for the Ravelle GT.

cut_details(body, refs, M): boolean cut-outs into the body solid (grille and intakes, headlight and
    tail-light recesses, diffuser recess and exhaust ports, panel gaps, door-handle pockets, fender vent,
    fuel flap). Cutter walls carry the material the recess should show (Trim_Black mostly).
build_details(M, refs, log): add-on parts (grille mesh, lights' lenses, cowl panel, wipers, mirrors,
    door handles, exhaust tips, diffuser fins, splitter, sill trim, window surround).
All coordinates are game coords (x left, y up, z forward). Surface positions come from ray casts onto
the reference (uncut) body so parts sit exactly on the skin.
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from geom import (prism, mesh_from_arrays, new_object, boolean, chaikin, g2b, gv, empty_at, parent_keep,
                  resample_polyline, rounded_rect, superellipse, join, apply_all)

# ----------------------------------------------------------------------------------------------
# Surface queries
# ----------------------------------------------------------------------------------------------


class Surf:
    def __init__(self, objs):
        deps = bpy.context.evaluated_depsgraph_get()
        self.bvhs = [BVHTree.FromObject(o, deps) for o in objs]

    def ray(self, origin, direction, far=5.0):
        """origin/direction in game coords -> (hit point game, normal game) or (None, None)."""
        o = Vector(g2b(origin))
        d = Vector(g2b(direction)).normalized()
        best = None
        for b in self.bvhs:
            loc, nrm, idx, dist = b.ray_cast(o, d, far)
            if loc is not None and (best is None or dist < best[2]):
                best = (loc, nrm, dist)
        if best is None:
            return None, None
        loc, nrm, _ = best
        return np.array([loc.x, loc.z, -loc.y]), np.array([nrm.x, nrm.z, -nrm.y])

    def z_front(self, x, y, start=3.0):
        p, n = self.ray((x, y, start), (0, 0, -1))
        return (p[2] if p is not None else None), n

    def z_rear(self, x, y, start=-3.0):
        p, n = self.ray((x, y, start), (0, 0, 1))
        return (p[2] if p is not None else None), n

    def x_side(self, z, y, start=2.0):
        p, n = self.ray((start, y, z), (-1, 0, 0))
        return (p[0] if p is not None else None), n

    def y_top(self, x, z, start=2.0):
        p, n = self.ray((x, start, z), (0, -1, 0))
        return (p[1] if p is not None else None), n



DIFF_TOP = 0.34   # top of the rear diffuser recess (m above ground)

def _mirror_pts(pts):
    return [(-a, b) for a, b in pts][::-1]


def _move_to_coll(obs, coll):
    for c in obs:
        for o in list(c.users_collection):
            o.objects.unlink(c)
        coll.objects.link(c)


def thin_outline(polyline, half_width):
    """Closed thin outline around an open 2D polyline (for panel-gap cutters)."""
    P = np.asarray(polyline, float)
    d = np.gradient(P, axis=0)
    d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-9)
    n = np.stack([-d[:, 1], d[:, 0]], 1)
    a = P + n * half_width
    b = P - n * half_width
    return np.vstack([a, b[::-1]])


# ----------------------------------------------------------------------------------------------
# Outlines (front view x,y / rear view x,y / side view z,y / top view x,z)
# ----------------------------------------------------------------------------------------------

def grille_outline():
    pts = [(-0.40, 0.225), (0.40, 0.225), (0.445, 0.27), (0.455, 0.415), (0.30, 0.445), (0.0, 0.452), (-0.30, 0.445), (-0.455, 0.415), (-0.445, 0.27)]
    return chaikin(pts, iters=3)


def intake_outline(side=1):
    pts = [(0.585, 0.205), (0.80, 0.205), (0.825, 0.245), (0.79, 0.335), (0.62, 0.345), (0.57, 0.30)]
    pts = chaikin(pts, iters=3)
    return pts if side > 0 else np.array(_mirror_pts(pts))


def headlight_outline(side=1):
    """Front view (x, y): slim swept lamp at the corner (outer end higher)."""
    pts = [(0.47, 0.612), (0.66, 0.616), (0.80, 0.632), (0.875, 0.652), (0.885, 0.672), (0.84, 0.683), (0.70, 0.672), (0.53, 0.656), (0.465, 0.638)]
    pts = chaikin(pts, iters=3)
    return pts if side > 0 else np.array(_mirror_pts(pts))


def taillight_bar_outline():
    """Rear view (x, y): a slim full-width bar with round pods at both ends."""
    return None


def door_gap_line():
    """Side view (z, y) open polyline: front edge, bottom, rear edge of the door."""
    pts = [(0.455, 0.905), (0.475, 0.80), (0.52, 0.55), (0.55, 0.36), (0.53, 0.255), (0.45, 0.225),
           (-0.40, 0.225), (-0.52, 0.245), (-0.58, 0.34), (-0.60, 0.55), (-0.60, 0.80), (-0.595, 0.905)]
    return chaikin(pts, iters=2, closed=False)


def hood_gap_line():
    """Top view (x, z) open polyline around the hood (front edge across the nose top)."""
    pts = [(0.705, 0.70), (0.708, 1.10), (0.70, 1.55), (0.66, 1.90), (0.55, 2.06), (0.30, 2.12), (0.0, 2.135),
           (-0.30, 2.12), (-0.55, 2.06), (-0.66, 1.90), (-0.70, 1.55), (-0.708, 1.10), (-0.705, 0.70)]
    return chaikin(pts, iters=2, closed=False)


def cowl_gap_line():
    return [(-0.70, 0.69), (0.0, 0.70), (0.70, 0.69)]


def deck_gap_line():
    """Top view (x, z): rear deck lid sides and front edge (behind the backlight)."""
    pts = [(0.60, -2.45), (0.60, -2.05), (0.56, -1.86), (0.35, -1.83), (0.0, -1.825), (-0.35, -1.83), (-0.56, -1.86), (-0.60, -2.05), (-0.60, -2.45)]
    return chaikin(pts, iters=2, closed=False)


def fuel_flap_outline():
    return rounded_rect(-0.98, 0.70, 0.145, 0.115, 0.025, n=5)


def handle_pocket_outline():
    return rounded_rect(-0.36, 0.79, 0.19, 0.04, 0.018, n=5)


def fender_vent_outline():
    pts = [(0.62, 0.55), (0.86, 0.56), (0.885, 0.585), (0.86, 0.60), (0.64, 0.598), (0.615, 0.575)]
    return chaikin(pts, iters=3)


# ----------------------------------------------------------------------------------------------
# Cuts
# ----------------------------------------------------------------------------------------------

def cut_details(body, refs, M, log=print):
    S = Surf(refs)
    coll = bpy.data.collections.new("cut_details")
    bpy.context.scene.collection.children.link(coll)
    cutters = []

    def add(ob, mat):
        ob.data.materials.clear()
        ob.data.materials.append(M[mat])
        cutters.append(ob)
        return ob

    # Front: grille opening (deep), side intakes.
    zf, _ = S.z_front(0.0, 0.34)
    add(prism("cut_grille", grille_outline(), "z", zf - 0.16, zf + 0.4), "Trim_Black")
    for side in (1, -1):
        zi, _ = S.z_front(0.70 * side, 0.27)
        add(prism(f"cut_intake{side}", intake_outline(side), "z", zi - 0.10, zi + 0.4), "Trim_Black")
    # Headlight recesses: cut along a direction tilted outwards (lamps wrap round the corner).
    for side in (1, -1):
        add(headlight_cutter(S, side, depth=0.07), "Trim_Black")
    # Rear: tail-light bar recess, diffuser recess, exhaust ports.
    for ob in taillight_cutters(S):
        add(ob, "Trim_Black")
    # Diffuser: a black recess that reaches up into the vertical tail face (visible from the chase camera),
    # ~25 cm deep at the top; exhausts and strakes sit inside it.
    zr, _ = S.z_rear(0.0, DIFF_TOP + 0.03)
    diff = [(-0.68, 0.10), (0.68, 0.10), (0.68, DIFF_TOP - 0.03), (0.62, DIFF_TOP), (-0.62, DIFF_TOP), (-0.68, DIFF_TOP - 0.03)]
    add(prism("cut_diffuser", chaikin(diff, iters=2), "z", zr - 0.6, zr + 0.25), "Trim_Black")
    # Fender vents (behind the front wheels).
    for side in (1, -1):
        o = prism(f"cut_vent{side}", fender_vent_outline(), "x", 0.90 if side > 0 else -1.2, 1.2 if side > 0 else -0.90)
        add(o, "Trim_Black")
    # Door-handle pockets.
    for side in (1, -1):
        o = prism(f"cut_handle{side}", handle_pocket_outline(), "x", 0.905 if side > 0 else -1.2, 1.2 if side > 0 else -0.905)
        add(o, "Trim_Black")

    # Panel gaps (4 mm wide). Door (side view, along x).
    gap = 0.0021
    for side in (1, -1):
        o = prism(f"gap_door{side}", thin_outline(door_gap_line(), gap), "x", 0.835 if side > 0 else -1.3, 1.3 if side > 0 else -0.835)
        add(o, "Trim_Black")
    # Hood (top view, along y) and cowl line.
    add(prism("gap_hood", thin_outline(hood_gap_line(), gap), "y", 0.64, 1.2), "Trim_Black")
    add(prism("gap_cowl", thin_outline(cowl_gap_line(), gap), "y", 0.78, 1.0), "Trim_Black")
    # Rear deck lid: sides/front on top, and a line across the tail above the lamps.
    add(prism("gap_deck", thin_outline(deck_gap_line(), gap), "y", 0.80, 1.2), "Trim_Black")
    zr2, _ = S.z_rear(0.0, 0.81)
    add(prism("gap_tail", thin_outline([(-0.62, 0.812), (0.0, 0.812), (0.62, 0.812)], gap), "z", zr2 - 0.12, zr2 + 0.1), "Trim_Black")
    # Fuel flap (left rear quarter).
    o = prism("gap_fuel", thin_outline(np.vstack([fuel_flap_outline(), fuel_flap_outline()[:1]]), gap), "x", 0.90, 1.2)
    add(o, "Trim_Black")
    # Front bumper / fender seam ahead of the front arch.
    for side in (1, -1):
        line = chaikin([(1.66, 0.50), (1.72, 0.60), (1.86, 0.665), (1.98, 0.70)], iters=2, closed=False)
        o = prism(f"gap_bumper{side}", thin_outline(line, gap), "x", 0.80 if side > 0 else -1.3, 1.3 if side > 0 else -0.80)
        add(o, "Trim_Black")

    _move_to_coll(cutters, coll)
    n0 = len(body.data.polygons)
    boolean(body, coll, "DIFFERENCE")
    log(f"details cut: {len(cutters)} cutters, {n0} -> {len(body.data.polygons)} faces")


def headlight_cutter(S, side, depth=0.07):
    """Prism along a direction tilted 28 deg outwards from +z through the headlight outline."""
    outline = headlight_outline(side)
    ang = math.radians(28) * side
    d = np.array([math.sin(ang), 0.0, math.cos(ang)])       # into-the-light direction (outwards/forwards)
    # place the outline on a plane through the lamp centre, perpendicular to d
    cx, cy = outline.mean(axis=0)
    zc, _ = S.z_front(cx, cy)
    centre = np.array([cx, cy, zc])
    pts3 = []
    for (x, y) in outline:
        p = np.array([x, y, zc])
        pts3.append(p - d * np.dot(p - centre, d))     # project onto the plane through centre, normal d
    pts3 = np.array(pts3)
    lo, hi = -depth, 0.35
    verts = [p + d * lo for p in pts3] + [p + d * hi for p in pts3]
    n = len(pts3)
    faces = [tuple(range(n))[::-1], tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    me = mesh_from_arrays(f"cut_head{side}", np.array(verts), faces, smooth=False)
    ob = new_object(f"cut_head{side}", me)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return ob


def taillight_cutters(S):
    """Rear lamp recess: slim bar across the tail plus two round pods per side."""
    obs = []
    zc, _ = S.z_rear(0.0, 0.775)
    bar = [(-0.80, 0.762), (0.80, 0.762), (0.83, 0.775), (0.80, 0.789), (-0.80, 0.789), (-0.83, 0.775)]
    obs.append(prism("cut_tailbar", chaikin(bar, iters=2), "z", zc - 0.3, zc + 0.05))
    for side in (1, -1):
        for xc in (0.62, 0.745):
            zz, _ = S.z_rear(xc * side, 0.745)
            circ = [(xc * side + 0.046 * math.cos(a), 0.748 + 0.046 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 40, endpoint=False)]
            obs.append(prism(f"cut_pod{side}{xc}", circ, "z", zz - 0.05, zz + 0.10))
    return obs


# ----------------------------------------------------------------------------------------------
# Add-on parts
# ----------------------------------------------------------------------------------------------

def _trim_root():
    return bpy.data.objects.get("Trim") or empty_at("Trim", gv(0, 0, 0))


def _box(name, centre, size, mat, rot=None):
    """Axis-aligned box (game coords) optionally rotated by a 3x3 matrix (game frame)."""
    c = np.asarray(centre, float)
    sx, sy, sz = (s / 2 for s in size)
    V = np.array([[x, y, z] for x in (-sx, sx) for y in (-sy, sy) for z in (-sz, sz)])
    if rot is not None:
        V = V @ np.asarray(rot).T
    V += c
    F = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    me = mesh_from_arrays(name, V, F, smooth=False)
    ob = new_object(name, me, materials=[mat])
    bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.to_mesh(me); bm.free()
    return ob


def _sweep(name, path, section, mat, closed_section=True, smooth=True, up=(0, 1, 0)):
    """Sweep a 2D section (list of (u, v): u along the side vector, v along up) along a 3D path (game)."""
    P = np.asarray(path, float)
    n = len(P)
    T = np.gradient(P, axis=0)
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-9)
    upv = np.asarray(up, float)
    verts = []
    for i in range(n):
        side = np.cross(T[i], upv)
        if np.linalg.norm(side) < 1e-6:
            side = np.cross(T[i], [1, 0, 0])
        side /= np.linalg.norm(side)
        u2 = np.cross(side, T[i])
        sec = section(i / max(n - 1, 1)) if callable(section) else section
        for (a, b) in sec:
            verts.append(P[i] + side * a + u2 * b)
    m = len(section(0) if callable(section) else section)
    faces = []
    jm = m if closed_section else m - 1
    for i in range(n - 1):
        for j in range(jm):
            j1 = (j + 1) % m
            faces.append((i * m + j, i * m + j1, (i + 1) * m + j1, (i + 1) * m + j))
    if closed_section:
        faces.append(tuple(range(m))[::-1])
        faces.append(tuple((n - 1) * m + j for j in range(m)))
    me = mesh_from_arrays(name, np.array(verts), faces, smooth=smooth)
    ob = new_object(name, me, materials=[mat])
    bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.to_mesh(me); bm.free()
    return ob


def hex_grille(name, outline, zfun, mat, cell=0.030, wall=0.004, depth=0.016):
    poly = np.asarray(outline)
    try:
        from matplotlib.path import Path as MPath
        inside = MPath(poly).contains_points
    except Exception:
        def inside(pts):
            res = []
            for (x, y) in pts:
                c = False
                for i in range(len(poly)):
                    x1, y1 = poly[i]; x2, y2 = poly[(i + 1) % len(poly)]
                    if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-12) + x1:
                        c = not c
                res.append(c)
            return np.array(res)
    r_out = cell / math.sqrt(3)            # hexagon circumradius (pointy-top)
    r_in = r_out - wall / math.cos(math.radians(30))
    dx = cell
    dy = 1.5 * r_out
    xmin, ymin = poly.min(axis=0)
    xmax, ymax = poly.max(axis=0)
    verts, faces = [], []
    ang = [math.radians(90 + 60 * k) for k in range(6)]
    row = 0
    y = ymin
    while y <= ymax:
        x = xmin + (dx / 2 if row % 2 else 0)
        while x <= xmax:
            corners = [(x + r_out * math.cos(a), y + r_out * math.sin(a)) for a in ang]
            if inside(np.array(corners + [(x, y)])).all():
                z0 = zfun(x, y)
                o = len(verts)
                for a in ang:
                    verts.append((x + r_out * math.cos(a), y + r_out * math.sin(a), z0))
                for a in ang:
                    verts.append((x + r_in * math.cos(a), y + r_in * math.sin(a), z0))
                for a in ang:
                    verts.append((x + r_in * math.cos(a), y + r_in * math.sin(a), z0 - depth))
                for k in range(6):
                    k1 = (k + 1) % 6
                    faces.append((o + k, o + k1, o + 6 + k1, o + 6 + k))          # front rim
                    faces.append((o + 6 + k, o + 6 + k1, o + 12 + k1, o + 12 + k))  # inner wall
            x += dx
        y += dy
        row += 1
    me = mesh_from_arrays(name, np.array(verts), faces, smooth=False)
    ob = new_object(name, me, materials=[mat])
    bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5); bm.to_mesh(me); bm.free()
    # back plate (dark) behind the cells
    return ob


def build_details(M, refs, log=print):
    ref_lower, ref_green = refs
    S = Surf([ref_lower])
    SG = Surf([ref_green])
    trim = _trim_root()
    parts = []

    # Grille and intake inserts (honeycomb) set back from the skin.
    def zfun_factory(offset):
        cache = {}

        def zf(x, y):
            key = round(x, 2)
            if key not in cache:
                z, _ = S.z_front(x, 0.34)
                cache[key] = z if z is not None else 2.2
            return cache[key] - offset
        return zf
    g = hex_grille("Grille", D_shrink(grille_outline(), 0.006), zfun_factory(0.035), M["Trim_Black"])
    parts.append(g)
    for side in (1, -1):
        parts.append(hex_grille(f"Intake{side}", D_shrink(intake_outline(side), 0.006), zfun_factory(0.03), M["Trim_Black"], cell=0.026))
    # Back plates behind grille/intakes (stop see-through into the empty nose).
    zf0, _ = S.z_front(0.0, 0.34)
    parts.append(prism("GrilleBack", D_shrink(grille_outline(), -0.004), "z", zf0 - 0.15, zf0 - 0.12))
    parts[-1].data.materials.append(M["Trim_Black"])

    # Cowl panel: black plate over the hood/windshield junction (tucks under the glass).
    xs = np.linspace(-0.70, 0.70, 29)
    zs = np.linspace(0.575, 0.692, 7)
    V, F = [], []
    for i, x in enumerate(xs):
        for j, z in enumerate(zs):
            y, _ = S.y_top(x, z)
            V.append((x, (y if y is not None else 0.88) + 0.0035, z))
    nz = len(zs)
    for i in range(len(xs) - 1):
        for j in range(nz - 1):
            F.append((i * nz + j, i * nz + j + 1, (i + 1) * nz + j + 1, (i + 1) * nz + j))
    cowl = new_object("Cowl", mesh_from_arrays("Cowl", np.array(V), F), materials=[M["Trim_Black"]])
    _orient_up(cowl)
    parts.append(cowl)

    # Wipers: blades resting along the windshield base, arms to pivots on the cowl.
    for k, (x0, x1) in enumerate(((-0.02, 0.56), (-0.60, -0.04))):
        path = []
        for x in np.linspace(x0, x1, 14):
            y, _ = SG.y_top(x, 0.585)
            path.append((x, (y if y is not None else 0.9) + 0.012, 0.585))
        parts.append(_sweep(f"WiperBlade{k}", path, [(-0.006, -0.008), (0.006, -0.008), (0.004, 0.006), (-0.004, 0.006)], M["Trim_Black"]))
        px = x0 + 0.06 if k == 0 else x1 - 0.06
        y, _ = S.y_top(px, 0.665)
        arm = [(px, (y or 0.88) + 0.008, 0.665), ((px + (x1 if k == 0 else x0)) / 2 * 0.9, (y or 0.88) + 0.02, 0.60)]
        parts.append(_sweep(f"WiperArm{k}", np.linspace(arm[0], arm[1], 6), [(-0.005, -0.004), (0.005, -0.004), (0.005, 0.004), (-0.005, 0.004)], M["Trim_Black"]))

    # Door handles: slim chrome bars in the pockets.
    for side in (1, -1):
        path = []
        for z in np.linspace(-0.44, -0.28, 10):
            p, _n = S.ray((2.0 * side, 0.79, z), (-side, 0, 0))
            if p is not None:
                path.append((p[0] - side * 0.004, 0.79, z))
        if len(path) > 2:
            parts.append(_sweep(f"Handle{side}", path, [(-0.007, -0.006), (0.007, -0.006), (0.006, 0.002), (-0.006, 0.002)], M["Chrome"], up=(side, 0, 0)))

    # Exhaust tips (quad) in the diffuser and diffuser fins.
    # Tips sit just inside the tail face, in the diffuser recess (not under the tucked-in lower bumper).
    ye = DIFF_TOP - 0.075
    for side in (1, -1):
        for xc in (0.45, 0.555):
            x = xc * side
            zr, _ = S.z_rear(x, DIFF_TOP + 0.03)
            z0 = (zr if zr is not None else -2.15) + 0.02
            from lights import _tube, _disc
            parts.append(_tube(f"ExhaustOut{side}{xc}", (x, ye, z0), (0, 0, 1), 0.046, 0.16, M["Chrome"], inward=False))
            parts.append(_tube(f"ExhaustIn{side}{xc}", (x, ye, z0), (0, 0, 1), 0.040, 0.16, M["Chrome"], inward=True))
            parts.append(_disc(f"ExhaustLip{side}{xc}", (x, ye, z0), (0, 0, -1), 0.046, 0.040, M["Chrome"]))
            parts.append(_disc(f"ExhaustCap{side}{xc}", (x, ye, z0 + 0.06), (0, 0, -1), 0.041, 0.0, M["Trim_Black"]))
    # Strakes: from the recess ceiling down to the floor line, ending at the tail face.
    for x in (0.0, -0.17, 0.17, -0.31, 0.31):
        zr, _ = S.z_rear(x, DIFF_TOP + 0.03)
        zr = zr if zr is not None else -2.15
        y0, y1 = 0.13, DIFF_TOP - 0.005
        parts.append(_box(f"Fin{x}", (x, 0.5 * (y0 + y1), zr + 0.03 + 0.13), (0.006, y1 - y0, 0.26), M["Trim_Black"]))

    # Splitter: thin black blade following the nose's lower edge.
    path = []
    for x in np.linspace(-0.80, 0.80, 33):
        z, _ = S.z_front(x, 0.175)
        if z is not None:
            path.append((x, 0.142, z + 0.012))
    if len(path) > 3:
        parts.append(_sweep("Splitter", path, [(0.0, -0.007), (0.0, 0.007), (-0.09, 0.007), (-0.09, -0.007)], M["Trim_Black"], up=(0, 1, 0)))

    # Sill trim between the arches.
    for side in (1, -1):
        path = []
        for z in np.linspace(0.90, -0.90, 30):
            p, _n = S.ray((2.0 * side, 0.19, z), (-side, 0, 0))
            if p is not None:
                path.append((p[0] + 0.004 * side, 0.19, z))
        if len(path) > 3:
            parts.append(_sweep(f"Sill{side}", path, [(-0.004, -0.032), (0.004, -0.032), (0.004, 0.012), (-0.004, 0.012)], M["Trim_Black"], up=(0, 1, 0)))

    # Chrome window surround along the DLO (on the greenhouse skin).
    import body as B
    dlo = np.asarray(B.dlo_outline())
    c = dlo.mean(axis=0)
    for side in (1, -1):
        inner, outer = [], []
        for (z, y) in np.vstack([dlo, dlo[:1]]):
            v = np.array([z, y]) - c
            v /= np.linalg.norm(v)
            pts = []
            for off in (0.003, 0.012):
                zz, yy = np.array([z, y]) + v * off
                p, n = SG.ray((2.0 * side, yy, zz), (-side, 0, 0))
                if p is None:
                    p, n = S.ray((2.0 * side, yy, zz), (-side, 0, 0))
                pts.append(None if p is None else p + n * 0.0012)
            if pts[0] is not None and pts[1] is not None:
                inner.append(pts[0]); outer.append(pts[1])
        if len(inner) > 3:
            from lights import _ribbon
            parts.append(_ribbon(f"DLOChrome{side}", inner, outer, M["Chrome"], flip=(side < 0)))

    for p in parts:
        parent_keep(p, trim)
    build_mirrors(M, S, log)
    log(f"details: {len(parts)} parts")


def _neg(x):
    return x


def _orient_up(ob):
    me = ob.data
    bm = bmesh.new(); bm.from_mesh(me)
    for f in bm.faces:
        if f.normal.z < 0:
            f.normal_flip()
    bm.to_mesh(me); bm.free()


def D_shrink(outline, d):
    P = np.asarray(outline, float)
    c = P.mean(axis=0)
    v = P - c
    n = np.linalg.norm(v, axis=1, keepdims=True)
    return c + v * (1 - d / np.maximum(n, 1e-6))


def build_mirrors(M, S, log=print):
    """Door mirrors on short stalks: lofted teardrop housing (paint) + mirror glass (chrome)."""
    for side in (1, -1):
        sfx = "L" if side > 0 else "R"
        root = empty_at(f"Mirror_{sfx}", gv(0.0, 0.0, 0.0))
        # housing: loft of superellipse sections along x (outwards)
        xs = np.linspace(0.0, 1.0, 12)
        cx0, cx1 = 0.905, 1.085
        rings = []
        for t in xs:
            x = cx0 + (cx1 - cx0) * t
            w = 0.052 * (0.55 + 0.45 * math.sin(math.pi * min(1.0, 0.25 + 0.85 * t)) ** 0.5)  # half height
            d = 0.060 * (0.6 + 0.4 * math.sin(math.pi * min(1.0, 0.2 + 0.9 * t)) ** 0.6)    # half depth (z)
            if t > 0.92:
                k = (t - 0.92) / 0.08
                w *= math.sqrt(max(1 - k * k, 0.02)); d *= math.sqrt(max(1 - k * k, 0.02))
            yc = 0.975 + 0.012 * t
            zc = 0.345 - 0.02 * t
            ring = []
            for a in np.linspace(0, 2 * math.pi, 28, endpoint=False):
                ca, sa = math.cos(a), math.sin(a)
                # teardrop: front (+z) rounder, back (-z) flatter (glass face)
                dz = d * (abs(ca) ** 0.7 * np.sign(ca)) * (1.15 if ca > 0 else 0.55)
                dy = w * (abs(sa) ** 0.8 * np.sign(sa))
                ring.append((x * side, yc + dy, zc + dz))
            rings.append(ring)
        R = np.array(rings)
        from geom import closed_loft_mesh
        me = closed_loft_mesh(f"MirrorHousing_{sfx}", R)
        ho = new_object(f"MirrorHousing_{sfx}", me, materials=[M["Paint"]])
        bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.to_mesh(me); bm.free()
        me.shade_smooth()
        parent_keep(ho, root)
        # glass on the rear face
        gl = []
        for t in np.linspace(0.12, 0.88, 10):
            x = cx0 + (cx1 - cx0) * t
            gl.append(x * side)
        verts, faces = [], []
        k = 0
        for x in gl:
            t = (abs(x) - cx0) / (cx1 - cx0)
            w = 0.052 * (0.55 + 0.45 * math.sin(math.pi * min(1.0, 0.25 + 0.85 * t)) ** 0.5) * 0.82
            yc = 0.975 + 0.012 * t
            zc = 0.345 - 0.02 * t - 0.060 * (0.6 + 0.4 * math.sin(math.pi * min(1.0, 0.2 + 0.9 * t)) ** 0.6) * 0.55 - 0.002
            verts += [(x, yc - w, zc), (x, yc + w, zc)]
        for i in range(len(gl) - 1):
            f = (2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1)
            faces.append(f if side < 0 else f[::-1])
        mg = new_object(f"MirrorGlass_{sfx}", mesh_from_arrays(f"MirrorGlass_{sfx}", np.array(verts), faces), materials=[M["Chrome"]])
        parent_keep(mg, root)
        # stalk from the door top to the housing
        p, _n = S.ray((2.0 * side, 0.90, 0.36), (-side, 0, 0))
        x0 = p[0] if p is not None else 0.87 * side
        stalk = _sweep(f"MirrorStalk_{sfx}", [(x0 - 0.01 * side, 0.905, 0.37), ((cx0 + 0.02) * side, 0.955, 0.35)],
                       [(-0.012, -0.008), (0.012, -0.008), (0.012, 0.008), (-0.012, 0.008)], M["Trim_Black"], up=(0, 1, 0))
        parent_keep(stalk, root)
