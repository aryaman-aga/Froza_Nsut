"""Geometry helpers for the Pica Sprint build.

Everything is computed in GAME coordinates (x = car's left, y up, z forward; metres) with numpy and
converted to Blender coordinates (x, -z, y) only when a mesh is created, so the glTF exporter (+Y up)
gives back exactly the game frame.
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree


# ----------------------------------------------------------------------------------------------
# Frames
# ----------------------------------------------------------------------------------------------

def g2b(P):
    P = np.asarray(P, float)
    return np.stack([P[..., 0], -P[..., 2], P[..., 1]], axis=-1)


def b2g(P):
    P = np.asarray(P, float)
    return np.stack([P[..., 0], P[..., 2], -P[..., 1]], axis=-1)


def gv(x, y, z) -> Vector:
    return Vector((x, -z, y))


# ----------------------------------------------------------------------------------------------
# Curves
# ----------------------------------------------------------------------------------------------

def pchip(keys):
    """Monotone cubic through (t, v) keys; clamps outside the key range."""
    from scipy.interpolate import PchipInterpolator
    k = sorted(keys)
    t = np.array([a for a, _ in k], float)
    v = np.array([b for _, b in k], float)
    if len(t) == 1:
        return lambda x: np.full(np.shape(x), v[0])
    f = PchipInterpolator(t, v, extrapolate=True)
    return lambda x: f(np.clip(np.asarray(x, float), t[0], t[-1]))


def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def hermite_sections(K, segs, crease=None, tension=None):
    """Sample piecewise cubic curves through rail points.

    K: (ns, R, D) rail points per station. segs[k]: samples in segment k->k+1. crease[k]: curve breaks
    (corner) at rail k. tension[k] scales the tangent at rail k. Returns (ns, sum(segs)+1, D) and the
    row index of every rail."""
    ns, R, D = K.shape
    crease = crease or [False] * R
    tension = tension or [1.0] * R
    d = np.linalg.norm(K[:, 1:] - K[:, :-1], axis=-1) + 1e-9          # (ns, R-1)
    # tangents at each rail, separately for the incoming and outgoing segment (chord-length scaled)
    m_out = np.zeros_like(K)
    m_in = np.zeros_like(K)
    for k in range(R):
        has_prev = k > 0 and not crease[k]
        has_next = k < R - 1 and not crease[k]
        if has_prev and has_next:
            g = (K[:, k + 1] - K[:, k - 1]) / (d[:, k - 1] + d[:, k])[:, None]
            m_out[:, k] = g * d[:, k][:, None]
            m_in[:, k] = g * d[:, k - 1][:, None]
        else:
            if k < R - 1:
                m_out[:, k] = K[:, k + 1] - K[:, k]
            if k > 0:
                m_in[:, k] = K[:, k] - K[:, k - 1]
        m_out[:, k] *= tension[k]
        m_in[:, k] *= tension[k]
    rows = []
    key_rows = [0]
    for k in range(R - 1):
        n = segs[k]
        t = np.linspace(0, 1, n, endpoint=False)[None, :, None]
        h00 = 2 * t ** 3 - 3 * t ** 2 + 1
        h10 = t ** 3 - 2 * t ** 2 + t
        h01 = -2 * t ** 3 + 3 * t ** 2
        h11 = t ** 3 - t ** 2
        P = (h00 * K[:, k][:, None] + h10 * m_out[:, k][:, None] + h01 * K[:, k + 1][:, None]
             + h11 * m_in[:, k + 1][:, None])
        rows.append(P)
        key_rows.append(key_rows[-1] + n)
    rows.append(K[:, -1][:, None])
    return np.concatenate(rows, axis=1), key_rows


def resample_polyline(pts, n=None, step=None, closed=False):
    P = np.asarray(pts, float)
    if closed:
        P = np.vstack([P, P[:1]])
    seg = np.linalg.norm(P[1:] - P[:-1], axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    if n is None:
        n = max(2, int(round(s[-1] / step)) + (0 if closed else 1))
    t = np.linspace(0, s[-1], n, endpoint=not closed)
    return np.stack([np.interp(t, s, P[:, k]) for k in range(P.shape[1])], axis=1)


def chaikin(pts, iters=2, closed=True):
    P = np.asarray(pts, float)
    for _ in range(iters):
        Q = np.roll(P, -1, axis=0) if closed else P[1:]
        A = P if closed else P[:-1]
        a = 0.75 * A + 0.25 * Q
        b = 0.25 * A + 0.75 * Q
        R = np.empty((len(a) * 2, P.shape[1]))
        R[0::2], R[1::2] = a, b
        P = R if closed else np.vstack([P[:1], R, P[-1:]])
    return P


def rounded_rect(cx, cy, w, h, r, n=6):
    pts = []
    for (sx, sy, a0) in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        ccx, ccy = cx + sx * (w / 2 - r), cy + sy * (h / 2 - r)
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n)
            pts.append((ccx + r * math.cos(a), ccy + r * math.sin(a)))
    return np.array(pts)


def superellipse(cx, cy, rx, ry, p=4.0, n=64):
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    c, s = np.cos(t), np.sin(t)
    x = np.sign(c) * np.abs(c) ** (2 / p) * rx
    y = np.sign(s) * np.abs(s) ** (2 / p) * ry
    return np.stack([cx + x, cy + y], axis=1)


def polygon_contains(poly, pts):
    """Even-odd point-in-polygon test, vectorised over pts (N, 2)."""
    poly = np.asarray(poly, float)
    pts = np.asarray(pts, float)
    x, y = pts[:, 0][:, None], pts[:, 1][:, None]
    x0, y0 = poly[:, 0][None], poly[:, 1][None]
    x1, y1 = np.roll(poly[:, 0], -1)[None], np.roll(poly[:, 1], -1)[None]
    cond = (y0 > y) != (y1 > y)
    xi = x0 + (y - y0) * (x1 - x0) / np.where(np.abs(y1 - y0) < 1e-12, 1e-12, y1 - y0)
    return (np.sum(cond & (x < xi), axis=1) % 2) == 1


# ----------------------------------------------------------------------------------------------
# Mesh building
# ----------------------------------------------------------------------------------------------

def mesh_from_arrays(name, verts_game, faces, uvs=None, smooth=True, mat_index=None, tags=None):
    """verts in game coords; faces: list of index tuples; uvs: per-loop (u, v) list in face order."""
    me = bpy.data.meshes.new(name)
    V = g2b(np.asarray(verts_game, float).reshape(-1, 3))
    me.from_pydata([tuple(v) for v in V], [], [tuple(int(i) for i in f) for f in faces])
    if uvs is not None:
        uvl = me.uv_layers.new(name="UVMap")
        uvl.data.foreach_set("uv", np.asarray(uvs, float).reshape(-1))
    if mat_index is not None:
        me.polygons.foreach_set("material_index", np.asarray(mat_index, np.int32))
    if tags is not None:
        a = me.attributes.new("region", "INT", "FACE")
        a.data.foreach_set("value", np.asarray(tags, np.int32))
    me.polygons.foreach_set("use_smooth", [smooth] * len(me.polygons))
    me.validate(clean_customdata=False)
    me.update()
    return me


def new_object(name, mesh, parent=None, materials=(), collection=None):
    ob = bpy.data.objects.new(name, mesh)
    (collection or bpy.context.scene.collection).objects.link(ob)
    for m in materials:
        mesh.materials.append(m)
    if parent is not None:
        ob.parent = parent
    return ob


def obj(name, verts_game, faces, mat, parent=None, uvs=None, smooth=True, mats=None, mat_index=None):
    """Shortcut: mesh object with one material (or several with mat_index)."""
    me = mesh_from_arrays(name, verts_game, faces, uvs=uvs, smooth=smooth, mat_index=mat_index)
    return new_object(name, me, parent=parent, materials=(mats or [mat]))


def empty_at(name, loc_game, parent=None, size=0.1, rot_x_deg=0.0):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = size
    bpy.context.scene.collection.objects.link(e)
    if parent is not None:
        e.parent = parent
        e.matrix_parent_inverse = Matrix.Identity(4)
    e.matrix_world = Matrix.Translation(gv(*loc_game)) @ Matrix.Rotation(math.radians(rot_x_deg), 4, "X")
    return e


def parent_keep(child, parent):
    mw = child.matrix_world.copy()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()
    child.matrix_world = mw


def grid_faces(nu, nv, close_u=False, close_v=False):
    """Quads of an (nu, nv) vertex grid indexed i * nv + j."""
    F = []
    iu = nu if close_u else nu - 1
    iv = nv if close_v else nv - 1
    for i in range(iu):
        i1 = (i + 1) % nu
        for j in range(iv):
            j1 = (j + 1) % nv
            F.append((i * nv + j, i1 * nv + j, i1 * nv + j1, i * nv + j1))
    return F


def tube_from_rings(name, rings, cap_start=True, cap_end=True, tags=None):
    """Closed solid from rings (ns, m, 3) game coords: quads between rings, n-gon caps."""
    R = np.asarray(rings, float)
    ns, m, _ = R.shape
    F = grid_faces(ns, m, close_v=True)
    if cap_start:
        F.append(tuple(range(m))[::-1])
    if cap_end:
        F.append(tuple((ns - 1) * m + j for j in range(m)))
    return mesh_from_arrays(name, R.reshape(-1, 3), F, tags=tags)


def weld(ob, dist=1e-5):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=dist * 0.5)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def recalc_normals(ob, inside=False):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if inside:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def flip(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()


def smooth_by_angle(ob, deg=35.0, keep=True):
    """All faces smooth; edges sharper than `deg` marked sharp (the exporter splits normals there)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    lim = math.radians(deg)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        if len(e.link_faces) == 2:
            a = e.link_faces[0].normal.angle(e.link_faces[1].normal, 0.0)
            if a > lim:
                e.smooth = False
            elif not keep:
                e.smooth = True
        else:
            e.smooth = False
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def apply_all(ob):
    bpy.context.view_layer.objects.active = ob
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    for m in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)


