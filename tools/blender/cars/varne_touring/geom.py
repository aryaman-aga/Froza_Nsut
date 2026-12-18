"""Geometry helpers for the Varne Touring build (own code; the Ravelle GT builder was read for ideas only).

All shapes are written in GAME coordinates (architecture §1 model space): +Y up, front = +Z, +X = the car's
left. Blender's frame is (X, Y, Z) = (x, -z, y); `g2b` converts and the glTF exporter (Y up) undoes it.
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from scipy.interpolate import CubicSpline, PchipInterpolator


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
    return Vector((x, -z, y))


# ----------------------------------------------------------------------------------------------
# 1D shaping
# ----------------------------------------------------------------------------------------------

def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def curve(keys, smooth=True):
    """keys [(t, v), ...] -> f(t) clamped to the key range. smooth: natural C2 spline, else monotone PCHIP."""
    keys = sorted(keys)
    t = np.array([k[0] for k in keys], float)
    v = np.array([k[1] for k in keys], float)
    if len(t) == 1:
        return lambda x: np.full(np.shape(x), v[0]) if np.ndim(x) else float(v[0])
    f = CubicSpline(t, v, bc_type="natural") if (smooth and len(t) >= 3) else PchipInterpolator(t, v)

    def ev(x):
        xa = np.clip(np.asarray(x, float), t[0], t[-1])
        r = f(xa)
        return r if np.ndim(x) else float(r)
    return ev


def _unit(v):
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.maximum(n, 1e-12)


# ----------------------------------------------------------------------------------------------
# Lofting
# ----------------------------------------------------------------------------------------------

def loft(K, segs, crease=None, tension=None, mirror_ends=(True, True)):
    """Cubic Hermite cross-sections through key points.

    K (ns, nk, 3): key points per station, ordered along the section (game coords).
    segs[k]: samples on the segment from key k to key k+1 (end excluded; the last key appended).
    crease[k]: one-sided tangents at key k (a crisp feature line). tension[k] scales tangents at key k.
    mirror_ends: the first / last key lies on x = 0; its ghost neighbour is mirrored so that the full
    (mirrored) section is smooth across the centre plane.
    Returns P (ns, sum(segs)+1, 3) and the row index of every key.
    """
    K = np.asarray(K, float)
    ns, nk, _ = K.shape
    crease = crease or [False] * nk
    tension = tension or [1.0] * nk
    g0 = K[:, 1].copy()
    if mirror_ends[0]:
        g0[:, 0] *= -1
    else:
        g0 = 2 * K[:, 0] - K[:, 1]
    g1 = K[:, -2].copy()
    if mirror_ends[1]:
        g1[:, 0] *= -1
    else:
        g1 = 2 * K[:, -1] - K[:, -2]
    X = np.concatenate([g0[:, None], K, g1[:, None]], axis=1)
    dp = np.linalg.norm(X[:, 1:-1] - X[:, :-2], axis=-1)
    dn = np.linalg.norm(X[:, 2:] - X[:, 1:-1], axis=-1)
    ep = _unit(X[:, 1:-1] - X[:, :-2])
    en = _unit(X[:, 2:] - X[:, 1:-1])
    T = (ep * dn[..., None] + en * dp[..., None]) / np.maximum(dp + dn, 1e-12)[..., None]
    Tin, Tout = T.copy(), T.copy()
    for k in range(nk):
        if crease[k]:
            Tin[:, k], Tout[:, k] = ep[:, k], en[:, k]
    rows, idx = [], []
    for k in range(nk - 1):
        n = segs[k]
        idx.append(sum(segs[:k]))
        t = np.linspace(0, 1, n, endpoint=False)[None, :, None]
        h00, h10, h01, h11 = 2 * t**3 - 3 * t**2 + 1, t**3 - 2 * t**2 + t, -2 * t**3 + 3 * t**2, t**3 - t**2
        ch = np.linalg.norm(K[:, k + 1] - K[:, k], axis=-1)[:, None, None]
        m0 = Tout[:, k][:, None] * ch * tension[k]
        m1 = Tin[:, k + 1][:, None] * ch * tension[k + 1]
        rows.append(h00 * K[:, k][:, None] + h10 * m0 + h01 * K[:, k + 1][:, None] + h11 * m1)
    rows.append(K[:, -1][:, None])
    idx.append(sum(segs))
    return np.concatenate(rows, axis=1), np.array(idx)


def mirror_grid(P):
    """Half grid (rows 0 and -1 on x = 0) -> closed ring per station: the half then its mirror back."""
    M = P[:, ::-1].copy()
    M[..., 0] *= -1
    return np.concatenate([P, M[:, 1:-1]], axis=1)


def grid_faces(nu, nv, close_u=False, close_v=False, flip=False):
    F = []
    for i in range(nu if close_u else nu - 1):
        i1 = (i + 1) % nu
        for j in range(nv if close_v else nv - 1):
            j1 = (j + 1) % nv
            a, b, c, d = i * nv + j, i1 * nv + j, i1 * nv + j1, i * nv + j1
            F.append((a, d, c, b) if flip else (a, b, c, d))
    return F


# ----------------------------------------------------------------------------------------------
# Meshes and objects
# ----------------------------------------------------------------------------------------------

def mesh_from_arrays(name, V, F, uvs=None, smooth=True):
    """V game coords (n, 3); F faces; uvs per loop (flattened in face order) or None."""
    me = bpy.data.meshes.new(name)
    VB = g2b(np.asarray(V, float).reshape(-1, 3))
    me.from_pydata([tuple(v) for v in VB], [], [tuple(f) for f in F])
    if uvs is not None:
        uvl = me.uv_layers.new(name="UVMap")
        uvl.data.foreach_set("uv", np.asarray(uvs, float).reshape(-1))
    me.validate(clean_customdata=False)
    if smooth:
        me.shade_smooth()
    else:
        me.shade_flat()
    me.update()
    return me


def new_object(name, me, mats=(), parent=None):
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    for m in mats:
        me.materials.append(m)
    if parent is not None:
        parent_keep(ob, parent)
    return ob


def obj(name, V, F, mat, uvs=None, smooth=True, parent=None):
    return new_object(name, mesh_from_arrays(name, V, F, uvs=uvs, smooth=smooth), [mat] if mat else [], parent)


def empty_at(name, p_game=(0, 0, 0), parent=None, size=0.05, matrix=None):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = size
    bpy.context.scene.collection.objects.link(e)
    if matrix is not None:
        e.matrix_world = matrix
    else:
        e.location = gv(*p_game)
    if parent is not None:
        parent_keep(e, parent)
    return e


def parent_keep(child, parent):
    mw = child.matrix_world.copy()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()
    child.matrix_world = mw


def set_material(ob, mat):
    ob.data.materials.clear()
    ob.data.materials.append(mat)
    if len(ob.data.polygons):
        ob.data.polygons.foreach_set("material_index", np.zeros(len(ob.data.polygons), np.int32))


def apply_all(ob):
    """Apply every modifier (evaluated mesh replaces the data)."""
    if not ob.modifiers:
        return ob
    deps = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(deps)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=deps)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return ob


def bake_transform(ob):
    """Apply the object's transform to its mesh (identity transform afterwards)."""
    ob.data.transform(ob.matrix_basis)
    ob.matrix_basis = Matrix.Identity(4)


