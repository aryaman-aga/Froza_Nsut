"""Mesh building helpers for the road-furniture kit (Task 6b).

All coordinates here are Blender coordinates (Z up, object front = -Y, +X = object's left), metres.
The glTF exporter turns them into model space: model (x, y, z) = (bx, bz, -by).

A `MeshBuilder` collects vertices, faces, explicit UVs (metres or atlas pixels mapped through a UV
transform), material slots and smooth flags, and turns them into one Blender mesh object. Every
primitive writes real UVs, so tiling textures keep a constant texel density (metres per repeat).
"""
from __future__ import annotations

import math
import random
from typing import Callable, Iterable, Sequence

import bpy
from mathutils import Matrix, Vector

UV = Callable[[float, float], tuple[float, float]]


# ----------------------------------------------------------------------------------------------
# UV transforms: map "surface metres" (u along, v across) to texture coordinates (Blender: v up).
# ----------------------------------------------------------------------------------------------

def uv_tile(tile_u: float, tile_v: float | None = None, off: tuple[float, float] = (0.0, 0.0)) -> UV:
    """Tiling texture: `tile` metres per repeat."""
    tv = tile_v if tile_v is not None else tile_u
    return lambda u, v: (u / tile_u + off[0], v / tv + off[1])


def uv_rect(atlas: tuple[int, int], rect: tuple[float, float, float, float], u_range: tuple[float, float],
            v_range: tuple[float, float], flip_u: bool = False) -> UV:
    """Map u in u_range -> rect x0..x1 and v in v_range -> rect y1..y0 (pixel rect, y down, of an atlas W x H).
    v_range[1] (top of the surface) lands on the rect's top row."""
    W, H = atlas
    x0, y0, x1, y1 = rect
    du = (u_range[1] - u_range[0]) or 1.0
    dv = (v_range[1] - v_range[0]) or 1.0

    def f(u, v):
        tu = (u - u_range[0]) / du
        if flip_u:
            tu = 1.0 - tu
        tv = (v - v_range[0]) / dv
        px = x0 + tu * (x1 - x0)
        py = y1 - tv * (y1 - y0)
        return (px / W, 1.0 - py / H)
    return f


def uv_point(atlas: tuple[int, int], px: float, py: float) -> UV:
    """Every vertex samples one atlas pixel (flat colour swatch)."""
    W, H = atlas
    return lambda u, v: (px / W, 1.0 - py / H)


# ----------------------------------------------------------------------------------------------
# Builder
# ----------------------------------------------------------------------------------------------

class MeshBuilder:
    def __init__(self, name: str):
        self.name = name
        self.verts: list[tuple[float, float, float]] = []
        self.faces: list[tuple[int, ...]] = []
        self.face_uvs: list[list[tuple[float, float]]] = []
        self.face_mat: list[int] = []
        self.face_smooth: list[bool] = []
        self.materials: list = []
        self.xform: Matrix = Matrix.Identity(4)   # applied to vertices as they are added

    # -- bookkeeping ---------------------------------------------------------------------------
    def mat(self, material) -> int:
        if material not in self.materials:
            self.materials.append(material)
        return self.materials.index(material)

    def v(self, co) -> int:
        p = self.xform @ Vector(co)
        self.verts.append((p.x, p.y, p.z))
        return len(self.verts) - 1

    def face(self, idx: Sequence[int], uvs: Sequence[tuple[float, float]], material, smooth: bool = False):
        assert len(idx) == len(uvs) and len(idx) >= 3
        self.faces.append(tuple(idx))
        self.face_uvs.append([tuple(t) for t in uvs])
        self.face_mat.append(self.mat(material))
        self.face_smooth.append(smooth)

    def push(self, m: Matrix):
        """Compose a local transform (returns the previous one; restore with `self.xform = prev`)."""
        prev = self.xform
        self.xform = prev @ m
        return prev

    @property
    def tris(self) -> int:
        return sum(len(f) - 2 for f in self.faces)

    # -- output --------------------------------------------------------------------------------
    def build(self, parent=None, sharp_angle_deg: float = 40.0, collection=None):
        me = bpy.data.meshes.new(self.name)
        me.from_pydata(self.verts, [], self.faces)
        uvl = me.uv_layers.new(name="UVMap")
        flat = [c for f in self.face_uvs for t in f for c in t]
        uvl.data.foreach_set("uv", flat)
        for m in self.materials:
            me.materials.append(m)
        me.polygons.foreach_set("material_index", self.face_mat)
        me.polygons.foreach_set("use_smooth", self.face_smooth)
        me.validate(clean_customdata=False)
        me.update()
        try:
            me.set_sharp_from_angle(angle=math.radians(sharp_angle_deg))
        except Exception:
            pass
        ob = bpy.data.objects.new(self.name, me)
        (collection or bpy.context.scene.collection).objects.link(ob)
        if parent is not None:
            ob.parent = parent
        return ob