def boolean(target, operand, op="DIFFERENCE", solver="MANIFOLD", remove_operand=True):
    mod = target.modifiers.new("bool", "BOOLEAN")
    mod.operation = op
    mod.object = operand
    mod.solver = solver
    if solver == "EXACT":
        mod.material_mode = "TRANSFER"
    operand.hide_render = True
    operand.hide_set(True)
    apply_all(target)
    if remove_operand:
        me = operand.data
        bpy.data.objects.remove(operand)
        if me.users == 0:
            bpy.data.meshes.remove(me)
    return target


def join(objs, name=None):
    objs = [o for o in objs if o is not None]
    if len(objs) == 1:
        if name:
            objs[0].name = name
        return objs[0]
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    if name:
        ob.name = name
    return ob


def set_region(ob, value):
    me = ob.data
    a = me.attributes.get("region") or me.attributes.new("region", "INT", "FACE")
    a.data.foreach_set("value", np.full(len(me.polygons), value, np.int32))


def region_array(ob):
    me = ob.data
    a = me.attributes.get("region")
    out = np.zeros(len(me.polygons), np.int32)
    if a:
        a.data.foreach_get("value", out)
    return out


def face_centres_normals(ob):
    """Face centres and normals in GAME coordinates (object assumed at identity)."""
    me = ob.data
    n = len(me.polygons)
    c = np.zeros(n * 3)
    nn = np.zeros(n * 3)
    me.polygons.foreach_get("center", c)
    me.polygons.foreach_get("normal", nn)
    return b2g(c.reshape(-1, 3)), b2g(nn.reshape(-1, 3))


