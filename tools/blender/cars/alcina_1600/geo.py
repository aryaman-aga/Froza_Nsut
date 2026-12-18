"""Geometry helpers for the Alcina 1600 build (Task 16d). Own module: never import from tools/blender/car/.

Every function takes GAME coordinates (architecture §1/§6: +Y up, front +Z, +X = the car's left) and converts
to Blender's frame (Z up, front -Y) when it creates data: game (x, y, z) -> Blender (x, -z, y).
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


def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def interp(keys, x):
    """Monotone cubic (PCHIP) through (x, y) keys; flat outside. keys may be in any order."""
    from scipy.interpolate import PchipInterpolator
    k = sorted(keys)
    xs = np.array([a for a, _ in k], float)
    ys = np.array([b for _, b in k], float)
    x = np.asarray(x, float)
    if len(xs) == 1:
        return np.full_like(x, ys[0])
    f = PchipInterpolator(xs, ys, extrapolate=False)
    out = f(np.clip(x, xs[0], xs[-1]))
    return out


def norm(v, axis=-1):
    v = np.asarray(v, float)
    n = np.linalg.norm(v, axis=axis, keepdims=True)
    return v / np.maximum(n, 1e-12)


# ----------------------------------------------------------------------------------------------
# Mesh and object creation
# ----------------------------------------------------------------------------------------------


def mesh(name, V, F, uvs=None, smooth=True, mat_idx=None):
    """V: (n,3) GAME coords; F: list of index tuples; uvs: per-loop (sum(len(f)),2) or per-vertex (n,2)."""
    me = bpy.data.meshes.new(name)
    Vb = g2b(np.asarray(V, float).reshape(-1, 3))
    F = [tuple(int(i) for i in f) for f in F]
    me.from_pydata(Vb.tolist(), [], F)
    if uvs is not None:
        uvs = np.asarray(uvs, float)
        uvl = me.uv_layers.new(name="UVMap")
        nloops = sum(len(f) for f in F)
        if len(uvs) == len(Vb) and len(uvs) != nloops:
            idx = np.array([i for f in F for i in f], np.int64)
            uvs = uvs[idx]
        uvl.data.foreach_set("uv", uvs.reshape(-1))
    if mat_idx is not None:
        me.polygons.foreach_set("material_index", np.asarray(mat_idx, np.int32))
    me.validate(clean_customdata=False)
    if smooth:
        me.shade_smooth()
    else:
        me.shade_flat()
    me.update()
    return me


def obj(name, me, parent=None, mats=(), collection=None):
    ob = bpy.data.objects.new(name, me)
    (collection or bpy.context.scene.collection).objects.link(ob)
    for m in mats:
        me.materials.append(m)
    if parent is not None:
        ob.parent = parent
    return ob


def empty(name, loc=(0, 0, 0), parent=None, size=0.1, rot_x_deg=0.0):
    """Empty at a GAME position with the car's axes (optionally tilted about X), world-space placement."""
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = size
    bpy.context.scene.collection.objects.link(e)
    M = Matrix.Translation(gv(*loc)) @ Matrix.Rotation(math.radians(rot_x_deg), 4, "X")
    if parent is not None:
        e.parent = parent
        e.matrix_parent_inverse = parent.matrix_world.inverted()
    e.matrix_world = M
    return e


def parent_keep(child, parent):
    mw = child.matrix_world.copy()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()
    child.matrix_world = mw
    return child


def grid_faces(nu, nv, close_u=False, close_v=False, flip=False, offset=0):
    """Quads over a (nu, nv) vertex grid laid out row-major (index = i*nv + j)."""
    F = []
    iu = nu if close_u else nu - 1
    jv = nv if close_v else nv - 1
    for i in range(iu):
        i1 = (i + 1) % nu
        for j in range(jv):
            j1 = (j + 1) % nv
            a, b, c, d = i * nv + j, i1 * nv + j, i1 * nv + j1, i * nv + j1
            q = (a, d, c, b) if flip else (a, b, c, d)
            F.append(tuple(x + offset for x in q))
    return F