# ----------------------------------------------------------------------------------------------
# Primitives (all add to a MeshBuilder)
# ----------------------------------------------------------------------------------------------

def quad(b: MeshBuilder, p0, p1, p2, p3, material, uv: UV, uvs_m=None, smooth=False):
    """Quad p0..p3 (counter-clockwise seen from the front). uvs_m = surface-metre coords per corner;
    default: p0 (0,0), p1 (|p1-p0|, 0), p2 (|p1-p0|, |p2-p1|), p3 (0, |p2-p1|)."""
    P = [Vector(p) for p in (p0, p1, p2, p3)]
    if uvs_m is None:
        w = (P[1] - P[0]).length
        h = (P[2] - P[1]).length
        uvs_m = [(0, 0), (w, 0), (w, h), (0, h)]
    idx = [b.v(p) for p in P]
    b.face(idx, [uv(*t) for t in uvs_m], material, smooth)


def box(b: MeshBuilder, center, size, material, uv: UV | dict | None = None, rot_z: float = 0.0,
        faces: str = "+x-x+y-y+z-z", bevel: float = 0.0):
    """Axis-aligned box (optionally rotated about Z) with box-projected UVs in metres.
    `uv` may be a dict keyed by face name ('+x', '-y', ...) for per-face mapping (e.g. atlas rects).
    With bevel > 0, edges get a single chamfer row (keeps highlights on hard-surface props)."""
    cx, cy, cz = center
    sx, sy, sz = (s / 2 for s in size)
    R = Matrix.Rotation(rot_z, 4, "Z")
    T = Matrix.Translation((cx, cy, cz)) @ R
    prev = b.push(T)
    default = uv_tile(1.0) if uv is None or isinstance(uv, dict) else uv

    def fuv(name):
        if isinstance(uv, dict):
            return uv.get(name, default)
        return default

    if bevel <= 0:
        F = {
            "+x": ([(sx, -sy, -sz), (sx, sy, -sz), (sx, sy, sz), (sx, -sy, sz)], lambda p: (p[1] + sy, p[2] + sz)),
            "-x": ([(-sx, sy, -sz), (-sx, -sy, -sz), (-sx, -sy, sz), (-sx, sy, sz)], lambda p: (sy - p[1], p[2] + sz)),
            "+y": ([(sx, sy, -sz), (-sx, sy, -sz), (-sx, sy, sz), (sx, sy, sz)], lambda p: (sx - p[0], p[2] + sz)),
            "-y": ([(-sx, -sy, -sz), (sx, -sy, -sz), (sx, -sy, sz), (-sx, -sy, sz)], lambda p: (p[0] + sx, p[2] + sz)),
            "+z": ([(-sx, -sy, sz), (sx, -sy, sz), (sx, sy, sz), (-sx, sy, sz)], lambda p: (p[0] + sx, p[1] + sy)),
            "-z": ([(-sx, sy, -sz), (sx, sy, -sz), (sx, -sy, -sz), (-sx, -sy, -sz)], lambda p: (p[0] + sx, sy - p[1])),
        }
        for name, (pts, proj) in F.items():
            if name not in faces:
                continue
            idx = [b.v(p) for p in pts]
            f = fuv(name)
            b.face(idx, [f(*proj(p)) for p in pts], material)
    else:
        _bevel_box(b, (sx, sy, sz), bevel, material, fuv)
    b.xform = prev


def _bevel_box(b, half, r, material, fuv):
    """Chamfered box via bmesh (bevel, 1 segment), box-projected UVs per face normal."""
    import bmesh
    sx, sy, sz = half
    r = min(r, sx * 0.45, sy * 0.45, sz * 0.45)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * 2 * sx, v.co.y * 2 * sy, v.co.z * 2 * sz))
    bmesh.ops.bevel(bm, geom=list(bm.edges) + list(bm.verts), offset=r, segments=1, affect="EDGES",
                    profile=0.5, clamp_overlap=True)
    add_bmesh(b, bm, material, lambda n: fuv(_face_name(n)), (sx, sy, sz))
    bm.free()