def boolean(target, operand, op="DIFFERENCE", solver="MANIFOLD", remove=True):
    """Boolean `target op operand` (operand: object or collection). Falls back to EXACT if MANIFOLD fails."""
    is_coll = isinstance(operand, bpy.types.Collection)
    for slv in ([solver, "EXACT"] if solver != "EXACT" else ["EXACT"]):
        mod = target.modifiers.new("bool", "BOOLEAN")
        mod.operation = op
        try:
            mod.solver = slv
        except TypeError:
            mod.solver = "EXACT"
        if is_coll:
            mod.operand_type = "COLLECTION"
            mod.collection = operand
        else:
            mod.object = operand
        nb = len(target.data.polygons)
        apply_all(target)
        if len(target.data.polygons) > 0 or op == "INTERSECT":
            break
        print(f"[geom] boolean {op} with {slv} emptied the mesh ({nb} faces before); retrying", flush=True)
    if remove:
        objs = list(operand.objects) if is_coll else [operand]
        for o in objs:
            me = o.data
            bpy.data.objects.remove(o)
            if me and me.users == 0:
                bpy.data.meshes.remove(me)
        if is_coll:
            bpy.data.collections.remove(operand)
    return target


def collection_of(name, objs):
    coll = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(coll)
    for o in objs:
        for c in list(o.users_collection):
            c.objects.unlink(o)
        coll.objects.link(o)
    return coll


