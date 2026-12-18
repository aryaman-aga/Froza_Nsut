"""Badges of the Ravelle GT (plan Task 5, Step 3): an original "RAVELLE" wordmark on the tail and an original
emblem (an oval ring around two stacked peaks, for the valley's passes) on the nose and the steering hub.

    build_badges(M, log)

Letters are a Blender text object in Michroma (SIL OFL 1.1, google/fonts), downloaded to assets-src/cache/fonts/,
converted to a mesh. Badges are thin chrome solids conformed to the body: every vertex is pushed onto the
surface found by a ray cast along the car's length, then lifted by its own height, so they sit on the curved
panels without gaps. They hang under the non-animated `Trim` empty (the hub emblem under `SteeringWheel`).
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import common  # noqa: E402
from geom import b2g, empty_at, g2b, gv, mesh_from_arrays, new_object, parent_keep, superellipse  # noqa: E402

FONTS = common.ROOT / "assets-src" / "cache" / "fonts"
FONT_URLS = {
    "Michroma-Regular.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/michroma/Michroma-Regular.ttf",
    "Michroma-OFL.txt": "https://raw.githubusercontent.com/google/fonts/main/ofl/michroma/OFL.txt",
}


def _font():
    for name, url in FONT_URLS.items():
        common.fetch(url, FONTS / name)
    return bpy.data.fonts.load(str(FONTS / "Michroma-Regular.ttf"), check_existing=True)


def text_mesh(text, cap_height, depth):
    """Flat text in badge space (tx right, ty up, tz out), base on tz = 0, centred. Returns (verts, faces)."""
    cu = bpy.data.curves.new("badge_text", type="FONT")
    cu.body = text
    cu.font = _font()
    cu.size = cap_height / 0.72
    cu.space_character = 1.25
    cu.align_x = "CENTER"
    cu.align_y = "CENTER"
    cu.extrude = depth / 2
    cu.resolution_u = 4
    ob = bpy.data.objects.new("badge_text", cu)
    bpy.context.scene.collection.objects.link(ob)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    V = np.array([v.co[:] for v in me.vertices])
    V[:, 2] += depth / 2
    F = [tuple(p.vertices) for p in me.polygons]
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    bpy.data.meshes.remove(me)
    return V, F


def prism2d(outline, depth, z0=0.0):
    """Extruded simple polygon (may be concave) in badge space."""
    o = np.asarray(outline, float)
    n = len(o)
    V = [(x, y, z0) for x, y in o] + [(x, y, z0 + depth) for x, y in o]
    F = [tuple(range(n))[::-1], tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return np.array(V), F


def ring2d(outer, inner, depth, z0=0.0):
    o, i_ = np.asarray(outer, float), np.asarray(inner, float)
    n = len(o)
    V = [(x, y, z0) for x, y in o] + [(x, y, z0 + depth) for x, y in o] + \
        [(x, y, z0) for x, y in i_] + [(x, y, z0 + depth) for x, y in i_]
    F = []
    for k in range(n):
        k1 = (k + 1) % n
        F.append((n + k, n + k1, 3 * n + k1, 3 * n + k))     # top
        F.append((k, 2 * n + k, 2 * n + k1, k1))             # bottom
        F.append((k, k1, n + k1, n + k))                     # outer wall
        F.append((2 * n + k, 3 * n + k, 3 * n + k1, 2 * n + k1))  # inner wall
    return np.array(V), F


def emblem_parts(scale=1.0):
    """[(verts, faces, material key)] in badge space; ~70 x 46 mm at scale 1."""
    s = scale
    outer = superellipse(0, 0, 0.035 * s, 0.023 * s, p=2.6, n=72)
    inner = superellipse(0, 0, 0.0305 * s, 0.0185 * s, p=2.6, n=72)
    parts = [ring2d(outer, inner, 0.0028 * s) + ("Chrome",),
             prism2d(superellipse(0, 0, 0.031 * s, 0.019 * s, p=2.6, n=72), 0.0012 * s) + ("Caliper",)]   # red enamel field
    # Two peaks as one chrome stroke: (x, y) polyline, 2.6 mm wide, each segment its own small prism.
    ridge = [(-0.025, -0.010), (-0.004, 0.0125), (0.007, 0.0015), (0.0135, 0.0065), (0.025, -0.010)]
    t = 0.0013
    for (x0, y0), (x1, y1) in zip(ridge[:-1], ridge[1:]):
        d = np.array([x1 - x0, y1 - y0])
        L = np.linalg.norm(d)
        d /= L
        nrm = np.array([-d[1], d[0]]) * t
        a, b = np.array([x0, y0]) - d * t * 0.9, np.array([x1, y1]) + d * t * 0.9
        quad = [tuple((a - nrm) * s), tuple((b - nrm) * s), tuple((b + nrm) * s), tuple((a + nrm) * s)]
        parts.append(prism2d(quad, 0.0024 * s, 0.0006 * s) + ("Chrome",))
    return parts


class Surface:
    def __init__(self):
        dg = bpy.context.evaluated_depsgraph_get()
        self.tree = BVHTree.FromObject(bpy.data.objects["Body"], dg)

    def z_at(self, x, y, front):
        o = gv(x, y, 4.0 if front else -4.0)
        d = Vector((0, 1, 0)) if front else Vector((0, -1, 0))   # game -z / +z in Blender coords
        h = self.tree.ray_cast(o, d, 8.0)
        return None if h[0] is None else -h[0].y


def conform(name, parts, M, S, front, cx, cy, lift=0.0004):
    """Badge space -> game: front badges read from the front (tx = +x), rear ones from behind (tx = -x)."""
    obs = []
    for k, (V, F, mk) in enumerate(parts):
        G = np.zeros_like(V)
        for i, (tx, ty, tz) in enumerate(V):
            x = cx + (tx if front else -tx)
            y = cy + ty
            zs = S.z_at(x, y, front)
            if zs is None:
                zs = S.z_at(cx, cy, front)
            G[i] = (x, y, zs + (tz + lift) * (1 if front else -1))
        me = mesh_from_arrays(f"{name}_{k}", G, F, smooth=False)
        ob = new_object(f"{name}_{k}", me, materials=[M[mk]])
        obs.append(ob)
    return obs


def build_plate(M, S, parent, cy=0.555, w=0.520, h=0.110):
    """Rear registration plate on a black holder that fills the gap to the curved tail panel."""
    zc = S.z_at(0.0, cy, False)
    zs = [S.z_at(x, y, False) for x in (-w / 2 - 0.01, w / 2 + 0.01) for y in (cy - h / 2 - 0.01, cy + h / 2 + 0.01)]
    z_face = min(zc, *[z for z in zs if z is not None]) - 0.006          # plate face, just proud of the panel
    # Plate: flat, faces -z (backwards); u runs to the viewer's right (-x).
    V = [(w / 2, cy - h / 2, z_face), (-w / 2, cy - h / 2, z_face), (-w / 2, cy + h / 2, z_face), (w / 2, cy + h / 2, z_face)]
    me = mesh_from_arrays("Plate", np.array(V), [(0, 1, 2, 3)], uvs=[(0, 0), (1, 0), (1, 1), (0, 1)], smooth=False)
    plate = new_object("Plate", me, materials=[M["Plate"]])
    # Holder: a shallow box from the plate back into the body.
    hw, hh = w / 2 + 0.008, h / 2 + 0.008
    outline = [(hw, cy - hh), (-hw, cy - hh), (-hw, cy + hh), (hw, cy + hh)]
    Vh, Fh = prism2d(outline, (zc + 0.04) - (z_face + 0.001), z_face + 0.001)
    holder = new_object("PlateHolder", mesh_from_arrays("PlateHolder", Vh, Fh, smooth=False), materials=[M["Trim_Black"]])
    bm = bmesh.new()
    bm.from_mesh(holder.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(holder.data)
    bm.free()
    for o in (plate, holder):
        parent_keep(o, parent)
    return [plate, holder]


def build_badges(M, log=print):
    S = Surface()
    trim = bpy.data.objects.get("Trim") or empty_at("Trim", gv(0, 0, 0))
    obs = []
    # Nose emblem between the grille and the hood's leading edge.
    obs += conform("BadgeFront", emblem_parts(1.25), M, S, True, 0.0, 0.54)
    # Tail wordmark centred under the light bar.
    V, F = text_mesh("RAVELLE", 0.019, 0.0016)
    obs += conform("BadgeRear", [(V, F, "Chrome")], M, S, False, 0.0, 0.715)
    for ob in obs:
        parent_keep(ob, trim)
    # Steering hub emblem (rotates with the wheel): in SteeringWheel's frame the hub face is at local z ~ -0.046.
    sw = bpy.data.objects.get("SteeringWheel")
    n_hub = 0
    if sw is not None:
        for k, (V, F, mk) in enumerate(emblem_parts(0.62)):
            G = np.stack([V[:, 0], V[:, 1], -0.0455 - V[:, 2]], 1)     # badge +tz faces the driver (-z)
            me = mesh_from_arrays(f"BadgeHub_{k}", G, [f[::-1] for f in F], smooth=False)
            ob = new_object(f"BadgeHub_{k}", me, materials=[M[mk]])
            ob.matrix_world = sw.matrix_world.copy()
            parent_keep(ob, sw)
            n_hub += 1
    if "Plate" in M:
        obs += build_plate(M, S, trim)
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in obs)
    log(f"badges: {len(obs)} body parts ({tris} triangles), {n_hub} hub parts")
