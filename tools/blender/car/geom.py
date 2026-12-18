"""Geometry helpers for the Ravelle GT build (numpy lofts, mesh construction, booleans, normals).

Everything here works in GAME coordinates (architecture §1, model space): +Y up, front = +Z, +X = the
car's left. Blender's frame is (X, Y, Z) = (x, -z, y); `g2b` converts, and the glTF exporter undoes it.
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree
from mathutils.bvhtree import BVHTree
from scipy.interpolate import PchipInterpolator, CubicSpline


# ----------------------------------------------------------------------------------------------
# Frames
# ----------------------------------------------------------------------------------------------

def g2b(P):
    P = np.asarray(P, dtype=float)
    return np.stack([P[..., 0], -P[..., 2], P[..., 1]], axis=-1)


def b2g(P):
    P = np.asarray(P, dtype=float)
    return np.stack([P[..., 0], P[..., 2], -P[..., 1]], axis=-1)


def gv(x, y, z) -> Vector:
    """Game point -> Blender Vector."""
    return Vector((x, -z, y))


# ----------------------------------------------------------------------------------------------
# 1D shaping
# ----------------------------------------------------------------------------------------------

def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def smootherstep(a, b, x):
    """C2 blend (no curvature jump at the ends: no reflection ring where a warp starts)."""
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return t * t * t * (t * (6 * t - 15) + 10)


def pchip(keys, smooth=True):
    """keys: [(t, value), ...] -> callable, clamped outside the key range.
    smooth=True: C2 cubic spline (curvature-continuous: clean reflections); False: monotone PCHIP."""
    keys = sorted(keys)
    t = np.array([k[0] for k in keys], float)
    v = np.array([k[1] for k in keys], float)
    if len(t) < 3 or not smooth:
        f = PchipInterpolator(t, v, extrapolate=False)
    else:
        f = CubicSpline(t, v, bc_type="natural", extrapolate=False)

    def ev(x):
        x = np.clip(np.asarray(x, float), t[0], t[-1])
        return f(x)
    return ev


# ----------------------------------------------------------------------------------------------
# Lofting: rails (key curves) -> Hermite cross-sections -> point grid
# ----------------------------------------------------------------------------------------------

def _norm(v, axis=-1):
    n = np.linalg.norm(v, axis=axis, keepdims=True)
    return v / np.maximum(n, 1e-9)


def loft_sections(K, segs, crease=None, mirror_ends=(True, True), tension=None):
    """Sample a family of cross-sections through key points.

    K       (ns, nk, 3) key points per station (game coords), ordered along the section.
    segs    samples per segment (len nk-1); each segment k gets segs[k] points (end point excluded,
            the very last key point appended).
    crease  bool per key: one-sided tangents there (a crisp feature line).
    mirror_ends  the first/last key lies on the x = 0 mirror plane: tangents there are reflected so the
            section meets its mirror image smoothly (and they vanish when the section collapses).
    tension per key multiplier on tangent length (default 1).
    Returns (P (ns, nv, 3), key_index (nk,)) where key_index[k] is the row of key k.
    """
    K = np.asarray(K, float)
    ns, nk, _ = K.shape
    crease = crease or [False] * nk
    tension = tension or [1.0] * nk
    # Ghost points beyond the ends.
    first_ghost = K[:, 1].copy()
    last_ghost = K[:, -2].copy()
    if mirror_ends[0]:
        first_ghost[:, 0] *= -1
    else:
        first_ghost = 2 * K[:, 0] - K[:, 1]
    if mirror_ends[1]:
        last_ghost[:, 0] *= -1
    else:
        last_ghost = 2 * K[:, -1] - K[:, -2]
    Kx = np.concatenate([first_ghost[:, None], K, last_ghost[:, None]], axis=1)  # (ns, nk+2, 3)
    d_prev = np.linalg.norm(Kx[:, 1:-1] - Kx[:, :-2], axis=-1)  # |K_k - K_{k-1}|  (ns, nk)
    d_next = np.linalg.norm(Kx[:, 2:] - Kx[:, 1:-1], axis=-1)   # |K_{k+1} - K_k|
    e_prev = _norm(Kx[:, 1:-1] - Kx[:, :-2])
    e_next = _norm(Kx[:, 2:] - Kx[:, 1:-1])
    # Bessel tangent (unit-ish): weighted average of adjacent chord directions.
    w = d_prev + d_next
    T = (e_prev * d_next[..., None] + e_next * d_prev[..., None]) / np.maximum(w, 1e-9)[..., None]
    T_in = T.copy()
    T_out = T.copy()
    for k in range(nk):
        if crease[k]:
            T_in[:, k] = e_prev[:, k]
            T_out[:, k] = e_next[:, k]
    rows = []
    key_index = []
    for k in range(nk - 1):
        n = segs[k]
        key_index.append(sum(segs[:k]))
        t = np.linspace(0.0, 1.0, n, endpoint=False)
        h00 = 2 * t**3 - 3 * t**2 + 1
        h10 = t**3 - 2 * t**2 + t
        h01 = -2 * t**3 + 3 * t**2
        h11 = t**3 - t**2
        chord = np.linalg.norm(K[:, k + 1] - K[:, k], axis=-1)[:, None, None]  # (ns,1,1)
        m0 = T_out[:, k][:, None] * chord * tension[k]
        m1 = T_in[:, k + 1][:, None] * chord * tension[k + 1]
        P = (h00[None, :, None] * K[:, k][:, None] + h10[None, :, None] * m0 +
             h01[None, :, None] * K[:, k + 1][:, None] + h11[None, :, None] * m1)
        rows.append(P)
    rows.append(K[:, -1][:, None])
    key_index.append(sum(segs))
    return np.concatenate(rows, axis=1), np.array(key_index)


def mirror_grid(P):
    """(ns, nv, 3) half grid with row 0 and row nv-1 on x = 0 -> closed full ring (ns, 2*nv-2, 3)
    going around: half (x >= 0) then the mirrored half back (x <= 0), without duplicating the seam rows."""
    M = P[:, ::-1].copy()
    M[..., 0] *= -1
    return np.concatenate([P, M[:, 1:-1]], axis=1)


# ----------------------------------------------------------------------------------------------
# Mesh construction
# ----------------------------------------------------------------------------------------------

def mesh_from_arrays(name, verts_game, faces, uvs=None, smooth=True, mat_index=None):
    """verts in game coords (n,3); faces list of index tuples; uvs per-loop list (optional)."""
    me = bpy.data.meshes.new(name)
    V = g2b(np.asarray(verts_game, float)).reshape(-1, 3)
    me.from_pydata([tuple(v) for v in V], [], [tuple(f) for f in faces])
    me.validate(clean_customdata=False)
    if uvs is not None:
        uvl = me.uv_layers.new(name="UVMap")
        uvl.data.foreach_set("uv", np.asarray(uvs, float).reshape(-1))
    if smooth:
        me.shade_smooth()
    if mat_index is not None:
        me.polygons.foreach_set("material_index", np.asarray(mat_index, np.int32))
    me.update()
    return me


def grid_faces(nu, nv, close_u=False, close_v=False, flip=False):
    faces = []
    iu = nu if close_u else nu - 1
    iv = nv if close_v else nv - 1
    for i in range(iu):
        i1 = (i + 1) % nu
        for j in range(iv):
            j1 = (j + 1) % nv
            a, b, c, d = i * nv + j, i1 * nv + j, i1 * nv + j1, i * nv + j1
            faces.append((a, d, c, b) if flip else (a, b, c, d))
    return faces


def closed_loft_mesh(name, ring, cap_start=True, cap_end=True, flip=False):
    """ring: (ns, nr, 3) closed rings (game coords). Builds a watertight tube with fan caps.
    Normals point outward when rings go counter-clockwise seen from the +s end (use flip otherwise)."""
    ns, nr, _ = ring.shape
    verts = list(ring.reshape(-1, 3))
    faces = grid_faces(ns, nr, close_v=True, flip=flip)
    if cap_start:
        c = ring[0].mean(axis=0)
        ci = len(verts)
        verts.append(c)
        for j in range(nr):
            a, b = j, (j + 1) % nr
            faces.append((ci, a, b) if flip else (ci, b, a))
    if cap_end:
        c = ring[-1].mean(axis=0)
        ci = len(verts)
        verts.append(c)
        base = (ns - 1) * nr
        for j in range(nr):
            a, b = base + j, base + (j + 1) % nr
            faces.append((ci, b, a) if flip else (ci, a, b))
    return mesh_from_arrays(name, np.array(verts), faces)


def new_object(name, mesh, parent=None, collection=None, materials=()):
    ob = bpy.data.objects.new(name, mesh)
    (collection or bpy.context.scene.collection).objects.link(ob)
    if parent is not None:
        ob.parent = parent
    for m in materials:
        mesh.materials.append(m)
    return ob


def empty_at(name, loc_blender, parent=None, size=0.1):
    """Empty with identity rotation at a world position (Blender coords), optionally parented."""
    from mathutils import Matrix
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = size
    bpy.context.scene.collection.objects.link(e)
    if parent is not None:
        e.parent = parent
    e.matrix_world = Matrix.Translation(loc_blender)
    return e


def parent_keep(child, parent):
    """Parent without moving the child in world space."""
    mw = child.matrix_world.copy()
    child.parent = parent
    child.matrix_parent_inverse.identity()
    child.matrix_world = mw


def set_material(ob, mat):
    ob.data.materials.clear()
    ob.data.materials.append(mat)
    ob.data.polygons.foreach_set("material_index", np.zeros(len(ob.data.polygons), np.int32))


def apply_all(ob):
    """Apply every modifier through the depsgraph (works headless without operator context)."""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(deps)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=deps)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return ob


def boolean(target, operand, op="DIFFERENCE", solver="MANIFOLD", remove_operand=True):
    """Boolean `target op operand` (operand: object or collection), applied. Material transfer on."""
    mod = target.modifiers.new("bool", "BOOLEAN")
    mod.operation = op
    mod.solver = solver
    if isinstance(operand, bpy.types.Collection):
        mod.operand_type = "COLLECTION"
        mod.collection = operand
    else:
        mod.object = operand
        operand.hide_render = True
        operand.hide_viewport = True
    mod.material_mode = "TRANSFER"
    apply_all(target)
    if remove_operand:
        if isinstance(operand, bpy.types.Collection):
            for o in list(operand.objects):
                me = o.data
                bpy.data.objects.remove(o)
                if me and me.users == 0:
                    bpy.data.meshes.remove(me)
            bpy.data.collections.remove(operand)
        else:
            me = operand.data
            bpy.data.objects.remove(operand)
            if me and me.users == 0:
                bpy.data.meshes.remove(me)
    return target


def is_manifold(ob) -> bool:
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    ok = all(e.is_manifold for e in bm.edges)
    bm.free()
    return ok


def join(objs, name=None):
    """Join objects into the first one (materials merged)."""
    objs = [o for o in objs if o is not None]
    if len(objs) == 1:
        return objs[0]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    with bpy.context.temp_override(active_object=objs[0], selected_editable_objects=objs, selected_objects=objs):
        bpy.ops.object.join()
    if name:
        objs[0].name = name
    return objs[0]


def prism(name, outline2d, axis, lo, hi, collection=None):
    """Closed prism: a 2D outline (list of (a, b)) extruded between lo and hi along `axis`.
    axis 'x': outline in (z, y); axis 'y': outline in (x, z); axis 'z': outline in (x, y). Game coords."""
    o = np.asarray(outline2d, float)
    n = len(o)
    verts = []
    for h in (lo, hi):
        for a, b in o:
            if axis == "x":
                verts.append((h, b, a))
            elif axis == "y":
                verts.append((a, h, b))
            else:
                verts.append((a, b, h))
    faces = [tuple(range(n))[::-1], tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    me = mesh_from_arrays(name, np.array(verts), faces, smooth=False)
    ob = new_object(name, me, collection=collection)
    # Make normals consistent and outward.
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return ob


def recalc_normals(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def rounded_rect(cx, cy, w, h, r, n=6):
    """Outline of a rounded rectangle centred at (cx, cy) (counter-clockwise)."""
    pts = []
    r = min(r, w / 2 - 1e-4, h / 2 - 1e-4)
    for (qx, qy, a0) in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n)
            pts.append((cx + qx + r * math.cos(a), cy + qy + r * math.sin(a)))
    return pts


def superellipse(cx, cy, rx, ry, p=4.0, n=64):
    pts = []
    for i in range(n):
        t = 2 * math.pi * i / n
        c, s = math.cos(t), math.sin(t)
        pts.append((cx + rx * math.copysign(abs(c) ** (2 / p), c), cy + ry * math.copysign(abs(s) ** (2 / p), s)))
    return pts


def resample_polyline(pts, step, closed=True):
    P = np.asarray(pts, float)
    if closed:
        P = np.vstack([P, P[:1]])
    seg = np.linalg.norm(np.diff(P, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    n = max(int(s[-1] / step), 8)
    t = np.linspace(0, s[-1], n, endpoint=not closed)
    out = np.stack([np.interp(t, s, P[:, k]) for k in range(P.shape[1])], axis=1)
    return out


def chaikin(pts, iters=2, closed=True):
    P = np.asarray(pts, float)
    for _ in range(iters):
        Q = []
        n = len(P)
        rng = range(n) if closed else range(n - 1)
        if not closed:
            Q.append(P[0])
        for i in rng:
            a, b = P[i], P[(i + 1) % n]
            Q.append(0.75 * a + 0.25 * b)
            Q.append(0.25 * a + 0.75 * b)
        if not closed:
            Q.append(P[-1])
        P = np.array(Q)
    return P


# ----------------------------------------------------------------------------------------------
# Smooth normals transferred from reference surfaces (keeps reflections clean after booleans)
# ----------------------------------------------------------------------------------------------

def grid_normals(P, crease_rows=()):
    """Normals of a half loft grid P (ns, nv, 3; rows 0 and nv-1 on the x = 0 plane) from averaged unit
    chords along both grid directions: free of the triangulation bias of face-averaged vertex normals
    (which shows as fingerprint ripples in reflections where the grid is sheared or anisotropic).
    Returns (N_lo, N_hi): normals using the section tangent from the row below / above; they differ
    only on crease rows. Oriented outward."""
    def unit(v):
        return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)
    ns, nv, _ = P.shape
    cs = unit(np.diff(P, axis=0))
    Ts = np.zeros_like(P)
    Ts[1:-1] = cs[1:] + cs[:-1]
    Ts[0], Ts[-1] = cs[0], cs[-1]
    cu = unit(np.diff(P, axis=1))
    Tlo = np.zeros_like(P)
    Thi = np.zeros_like(P)
    Tlo[:, 1:] = cu
    Thi[:, :-1] = cu
    Tlo[:, 0] = Thi[:, 0] = (1.0, 0.0, 0.0)        # centre rows: perpendicular to the symmetry plane
    Tlo[:, -1] = Thi[:, -1] = (-1.0, 0.0, 0.0)
    smooth = np.ones(nv, bool)
    smooth[list(crease_rows)] = False
    smooth[0] = smooth[-1] = False
    avg = Tlo[:, smooth] + Thi[:, smooth]
    Tlo[:, smooth] = avg
    Thi[:, smooth] = avg
    N_lo = unit(np.cross(Ts, Tlo))
    N_hi = unit(np.cross(Ts, Thi))
    # Points on the symmetry plane (centre rows, collapsed tips): no sideways component.
    on_plane = np.abs(P[..., 0]) < 1e-7
    for N in (N_lo, N_hi):
        N[on_plane, 0] = 0.0
    N_lo, N_hi = unit(N_lo), unit(N_hi)
    if np.nanmean(np.sum(N_lo * (P - P.reshape(-1, 3).mean(0)), axis=-1)) < 0:
        N_lo, N_hi = -N_lo, -N_hi
    return N_lo, N_hi


def set_grid_normals(ob, P, crease_rows=()):
    """Custom split normals on a solid built from half grid P (mirrored, welded, maybe capped):
    every loop whose vertex is a grid point gets the grid normal (crease rows: the side of its face).
    Loops of faces with a non-grid vertex (end caps) keep their normals. Returns loops set."""
    me = ob.data
    ns, nv, _ = P.shape
    N_lo, N_hi = grid_normals(P, crease_rows)
    kd = KDTree(ns * nv)
    for idx, p in enumerate(P.reshape(-1, 3)):
        kd.insert(p, idx)
    kd.balance()
    V = b2g(np.array([v.co for v in me.vertices]))
    vij = []
    for p in V:
        co, idx, dist = kd.find((abs(p[0]), p[1], p[2]))
        vij.append(divmod(idx, nv) + (p[0] < 0,) if dist is not None and dist < 1e-6 else None)
    me.update()
    cn = np.zeros((len(me.loops), 3))
    me.corner_normals.foreach_get("vector", cn.reshape(-1))
    crease = set(crease_rows)
    count = 0
    for poly in me.polygons:
        ids = [vij[me.loops[li].vertex_index] for li in poly.loop_indices]
        if any(v is None for v in ids):
            continue
        jm = np.mean([v[1] for v in ids])
        for li, (i, j, mir) in zip(poly.loop_indices, ids):
            n = (N_hi if (j in crease and jm > j) else N_lo)[i, j].copy()
            if mir:
                n[0] = -n[0]
            cn[li] = (n[0], -n[2], n[1])           # game -> Blender
            count += 1
    me.normals_split_custom_set([tuple(n) for n in cn])
    me.update()
    return count


class SmoothRef:
    """A reference smooth surface (Blender mesh object, smooth shaded) to sample normals from."""

    def __init__(self, ob):
        me = ob.data
        me.update()
        self.verts = np.array([ob.matrix_world @ v.co for v in me.vertices])
        self.tris = []
        self.loop_normals = []
        me.calc_loop_triangles()
        cn = np.zeros((len(me.loops), 3))
        me.corner_normals.foreach_get("vector", cn.reshape(-1))
        rot = ob.matrix_world.to_3x3()
        cn = np.array([rot @ Vector(n) for n in cn])
        tri_v, tri_n = [], []
        for lt in me.loop_triangles:
            tri_v.append(tuple(lt.vertices))
            tri_n.append([cn[l] for l in lt.loops])
        self.tri_v = np.array(tri_v)
        self.tri_n = np.array(tri_n)  # (nt, 3, 3)
        self.bvh = BVHTree.FromPolygons([tuple(v) for v in self.verts], [tuple(t) for t in self.tri_v], all_triangles=True)

    def normal_at(self, p):
        loc, nrm, idx, dist = self.bvh.find_nearest(p)
        if idx is None:
            return None, 1e9
        a, b, c = (Vector(self.verts[i]) for i in self.tri_v[idx])
        # Barycentric of loc in triangle (a, b, c).
        v0, v1, v2 = b - a, c - a, loc - a
        d00, d01, d11 = v0.dot(v0), v0.dot(v1), v1.dot(v1)
        d20, d21 = v2.dot(v0), v2.dot(v1)
        den = d00 * d11 - d01 * d01
        if abs(den) < 1e-18:
            return nrm, dist
        v = (d11 * d20 - d01 * d21) / den
        w = (d00 * d21 - d01 * d20) / den
        u = 1 - v - w
        n = self.tri_n[idx]
        out = Vector(n[0] * u + n[1] * v + n[2] * w)
        out.normalize()
        return out, dist


def transfer_normals(ob, refs, mat_names, max_dist=0.004, sharp_angle_deg=40.0):
    """Set custom split normals on `ob`: for loops of faces whose material is in mat_names and whose
    centre lies within max_dist of a reference surface, the reference's interpolated smooth normal is used
    (sampled at the loop's vertex). Other loops keep normals from 'smooth by angle'."""
    me = ob.data
    me.update()
    # Base: smooth by angle (so cut walls stay crisp).
    me.shade_smooth()
    me.set_sharp_from_angle(angle=math.radians(sharp_angle_deg))
    me.update()
    cn = np.zeros((len(me.loops), 3))
    me.corner_normals.foreach_get("vector", cn.reshape(-1))
    mw = ob.matrix_world
    names = {i: (m.name if m else "") for i, m in enumerate(me.materials)}
    count = 0
    for poly in me.polygons:
        if names.get(poly.material_index, "") not in mat_names:
            continue
        c = mw @ poly.center
        best, bd = None, max_dist
        for r in refs:
            loc, nrm, idx, dist = r.bvh.find_nearest(c)
            if idx is not None and dist < bd:
                best, bd = r, dist
        if best is None:
            continue
        for li in poly.loop_indices:
            p = mw @ me.vertices[me.loops[li].vertex_index].co
            p = p + (c - p) * 0.01          # just inside this face: picks the right side of a crease
            n, _ = best.normal_at(p)
            if n is not None:
                cn[li] = n
                count += 1
    me.normals_split_custom_set([tuple(n) for n in cn])
    me.update()
    return count
