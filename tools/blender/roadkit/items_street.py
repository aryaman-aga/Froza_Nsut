"""Street and village props (Task 6b): street lamp, bench, picnic table, viewpoint binoculars, bus stop,
litter bin, mailbox, utility pole.

Blender coordinates (Z up, game front +Z = Blender -Y, game +X = Blender +X). The front (+Z) faces the
road or the person using the item: the lamp arm reaches toward +Z, the bench and the bus shelter open toward
+Z, the binoculars look toward +Z (the viewer stands on the -Z side), the bin opening and the mailbox slot
are on the +Z side, the utility pole's crossarm runs along X.
"""
from __future__ import annotations

import math

from mathutils import Matrix, Vector

from geom import MeshBuilder, box, cylinder, lathe, polygon_prism, sweep, uv_tile
from items_road import plate, post, swatch_uv
from kit import box_c, cyl_c, item


def tbox(b: MeshBuilder, center, size, material, rx: float = 0.0, rz: float = 0.0, uv=None, bevel: float = 0.0):
    """Box rotated about X (positive rx tips its top toward -Y = game +Z), then about Z, centred at `center`."""
    prev = b.push(Matrix.Translation(center) @ Matrix.Rotation(rz, 4, "Z") @ Matrix.Rotation(rx, 4, "X"))
    box(b, (0.0, 0.0, 0.0), size, material, uv=uv, bevel=bevel)
    b.xform = prev


def strut(b: MeshBuilder, p0, p1, w: float, t: float, material, uv=None, bevel: float = 0.0):
    """Rectangular bar from p0 to p1 lying in a YZ plane (x constant): w across in X, t across in-plane."""
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    rx = -math.atan2(d.y, d.z)
    tbox(b, (p0 + p1) / 2, (w, t, d.length), material, rx=rx, uv=uv, bevel=bevel)


def circle(r: float, n: int, a0: float = 0.0):
    return [(r * math.cos(a0 + 2 * math.pi * i / n), r * math.sin(a0 + 2 * math.pi * i / n)) for i in range(n)]


def tube(b: MeshBuilder, path, r: float, material, segs: int = 10, side=(-1.0, 0.0, 0.0), uv=None, caps=True):
    """Round tube along a path, frames built around a fixed side axis (no twist for planar paths)."""
    P = [Vector(p) for p in path]
    S = Vector(side)
    frames = []
    for i, p in enumerate(P):
        t = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]).normalized()
        s = (S - t * S.dot(t)).normalized()
        up = s.cross(t).normalized()
        F = Matrix.Identity(4)
        F.col[0][:3] = s
        F.col[1][:3] = t
        F.col[2][:3] = up
        F.col[3][:3] = p
        frames.append(F)
    sweep(b, circle(r, segs), P, material, uv or uv_tile(1.0), closed=True, frames=frames, caps=caps, smooth=True)


# ----------------------------------------------------------------------------------------------
# Street lamp: anthracite tapered pole, swan-neck arm toward +Z, flat LED luminaire
# ----------------------------------------------------------------------------------------------

def street_lamp(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"street_lamp.L{lod}")
    pm = M["paint_dark"]
    segs = 16 if lod == 0 else 8
    prof = [(0.118, 0.0), (0.118, 0.045), (0.104, 0.065), (0.098, 0.42), (0.090, 0.47), (0.084, 0.60),
            (0.074, 0.63), (0.050, 4.95), (0.047, 4.99)]
    lathe(b, prof, pm, uv_tile(1.0), segs=segs)
    cylinder(b, (0, 0, 4.985), 0.02, 0.049, pm, segs=segs, caps="top")
    arm = [(0, 0, 4.90), (0, 0, 5.04), (0, -0.05, 5.16), (0, -0.17, 5.26), (0, -0.36, 5.32), (0, -0.62, 5.335),
           (0, -0.90, 5.32)]
    if lod > 0:
        arm = [arm[0], arm[2], arm[4], arm[6]]
    tube(b, arm, 0.030, pm, segs=10 if lod == 0 else 6)
    # luminaire: flat housing, slightly tilted up toward the road, frosted lens underneath
    tbox(b, (0, -1.06, 5.30), (0.25, 0.50, 0.07), pm, rx=0.06, bevel=0.025 if lod == 0 else 0.0)
    tbox(b, (0, -1.07, 5.262), (0.19, 0.40, 0.012), M["lamp_glass"], rx=0.06)
    if lod == 0:
        box(b, (0, -0.069, 0.95), (0.06, 0.012, 0.24), pm, bevel=0.004)          # cable access door
        cylinder(b, (0, -0.82, 5.30), 0.10, 0.034, pm, segs=10, axis="Y", caps="both")  # arm sleeve
    return b