def join(objs, name):
    objs = [o for o in objs if o is not None]
    if not objs:
        return None
    if len(objs) == 1:
        objs[0].name = name
        return objs[0]
    bm = bmesh.new()
    mats, out_mats = {}, []
    for o in objs:
        me = o.data.copy()
        me.transform(o.matrix_world)
        remap = []
        for m in o.data.materials:
            if m is None:
                remap.append(0)
                continue
            if m.name not in mats:
                mats[m.name] = len(out_mats)
                out_mats.append(m)
            remap.append(mats[m.name])
        if remap:
            idx = np.zeros(len(me.polygons), np.int32)
            me.polygons.foreach_get("material_index", idx)
            me.polygons.foreach_set("material_index", np.array(remap, np.int32)[np.minimum(idx, len(remap) - 1)])
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    res = bpy.data.meshes.new(name)
    bm.to_mesh(res)
    bm.free()
    for m in out_mats:
        res.materials.append(m)
    parent = objs[0].parent
    for o in objs:
        me = o.data
        bpy.data.objects.remove(o)
        if me.users == 0:
            bpy.data.meshes.remove(me)
    ob = bpy.data.objects.new(name, res)
    bpy.context.scene.collection.objects.link(ob)
    if parent is not None:
        ob.parent = parent
        ob.matrix_parent_inverse = parent.matrix_world.inverted()
    return ob


def tri_count(ob):
    if ob.type != "MESH":
        return 0
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


# ----------------------------------------------------------------------------------------------
# Solids
# ----------------------------------------------------------------------------------------------

def solid_from_half(name, P, cap=False, weld=1e-6):
    """Closed solid from a half grid (stations × section rows, x >= 0, first/last row on x = 0).
    cap: close the first and last station with fans (otherwise they must collapse to a line)."""
    R = mirror_grid(P)
    ns, nr, _ = R.shape
    V = list(R.reshape(-1, 3))
    F = grid_faces(ns, nr, close_v=True)
    if cap:
        for s, flip in ((0, False), (ns - 1, True)):
            c = R[s].mean(axis=0)
            ci = len(V)
            V.append(c)
            base = s * nr
            for j in range(nr):
                a, b = base + j, base + (j + 1) % nr
                F.append((ci, a, b) if flip else (ci, b, a))
    me = mesh_from_arrays(name, np.array(V), F)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=weld)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-7)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    me.shade_smooth()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def prism(name, outline, axis, lo, hi, mat=None):
    """Extrude a closed 2D outline along a game axis.
    axis 'x': outline (z, y); 'y': outline (x, z); 'z': outline (x, y)."""
    P = np.asarray(outline, float)
    n = len(P)
    V = []
    for h in (lo, hi):
        for a, b in P:
            if axis == "x":
                V.append((h, b, a))
            elif axis == "y":
                V.append((a, h, b))
            else:
                V.append((a, b, h))
    F = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    F.append(tuple(range(n))[::-1])
    F.append(tuple(range(n, 2 * n)))
    me = mesh_from_arrays(name, np.array(V), F, smooth=False)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if mat is not None:
        me.materials.append(mat)
    return ob


def recalc_normals(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()


def lathe(name, prof, n=48, mat=None, axis="x", center=(0, 0, 0), smooth=True, close=True, phase=0.0, uv_v=None):
    """Revolve a profile [(r, a), ...] (r radius, a position along the axis) about a game axis through
    `center`. Faces point outward when the profile runs with +a for increasing r... normals are fixed by
    recalculation when `close` (watertight) else left as built. uv_v: per-profile-point v coordinate."""
    prof = np.asarray(prof, float)
    m = len(prof)
    ang = phase + np.linspace(0, 2 * math.pi, n, endpoint=False)
    V = []
    for th in ang:
        c, s = math.cos(th), math.sin(th)
        for r, a in prof:
            if axis == "x":
                V.append((center[0] + a, center[1] + r * s, center[2] + r * c))
            elif axis == "y":
                V.append((center[0] + r * c, center[1] + a, center[2] + r * s))
            else:
                V.append((center[0] + r * c, center[1] + r * s, center[2] + a))
    F = []
    uvs = []
    for i in range(n):
        i1 = (i + 1) % n
        for j in range(m - 1):
            F.append((i * m + j, i * m + j + 1, i1 * m + j + 1, i1 * m + j))
            if uv_v is not None:
                u0, u1 = i / n, (i + 1) / n
                uvs += [(u0, uv_v[j]), (u0, uv_v[j + 1]), (u1, uv_v[j + 1]), (u1, uv_v[j])]
    me = mesh_from_arrays(name, np.array(V), F, uvs=uvs if uv_v is not None else None, smooth=smooth)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-8)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if mat is not None:
        me.materials.append(mat)
    return ob


