"""Harbour and small structures: boathouses on stilts, pier modules, rowboat, small keelboat, village
fountain, dry-stone wall segment. Water level is the model origin (y = 0) for everything that sits in
the lake (boathouses, piers, boats)."""
from __future__ import annotations

import math

from atlas import R, RM
from building import BROWN_SHUT, Building, Item, Roof, Storey
from geom import MB, V

WEATHERED = (0.95, 0.93, 0.9)
PILE_BOTTOM = -1.4


def piles(mb: MB, pts, top, r=0.12, lod=0):
    for (x, y) in pts:
        mb.cylinder((x, y, PILE_BOTTOM), r, top - PILE_BOTTOM, "TimberWeathered", seg=7 if lod == 0 else 4, caps=(False, True), tint=(0.8, 0.78, 0.74))


# ------------------------------------------------------------------------------------------------
# Boathouses
# ------------------------------------------------------------------------------------------------

def boathouse(hx, hy, loft, seed):
    storeys = [Storey(2.5, "TimberWeathered", rot=0)]
    items = {"front": [Item("boat", 0.0, 2.9 if hx < 4 else 3.4, 2.15, 0, z=0.0, shut=False)],
             "back": [Item("door", hx * 0.45, 0.9, 1.95, 0, z=0.25, shut=False, region="door_a1")],
             "px": [Item("small", -hy * 0.4, 0.7, 0.6, 0, 1.3, shut=False), Item("small", hy * 0.4, 0.7, 0.6, 0, 1.3, shut=False)],
             "nx": [Item("small", 0.0, 0.7, 0.6, 0, 1.3, shut=False)]}
    if loft:
        storeys.append(Storey(2.1, "Timber", off=0.04, rot=90))
        items["front"] += [Item("win", -1.5, 0.9, 1.0, 1, 0.6, shut=True), Item("win", 1.5, 0.9, 1.0, 1, 0.6, shut=True)]
        items["px"] += [Item("win", 0.0, 0.9, 1.0, 1, 0.6, shut=True)]
    return Building(
        hx=hx, hy=hy, seed=seed, storeys=storeys,
        roof=Roof(axis="y", pitch=33, eave=0.6, gable=0.9, thick=0.2, mat="RoofShingle", edge_mat="TimberWeathered",
                  soffit_mat="TimberWeathered", rafters=True, snowguard=False, gutters=False),
        plinth=0.0, gable_mat="TimberWeathered", gable_rot=0, gable_off=0.0, tint=(1, 1, 1), timber_tint=WEATHERED,
        shutter=BROWN_SHUT, frame="b", items=items,
    )


def build_boathouse(hx, hy, loft, seed):
    z0 = 0.35          # walls start just above the water

    def build(mb: MB, lod: int):
        b = boathouse(hx, hy, loft, seed)
        start = len(mb.faces)
        b.build(mb, lod)
        mb.translate((0, 0, z0), start)
        # piles under the walls and a side walkway on stilts
        pts = []
        n = max(2, int(2 * hy / 2.0) + 1)
        for k in range(n):
            y = -hy + 2 * hy * k / (n - 1)
            pts += [(-hx + 0.1, y), (hx - 0.1, y)]
        piles(mb, pts, z0, lod=lod)
        wx0, wx1 = hx + 0.05, hx + 1.25
        mb.box((wx0, -hy - 0.4, z0 + 0.12), (wx1, hy + 0.4, z0 + 0.22), "TimberWeathered", tint=WEATHERED, rot=90)
        piles(mb, [(wx1 - 0.12, y) for y in (-hy, 0.0, hy)], z0 + 0.12, r=0.1, lod=lod)
        # floor slab inside the walls is open water (boat slip): only a narrow ledge along the walls
        if lod == 0:
            mb.box((-hx + 0.05, -hy + 0.05, z0 - 0.08), (-hx + 0.7, hy - 0.05, z0 + 0.02), "TimberWeathered", tint=WEATHERED)
            mb.box((hx - 0.7, -hy + 0.05, z0 - 0.08), (hx - 0.05, hy - 0.05, z0 + 0.02), "TimberWeathered", tint=WEATHERED)
        return b
    return build