item("street_lamp", lod1=400.0, colliders=[cyl_c(0.1, 5.5)], width=1.5)(street_lamp)


# ----------------------------------------------------------------------------------------------
# Park bench: weathered wooden slats on dark steel side frames
# ----------------------------------------------------------------------------------------------

def bench(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"bench.L{lod}")
    wood, steel = M["wood"], M["paint_dark"]
    bev = 0.006 if lod == 0 else 0.0
    L = 1.80
    wuv = uv_tile(1.2, 0.6)
    for yc in (-0.19, -0.067, 0.056):
        box(b, (0, yc, 0.445), (L, 0.112, 0.038), wood, uv=wuv, bevel=bev)
    tilt = math.radians(14)
    for zc in (0.60, 0.76):
        yc = 0.155 + (zc - 0.47) * math.tan(tilt)
        tbox(b, (0, yc, zc), (L, 0.032, 0.13), wood, rx=-tilt, uv=wuv, bevel=bev)
    for x in (-0.72, 0.72):
        strut(b, (x, -0.21, 0.0), (x, -0.19, 0.425), 0.045, 0.045, steel, bevel=bev * 0.5)            # front leg
        strut(b, (x, 0.13, 0.0), (x, 0.13, 0.47), 0.045, 0.045, steel, bevel=bev * 0.5)               # rear leg
        strut(b, (x, 0.13, 0.45), (x, 0.13 + 0.42 * math.tan(tilt), 0.89), 0.045, 0.035, steel)      # back support
        box(b, (x, -0.06, 0.408), (0.045, 0.46, 0.035), steel, bevel=bev * 0.5)                       # seat rail
        if lod == 0:
            box(b, (x, -0.21, 0.012), (0.08, 0.08, 0.024), steel)                                    # feet
            box(b, (x, 0.13, 0.012), (0.08, 0.08, 0.024), steel)
    if lod == 0:
        box(b, (0, 0.13, 0.12), (1.44, 0.03, 0.03), steel)                                           # stretcher
    return b


item("bench", colliders=[box_c(1.8, 0.9, 0.55, z=-0.02)], width=2.4)(bench)


# ----------------------------------------------------------------------------------------------
# Picnic table with attached benches (weathered larch boards)
# ----------------------------------------------------------------------------------------------

def picnic_table(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"picnic_table.L{lod}")
    wood = M["wood"]
    bev = 0.006 if lod == 0 else 0.0
    wuv = uv_tile(1.2, 0.6)
    L = 1.80
    for i in range(5):
        y = -0.30 + i * 0.15
        box(b, (0, y, 0.76), (L, 0.138, 0.04), wood, uv=wuv, bevel=bev)
    for s in (1, -1):
        for y in (0.60, 0.75):
            box(b, (0, s * y, 0.44), (L, 0.138, 0.04), wood, uv=wuv, bevel=bev)
    for x in (-0.66, 0.66):
        box(b, (x, 0, 0.705), (0.045, 0.70, 0.07), wood, uv=wuv, bevel=bev)                       # top bearer
        box(b, (x, 0, 0.385), (0.045, 1.66, 0.07), wood, uv=wuv, bevel=bev)                       # seat bearer
        for s in (1, -1):
            strut(b, (x + 0.03, s * 0.64, 0.0), (x + 0.03, s * 0.13, 0.74), 0.045, 0.11, wood, uv=wuv, bevel=bev)
    if lod == 0:
        for s in (1, -1):                                                                          # braces
            strut(b, (s * 0.58, 0.0, 0.40), (s * 0.08, 0.0, 0.73), 0.11, 0.04, wood, uv=wuv)
    return b


item("picnic_table", colliders=[box_c(1.8, 0.8, 1.6)], width=2.4)(picnic_table)


# ----------------------------------------------------------------------------------------------
# Coin-operated viewpoint binoculars on a pedestal
# ----------------------------------------------------------------------------------------------

