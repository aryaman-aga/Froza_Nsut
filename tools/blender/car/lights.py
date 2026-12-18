"""Lights of the Ravelle GT: slim LED headlights and a full-width tail-light bar with round pods.

Nodes (architecture §6): Headlights (HeadlightEmissive), Taillights (TaillightEmissive),
BrakeLights (BrakeEmissive), ReverseLights (ReverseEmissive) are empties holding the emissive meshes.
Lenses (material Lens) and inner details go under the non-animated `Trim` empty.
"""
from __future__ import annotations

import math

import bmesh
import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

from geom import mesh_from_arrays, new_object, boolean, empty_at, gv, parent_keep, prism, chaikin, join
import details as D


def _trim_root():
    return bpy.data.objects.get("Trim") or empty_at("Trim", gv(0, 0, 0))


def _ribbon(name, pts_a, pts_b, mat, flip=False):
    """Quad strip between two polylines (game coords)."""
    A, B = np.asarray(pts_a), np.asarray(pts_b)
    n = len(A)
    verts = np.vstack([A, B])
    faces = []
    for i in range(n - 1):
        f = (i, i + 1, n + i + 1, n + i)
        faces.append(f[::-1] if flip else f)
    me = mesh_from_arrays(name, verts, faces)
    return new_object(name, me, materials=[mat])


def _disc(name, centre, normal, r_out, r_in, mat, n=32):
    """Flat annulus (or disc if r_in == 0) facing `normal` (game coords)."""
    c = np.asarray(centre, float)
    nz = np.asarray(normal, float) / np.linalg.norm(normal)
    a = np.cross(nz, [0, 1, 0]) if abs(nz[1]) < 0.9 else np.cross(nz, [1, 0, 0])
    a /= np.linalg.norm(a)
    b = np.cross(nz, a)
    ang = np.linspace(0, 2 * math.pi, n, endpoint=False)
    ring_o = c + r_out * (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b)
    if r_in <= 0:
        verts = np.vstack([ring_o, c[None]])
        faces = [(i, (i + 1) % n, n) for i in range(n)]
    else:
        ring_i = c + r_in * (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b)
        verts = np.vstack([ring_o, ring_i])
        faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    me = mesh_from_arrays(name, verts, faces)
    return new_object(name, me, materials=[mat])


def _tube(name, centre, axis, r, length, mat, n=28, r_end=None, inward=True):
    """Open cylinder from centre along axis (game coords)."""
    c = np.asarray(centre, float)
    ax = np.asarray(axis, float) / np.linalg.norm(axis)
    a = np.cross(ax, [0, 1, 0]) if abs(ax[1]) < 0.9 else np.cross(ax, [1, 0, 0])
    a /= np.linalg.norm(a)
    b = np.cross(ax, a)
    ang = np.linspace(0, 2 * math.pi, n, endpoint=False)
    r2 = r if r_end is None else r_end
    ring0 = c + r * (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b)
    ring1 = c + ax * length + r2 * (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b)
    verts = np.vstack([ring0, ring1])
    faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    if inward:
        faces = [f[::-1] for f in faces]
    me = mesh_from_arrays(name, verts, faces)
    return new_object(name, me, materials=[mat])


def lens_from_ref(name, ref, cutter, M, tol=0.0012):
    """Copy of the uncut body intersected with a cutter; keep the original outer skin only."""
    deps = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(ref, deps)
    chunk = ref.copy()
    chunk.data = ref.data.copy()
    chunk.name = name
    bpy.context.scene.collection.objects.link(chunk)
    chunk.hide_render = False
    boolean(chunk, cutter, "INTERSECT")
    bm = bmesh.new()
    bm.from_mesh(chunk.data)
    kill = [f for f in bm.faces if (lambda r: r[0] is None or r[3] > tol)(bvh.find_nearest(f.calc_center_median()))]
    bmesh.ops.delete(bm, geom=kill, context="FACES")
    bm.to_mesh(chunk.data)
    bm.free()
    chunk.data.materials.clear()
    chunk.data.materials.append(M["Lens"])
    chunk.data.polygons.foreach_set("material_index", np.zeros(len(chunk.data.polygons), np.int32))
    chunk.data.shade_smooth()
    return chunk