# ------------------------------------------------------------------------------------------------
# Piers
# ------------------------------------------------------------------------------------------------

DECK = 0.9


def deck(mb: MB, x0, x1, y0, y1, lod):
    mb.box((x0, y0, DECK - 0.07), (x1, y1, DECK), "TimberWeathered", tint=WEATHERED, rot=90, skip=("-y", "+y") if lod else ())
    if lod == 0:
        # board joints: thin dark strips every 1.2 m are in the texture; add stringers and caps
        for x in (x0 + 0.25, x1 - 0.25):
            mb.box((x - 0.08, y0, DECK - 0.32), (x + 0.08, y1, DECK - 0.07), "TimberWeathered", tint=(0.8, 0.78, 0.74), skip=("-y", "+y"))


def build_pier_straight(mb: MB, lod: int):
    hw = 1.2
    deck(mb, -hw, hw, -4.0, 4.0, lod)
    pts = [(x, y) for y in (-2.0, 2.0) for x in (-hw + 0.2, hw - 0.2)]
    piles(mb, pts, DECK - 0.3, lod=lod)
    if lod == 0:
        for y in (-2.0, 2.0):
            mb.box((-hw - 0.05, y - 0.09, DECK - 0.5), (hw + 0.05, y + 0.09, DECK - 0.32), "TimberWeathered", tint=(0.8, 0.78, 0.74))
        for y in (-3.0, 1.0):
            mb.box((hw - 0.25, y - 0.12, DECK), (hw - 0.05, y + 0.12, DECK + 0.08), "MetalDark")
            mb.box((hw - 0.2, y - 0.03, DECK + 0.08), (hw - 0.1, y + 0.03, DECK + 0.16), "MetalDark")