def _face_name(n) -> str:
    ax = max(range(3), key=lambda k: abs(n[k]))
    return ("+" if n[ax] > 0 else "-") + "xyz"[ax]


def boxproj(p, n, half=(0.0, 0.0, 0.0)):
    """Box-projection surface coordinates (metres) for point p with normal n."""
    sx, sy, sz = half
    ax = max(range(3), key=lambda k: abs(n[k]))
    if ax == 0:
        return ((p[1] + sy) if n[0] > 0 else (sy - p[1]), p[2] + sz)
    if ax == 1:
        return ((sx - p[0]) if n[1] > 0 else (p[0] + sx), p[2] + sz)
    return (p[0] + sx, (p[1] + sy) if n[2] > 0 else (sy - p[1]))


def add_bmesh(b: MeshBuilder, bm, material, uv_for_normal, half=(0.0, 0.0, 0.0), smooth: bool = False):
    """Append a bmesh's faces to the builder with box-projected UVs. uv_for_normal(n) -> UV transform."""
    bm.normal_update()
    base = len(b.verts)
    bm.verts.index_update()
    for v in bm.verts:
        b.v(v.co)
    for f in bm.faces:
        n = f.normal
        uvf = uv_for_normal(n) if callable(uv_for_normal) else uv_for_normal
        idx = [base + l.vert.index for l in f.loops]
        uvs = [uvf(*boxproj(l.vert.co, n, half)) for l in f.loops]
        b.face(idx, uvs, material, smooth)


def fix_winding(b: MeshBuilder, start: int = 0, center=None):
    """Make faces added since `start` (face index) point away from `center` (convex solids only)."""
    if center is None:
        return
    c = Vector(center)
    for fi in range(start, len(b.faces)):
        f = b.faces[fi]
        P = [Vector(b.verts[i]) for i in f]
        n = (P[1] - P[0]).cross(P[2] - P[0])
        if n.length < 1e-12 and len(P) > 3:
            n = (P[2] - P[0]).cross(P[3] - P[0])
        fc = sum(P, Vector()) / len(P)
        if n.dot(fc - c) < 0:
            b.faces[fi] = tuple(reversed(f))
            b.face_uvs[fi] = list(reversed(b.face_uvs[fi]))


def cylinder(b: MeshBuilder, base, height: float, radius, material, segs: int = 12, uv: UV | None = None,
             caps: str = "both", r_top: float | None = None, axis: str = "Z", cap_uv: UV | None = None,
             smooth: bool = True, angle0: float = 0.0, arc: float = 2 * math.pi, rings: int = 1):
    """Cylinder/cone along +axis from `base`. Side UV: u = arc length (m), v = height (m).
    Caps use planar UVs (metres from the centre) through cap_uv (default = uv)."""
    uv = uv or uv_tile(1.0)
    cap_uv = cap_uv or uv
    rt = radius if r_top is None else r_top
    if axis == "Z":
        M = Matrix.Translation(base)
    elif axis == "X":
        M = Matrix.Translation(base) @ Matrix.Rotation(math.pi / 2, 4, "Y")
    elif axis == "Y":
        M = Matrix.Translation(base) @ Matrix.Rotation(-math.pi / 2, 4, "X")
    else:
        M = Matrix.Translation(base) @ axis  # a Matrix
    prev = b.push(M)
    full = abs(arc - 2 * math.pi) < 1e-6
    n = segs if full else segs + 1
    ring_ids = []
    for k in range(rings + 1):
        t = k / rings
        r = radius + (rt - radius) * t
        z = height * t
        ids = []
        for i in range(n):
            a = angle0 + arc * i / segs
            ids.append(b.v((r * math.cos(a), r * math.sin(a), z)))
        ring_ids.append((ids, r, z))
    for k in range(rings):
        (lo, r0, z0), (hi, r1, z1) = ring_ids[k], ring_ids[k + 1]
        for i in range(segs):
            j = (i + 1) % n if full else i + 1
            u0 = r0 * arc * i / segs
            u1 = r0 * arc * (i + 1) / segs
            b.face([lo[i], lo[j], hi[j], hi[i]], [uv(u0, z0), uv(u1, z0), uv(u1, z1), uv(u0, z1)], material, smooth)
    if caps in ("both", "bottom") and full:
        ids, r, z = ring_ids[0]
        pts = [Vector(b.verts[i]) for i in ids]
        b.face(list(reversed(ids)), [cap_uv(r * math.cos(angle0 + arc * i / segs) + r, r * math.sin(angle0 + arc * i / segs) + r)
                                     for i in reversed(range(n))], material, False)
    if caps in ("both", "top") and full:
        ids, r, z = ring_ids[-1]
        b.face(list(ids), [cap_uv(r * math.cos(angle0 + arc * i / segs) + r, r * math.sin(angle0 + arc * i / segs) + r)
                           for i in range(n)], material, False)
    b.xform = prev
    return ring_ids