def assign_by_mask(ob, mask, mat):
    me = ob.data
    if mat.name not in [m.name for m in me.materials if m]:
        me.materials.append(mat)
    idx = [m.name if m else None for m in me.materials].index(mat.name)
    mi = np.zeros(len(me.polygons), np.int32)
    me.polygons.foreach_get("material_index", mi)
    mi[np.asarray(mask, bool)] = idx
    me.polygons.foreach_set("material_index", mi)
    me.update()


def separate_mask(ob, mask, name):
    """Move faces where mask is True into a new object (same transform). Returns it (or None)."""
    mask = np.asarray(mask, bool)
    if not mask.any():
        return None
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.faces.ensure_lookup_table()
    keep_bm = bm.copy()
    keep_bm.faces.ensure_lookup_table()
    # new object: delete the faces NOT in mask
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not mask[f.index]], context="FACES")
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in ob.data.materials:
        me.materials.append(m)
    bmesh.ops.delete(keep_bm, geom=[f for f in keep_bm.faces if mask[f.index]], context="FACES")
    keep_bm.to_mesh(ob.data)
    keep_bm.free()
    ob.data.update()
    new = bpy.data.objects.new(name, me)
    for c in ob.users_collection:
        c.objects.link(new)
    new.matrix_world = ob.matrix_world.copy()
    return new


def clean_materials(ob):
    """Drop material slots no face uses."""
    me = ob.data
    if not me.materials:
        return
    mi = np.zeros(len(me.polygons), np.int32)
    me.polygons.foreach_get("material_index", mi)
    used = sorted(set(mi.tolist()))
    mats = [me.materials[i] for i in used]
    remap = {o: n for n, o in enumerate(used)}
    me.polygons.foreach_set("material_index", np.array([remap[i] for i in mi], np.int32))
    me.materials.clear()
    for m in mats:
        me.materials.append(m)


def bvh_of(ob):
    me = ob.data
    V = [ob.matrix_world @ v.co for v in me.vertices]
    P = [tuple(p.vertices) for p in me.polygons]
    return BVHTree.FromPolygons(V, P)