def binoculars(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"viewpoint_binoculars.L{lod}")
    pg, dk, rb, lens = M["paint_green"], M["steel_dark"], M["rubber"], M["lens"]
    segs = 16 if lod == 0 else 8
    lathe(b, [(0.20, 0.0), (0.20, 0.022), (0.13, 0.035), (0.075, 0.09), (0.062, 0.13), (0.056, 0.94),
              (0.072, 0.97), (0.072, 1.01), (0.03, 1.025)], pg, uv_tile(1.0), segs=segs)
    bev = 0.01 if lod == 0 else 0.0
    box(b, (0, 0, 1.04), (0.30, 0.08, 0.035), pg, bevel=bev)                                   # yoke
    for s in (1, -1):
        box(b, (s * 0.137, 0, 1.12), (0.024, 0.08, 0.15), pg, bevel=bev * 0.6)
    tbox(b, (0, 0.0, 1.21), (0.25, 0.30, 0.19), pg, rx=0.07, bevel=0.035 if lod == 0 else 0.0)  # housing
    tbox(b, (0, 0.02, 1.315), (0.20, 0.20, 0.03), pg, rx=0.07, bevel=0.012 if lod == 0 else 0.0)  # top hood
    for s in (1, -1):
        cylinder(b, (s * 0.062, -0.215, 1.205), 0.07, 0.056, pg, segs=segs, axis="Y", caps="none")
        cylinder(b, (s * 0.062, -0.212, 1.205), 0.004, 0.046, lens, segs=segs, axis="Y", caps="bottom")
        cylinder(b, (s * 0.034, 0.14, 1.235), 0.05, 0.022, dk, segs=10, axis="Y", caps="none")
        cylinder(b, (s * 0.034, 0.19, 1.235), 0.035, 0.027, rb, segs=10, axis="Y", caps="top")
        if lod == 0:
            cylinder(b, (s * 0.125 if s > 0 else -0.215, 0.10, 1.19), 0.09, 0.013, dk, segs=8, axis="X")  # handles
    if lod == 0:
        box(b, (0.0, 0.10, 0.93), (0.12, 0.05, 0.16), pg, bevel=0.01)                           # coin box
        box(b, (0.0, 0.126, 0.96), (0.03, 0.004, 0.006), dk)                                     # coin slot
    return b


item("viewpoint_binoculars", colliders=[cyl_c(0.1, 1.4)], width=1.2)(binoculars)


# ----------------------------------------------------------------------------------------------
# Bus stop: timber shelter with sheet-metal gable roof, bench, H disc on a post
# ----------------------------------------------------------------------------------------------