def sweep(b: MeshBuilder, profile: Sequence[tuple[float, float]], path: Sequence, material, uv: UV,
          closed: bool = False, smooth: bool = True, frames: Sequence[Matrix] | None = None,
          caps: bool = False, cap_uv: UV | None = None, u_offset: float = 0.0, v_offsets=None, flip: bool = False):
    """Sweep a 2D profile (x = lateral, y = up, in the frame's XZ plane) along a path of 3D points.
    The frame at each path point: Z (profile y) = up, X (profile x) = side, tangent = path direction.
    A profile listed counter-clockwise as seen looking along the path (x right, y up) gets outward normals.
    UV: u = distance along the profile (m), v = distance along the path (m) (+ optional per-ring offset)."""
    path = [Vector(p) for p in path]
    nP = len(profile)
    if frames is None:
        frames = []
        for i, p in enumerate(path):
            t = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
            up = Vector((0, 0, 1))
            side = t.cross(up)
            if side.length < 1e-6:
                side = Vector((1, 0, 0))
            side.normalize()
            up = side.cross(t).normalized()
            M = Matrix.Identity(4)
            M.col[0][:3] = side
            M.col[1][:3] = t
            M.col[2][:3] = up
            M.col[3][:3] = p
            frames.append(M)
    # cumulative profile length
    plen = [0.0]
    for i in range(1, nP):
        plen.append(plen[-1] + math.dist(profile[i], profile[i - 1]))
    if closed:
        plen_close = plen[-1] + math.dist(profile[0], profile[-1])
    vlen = [0.0]
    for i in range(1, len(path)):
        vlen.append(vlen[-1] + (path[i] - path[i - 1]).length)
    rings = []
    for k, M in enumerate(frames):
        ids = []
        for (px, py) in profile:
            ids.append(b.v(M @ Vector((px, 0.0, py))))
        rings.append(ids)
    segs = nP if closed else nP - 1
    for k in range(len(path) - 1):
        a, c = rings[k], rings[k + 1]
        va = vlen[k] + (v_offsets[k] if v_offsets else 0.0)
        vc = vlen[k + 1] + (v_offsets[k + 1] if v_offsets else 0.0)
        for i in range(segs):
            j = (i + 1) % nP
            ui = plen[i] + u_offset
            uj = (plen[j] if j > 0 else (plen_close if closed else plen[j])) + u_offset
            if flip:
                b.face([a[i], a[j], c[j], c[i]], [uv(ui, va), uv(uj, va), uv(uj, vc), uv(ui, vc)], material, smooth)
            else:
                b.face([a[i], c[i], c[j], a[j]], [uv(ui, va), uv(ui, vc), uv(uj, vc), uv(uj, va)], material, smooth)
    if caps and closed:
        cu = cap_uv or uv
        first, last = (rings[0], rings[-1]) if not flip else (rings[-1], rings[0])
        b.face(list(first), [cu(px, py) for (px, py) in profile], material, False)
        b.face(list(reversed(last)), [cu(px, py) for (px, py) in reversed(profile)], material, False)
    return rings