def project(bvh, pts_game, direction_game, back=1.0):
    """Ray-cast points along direction (game coords) onto the BVH surface (blender coords inside).
    Each ray starts `back` metres behind the point. Returns (hits game (N,3), normals game (N,3), ok)."""
    d = Vector(g2b(direction_game).tolist()).normalized()
    H = np.zeros((len(pts_game), 3))
    N = np.zeros((len(pts_game), 3))
    ok = np.zeros(len(pts_game), bool)
    for i, p in enumerate(pts_game):
        o = Vector(g2b(p).tolist()) - d * back
        loc, nrm, _, _ = bvh.ray_cast(o, d, back * 3)
        if loc is not None:
            H[i] = b2g(np.array(loc))
            N[i] = b2g(np.array(nrm))
            ok[i] = True
    return H, N, ok


def nearest_on(bvh, pts_game):
    H = np.zeros((len(pts_game), 3))
    N = np.zeros((len(pts_game), 3))
    for i, p in enumerate(pts_game):
        loc, nrm, _, _ = bvh.find_nearest(Vector(g2b(p).tolist()))
        H[i] = b2g(np.array(loc))
        N[i] = b2g(np.array(nrm))
    return H, N


def sweep(name, path, section, up=None, closed_path=False, cap=True, normals=None):
    """Sweep a 2D section (M, 2: (a, b) along the frame's side and up axes) along a path (N, 3) game.
    `normals` (N, 3) optional per-point up vectors (e.g. surface normals). Returns mesh."""
    P = np.asarray(path, float)
    S = np.asarray(section, float)
    n = len(P)
    T = np.gradient(P, axis=0)
    if closed_path:
        T = np.roll(P, -1, 0) - np.roll(P, 1, 0)
    T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-12
    if normals is None:
        U = np.tile(np.asarray(up if up is not None else (0, 1, 0), float), (n, 1))
    else:
        U = np.asarray(normals, float)
    U = U - (U * T).sum(1, keepdims=True) * T
    U /= np.linalg.norm(U, axis=1, keepdims=True) + 1e-12
    B = np.cross(T, U)
    rings = P[:, None, :] + S[None, :, 0:1] * B[:, None, :] + S[None, :, 1:2] * U[:, None, :]
    m = len(S)
    F = grid_faces(n, m, close_u=closed_path, close_v=True)
    if cap and not closed_path:
        F.append(tuple(range(m))[::-1])
        F.append(tuple((n - 1) * m + j for j in range(m)))
    return mesh_from_arrays(name, rings.reshape(-1, 3), F)


def prism(name, outline2d, plane, lo, hi):
    """Extrude a closed 2D outline. plane 'zy': outline in (z, y), extruded along x from lo to hi;
    'xy': outline in (x, y) extruded along z; 'xz': outline (x, z) extruded along y."""
    O = np.asarray(outline2d, float)
    m = len(O)
    rings = []
    for w in (lo, hi):
        if plane == "zy":
            rings.append(np.stack([np.full(m, w), O[:, 1], O[:, 0]], 1))
        elif plane == "xy":
            rings.append(np.stack([O[:, 0], O[:, 1], np.full(m, w)], 1))
        else:
            rings.append(np.stack([O[:, 0], np.full(m, w), O[:, 1]], 1))
    me = tube_from_rings(name, np.array(rings))
    ob = new_object(name, me)
    recalc_normals(ob)
    return ob


def revolve(profile, n=48, phase=0.0):
    """Revolve a profile [(r, x)] about the game X axis. Returns verts (n, m, 3), angles.
    Angle measured in the (z, y) plane: y = r sin(phi), z = r cos(phi)."""
    P = np.asarray(profile, float)
    phi = phase + np.linspace(0, 2 * math.pi, n, endpoint=False)
    V = np.zeros((n, len(P), 3))
    V[..., 0] = P[None, :, 1]
    V[..., 1] = P[None, :, 0] * np.sin(phi)[:, None]
    V[..., 2] = P[None, :, 0] * np.cos(phi)[:, None]
    return V, phi


def transform_obj(ob, mat_game):
    """Apply a 4x4 GAME-frame transform to an object's mesh data."""
    C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))  # game -> blender
    M = C @ Matrix(mat_game) @ C.inverted()
    ob.data.transform(M)
    ob.data.update()


def mirror_x_copy(ob, name):
    """Copy mirrored across the game YZ plane (x -> -x), applied to the mesh (no negative scale)."""
    c = ob.copy()
    c.data = ob.data.copy()
    c.name = name
    for col in ob.users_collection:
        col.objects.link(c)
    c.data.transform(Matrix.Scale(-1, 4, (1, 0, 0)))
    flip(c)
    c.data.update()
    return c


def mesh_triangles(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons) if ob.type == "MESH" else 0