def bus_stop(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"bus_stop.L{lod}")
    wood, conc, roof = M["wood"], M["concrete"], M["steel_dark"]
    bev = 0.008 if lod == 0 else 0.0
    wuv = uv_tile(0.6, 1.2)
    box(b, (0, 0, 0.0), (3.0, 1.5, 0.12), conc, uv=uv_tile(2.0), bevel=0.015 if lod == 0 else 0.0)  # slab
    W, yb, yf, H = 1.40, 0.58, -0.55, 2.22
    for x in (-W, W):
        for y in (yb, yf):
            box(b, (x, y, (0.06 + H) / 2), (0.12, 0.12, H - 0.06), wood, uv=wuv, bevel=bev)       # posts
        box(b, (x, (yb + yf) / 2, H - 0.04), (0.12, yb - yf + 0.12, 0.12), wood, uv=wuv, bevel=bev)  # side plate
    box(b, (0, yb, H - 0.04), (2 * W + 0.12, 0.12, 0.12), wood, uv=wuv, bevel=bev)               # back plate
    box(b, (0, yf, H - 0.04), (2 * W + 0.12, 0.12, 0.12), wood, uv=wuv, bevel=bev)               # front beam
    # back wall (vertical boards + battens) and side walls (closed at the back two thirds)
    box(b, (0, yb + 0.01, 1.14), (2 * W - 0.12, 0.025, 2.0), wood, uv=wuv)
    for s in (1, -1):
        box(b, (s * (W + 0.01), 0.22, 1.14), (0.025, 0.62, 2.0), wood, uv=wuv)
    if lod == 0:
        n = 13
        for i in range(n):
            x = -W + 0.06 + (2 * W - 0.12) * (i + 0.5) / n
            box(b, (x, yb - 0.008, 1.14), (0.045, 0.02, 2.0), wood, uv=wuv)
        for s in (1, -1):
            for y in (0.02, 0.22, 0.42):
                box(b, (s * (W - 0.004), y, 1.14), (0.02, 0.045, 2.0), wood, uv=wuv)
    # gable roof: ridge along X at y = 0, eaves overhang front and back
    pitch = math.atan2(0.40, 0.80)
    run = 0.80 / math.cos(pitch) + 0.02
    for s in (1, -1):
        tbox(b, (0, s * 0.40, H + 0.20 + 0.035), (3.25, run, 0.03), roof, rx=s * pitch, uv=uv_tile(1.0))
        tbox(b, (0, s * 0.40, H + 0.20 + 0.005), (3.10, run, 0.03), wood, rx=s * pitch, uv=wuv)    # boarding
    if lod == 0:
        cylinder(b, (-1.63, 0, H + 0.42), 3.26, 0.035, roof, segs=8, axis="X")                 # ridge cap
    for s in (1, -1):                                                                          # gable boards
        tri = [(-0.84, 0.0), (0.84, 0.0), (0.0, 0.42)]
        prev = b.push(Matrix.Translation((s * (W + 0.015), 0, H + 0.02)) @ Matrix.Rotation(math.pi / 2, 4, "Z"))
        polygon_prism(b, tri, -0.012, 0.012, wood, wuv, wuv, wuv)
        b.xform = prev
    # bench along the back wall
    box(b, (0, yb - 0.20, 0.45), (2.4, 0.34, 0.045), wood, uv=wuv, bevel=bev)
    for x in (-1.0, 0.0, 1.0):
        box(b, (x, yb - 0.10, 0.22), (0.06, 0.06, 0.42), wood, uv=wuv)
    # bus-stop sign: H disc on a galvanised post at the front right corner (seen from the road)
    px, py = 1.72, -0.66
    post(b, M, px, 2.62, lod, y=py)
    disc = circle(0.21, 32 if lod == 0 else 16, a0=math.pi / 2)
    plate(b, M, disc, 2.36, "hdisc", py - 0.045, x0=px)
    if lod == 0:
        box(b, (px, py - 0.05, 1.72), (0.30, 0.02, 0.38), M["paint_grey"], bevel=0.006)          # timetable case
        box(b, (px, py - 0.061, 1.72), (0.26, 0.004, 0.32), M["signs"], uv=swatch_uv("plastic"))
    return b


item("bus_stop", colliders=[box_c(3.0, 2.6, 1.3, z=0.0)], width=4.2)(bus_stop)


# ----------------------------------------------------------------------------------------------
# Litter bin on a post
# ----------------------------------------------------------------------------------------------

def trash_bin(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"trash_bin.L{lod}")
    pg, dk = M["paint_green"], M["rubber"]
    segs = 18 if lod == 0 else 9
    lathe(b, [(0.0, 0.47), (0.165, 0.47), (0.19, 0.50), (0.19, 0.90), (0.198, 0.905), (0.198, 0.93),
              (0.178, 0.93), (0.178, 0.86), (0.0, 0.86)], pg, uv_tile(1.0), segs=segs)
    cylinder(b, (0, 0, 0.862), 0.002, 0.178, dk, segs=segs, caps="top")                       # bag / dark inside
    cylinder(b, (0, 0.235, -0.30), 1.30, 0.03, M["galv"], segs=10 if lod == 0 else 6)         # post
    cylinder(b, (0, 0.235, 1.0), 0.01, 0.032, dk, segs=10 if lod == 0 else 6, caps="top")
    for z in (0.58, 0.84):
        box(b, (0, 0.205, z), (0.06, 0.05, 0.04), M["galv"])                                  # brackets
    if lod == 0:
        box(b, (0, -0.19, 0.70), (0.11, 0.012, 0.07), M["signs"], uv=swatch_uv("plastic"))     # label
    return b


item("trash_bin", colliders=[cyl_c(0.22, 1.0)], width=1.0)(trash_bin)


# ----------------------------------------------------------------------------------------------
# Mailbox: yellow letter box with a rounded top on a post (no logos)
# ----------------------------------------------------------------------------------------------