def grid_mesh(name, G, flip=False, close_u=False, close_v=False, uv=None, smooth=True):
    """G: (nu, nv, 3) grid of GAME points -> mesh."""
    nu, nv, _ = G.shape
    F = grid_faces(nu, nv, close_u, close_v, flip)
    uvs = None
    if uv is not None:
        uvs = np.asarray(uv, float).reshape(-1, 2)
    return mesh(name, G.reshape(-1, 3), F, uvs=uvs, smooth=smooth)


def mirror_x(V, F):
    """Mirror a half mesh to the other side (vertices with x=0 are not merged here). Returns V2, F2."""
    V = np.asarray(V, float)
    Vm = V.copy()
    Vm[:, 0] *= -1
    n = len(V)
    Fm = [tuple(i + n for i in reversed(f)) for f in F]
    return np.concatenate([V, Vm]), list(F) + Fm


def merge_close(ob, dist=1e-5):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def recalc_outside(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def is_manifold(ob) -> bool:
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    ok = all(e.is_manifold for e in bm.edges)
    bm.free()
    return ok


def apply_all(ob):
    """Apply all modifiers via the depsgraph (no operator context needed)."""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(deps)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=deps)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return ob


def boolean(target, cutter, op="DIFFERENCE", solver="EXACT", keep=False):
    mod = target.modifiers.new("bool", "BOOLEAN")
    mod.operation = op
    mod.solver = solver
    mod.object = cutter
    if hasattr(mod, "material_mode"):
        mod.material_mode = "TRANSFER"
    cutter.hide_render = True
    cutter.hide_viewport = True
    apply_all(target)
    if not keep:
        remove(cutter)
    return target


def remove(ob):
    me = ob.data if ob.type == "MESH" else None
    bpy.data.objects.remove(ob)
    if me is not None and me.users == 0:
        bpy.data.meshes.remove(me)


def join(objs, name=None):
    objs = [o for o in objs if o is not None]
    if len(objs) == 1:
        if name:
            objs[0].name = name
        return objs[0]
    with bpy.context.temp_override(active_object=objs[0], selected_editable_objects=objs, selected_objects=objs):
        bpy.ops.object.join()
    if name:
        objs[0].name = name
    return objs[0]


def set_smooth(ob, angle_deg=None):
    me = ob.data
    me.shade_smooth()
    if angle_deg is not None:
        me.set_sharp_from_angle(angle=math.radians(angle_deg))
    me.update()


def mat_index(ob, mat):
    """Index of material `mat` on ob (appended if missing)."""
    mats = ob.data.materials
    for i, m in enumerate(mats):
        if m == mat:
            return i
    mats.append(mat)
    return len(mats) - 1


def world_verts_game(ob):
    me = ob.data
    V = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get("co", V)
    V = V.reshape(-1, 3)
    M = np.array(ob.matrix_world)
    Vw = V @ M[:3, :3].T + M[:3, 3]
    return b2g(Vw)


def bake_transform(ob):
    """Bake the object's world transform into its mesh (object becomes identity, parent cleared)."""
    mw = ob.matrix_world.copy()
    ob.parent = None
    ob.data.transform(mw)
    ob.matrix_world = Matrix.Identity(4)
    ob.data.update()


# ----------------------------------------------------------------------------------------------
# Surfaces of revolution and sweeps
# ----------------------------------------------------------------------------------------------


