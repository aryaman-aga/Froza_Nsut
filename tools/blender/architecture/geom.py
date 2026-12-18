"""Geometry toolkit for the architecture kit: a mesh builder with per-face materials, UVs and
corner colours, plus primitives (boxes, beams, prisms, lathes, walls with openings).

Blender frame (docs/architecture.md section 1): Z up, the model's front faces -Y, +X is the model's
left, metres. Faces are given counter-clockwise seen from outside; pass `out=` (an outward hint) and
the builder flips the winding when needed, so callers never have to think about it.

UV modes
  box   : planar projection in the face's own frame: U along the horizontal tangent, V up the face
          (up-slope on roofs), divided by the material's tile size (metres per texture repeat).
  rect  : the face's bounding rectangle in its own frame maps onto an atlas rectangle (u0, v0, u1, v1).
  uv    : explicit per-corner UVs.

Corner colours multiply the base colour (glTF COLOR_0, linear). They carry the per-building tint
(white/cream plaster, shutter paint) and weathering that must not repeat with the texture tiles:
grime near the ground, a low-frequency world-space mottling, and streaks under window sills.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import bpy
from mathutils import Vector

# Metres per texture repeat for box-mapped materials (photo scan sizes, see textures.PHOTO).
TILE = {
    "Plaster": 2.0, "Timber": 1.6, "TimberWeathered": 2.0, "Stone": 2.0, "StoneBlock": 1.7,
    "RoofShingle": 3.0, "RoofSlate": 1.5, "Concrete": 2.3, "Copper": 2.0,
    "Metal": 1.0, "MetalDark": 1.0, "Water": 4.0, "Hull": 1.0, "Canvas": 1.0, "Glass": 1.0,
}


def V(*a) -> Vector:
    return Vector(a[0]) if len(a) == 1 else Vector(a)


def _hash3(ix: int, iy: int, iz: int, seed: int) -> float:
    h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 974634511) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFF) / 65535.0


def vnoise(p: Vector, scale: float, seed: int = 0) -> float:
    """Smooth 3D value noise in [0, 1]."""
    x, y, z = p.x / scale, p.y / scale, p.z / scale
    ix, iy, iz = math.floor(x), math.floor(y), math.floor(z)
    fx, fy, fz = x - ix, y - iy, z - iz
    sx, sy, sz = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy), fz * fz * (3 - 2 * fz)
    acc = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (sx if dx else 1 - sx) * (sy if dy else 1 - sy) * (sz if dz else 1 - sz)
                acc += w * _hash3(ix + dx, iy + dy, iz + dz, seed)
    return acc


def smoothstep(a: float, b: float, x: float) -> float:
    t = min(max((x - a) / (b - a), 0.0), 1.0)
    return t * t * (3 - 2 * t)


def face_frame(n: Vector):
    """(tangent U, tangent V) for planar UVs: U horizontal, V up (or +Y on horizontal faces)."""
    if abs(n.z) > 0.999:
        return V(1, 0, 0), V(0, 1, 0) if n.z > 0 else V(0, -1, 0)
    u = V(0, 0, 1).cross(n).normalized()
    v = n.cross(u).normalized()
    return u, v


def newell(pts) -> Vector:
    n = Vector((0.0, 0.0, 0.0))
    for i, p in enumerate(pts):
        q = pts[(i + 1) % len(pts)]
        n.x += (p.y - q.y) * (p.z + q.z)
        n.y += (p.z - q.z) * (p.x + q.x)
        n.z += (p.x - q.x) * (p.y + q.y)
    return n


@dataclass
class Face:
    pts: list
    mat: str
    uvs: list
    cols: list
    smooth: bool = False


@dataclass
class Weather:
    """World-space weathering applied to corner colours of the listed materials."""
    ground_dark: float = 0.22       # darkening at z = 0 (splash zone), fades out by `ground_h`
    ground_h: float = 1.1
    mottle: float = 0.10            # low-frequency +- variation
    mottle_scale: float = 3.5
    seed: int = 1
    mats: tuple = ("Plaster", "Stone", "StoneBlock", "Timber", "TimberWeathered", "Concrete", "RoofShingle", "RoofSlate", "Copper")


class MB:
    """Mesh builder: collect faces, then `build(name)` creates one Blender mesh object."""

    def __init__(self, weather: Weather | None = None):
        self.faces: list[Face] = []
        self.weather = weather or Weather()
        self.tint = (1.0, 1.0, 1.0)

    # -- faces ---------------------------------------------------------------------------------
    def face(self, pts, mat, out=None, uv="box", rect=None, uvs=None, tile=None, rot=0.0, uvoff=(0.0, 0.0),
             tint=None, cols=None, smooth=False, flip_u=False):
        pts = [V(p) for p in pts]
        keep = [i for i in range(len(pts)) if (pts[i] - pts[i - 1]).length > 1e-7]
        if len(keep) < len(pts):
            pts = [pts[i] for i in keep]
            uvs = [uvs[i] for i in keep] if uvs is not None else None
            cols = [cols[i] for i in keep] if cols is not None else None
        if len(pts) < 3:
            return None
        n = newell(pts)
        if n.length < 1e-9:
            return None
        if out is not None and n.dot(V(out)) < 0:
            pts.reverse()
            if uvs is not None:
                uvs = list(reversed(uvs))
            if cols is not None:
                cols = list(reversed(cols))
            n = -n
        n.normalize()
        if uvs is None:
            tu, tv = face_frame(n)
            if rot:
                c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))
                tu, tv = tu * c + tv * s, tv * c - tu * s
            if uv == "rect":
                us = [p.dot(tu) for p in pts]
                vs = [p.dot(tv) for p in pts]
                u0, u1, v0, v1 = min(us), max(us), min(vs), max(vs)
                a0, b0, a1, b1 = rect
                uvs = []
                for uu, vv in zip(us, vs):
                    fu = (uu - u0) / max(u1 - u0, 1e-9)
                    if flip_u:
                        fu = 1.0 - fu
                    fv = (vv - v0) / max(v1 - v0, 1e-9)
                    uvs.append((a0 + (a1 - a0) * fu, b0 + (b1 - b0) * fv))
            else:
                t = tile or TILE.get(mat, 1.0)
                uvs = [(p.dot(tu) / t + uvoff[0], p.dot(tv) / t + uvoff[1]) for p in pts]
        tint = tint or self.tint
        if cols is None:
            cols = [tint] * len(pts)
        f = Face(pts, mat, list(uvs), [tuple(c) for c in cols], smooth)
        self.faces.append(f)
        return f

    def quad_rect(self, o, u, v, w, h, mat, out, **kw):
        """Rectangle from corner o spanning w along u and h along v."""
        o, u, v = V(o), V(u).normalized(), V(v).normalized()
        return self.face([o, o + u * w, o + u * w + v * h, o + v * h], mat, out=out, **kw)

    # -- solids ----------------------------------------------------------------------------------
    def box(self, mn, mx, mat, skip=(), **kw):
        """Axis-aligned box. skip: subset of {'-x','+x','-y','+y','-z','+z'}."""
        x0, y0, z0 = mn
        x1, y1, z1 = mx
        P = lambda a, b, c: V(a, b, c)  # noqa: E731
        sides = {
            "-x": ([P(x0, y0, z0), P(x0, y1, z0), P(x0, y1, z1), P(x0, y0, z1)], (-1, 0, 0)),
            "+x": ([P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1)], (1, 0, 0)),
            "-y": ([P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1)], (0, -1, 0)),
            "+y": ([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], (0, 1, 0)),
            "-z": ([P(x0, y0, z0), P(x1, y0, z0), P(x1, y1, z0), P(x0, y1, z0)], (0, 0, -1)),
            "+z": ([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], (0, 0, 1)),
        }
        mats = kw.pop("mats", {})
        for k, (pts, out) in sides.items():
            if k in skip:
                continue
            self.face(pts, mats.get(k, mat), out=out, **kw)

    def obox(self, c, ax, ay, az, hx, hy, hz, mat, skip=(), **kw):
        """Oriented box: centre c, unit axes ax/ay/az, half sizes."""
        c, ax, ay, az = V(c), V(ax).normalized(), V(ay).normalized(), V(az).normalized()
        corners = {}
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    corners[(sx, sy, sz)] = c + ax * (hx * sx) + ay * (hy * sy) + az * (hz * sz)
        defs = {
            "-x": ((-1, -1, -1), (-1, 1, -1), (-1, 1, 1), (-1, -1, 1)),
            "+x": ((1, -1, -1), (1, 1, -1), (1, 1, 1), (1, -1, 1)),
            "-y": ((-1, -1, -1), (1, -1, -1), (1, -1, 1), (-1, -1, 1)),
            "+y": ((-1, 1, -1), (1, 1, -1), (1, 1, 1), (-1, 1, 1)),
            "-z": ((-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1)),
            "+z": ((-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)),
        }
        outs = {"-x": -ax, "+x": ax, "-y": -ay, "+y": ay, "-z": -az, "+z": az}
        mats = kw.pop("mats", {})
        for k, idx in defs.items():
            if k in skip:
                continue
            self.face([corners[i] for i in idx], mats.get(k, mat), out=outs[k], **kw)

    def beam(self, a, b, w, h, mat, up=(0, 0, 1), skip_ends=False, **kw):
        """Rectangular beam from point a to b, width w (horizontal), height h (along `up`)."""
        a, b = V(a), V(b)
        d = b - a
        L = d.length
        ax = d / L
        up = V(up)
        side = ax.cross(up)
        if side.length < 1e-6:
            side = ax.cross(V(1, 0, 0))
        side.normalize()
        upv = side.cross(ax).normalized()
        skip = ("-x", "+x") if skip_ends else ()
        self.obox((a + b) / 2, ax, side, upv, L / 2, w / 2, h / 2, mat, skip=skip, **kw)

    def prism(self, poly, z0, z1, mat, top=True, bottom=False, top_mat=None, **kw):
        """Vertical extrusion of a CCW (seen from +Z) polygon [(x, y), ...]."""
        n = len(poly)
        for i in range(n):
            (xa, ya), (xb, yb) = poly[i], poly[(i + 1) % n]
            mid = V((xa + xb) / 2, (ya + yb) / 2, 0)
            outv = V(yb - ya, -(xb - xa), 0)
            self.face([V(xa, ya, z0), V(xb, yb, z0), V(xb, yb, z1), V(xa, ya, z1)], mat, out=outv, **kw)
        if top:
            self.face([V(x, y, z1) for x, y in poly], top_mat or mat, out=(0, 0, 1), **kw)
        if bottom:
            self.face([V(x, y, z0) for x, y in poly], mat, out=(0, 0, -1), **kw)

    def cylinder(self, c, r, h, mat, seg=8, axis=(0, 0, 1), caps=(True, True), smooth=True, r2=None, **kw):
        """Cylinder (or cone frustum with r2) from c along axis for length h."""
        c, axis = V(c), V(axis).normalized()
        t1 = axis.orthogonal().normalized()
        t2 = axis.cross(t1).normalized()
        r2 = r if r2 is None else r2
        ring0 = [c + (t1 * math.cos(2 * math.pi * i / seg) + t2 * math.sin(2 * math.pi * i / seg)) * r for i in range(seg)]
        top = c + axis * h
        ring1 = [top + (t1 * math.cos(2 * math.pi * i / seg) + t2 * math.sin(2 * math.pi * i / seg)) * r2 for i in range(seg)]
        circ = 2 * math.pi * max(r, r2)
        t = kw.pop("tile", None) or TILE.get(mat, 1.0)
        for i in range(seg):
            j = (i + 1) % seg
            u0, u1 = circ * i / seg / t, circ * (i + 1) / seg / t
            mid = (ring0[i] + ring0[j]) / 2 - c
            self.face([ring0[i], ring0[j], ring1[j], ring1[i]], mat, out=mid, uvs=[(u0, 0), (u1, 0), (u1, h / t), (u0, h / t)], smooth=smooth, **kw)
        if caps[0] and r > 1e-4:
            self.face(list(reversed(ring0)), mat, out=-axis, **kw)
        if caps[1] and r2 > 1e-4:
            self.face(ring1, mat, out=axis, **kw)

    def lathe(self, profile, mat, seg=16, c=(0, 0, 0), smooth=True, tile_u=None, **kw):
        """Surface of revolution about +Z through c. profile: [(radius, z), ...] bottom to top."""
        c = V(c)
        t = kw.pop("tile", None) or TILE.get(mat, 1.0)
        rings = []
        for r, z in profile:
            rings.append([c + V(r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg), z) for i in range(seg + 1)])
        # V coordinate: accumulated profile length
        vs = [0.0]
        for k in range(1, len(profile)):
            (ra, za), (rb, zb) = profile[k - 1], profile[k]
            vs.append(vs[-1] + math.hypot(rb - ra, zb - za))
        ucount = tile_u or max(1, round(2 * math.pi * max(r for r, _ in profile) / t))
        for k in range(len(profile) - 1):
            for i in range(seg):
                a, b = rings[k][i], rings[k][i + 1]
                cc, d = rings[k + 1][i + 1], rings[k + 1][i]
                pts = [a, b, cc, d]
                uvs = [(ucount * i / seg, vs[k] / t), (ucount * (i + 1) / seg, vs[k] / t),
                       (ucount * (i + 1) / seg, vs[k + 1] / t), (ucount * i / seg, vs[k + 1] / t)]
                mid = (a + b + cc + d) / 4 - V(c.x, c.y, (a.z + cc.z) / 2)
                if mid.length < 1e-6:
                    mid = V(0, 0, 1)
                self.face(pts, mat, out=mid, uvs=uvs, smooth=smooth, **kw)

    # -- build -------------------------------------------------------------------------------------
    def _weather(self, p: Vector, mat: str, col):
        w = self.weather
        if mat not in w.mats:
            return col
        k = 1.0
        if p.z < w.ground_h:
            k *= 1.0 - w.ground_dark * (1.0 - smoothstep(0.0, w.ground_h, p.z))
        m = vnoise(p, w.mottle_scale, w.seed) * 0.65 + vnoise(p, w.mottle_scale * 0.31, w.seed + 7) * 0.35
        k *= 1.0 + w.mottle * (m - 0.5) * 2.0
        warm = (vnoise(p, w.mottle_scale * 1.7, w.seed + 3) - 0.5) * 0.05
        return (min(col[0] * k * (1 + warm), 1.0), min(col[1] * k, 1.0), min(col[2] * k * (1 - warm), 1.0))

    def build(self, name: str, mats: dict, parent=None, weather: bool = True):
        """Create the mesh object. mats: material name -> bpy material."""
        verts, polys, loops_uv, loops_col, fmats, fsmooth = [], [], [], [], [], []
        shared = {}
        names = []
        for f in self.faces:
            if f.mat not in names:
                names.append(f.mat)
        for f in self.faces:
            idx = []
            for p in f.pts:
                if f.smooth:
                    key = (round(p.x, 4), round(p.y, 4), round(p.z, 4), f.mat)
                    if key not in shared:
                        shared[key] = len(verts)
                        verts.append(p.to_tuple())
                    idx.append(shared[key])
                else:
                    idx.append(len(verts))
                    verts.append(p.to_tuple())
            # drop repeated indices (degenerate smooth corners)
            clean, cuv, ccol = [], [], []
            for i, (vi, uvv, cv, p) in enumerate(zip(idx, f.uvs, f.cols, f.pts)):
                if clean and clean[-1] == vi:
                    continue
                clean.append(vi)
                cuv.append(uvv)
                ccol.append(self._weather(p, f.mat, cv) if weather else cv)
            if len(clean) > 1 and clean[0] == clean[-1]:
                clean.pop(); cuv.pop(); ccol.pop()
            if len(clean) < 3:
                continue
            polys.append(clean)
            loops_uv.extend(cuv)
            loops_col.extend(ccol)
            fmats.append(names.index(f.mat))
            fsmooth.append(f.smooth)
        me = bpy.data.meshes.new(name)
        me.from_pydata(verts, [], polys)
        uvl = me.uv_layers.new(name="UVMap")
        for i, uvv in enumerate(loops_uv):
            uvl.data[i].uv = uvv
        ca = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
        for i, c in enumerate(loops_col):
            ca.data[i].color = (c[0], c[1], c[2], 1.0)
        for n in names:
            me.materials.append(mats[n])
        for i, p in enumerate(me.polygons):
            p.material_index = fmats[i]
            p.use_smooth = fsmooth[i]
        me.validate(clean_customdata=False)
        me.update()
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        if parent is not None:
            ob.parent = parent
        return ob

    def translate(self, d, start=0):
        """Move faces added since index `start` by d."""
        d = V(d)
        for f in self.faces[start:]:
            f.pts = [p + d for p in f.pts]

    def tris(self) -> int:
        return sum(len(f.pts) - 2 for f in self.faces)


# ------------------------------------------------------------------------------------------------
# Polygon clipping (convex clip polygon) for walls with gables
# ------------------------------------------------------------------------------------------------

def clip_poly(subject, clip):
    """Sutherland-Hodgman: clip polygon `subject` [(x, y)] by convex CCW polygon `clip`."""
    def inside(p, a, b):
        return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-9

    def inter(p, q, a, b):
        x1, y1, x2, y2 = p[0], p[1], q[0], q[1]
        x3, y3, x4, y4 = a[0], a[1], b[0], b[1]
        den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
        if abs(den) < 1e-12:
            return q
        t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den
        return (x1 + t * (x2 - x1), y1 + t * (y2 - y1))

    out = list(subject)
    for i in range(len(clip)):
        a, b = clip[i], clip[(i + 1) % len(clip)]
        inp, out = out, []
        if not inp:
            break
        s = inp[-1]
        for e in inp:
            if inside(e, a, b):
                if not inside(s, a, b):
                    out.append(inter(s, e, a, b))
                out.append(e)
            elif inside(s, a, b):
                out.append(inter(s, e, a, b))
            s = e
    return out


def poly_area(p):
    return 0.5 * sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p)))


@dataclass
class Opening:
    """Rectangular hole in a wall, in wall-local coordinates (x along the wall, y up)."""
    x0: float
    x1: float
    y0: float
    y1: float
    kind: str = "window"       # window | door | void
    data: dict = field(default_factory=dict)


def wall(mb: MB, o, u, n, poly, mat, openings=(), cuts_x=(), cuts_y=(), tint=None, streaks=True,
         surround=None, tile=None, rot=0.0):
    """Planar wall: `poly` is the convex outline in wall coords (x along u, y up from o), CCW.
    Openings are left as holes. Returns nothing; reveals are added by the caller.
    surround: (width, colour) paints a band of that colour around each opening (window surrounds)."""
    o, u, n = V(o), V(u).normalized(), V(n).normalized()
    up = V(0, 0, 1)
    xs = {p[0] for p in poly} | set(cuts_x)
    ys = {p[1] for p in poly} | set(cuts_y)
    sw = surround[0] if surround else 0.0
    for op in openings:
        xs |= {op.x0, op.x1}
        ys |= {op.y0, op.y1}
        if sw:
            xs |= {op.x0 - sw, op.x1 + sw}
            ys |= {op.y0 - sw, op.y1 + sw}
        if streaks and op.kind == "window":
            ys |= {op.y0 - 1.1}
    xmin, xmax = min(p[0] for p in poly), max(p[0] for p in poly)
    ymin, ymax = min(p[1] for p in poly), max(p[1] for p in poly)
    xs = sorted(x for x in xs if xmin - 1e-6 <= x <= xmax + 1e-6)
    ys = sorted(y for y in ys if ymin - 1e-6 <= y <= ymax + 1e-6)
    base = tint or mb.tint
    for i in range(len(xs) - 1):
        for j in range(len(ys) - 1):
            cx0, cx1, cy0, cy1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
            if cx1 - cx0 < 1e-5 or cy1 - cy0 < 1e-5:
                continue
            mx, my = (cx0 + cx1) / 2, (cy0 + cy1) / 2
            if any(op.x0 - 1e-6 <= mx <= op.x1 + 1e-6 and op.y0 - 1e-6 <= my <= op.y1 + 1e-6 for op in openings):
                continue
            cell = clip_poly([(cx0, cy0), (cx1, cy0), (cx1, cy1), (cx0, cy1)], poly)
            if len(cell) < 3 or abs(poly_area(cell)) < 1e-6:
                continue
            col = base
            if sw and surround[1] is not None:
                for op in openings:
                    if op.x0 - sw - 1e-6 <= mx <= op.x1 + sw + 1e-6 and op.y0 - sw - 1e-6 <= my <= op.y1 + sw + 1e-6:
                        col = surround[1]
            cols = [col] * len(cell)
            if streaks:
                for op in openings:
                    if op.kind == "window" and op.x0 - 1e-6 <= mx <= op.x1 + 1e-6 and op.y0 - 1.1 - 1e-6 <= my <= op.y0:
                        # rain streak under the sill: darker at the top of the cell, fading down
                        cols = [tuple(c * (0.86 + 0.14 * min(max((op.y0 - py) / 1.1, 0), 1)) for c in col) for (px, py) in cell]
            pts = [o + u * px + up * py for px, py in cell]
            mb.face(pts, mat, out=n, cols=cols, tile=tile, rot=rot)


def reveal(mb: MB, o, u, n, op: Opening, depth, mat, sill_mat=None, tint=None, bottom=True, top=True):
    """Inner faces of an opening (left, right, top, bottom) down to `depth` behind the wall plane."""
    o, u, n = V(o), V(u).normalized(), V(n).normalized()
    up = V(0, 0, 1)
    P = lambda x, y, d=0.0: o + u * x + up * y - n * d  # noqa: E731
    kw = dict(tint=tint) if tint else {}
    mb.face([P(op.x0, op.y0), P(op.x0, op.y1), P(op.x0, op.y1, depth), P(op.x0, op.y0, depth)], mat, out=u, **kw)
    mb.face([P(op.x1, op.y0), P(op.x1, op.y1), P(op.x1, op.y1, depth), P(op.x1, op.y0, depth)], mat, out=-u, **kw)
    if top:
        mb.face([P(op.x0, op.y1), P(op.x1, op.y1), P(op.x1, op.y1, depth), P(op.x0, op.y1, depth)], mat, out=-up, **kw)
    if bottom:
        mb.face([P(op.x0, op.y0), P(op.x1, op.y0), P(op.x1, op.y0, depth), P(op.x0, op.y0, depth)], sill_mat or mat, out=up, **kw)