def lathe(b: MeshBuilder, profile: Sequence[tuple[float, float]], material, uv: UV, segs: int = 16,
          center=(0, 0, 0), angle0: float = 0.0, arc: float = 2 * math.pi, smooth: bool = True):
    """Revolve (r, z) profile points about the vertical axis through `center`.
    UV: u = arc length at the profile point's radius... we use u = angle * mean radius, v = profile length."""
    full = abs(arc - 2 * math.pi) < 1e-6
    n = segs if full else segs + 1
    cx, cy, cz = center
    plen = [0.0]
    for i in range(1, len(profile)):
        plen.append(plen[-1] + math.dist(profile[i], profile[i - 1]))
    rmean = max(1e-3, sum(p[0] for p in profile) / len(profile))
    rings = []
    for (r, z) in profile:
        ids = []
        for i in range(n):
            a = angle0 + arc * i / segs
            ids.append(b.v((cx + r * math.cos(a), cy + r * math.sin(a), cz + z)))
        rings.append(ids)
    for k in range(len(profile) - 1):
        lo, hi = rings[k], rings[k + 1]
        for i in range(segs):
            j = (i + 1) % n
            u0 = rmean * arc * i / segs
            u1 = rmean * arc * (i + 1) / segs
            ids = [lo[i], lo[j], hi[j], hi[i]]
            uvs = [uv(u0, plen[k]), uv(u1, plen[k]), uv(u1, plen[k + 1]), uv(u0, plen[k + 1])]
            # collapse degenerate quads at the axis into triangles
            if profile[k][0] < 1e-6:
                ids, uvs = [lo[i], hi[j], hi[i]], [uvs[0], uvs[2], uvs[3]]
            elif profile[k + 1][0] < 1e-6:
                ids, uvs = [lo[i], lo[j], hi[i]], [uvs[0], uvs[1], uvs[3]]
            b.face(ids, uvs, material, smooth)
    return rings


def polygon_prism(b: MeshBuilder, poly: Sequence[tuple[float, float]], y0: float, y1: float, material,
                  front_uv: UV, back_uv: UV, side_uv: UV, back_material=None, side_material=None):
    """Flat plate: polygon in the XZ plane (x right, z up as seen from the front at -Y), thickness from
    y0 (front, facing -Y = model +Z) to y1 (back). Front UV takes (x, z) in metres."""
    back_material = back_material or material
    side_material = side_material or back_material
    fr = [b.v((x, y0, z)) for (x, z) in poly]
    bk = [b.v((x, y1, z)) for (x, z) in poly]
    # front faces -Y: counter-clockwise when seen from -Y means (x right, z up) CCW order
    b.face(fr, [front_uv(x, z) for (x, z) in poly], material)
    b.face(list(reversed(bk)), [back_uv(-x, z) for (x, z) in reversed(poly)], back_material)
    n = len(poly)
    acc = 0.0
    for i in range(n):
        j = (i + 1) % n
        L = math.dist(poly[i], poly[j])
        b.face([fr[j], fr[i], bk[i], bk[j]], [side_uv(acc + L, 0), side_uv(acc, 0), side_uv(acc, y1 - y0), side_uv(acc + L, y1 - y0)],
               side_material)
        acc += L


def rounded_polygon(pts: Sequence[tuple[float, float]], radius: float, segs: int = 4) -> list[tuple[float, float]]:
    """Round the corners of a convex CCW polygon."""
    out = []
    n = len(pts)
    for i in range(n):
        p = Vector((*pts[i], 0))
        a = Vector((*pts[i - 1], 0))
        c = Vector((*pts[(i + 1) % n], 0))
        da = (a - p).normalized()
        dc = (c - p).normalized()
        ang = da.angle(dc)
        d = radius / math.tan(ang / 2)
        p0 = p + da * d
        p1 = p + dc * d
        bis = (da + dc).normalized()
        center = p + bis * (radius / math.sin(ang / 2))
        a0 = math.atan2(p0.y - center.y, p0.x - center.x)
        a1 = math.atan2(p1.y - center.y, p1.x - center.x)
        da_ = a1 - a0
        while da_ > math.pi:
            da_ -= 2 * math.pi
        while da_ < -math.pi:
            da_ += 2 * math.pi
        for k in range(segs + 1):
            t = a0 + da_ * k / segs
            out.append((center.x + radius * math.cos(t), center.y + radius * math.sin(t)))
    return out


def jitter(b: MeshBuilder, start_vert: int, amount: float, seed: int = 1, axes=(1, 1, 1)):
    """Random displacement of vertices added since start_vert (hand-made look)."""
    rnd = random.Random(seed)
    for i in range(start_vert, len(b.verts)):
        x, y, z = b.verts[i]
        b.verts[i] = (x + rnd.uniform(-amount, amount) * axes[0], y + rnd.uniform(-amount, amount) * axes[1],
                      z + rnd.uniform(-amount, amount) * axes[2])