def revolve_x(profile, n, center=(0, 0, 0), close=True, cap=False, u_repeat=1.0, v=None, phase=0.0):
    """Revolve a profile of (r, w) points about the GAME +X axis (w along +X) through `center`.
    Returns V (len(profile)*n, 3), F (quads), UV per vertex (u around, v along the profile)."""
    prof = np.asarray(profile, float)
    m = len(prof)
    th = phase + np.linspace(0, 2 * np.pi, n, endpoint=False)
    cx, cy, cz = center
    V = np.zeros((n, m, 3))
    V[:, :, 0] = cx + prof[None, :, 1]
    V[:, :, 1] = cy + prof[None, :, 0] * np.cos(th)[:, None]
    V[:, :, 2] = cz + prof[None, :, 0] * np.sin(th)[:, None]
    F = grid_faces(n, m, close_u=close, flip=False)
    if v is None:
        seg = np.linalg.norm(np.diff(prof, axis=0), axis=1)
        v = np.concatenate([[0], np.cumsum(seg)])
        v = v / max(v[-1], 1e-9)
    U = np.zeros((n, m, 2))
    U[:, :, 0] = (np.arange(n) / n * u_repeat)[:, None]
    U[:, :, 1] = np.asarray(v)[None, :]
    return V.reshape(-1, 3), F, U.reshape(-1, 2)


def revolve_mesh(name, profile, n, center=(0, 0, 0), flip=False, seam_uv=True, u_repeat=1.0, v=None, phase=0.0):
    """Like revolve_x but with a UV seam (duplicated first column) so textures wrap cleanly."""
    prof = np.asarray(profile, float)
    m = len(prof)
    th = phase + np.linspace(0, 2 * np.pi, n + 1)
    cx, cy, cz = center
    V = np.zeros((n + 1, m, 3))
    V[:, :, 0] = cx + prof[None, :, 1]
    V[:, :, 1] = cy + prof[None, :, 0] * np.cos(th)[:, None]
    V[:, :, 2] = cz + prof[None, :, 0] * np.sin(th)[:, None]
    if v is None:
        seg = np.linalg.norm(np.diff(prof, axis=0), axis=1)
        v = np.concatenate([[0], np.cumsum(seg)])
        v = v / max(v[-1], 1e-9)
    U = np.zeros((n + 1, m, 2))
    U[:, :, 0] = (np.arange(n + 1) / n * u_repeat)[:, None]
    U[:, :, 1] = np.asarray(v)[None, :]
    F = grid_faces(n + 1, m, flip=flip)
    me = mesh(name, V.reshape(-1, 3), F, uvs=U.reshape(-1, 2))
    # weld the seam positions but keep UVs split: merge by distance would merge UV seams too, so leave it.
    return me


def frames_along(P, up_hint=(0, 1, 0), closed=False):
    """Rotation-minimising frames (T, N, B) along a polyline P (n,3) in GAME coords."""
    P = np.asarray(P, float)
    n = len(P)
    T = np.zeros_like(P)
    if closed:
        T = P[(np.arange(n) + 1) % n] - P[(np.arange(n) - 1) % n]
    else:
        T[1:-1] = P[2:] - P[:-2]
        T[0] = P[1] - P[0]
        T[-1] = P[-1] - P[-2]
    T = norm(T)
    up = np.asarray(up_hint, float)
    N = np.zeros_like(P)
    B = np.zeros_like(P)
    n0 = up - T[0] * np.dot(up, T[0])
    if np.linalg.norm(n0) < 1e-6:
        alt = np.array([1.0, 0, 0]) if abs(T[0][0]) < 0.9 else np.array([0, 0, 1.0])
        n0 = alt - T[0] * np.dot(alt, T[0])
    N[0] = n0 / np.linalg.norm(n0)
    for i in range(1, n):
        v = N[i - 1] - T[i] * np.dot(N[i - 1], T[i])
        ln = np.linalg.norm(v)
        N[i] = v / ln if ln > 1e-9 else N[i - 1]
    B = np.cross(T, N)
    return T, N, B