def mailbox(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"mailbox.L{lod}")
    py, dk = M["paint_yellow"], M["rubber"]
    bev = 0.01 if lod == 0 else 0.0
    w, d, z0, z1 = 0.34, 0.22, 0.86, 1.18
    box(b, (0, 0, (z0 + z1) / 2), (w, d, z1 - z0), py, bevel=bev)
    cylinder(b, (-w / 2, 0, z1 - 0.01), w, d / 2, py, segs=16 if lod == 0 else 8, axis="X",
             angle0=0.0, arc=math.pi, caps="none")
    # end caps of the rounded top (half discs)
    for x in (-w / 2, w / 2):
        n = 8 if lod == 0 else 4
        pts = [(d / 2 * math.cos(math.pi * i / n), d / 2 * math.sin(math.pi * i / n)) for i in range(n + 1)]
        prev = b.push(Matrix.Translation((x, 0, z1 - 0.01)) @ Matrix.Rotation(math.pi / 2, 4, "Z"))
        if x > 0:
            polygon_prism(b, [(-u, v) for (u, v) in pts[::-1]] if False else pts, -0.001, 0.001, py,
                          uv_tile(1.0), uv_tile(1.0), uv_tile(1.0))
        else:
            polygon_prism(b, pts, -0.001, 0.001, py, uv_tile(1.0), uv_tile(1.0), uv_tile(1.0))
        b.xform = prev
    # slot with a rain lip on the front (+Z = Blender -Y), collection-time label below
    box(b, (0, -d / 2 - 0.004, 1.10), (0.20, 0.008, 0.03), dk)
    box(b, (0, -d / 2 - 0.02, 1.125), (0.24, 0.04, 0.012), py, bevel=0.004 if lod == 0 else 0.0)
    if lod == 0:
        box(b, (0, -d / 2 - 0.003, 0.97), (0.13, 0.006, 0.08), M["signs"], uv=swatch_uv("plastic"))
        box(b, (0, -d / 2 - 0.004, 0.90), (0.05, 0.006, 0.03), dk)                            # lock
    cylinder(b, (0, 0.03, -0.40), z0 + 0.42, 0.03, M["galv"], segs=10 if lod == 0 else 6, caps="none")  # post
    return b


item("mailbox", colliders=[box_c(0.36, 1.3, 0.26)], width=0.9)(mailbox)


# ----------------------------------------------------------------------------------------------
# Utility pole: creosoted wooden pole, steel crossarm with braces, three porcelain insulators
# ----------------------------------------------------------------------------------------------

def insulator(b: MeshBuilder, M, x: float, y: float, z: float, lod: int):
    segs = 10 if lod == 0 else 6
    if lod == 0:
        prof = [(0.012, 0.0), (0.03, 0.02), (0.065, 0.045), (0.065, 0.055), (0.035, 0.06), (0.055, 0.09),
                (0.055, 0.10), (0.03, 0.105), (0.04, 0.13), (0.04, 0.15), (0.0, 0.16)]
    else:
        prof = [(0.03, 0.0), (0.06, 0.05), (0.04, 0.12), (0.0, 0.16)]
    lathe(b, prof, M["porcelain"], uv_tile(0.5), segs=segs, center=(x, y, z + 0.08))
    cylinder(b, (x, y, z), 0.09, 0.012, M["galv"], segs=6, caps="none")                       # pin


def utility_pole(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"utility_pole.L{lod}")
    segs = 14 if lod == 0 else 7
    lathe(b, [(0.14, -0.5), (0.135, 0.5), (0.105, 8.95), (0.08, 9.0), (0.0, 9.02)], M["wood_dark"],
          uv_tile(0.8, 2.0), segs=segs)
    za, ya = 8.55, -0.15
    box(b, (0, ya, za), (1.60, 0.08, 0.08), M["galv"], bevel=0.006 if lod == 0 else 0.0)      # crossarm
    for s in (1, -1):
        strut(b, (s * 0.55, ya, za - 0.04), (s * 0.06, ya + 0.02, za - 0.55), 0.045, 0.008, M["galv"])  # braces
        insulator(b, M, s * 0.70, ya, za + 0.04, lod)
    insulator(b, M, 0.0, 0.0, 9.0, lod)
    if lod == 0:
        cylinder(b, (0, -0.25, za), 0.30, 0.012, M["galv"], segs=6, axis="Y")                 # through bolt
        box(b, (0, -0.138, 2.6), (0.09, 0.006, 0.06), M["signs"], uv=swatch_uv("plastic"))     # pole tag
    return b


item("utility_pole", colliders=[cyl_c(0.1, 9.0)], width=2.2)(utility_pole)