def build_lights(M, refs, log=print):
    ref_lower = refs[0]
    S = D.Surf([ref_lower])
    trim = _trim_root()
    head = empty_at("Headlights", gv(0, 0, 0))
    tail = empty_at("Taillights", gv(0, 0, 0))
    brake = empty_at("BrakeLights", gv(0, 0, 0))
    rev = empty_at("ReverseLights", gv(0, 0, 0))

    # ---------------- Headlights ----------------
    for side in (1, -1):
        sfx = "L" if side > 0 else "R"
        lens = lens_from_ref(f"HeadLens_{sfx}", ref_lower, D.headlight_cutter(S, side, depth=0.02), M)
        parent_keep(lens, trim)
        outline = D.headlight_outline(side)
        ang = math.radians(28) * side
        d = np.array([math.sin(ang), 0.0, math.cos(ang)])
        # DRL: a thin LED line along the upper edge, 12 mm behind the skin.
        top = outline[np.argsort(outline[:, 0] * side)]
        xs = np.linspace(min(outline[:, 0]) + 0.012, max(outline[:, 0]) - 0.012, 26) if side > 0 else np.linspace(max(outline[:, 0]) - 0.012, min(outline[:, 0]) + 0.012, 26)
        upper, lower = [], []
        for x in xs:
            col = outline[np.abs(outline[:, 0] - x) < 0.02]
            ytop = col[:, 1].max() if len(col) else outline[:, 1].mean()
            zf, _ = S.z_front(x, ytop - 0.012)
            if zf is None:
                continue
            p = np.array([x, ytop - 0.009, zf]) - d * 0.014
            upper.append(p + np.array([0, 0.004, 0]))
            lower.append(p - np.array([0, 0.004, 0]))
        drl = _ribbon(f"DRL_{sfx}", lower, upper, M["HeadlightEmissive"], flip=(side < 0))
        parent_keep(drl, head)
        # Projector modules: chrome bezel ring + emissive lens.
        for k, x in enumerate((0.565, 0.665)):
            x *= side
            y = 0.632 if k == 0 else 0.636
            zf, _ = S.z_front(x, y)
            if zf is None:
                continue
            c = np.array([x, y, zf]) - d * 0.03
            bez = _tube(f"ProjBezel_{sfx}{k}", c, d, 0.0175, 0.012, M["Chrome"])
            parent_keep(bez, trim)
            em = _disc(f"Proj_{sfx}{k}", c + d * 0.004, d, 0.0145, 0.0, M["HeadlightEmissive"])
            parent_keep(em, head)
        # Dark chrome reflector strip under the projectors.
        refl = []
        for x in xs:
            col = outline[np.abs(outline[:, 0] - x) < 0.02]
            ybot = col[:, 1].min() if len(col) else outline[:, 1].mean()
            zf, _ = S.z_front(x, ybot + 0.01)
            if zf is not None:
                refl.append(np.array([x, ybot + 0.006, zf]) - d * 0.05)
        if len(refl) > 2:
            R = np.array(refl)
            r = _ribbon(f"HeadRefl_{sfx}", R, R + np.array([0, 0.012, 0]) + d * 0.03, M["Chrome"], flip=(side < 0))
            parent_keep(r, trim)

    # ---------------- Tail lights ----------------
    cutters = D.taillight_cutters(S)
    for c in cutters[1:]:
        boolean(cutters[0], c, "UNION")
    lens = lens_from_ref("TailLens", ref_lower, cutters[0], M)
    parent_keep(lens, trim)
    # Bar: emissive strip 12 mm behind the skin.
    xs = np.linspace(-0.80, 0.80, 64)
    lo, hi = [], []
    for x in xs:
        zr, _ = S.z_rear(x, 0.7755)
        if zr is None:
            continue
        lo.append((x, 0.7655, zr + 0.012))
        hi.append((x, 0.7855, zr + 0.012))
    bar = _ribbon("TailBar", hi, lo, M["TaillightEmissive"])
    parent_keep(bar, tail)
    # Reverse lights: two short white segments in the bar's centre section.
    for side in (1, -1):
        seg_lo, seg_hi = [], []
        for x in np.linspace(0.08, 0.26, 10) * side:
            zr, _ = S.z_rear(x, 0.7755)
            seg_lo.append((x, 0.7665, zr + 0.009))
            seg_hi.append((x, 0.7845, zr + 0.009))
        r = _ribbon(f"Reverse_{side}", seg_hi, seg_lo, M["ReverseEmissive"], flip=(side < 0))
        parent_keep(r, rev)
    # Pods: outer ring = tail light, inner disc = brake light.
    for side in (1, -1):
        for xc in (0.62, 0.745):
            x = xc * side
            zr, _ = S.z_rear(x, 0.748)
            c = np.array([x, 0.748, zr + 0.018])
            ring = _disc(f"PodRing_{side}_{xc}", c, (0, 0, -1), 0.043, 0.026, M["TaillightEmissive"])
            parent_keep(ring, tail)
            inner = _disc(f"PodBrake_{side}_{xc}", c + np.array([0, 0, 0.004]), (0, 0, -1), 0.026, 0.0, M["BrakeEmissive"])
            parent_keep(inner, brake)
            bez = _tube(f"PodBezel_{side}_{xc}", c + np.array([0, 0, -0.012]), (0, 0, 1), 0.0445, 0.03, M["Chrome"])
            parent_keep(bez, trim)
    # High-mounted brake light: slim strip on the ducktail lip (inside the lens line).
    seg_lo, seg_hi = [], []
    for x in np.linspace(-0.22, 0.22, 16):
        zr, _ = S.z_rear(x, 0.905)
        if zr is None:
            continue
        seg_lo.append((x, 0.899, zr + 0.003))
        seg_hi.append((x, 0.907, zr + 0.003))
    if len(seg_lo) > 2:
        r = _ribbon("CHMSL", seg_hi, seg_lo, M["BrakeEmissive"])
        parent_keep(r, brake)
    log("lights built")