def sweep(name, P, profile, closed=False, up_hint=(0, 1, 0), cap=True, N_override=None, smooth=True, scale=None):
    """Sweep a closed 2D profile [(a, b), ...] (a along the frame normal N, b along the binormal B) along
    polyline P (GAME coords). N_override: (n,3) normals to use instead of rotation-minimising ones.
    scale: optional per-point profile scale (n,). Returns a mesh."""
    P = np.asarray(P, float)
    T, N, B = frames_along(P, up_hint, closed)
    if N_override is not None:
        N = norm(np.asarray(N_override, float) - T * np.sum(np.asarray(N_override) * T, axis=1, keepdims=True))
        B = np.cross(T, N)
    prof = np.asarray(profile, float)
    m = len(prof)
    s = np.ones(len(P)) if scale is None else np.asarray(scale, float)
    G = P[:, None, :] + s[:, None, None] * (prof[None, :, 0:1] * N[:, None, :] + prof[None, :, 1:2] * B[:, None, :])
    n = len(P)
    V = list(G.reshape(-1, 3))
    F = grid_faces(n, m, close_u=closed, close_v=True, flip=True)
    if cap and not closed:
        c0 = len(V)
        V.append(P[0])
        c1 = len(V)
        V.append(P[-1])
        for j in range(m):
            j1 = (j + 1) % m
            F.append((c0, j, j1))
            F.append((c1, (n - 1) * m + j1, (n - 1) * m + j))
    return mesh(name, np.array(V), F, smooth=smooth)


def circle_profile(r, k=8, ry=None):
    a = np.linspace(0, 2 * np.pi, k, endpoint=False)
    return np.stack([r * np.cos(a), (ry if ry is not None else r) * np.sin(a)], axis=1)


def rounded_rect_profile(w, h, r, k=3):
    """Closed rounded rectangle (centre 0) with half-sizes w/2, h/2 and corner radius r, CCW."""
    pts = []
    cx, cy = w / 2 - r, h / 2 - r
    for (sx, sy, a0) in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        for i in range(k + 1):
            a = math.radians(a0 + 90 * i / k)
            pts.append((sx * cx + r * math.cos(a), sy * cy + r * math.sin(a)))
    return np.array(pts)


def tube(name, P, r, k=8, closed=False, cap=True, up_hint=(0, 1, 0)):
    return sweep(name, P, circle_profile(r, k), closed=closed, cap=cap, up_hint=up_hint)