def tube(name, path, radius, n=10, mat=None, closed=False, caps=True):
    """Sweep a circle of `radius` (scalar or per point) along a polyline `path` (game coords)."""
    P = np.asarray(path, float)
    m = len(P)
    rad = np.broadcast_to(np.asarray(radius, float), (m,))
    T = np.gradient(P, axis=0)
    if closed:
        T = np.roll(P, -1, 0) - np.roll(P, 1, 0)
    T = _unit(T)
    up = np.array([0.0, 1.0, 0.0])
    V = []
    prev_n = None
    for i in range(m):
        t = T[i]
        ref = up if abs(np.dot(t, up)) < 0.9 else np.array([1.0, 0, 0])
        nrm = np.cross(t, ref) if prev_n is None else prev_n - t * np.dot(prev_n, t)
        nrm = nrm / max(np.linalg.norm(nrm), 1e-12)
        prev_n = nrm
        b = np.cross(t, nrm)
        for k in range(n):
            a = 2 * math.pi * k / n
            V.append(P[i] + rad[i] * (math.cos(a) * nrm + math.sin(a) * b))
    F = grid_faces(m, n, close_u=closed, close_v=True)
    if caps and not closed:
        F.append(tuple(range(n))[::-1])
        F.append(tuple(range((m - 1) * n, m * n)))
    me = mesh_from_arrays(name, np.array(V), F)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    recalc_normals(ob)
    if mat is not None:
        me.materials.append(mat)
    return ob