def build_pier_end(mb: MB, lod: int):
    deck(mb, -2.0, 2.0, -2.0, 2.0, lod)
    pts = [(x, y) for x in (-1.8, 0.0, 1.8) for y in (-1.8, 1.8)]
    piles(mb, pts, DECK - 0.3, lod=lod)
    if lod > 0:
        return
    for y in (-1.8, 1.8):
        mb.box((-2.05, y - 0.09, DECK - 0.5), (2.05, y + 0.09, DECK - 0.32), "TimberWeathered", tint=(0.8, 0.78, 0.74))
    # bollards (short thick posts) on the corners
    for (x, y) in ((-1.75, -1.75), (1.75, -1.75)):
        mb.cylinder((x, y, DECK), 0.14, 0.45, "TimberWeathered", seg=8, tint=(0.7, 0.68, 0.64))
        mb.cylinder((x, y, DECK + 0.45), 0.16, 0.05, "MetalDark", seg=8)
    # ladder down the front
    for x in (-0.3, 0.3):
        mb.box((x - 0.03, -2.06, -1.2), (x + 0.03, -2.0, DECK + 0.9), "Metal")
    for k in range(7):
        z = -1.0 + k * 0.3
        mb.cylinder((-0.3, -2.03, z), 0.018, 0.6, "Metal", seg=5, axis=(1, 0, 0), caps=(False, False))
    for x in (-0.3, 0.3):
        mb.cylinder((x, -2.03, DECK + 0.9), 0.03, 0.4, "Metal", seg=6, axis=(0, 1, 0))
    # lifebuoy on a post
    mb.box((1.6, 1.55, DECK), (1.7, 1.65, DECK + 1.3), "TimberWeathered", tint=(0.8, 0.78, 0.74))
    cx, cy, cz = 1.65, 1.5, DECK + 0.95
    seg, rr, r0 = 14, 0.07, 0.3
    for i in range(seg):
        for j in range(6):
            pts = []
            for (a, b) in ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)):
                th = 2 * math.pi * a / seg
                ph = 2 * math.pi * b / 6
                rad = r0 + rr * math.cos(ph)
                pts.append(V(cx + rad * math.cos(th), cy - rr * math.sin(ph), cz + rad * math.sin(th)))
            tint = (0.75, 0.04, 0.03) if (i // 2) % 2 == 0 else (1.0, 1.0, 1.0)
            mb.face(pts, "Hull", out=(pts[0] - V(cx, cy, cz)), smooth=True, tint=tint)


# ------------------------------------------------------------------------------------------------
# Boats (origin at the waterline, bow towards -Y = model front)
# ------------------------------------------------------------------------------------------------

def half_beam(t, bh, tm, transom):
    """Plan shape: pointed bow at t = -1, widest at tm, transom ratio at t = +1."""
    if t <= tm:
        f = (tm - t) / (1 + tm)
        return bh * max(0.0, 1 - f * f) ** 0.62
    f = (t - tm) / (1 - tm)
    return bh * (1 - (1 - transom) * f * f)


def hull(mb: MB, L, b_fn, zs_fn, zk_fn, mat_out, mat_in, tint_out, tint_in, stations=14, ring=6, inner=True, stripe=None):
    """Lofted hull along Y (bow at -Y = model front, transom at +Y). Returns the station rings
    [(x, z, y)] from keel (k = 0) to sheer (k = ring), starboard side (x >= 0)."""
    secs = []
    for i in range(stations + 1):
        t = -1 + 2 * i / stations
        y = t * L / 2
        b, zs, zk = b_fn(t), zs_fn(t), zk_fn(t)
        pts = []
        for k in range(ring + 1):
            ph = (math.pi / 2) * k / ring
            pts.append((b * math.sin(ph), zk + (zs - zk) * (1 - math.cos(ph)) ** 0.85, y))
        secs.append(pts)
    for side in (1, -1):
        for i in range(stations):
            for k in range(ring):
                quad = (secs[i][k], secs[i][k + 1], secs[i + 1][k + 1], secs[i + 1][k])
                P = [V(side * p[0], p[2], p[1]) for p in quad]
                tint = stripe if (stripe and k >= ring - 1) else tint_out
                mb.face(P, mat_out, out=V(side * 1.0, 0, -0.3), tint=tint, smooth=True)
                if inner:
                    Q = [V(side * p[0] * 0.94, p[2], p[1] + 0.03) for p in quad]
                    mb.face(Q, mat_in, out=V(-side * 1.0, 0, 0.5), tint=tint_in, smooth=True, rot=90)
        if inner:
            for i in range(stations):
                a, c = secs[i][ring], secs[i + 1][ring]
                P = [V(side * a[0], a[2], a[1]), V(side * c[0], c[2], c[1]),
                     V(side * c[0] * 0.94, c[2], c[1] + 0.03), V(side * a[0] * 0.94, a[2], a[1] + 0.03)]
                mb.face(P, mat_in, out=(0, 0, 1), tint=tint_in)
    return secs


def transom(mb: MB, sec, mat, tint, inner_mat=None, inner_tint=None):
    pts = [V(p[0], p[2], p[1]) for p in sec] + [V(-p[0], p[2], p[1]) for p in reversed(sec[1:])]
    mb.face(pts, mat, out=(0, 1, 0), tint=tint)
    if inner_mat:
        q = [V(p.x * 0.94, p.y - 0.03, p.z) for p in pts]
        mb.face(q, inner_mat, out=(0, -1, 0), tint=inner_tint)


def build_rowboat(mb: MB, lod: int):
    L = 4.1
    b_fn = lambda t: half_beam(t, 0.68, 0.15, 0.6)  # noqa: E731
    zs_fn = lambda t: 0.43 + 0.17 * max(0.0, -t) ** 2 + 0.05 * max(0.0, t) ** 2  # noqa: E731
    zk_fn = lambda t: -0.14 + 0.24 * max(0.0, -t) ** 3  # noqa: E731
    inside = (1.0, 0.8, 0.6)
    secs = hull(mb, L, b_fn, zs_fn, zk_fn, "Hull", "TimberWeathered", (0.92, 0.93, 0.9), inside,
                stations=16 if lod == 0 else 6, ring=6 if lod == 0 else 2, inner=True, stripe=(0.05, 0.2, 0.11))
    transom(mb, secs[-1], "Hull", (0.05, 0.2, 0.11), "TimberWeathered", inside)
    if lod == 0:
        for (y, w) in ((-0.6, 1.08), (0.55, 1.18), (1.6, 0.86)):
            mb.box((-w / 2, y - 0.14, 0.22), (w / 2, y + 0.14, 0.26), "TimberWeathered", tint=inside, rot=90)
        # floor boards
        mb.box((-0.3, -1.1, -0.06), (0.3, 1.7, -0.03), "TimberWeathered", tint=inside, rot=90, skip=("-z",))
        # oars resting on the thwarts, blades aft
        for x in (-0.28, 0.28):
            mb.cylinder((x, -1.05, 0.29), 0.025, 2.2, "TimberWeathered", seg=5, axis=(0, 1, 0), tint=inside)
            mb.box((x - 0.07, 1.15, 0.27), (x + 0.07, 1.75, 0.3), "TimberWeathered", tint=inside)
        # oarlocks
        for side in (-1, 1):
            mb.box((side * 0.6 - 0.02, 0.15, 0.5), (side * 0.6 + 0.02, 0.2, 0.58), "MetalDark")


def build_sailboat(mb: MB, lod: int):
    L = 6.4
    b_fn = lambda t: half_beam(t, 1.05, 0.12, 0.72)  # noqa: E731
    zs_fn = lambda t: 0.62 + 0.2 * max(0.0, -t) ** 2 + 0.05 * max(0.0, t) ** 2  # noqa: E731
    zk_fn = lambda t: -0.3 + 0.34 * max(0.0, -t) ** 2.5 + 0.2 * max(0.0, t) ** 2  # noqa: E731
    secs = hull(mb, L, b_fn, zs_fn, zk_fn, "Hull", "Hull", (1, 1, 1), (0.9, 0.9, 0.88), stations=18 if lod == 0 else 6,
                ring=6 if lod == 0 else 2, inner=False, stripe=(0.03, 0.06, 0.2))
    transom(mb, secs[-1], "Hull", (1, 1, 1))
    # deck between the sheer lines
    for i in range(len(secs) - 1):
        a, c = secs[i][-1], secs[i + 1][-1]
        mb.face([V(-a[0], a[2], a[1]), V(a[0], a[2], a[1]), V(c[0], c[2], c[1]), V(-c[0], c[2], c[1])],
                "TimberWeathered" if lod == 0 else "Hull", out=(0, 0, 1), tint=(1.0, 0.86, 0.66), rot=90)
    # cabin trunk with sloped sides and dark windows
    zb, zt = 0.6, 1.02
    bot = [V(-0.72, -1.45, zb), V(0.72, -1.45, zb), V(0.78, 0.45, zb), V(-0.78, 0.45, zb)]
    top = [V(-0.6, -1.2, zt), V(0.6, -1.2, zt), V(0.66, 0.45, zt), V(-0.66, 0.45, zt)]
    for i in range(4):
        j = (i + 1) % 4
        q = [bot[i], bot[j], top[j], top[i]]
        mid = (q[0] + q[1] + q[2] + q[3]) / 4
        mb.face(q, "Hull", out=V(mid.x, mid.y + 0.4, 0.3), tint=(0.97, 0.97, 0.95))
    mb.face(top, "Hull", out=(0, 0, 1), tint=(0.95, 0.95, 0.93))
    for side in (-1, 1):
        if lod == 0:
            for (y0, y1) in ((-1.0, -0.45), (-0.3, 0.25)):
                p = [V(side * (0.76 - 0.11 * 0.25), y0, zb + 0.13), V(side * (0.76 - 0.11 * 0.25), y1, zb + 0.13),
                     V(side * (0.76 - 0.11 * 0.72), y1, zb + 0.3), V(side * (0.76 - 0.11 * 0.72), y0, zb + 0.3)]
                p = [q + V(side * 0.012, 0, 0) for q in p]
                mb.face(p, "Details", out=(side, 0, 0.2), uv="rect", rect=R["dark"])
    # cockpit coaming with a darker floor
    mb.face([V(-0.62, 0.55, 0.705), V(0.62, 0.55, 0.705), V(0.62, 2.45, 0.705), V(-0.62, 2.45, 0.705)],
            "TimberWeathered", out=(0, 0, 1), tint=(0.55, 0.42, 0.3), rot=90)
    if lod == 0:
        for (mn, mx) in (((-0.68, 0.5, 0.62), (-0.62, 2.5, 0.8)), ((0.62, 0.5, 0.62), (0.68, 2.5, 0.8)),
                         ((-0.68, 0.5, 0.62), (0.68, 0.56, 0.8))):
            mb.box(mn, mx, "TimberWeathered", tint=(1.0, 0.78, 0.55))
    # keel fin, bulb and rudder
    mb.box((-0.06, -0.55, -1.0), (0.06, 0.55, -0.2), "MetalDark")
    mb.box((-0.04, 2.75, -0.72), (0.04, 3.15, 0.4), "Hull", tint=(0.9, 0.9, 0.88))
    # rig: mast, boom with furled sail under a cover, stays
    mx_, my = 0.0, -0.9
    mb.cylinder((mx_, my, 1.02), 0.065, 7.9, "Metal", seg=8 if lod == 0 else 4, r2=0.04)
    mb.cylinder((mx_, my + 0.05, 1.9), 0.05, 2.9, "Metal", seg=6 if lod == 0 else 4, axis=(0, 1, 0.03))
    mb.cylinder((mx_, my + 0.15, 1.76), 0.17, 2.6, "Canvas", seg=8 if lod == 0 else 4, axis=(0, 1, 0.03), r2=0.1)
    if lod == 0:
        top_ = V(mx_, my, 8.9)
        for (a, r) in ((V(0, -3.15, 0.84), 0.008), (V(0, 3.15, 0.7), 0.008), (V(1.0, -0.5, 0.64), 0.007), (V(-1.0, -0.5, 0.64), 0.007)):
            d = top_ - a
            mb.cylinder(a, r, d.length, "MetalDark", seg=3, axis=d, caps=(False, False), smooth=False)
        mb.box((-0.8, -0.95, 6.0), (0.8, -0.85, 6.04), "Metal")
        mb.box((-0.03, 2.3, 0.72), (0.03, 3.15, 0.76), "TimberWeathered", tint=(1.0, 0.78, 0.55))
        # bow pulpit
        for side in (-1, 1):
            mb.cylinder((side * 0.2, -2.85, 0.8), 0.015, 0.55, "Metal", seg=4)
        mb.cylinder((-0.2, -2.85, 1.35), 0.015, 0.4, "Metal", seg=4, axis=(1, 0, 0))


# ------------------------------------------------------------------------------------------------
# Fountain and wall
# ------------------------------------------------------------------------------------------------

STONE_TINT = (0.96, 0.93, 0.86)


def build_fountain(mb: MB, lod: int):
    n = 8
    ro, ri, h = 1.95, 1.72, 0.75
    ang = lambda i: 2 * math.pi * (i + 0.5) / n  # noqa: E731
    outer = [(ro * math.cos(ang(i)), ro * math.sin(ang(i))) for i in range(n)]
    inner = [(ri * math.cos(ang(i)), ri * math.sin(ang(i))) for i in range(n)]
    mb.prism(outer, -0.2, h - 0.08, "Concrete", top=False, tint=STONE_TINT)
    # overhanging rim slabs, inner walls and water
    rim = [(x * 1.03, y * 1.03) for x, y in outer]
    mb.prism(rim, h - 0.08, h, "Concrete", top=False, tint=STONE_TINT)
    for i in range(n):
        a, b = rim[i], rim[(i + 1) % n]
        c, d = inner[(i + 1) % n], inner[i]
        mb.face([V(a[0], a[1], h), V(b[0], b[1], h), V(c[0], c[1], h), V(d[0], d[1], h)], "Concrete", out=(0, 0, 1), tint=STONE_TINT)
        mb.face([V(d[0], d[1], 0.5), V(c[0], c[1], 0.5), V(c[0], c[1], h), V(d[0], d[1], h)], "Concrete",
                out=(-(c[0] + d[0]), -(c[1] + d[1]), 0), tint=STONE_TINT)
    mb.face([V(x, y, 0.64) for x, y in inner], "Water", out=(0, 0, 1))
    # turned stone column with base, capital and a copper finial; two copper spouts
    seg = 12 if lod == 0 else 6
    prof = [(0.36, 0.5), (0.36, 0.72), (0.27, 0.8), (0.24, 0.95), (0.21, 2.2), (0.26, 2.3), (0.34, 2.42), (0.34, 2.52), (0.0, 2.53)]
    mb.lathe(prof, "Concrete", seg=seg, smooth=False, tint=STONE_TINT)
    mb.lathe([(0.0, 2.53), (0.13, 2.56), (0.19, 2.68), (0.15, 2.8), (0.06, 2.9), (0.0, 2.98)], "Copper", seg=12 if lod == 0 else 5)
    if lod == 0:
        for a in (0.0, math.pi):
            d = V(math.cos(a), math.sin(a), -0.12).normalized()
            mb.cylinder(V(0, 0, 1.5) + d * 0.18, 0.028, 0.42, "Copper", seg=6, axis=d)
            mb.cylinder(V(0, 0, 1.5) + d * 0.6, 0.05, 0.05, "Copper", seg=6, axis=d)


def build_wall(mb: MB, lod: int):
    import random
    rnd = random.Random(42)
    L, h, wb, wt = 4.0, 1.0, 0.6, 0.46
    x0, x1 = -L / 2, L / 2
    mb.face([V(x0, -wb / 2, -0.2), V(x1, -wb / 2, -0.2), V(x1, -wt / 2, h), V(x0, -wt / 2, h)], "Stone", out=(0, -1, 0.1))
    mb.face([V(x0, wb / 2, -0.2), V(x1, wb / 2, -0.2), V(x1, wt / 2, h), V(x0, wt / 2, h)], "Stone", out=(0, 1, 0.1))
    mb.face([V(x0, -wt / 2, h), V(x1, -wt / 2, h), V(x1, wt / 2, h), V(x0, wt / 2, h)], "Stone", out=(0, 0, 1))
    # end faces (hidden when segments are chained end to end)
    for (x, s) in ((x0, -1), (x1, 1)):
        mb.face([V(x, -wb / 2, -0.2), V(x, wb / 2, -0.2), V(x, wt / 2, h), V(x, -wt / 2, h)], "Stone", out=(s, 0, 0))
    if lod > 0:
        return
    n = 11
    for i in range(n):
        cx = x0 + L * (i + 0.5) / n
        wv = L / n * 0.96
        hh = rnd.uniform(0.14, 0.22)
        tw = wt / 2 + rnd.uniform(0.02, 0.05)
        mb.box((cx - wv / 2, -tw, h - 0.02), (cx + wv / 2, tw, h + hh), "Stone", tint=(0.92, 0.92, 0.92))


SPECS = {
    "boathouse_a": lambda: {"build": build_boathouse(3.3, 5.8, False, 21), "category": "building", "lods": (120, 1200),
                            "colliders": [((-3.36, -5.86, -0.5), (3.36, 5.86, 2.85))]},
    "boathouse_b": lambda: {"build": build_boathouse(4.3, 6.8, True, 22), "category": "building", "lods": (120, 1200),
                            "colliders": [((-4.36, -6.86, -0.5), (4.36, 6.86, 4.95))]},
    "pier_straight_8m": lambda: {"build": build_pier_straight, "category": "prop", "lods": (120, 1200),
                                 "colliders": [((-1.2, -4.0, 0.6), (1.2, 4.0, 0.9))]},
    "pier_end": lambda: {"build": build_pier_end, "category": "prop", "lods": (120, 1200),
                         "colliders": [((-2.0, -2.0, 0.6), (2.0, 2.0, 0.9))]},
    "boat_rowboat": lambda: {"build": build_rowboat, "category": "boat", "lods": (120, 1200),
                             "colliders": [((-0.68, -2.05, -0.15), (0.68, 2.05, 0.55))]},
    "boat_sail_small": lambda: {"build": build_sailboat, "category": "boat", "lods": (120, 1200),
                                "colliders": [((-1.05, -3.2, -1.0), (1.05, 3.2, 1.05))]},
    "fountain_village": lambda: {"build": build_fountain, "category": "prop", "lods": (120, 1200),
                                 "colliders": [((-1.95, -1.95, 0), (1.95, 1.95, 0.75))]},
    "stone_wall_4m": lambda: {"build": build_wall, "category": "prop", "lods": (120, 1200),
                              "colliders": [((-2.0, -0.3, 0), (2.0, 0.3, 1.15))]},
}