def resample(P, n=None, step=None, closed=False):
    P = np.asarray(P, float)
    if closed:
        P = np.concatenate([P, P[:1]])
    seg = np.linalg.norm(np.diff(P, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    L = s[-1]
    if n is None:
        n = max(2, int(math.ceil(L / step)) + 1)
    t = np.linspace(0, L, n, endpoint=not closed) if not closed else np.linspace(0, L, n, endpoint=False)
    out = np.stack([np.interp(t, s, P[:, k]) for k in range(3)], axis=1)
    return out


def chaikin(P, iters=2, closed=False):
    P = np.asarray(P, float)
    for _ in range(iters):
        if closed:
            Q = P
            R = np.roll(P, -1, axis=0)
            A = 0.75 * Q + 0.25 * R
            B = 0.25 * Q + 0.75 * R
            P = np.stack([A, B], axis=1).reshape(-1, P.shape[1])
        else:
            Q = P[:-1]
            R = P[1:]
            A = 0.75 * Q + 0.25 * R
            B = 0.25 * Q + 0.75 * R
            mid = np.stack([A, B], axis=1).reshape(-1, P.shape[1])
            P = np.concatenate([P[:1], mid, P[-1:]])
    return P


# ----------------------------------------------------------------------------------------------
# Surface queries
# ----------------------------------------------------------------------------------------------


class Surface:
    """BVH over an object's mesh in GAME coordinates, with smooth (vertex-interpolated) normals."""

    def __init__(self, ob=None, V=None, T=None, N=None):
        if ob is not None:
            me = ob.data
            me.calc_loop_triangles()
            V = world_verts_game(ob)
            T = np.zeros(len(me.loop_triangles) * 3, np.int64)
            me.loop_triangles.foreach_get("vertices", T)
            T = T.reshape(-1, 3)
            N = None
        self.V = np.asarray(V, float)
        self.T = np.asarray(T, np.int64)
        if N is None:
            fn = np.cross(self.V[self.T[:, 1]] - self.V[self.T[:, 0]], self.V[self.T[:, 2]] - self.V[self.T[:, 0]])
            N = np.zeros_like(self.V)
            for k in range(3):
                np.add.at(N, self.T[:, k], fn)
        self.N = norm(N)
        self.bvh = BVHTree.FromPolygons(self.V.tolist(), self.T.tolist(), all_triangles=True)

    def nearest(self, p):
        loc, fn, idx, d = self.bvh.find_nearest(Vector(p))
        if idx is None:
            return None, None
        return np.array(loc), self.normal_at(np.array(loc), idx)

    def normal_at(self, p, idx):
        a, b, c = self.T[idx]
        A, B, C = self.V[a], self.V[b], self.V[c]
        v0, v1, v2 = B - A, C - A, p - A
        d00, d01, d11 = v0 @ v0, v0 @ v1, v1 @ v1
        d20, d21 = v2 @ v0, v2 @ v1
        den = d00 * d11 - d01 * d01
        if abs(den) < 1e-18:
            w = np.array([1 / 3, 1 / 3, 1 / 3])
        else:
            v = (d11 * d20 - d01 * d21) / den
            w2 = (d00 * d21 - d01 * d20) / den
            w = np.array([1 - v - w2, v, w2])
        n = w[0] * self.N[a] + w[1] * self.N[b] + w[2] * self.N[c]
        return n / max(np.linalg.norm(n), 1e-12)

    def ray(self, origin, direction, dist=10.0):
        loc, fn, idx, d = self.bvh.ray_cast(Vector(origin), Vector(direction), dist)
        if idx is None:
            return None, None
        return np.array(loc), self.normal_at(np.array(loc), idx)

    def project(self, P, offset=0.0):
        """Nearest points on the surface (and smooth normals) for points P (n,3); optional offset along N."""
        out = np.zeros((len(P), 3))
        nn = np.zeros((len(P), 3))
        for i, p in enumerate(P):
            q, n = self.nearest(p)
            out[i] = q + offset * n
            nn[i] = n
        return out, nn


def transfer_normals(ob, surf: Surface, mats=None, max_dist=0.004):
    """Custom split normals: loops of faces (with a material in `mats`, if given) whose vertex lies within
    max_dist of `surf` take surf's smooth normal; others keep the angle-based default."""
    me = ob.data
    me.update()
    mw = np.array(ob.matrix_world)
    Vb = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get("co", Vb)
    Vb = Vb.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]
    Vg = b2g(Vb)
    names = [m.name if m else "" for m in me.materials]
    # per-vertex reference normal (game) or None
    ref = {}
    loops_v = np.zeros(len(me.loops), np.int64)
    me.loops.foreach_get("vertex_index", loops_v)
    poly_mat = np.zeros(len(me.polygons), np.int64)
    me.polygons.foreach_get("material_index", poly_mat)
    cn = np.zeros((len(me.loops), 3))
    count = 0
    for poly in me.polygons:
        if mats is not None and (poly.material_index >= len(names) or names[poly.material_index] not in mats):
            continue
        for li in poly.loop_indices:
            vi = loops_v[li]
            if vi not in ref:
                loc, fn, idx, d = surf.bvh.find_nearest(Vector(Vg[vi]))
                ref[vi] = surf.normal_at(np.array(loc), idx) if (idx is not None and d <= max_dist) else None
            n = ref[vi]
            if n is not None:
                cn[li] = g2b(n)
                count += 1
    # rotate into object space (objects here are identity, but be safe)
    R = np.linalg.inv(mw[:3, :3]).T
    cn = cn @ R.T
    me.normals_split_custom_set([tuple(v) for v in cn])
    me.update()
    return count