def box(name, c, size, mat=None, bevel=0.0, segs=2):
    """Axis-aligned box centred at c (game), size (sx, sy, sz); optional bevel."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector((size[0], size[2], size[1])), verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = gv(*c)
    bake_transform(ob)
    if bevel > 0:
        mod = ob.modifiers.new("bev", "BEVEL")
        mod.width = bevel
        mod.segments = segs
        mod.limit_method = "NONE"
        apply_all(ob)
    if mat is not None:
        me = ob.data
        me.materials.append(mat)
    ob.data.shade_smooth() if bevel > 0 else ob.data.shade_flat()
    return ob


# ----------------------------------------------------------------------------------------------
# 2D outlines
# ----------------------------------------------------------------------------------------------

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


def rounded_poly(corners, radius, n=6):
    """Closed polygon with each corner rounded by `radius` (scalar or per corner); counter-clockwise."""
    C = np.asarray(corners, float)
    m = len(C)
    rad = np.broadcast_to(np.asarray(radius, float), (m,))
    out = []
    for i in range(m):
        p0, p1, p2 = C[i - 1], C[i], C[(i + 1) % m]
        a = _unit(p0 - p1)
        b = _unit(p2 - p1)
        r = rad[i]
        if r <= 1e-6:
            out.append(p1)
            continue
        ang = math.acos(np.clip(np.dot(a, b), -1, 1))
        d = r / math.tan(ang / 2)
        d = min(d, 0.45 * np.linalg.norm(p0 - p1), 0.45 * np.linalg.norm(p2 - p1))
        s, e = p1 + a * d, p1 + b * d
        for k in range(n + 1):
            t = k / n
            q = (1 - t) ** 2 * s + 2 * (1 - t) * t * p1 + t * t * e
            out.append(q)
    return np.array(out)


def offset_poly(P, d):
    """Offset a closed counter-clockwise polygon outward by d (miter, fine for gentle shapes)."""
    P = np.asarray(P, float)
    n = len(P)
    out = []
    for i in range(n):
        a, b, c = P[i - 1], P[i], P[(i + 1) % n]
        e1 = _unit(b - a)
        e2 = _unit(c - b)
        n1 = np.array([e1[1], -e1[0]])
        n2 = np.array([e2[1], -e2[0]])
        m = _unit(n1 + n2)
        cs = max(np.dot(m, n1), 0.3)
        out.append(b + m * d / cs)
    return np.array(out)


def poly_area(P):
    P = np.asarray(P, float)
    x, y = P[:, 0], P[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))


def ccw(P):
    P = np.asarray(P, float)
    return P if poly_area(P) > 0 else P[::-1]


def resample(P, n, closed=True):
    P = np.asarray(P, float)
    Q = np.vstack([P, P[:1]]) if closed else P
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(Q, axis=0), axis=1))]
    t = np.linspace(0, d[-1], n, endpoint=not closed)
    return np.stack([np.interp(t, d, Q[:, k]) for k in range(Q.shape[1])], 1)


# ----------------------------------------------------------------------------------------------
# Clipping a mesh by a convex 2D outline (exact edges via bisect)
# ----------------------------------------------------------------------------------------------

def _axes(axis):
    # game axis -> (index of 2D 'a', index of 2D 'b', projection index) in game coords
    return {"x": (2, 1, 0), "y": (0, 2, 1), "z": (0, 1, 2)}[axis]


def clip_convex(ob, outline, axis, keep="inside"):
    """Cut ob's mesh along the edges of a convex 2D outline (projected along `axis`) and keep the faces
    inside (or outside) it. Works on open surfaces. Returns ob."""
    P = ccw(outline)
    ia, ib, ip = _axes(axis)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    n = len(P)
    for i in range(n):
        a, b = P[i], P[(i + 1) % n]
        e = b - a
        if np.linalg.norm(e) < 1e-9:
            continue
        nrm2 = np.array([e[1], -e[0]]) / np.linalg.norm(e)   # outward for a ccw polygon
        co = np.zeros(3)
        no = np.zeros(3)
        co[ia], co[ib] = a
        no[ia], no[ib] = nrm2
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        res = bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-7, plane_co=Vector(g2b(co)), plane_no=Vector(g2b(no)),
                                     clear_outer=(keep == "inside"), clear_inner=False)
        del res
    if keep == "outside":
        kill = []
        for f in bm.faces:
            c = np.asarray(b2g(np.array(f.calc_center_median())), float)
            q = np.array([c[ia], c[ib]])
            inside = True
            for i in range(n):
                a, b = P[i], P[(i + 1) % n]
                e = b - a
                if (q[0] - a[0]) * e[1] - (q[1] - a[1]) * e[0] > 1e-7:
                    inside = False
                    break
            if inside:
                kill.append(f)
        bmesh.ops.delete(bm, geom=kill, context="FACES")
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()
    return ob


def point_in_poly(q, P):
    """Even-odd test, q (2,), P (n, 2)."""
    x, y = q
    inside = False
    n = len(P)
    j = n - 1
    for i in range(n):
        xi, yi = P[i]
        xj, yj = P[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-30) + xi:
            inside = not inside
        j = i
    return inside


# ----------------------------------------------------------------------------------------------
# Smooth reference surfaces (normals after booleans, projection of details onto the body)
# ----------------------------------------------------------------------------------------------

class SmoothRef:
    """Nearest point + interpolated smooth normal on a reference mesh (game coords)."""

    def __init__(self, ob):
        me = ob.data
        me.calc_loop_triangles()
        V = np.zeros((len(me.vertices), 3))
        me.vertices.foreach_get("co", V.ravel())
        Nv = np.zeros((len(me.vertices), 3))
        me.vertices.foreach_get("normal", Nv.ravel())
        mw = np.array(ob.matrix_world)
        R = mw[:3, :3]
        V = V @ R.T + mw[:3, 3]
        Nv = _unit(Nv @ np.linalg.inv(R))
        tris = np.zeros((len(me.loop_triangles), 3), np.int64)
        me.loop_triangles.foreach_get("vertices", tris.ravel())
        self.V, self.N, self.T = V, Nv, tris
        self.bvh = BVHTree.FromPolygons([tuple(v) for v in V], [tuple(t) for t in tris])

    def nearest(self, pb):
        """pb: Blender-space point -> (point, smooth normal (Blender), distance) or None."""
        loc, nrm, idx, d = self.bvh.find_nearest(pb)
        if idx is None:
            return None
        a, b, c = self.V[self.T[idx]]
        p = np.array(loc)
        v0, v1, v2 = b - a, c - a, p - a
        d00, d01, d11 = v0 @ v0, v0 @ v1, v1 @ v1
        d20, d21 = v2 @ v0, v2 @ v1
        den = d00 * d11 - d01 * d01
        if abs(den) < 1e-18:
            w = np.array([1 / 3, 1 / 3, 1 / 3])
        else:
            v = (d11 * d20 - d01 * d21) / den
            w_ = (d00 * d21 - d01 * d20) / den
            w = np.array([1 - v - w_, v, w_])
        w = np.clip(w, 0, 1)
        w /= w.sum()
        n = w @ self.N[self.T[idx]]
        n /= max(np.linalg.norm(n), 1e-12)
        return p, n, d

    def ray(self, origin_b, dir_b, dist=10.0):
        loc, nrm, idx, d = self.bvh.ray_cast(Vector(origin_b), Vector(dir_b), dist)
        return (np.array(loc), np.array(nrm), d) if idx is not None else None


def transfer_normals(ob, refs, mat_names, max_dist=0.004, max_angle=35.0):
    """Custom split normals from the nearest smooth reference for loops of faces using `mat_names`,
    when the face lies on the reference (within max_dist) and its normal agrees (within max_angle)."""
    me = ob.data
    me.calc_loop_triangles()
    names = [m.name if m else "" for m in me.materials]
    want = {i for i, n in enumerate(names) if n in mat_names}
    cos_lim = math.cos(math.radians(max_angle))
    nl = len(me.loops)
    loop_n = np.zeros((nl, 3))
    me.corner_normals.foreach_get("vector", loop_n.ravel()) if hasattr(me, "corner_normals") else None
    if not loop_n.any():
        for p in me.polygons:
            for li in p.loop_indices:
                loop_n[li] = p.normal
    V = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get("co", V.ravel())
    lv = np.zeros(nl, np.int64)
    me.loops.foreach_get("vertex_index", lv)
    cache = {}
    changed = 0
    for p in me.polygons:
        if p.material_index not in want:
            continue
        fn = np.array(p.normal)
        for li in p.loop_indices:
            vi = lv[li]
            if vi not in cache:
                best = None
                for r in refs:
                    h = r.nearest(Vector(V[vi]))
                    if h and (best is None or h[2] < best[2]):
                        best = h
                cache[vi] = best
            h = cache[vi]
            if h is None or h[2] > max_dist:
                continue
            if float(h[1] @ fn) < cos_lim:
                continue
            loop_n[li] = h[1]
            changed += 1
    me.normals_split_custom_set([tuple(n) for n in loop_n])
    me.update()
    return changed


def project_points(ref: SmoothRef, pts_game, axis_dir_game, offset=0.0, max_dist=3.0):
    """Project game points onto the reference along a direction (both ways); return projected game points
    pushed `offset` along the smooth normal, plus normals (game)."""
    out, nout = [], []
    dg = np.asarray(axis_dir_game, float)
    db = g2b(dg)
    for p in np.asarray(pts_game, float):
        pb = g2b(p)
        hit = ref.ray(pb - db * max_dist, db, 2 * max_dist)
        if hit is None:
            h = ref.nearest(Vector(pb))
            q = h[0]
        else:
            q = hit[0]
        h = ref.nearest(Vector(q))
        n = h[1] if h else np.array(-db)
        qg = b2g(q + n * offset)
        out.append(qg)
        nout.append(b2g(n))
    return np.array(out), np.array(nout)


def ribbon_on_surface(name, ref, pts_game, width, axis_dir_game, mat, offset=0.0008, closed=False, parent=None):
    """A flat ribbon following a projected polyline on the body (panel lines, trims)."""
    P, N = project_points(ref, pts_game, axis_dir_game, offset)
    m = len(P)
    T = np.gradient(P, axis=0) if not closed else (np.roll(P, -1, 0) - np.roll(P, 1, 0))
    T = _unit(T)
    S = _unit(np.cross(N, T))
    w = np.broadcast_to(np.asarray(width, float), (m,))
    V = np.concatenate([P - S * w[:, None] / 2, P + S * w[:, None] / 2])
    F = []
    rng = range(m) if closed else range(m - 1)
    for i in rng:
        j = (i + 1) % m
        F.append((i, j, m + j, m + i))
    ob = obj(name, V, F, mat, parent=parent)
    # Faces should look along the surface normal.
    me = ob.data
    if len(me.polygons):
        fn = np.array(me.polygons[0].normal)
        if float(fn @ g2b(N[0])) < 0:
            bm = bmesh.new()
            bm.from_mesh(me)
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
            bm.to_mesh(me)
            bm.free()
    return ob
