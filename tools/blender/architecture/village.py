"""Village landmarks: lakeside hotel, cafe with terrace, church with onion-dome tower."""
from __future__ import annotations

import math

from atlas import R, RM
from building import (BROWN_SHUT, CREAM, GREEN_SHUT, WHITE, Balcony, Building, Item, Roof, Storey)
from geom import MB, V

W, F, D = "win", "french", "door"


# ------------------------------------------------------------------------------------------------
# Hotel
# ------------------------------------------------------------------------------------------------

def hotel() -> Building:
    fr = []
    xs = [-10.6, -8.0, -5.4, 5.4, 8.0, 10.6]
    for f in (1, 2, 3):
        for x in xs:
            fr.append(Item(F, x, 1.0, 2.2, f, shut=False))
        fr.append(Item(W, -2.6, 1.0, 1.4, f, 0.85))
        fr.append(Item(W, 0.0, 1.0, 1.4, f, 0.85, fb=True))
        fr.append(Item(W, 2.6, 1.0, 1.4, f, 0.85))
    fr += [Item("shop", -8.0, 3.6, 2.2, 0, z=0.75, shut=False), Item("shop", -3.6, 2.4, 2.2, 0, z=0.75, shut=False),
           Item("glassdoor", 0.0, 1.6, 2.5, 0, shut=False), Item("shop", 3.6, 2.4, 2.2, 0, z=0.75, shut=False),
           Item("shop", 8.0, 3.6, 2.2, 0, z=0.75, shut=False)]
    back = []
    for f in (0, 1, 2, 3):
        for x in (-10.0, -6.5, -3.2, 3.2, 6.5, 10.0):
            back.append(Item(W, x, 1.0, 1.35, f, 0.9 if f else 1.0))
    back.append(Item(D, 0.0, 1.4, 2.3, 0, shut=False))
    side = []
    for f in (0, 1, 2, 3):
        for x in (-3.6, -1.2, 1.2, 3.6):
            side.append(Item(W, x, 1.0, 1.35, f, 0.9 if f else 1.0, fb=(f in (1, 2))))
    side.append(Item("attic", -1.4, 0.9, 1.0, z=13.0))
    side.append(Item("attic", 1.4, 0.9, 1.0, z=13.0))
    return Building(
        hx=12.9, hy=6.6, seed=7,
        storeys=[Storey(3.6), Storey(3.0), Storey(3.0), Storey(2.9, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="x", pitch=24, eave=1.5, gable=1.6, thick=0.32, knee=0.9, mat="RoofShingle"),
        plinth=0.55, tint=WHITE, shutter=GREEN_SHUT, frame="w",
        items={"front": fr, "back": back, "px": side, "nx": side},
        balconies=[Balcony("front", f, x0, x1, 1.4) for f in (1, 2, 3) for (x0, x1) in ((-11.9, -4.2), (4.2, 11.9))]
        + [Balcony("px", 1, -2.5, 2.5, 1.1), Balcony("nx", 1, -2.5, 2.5, 1.1)],
        chimneys=[(-6.0, 2.2, 0.7), (6.5, 2.2, 0.7)],
    )


def build_hotel(mb: MB, lod: int):
    b = hotel()
    b.build(mb, lod)
    # name board on the front wall above the entrance (between ground floor and first-floor windows)
    y = -b.hy - 0.06
    mb.face([V(-3.4, y, 3.65), V(3.4, y, 3.65), V(3.4, y, 4.45), V(-3.4, y, 4.45)], "Details", out=(0, -1, 0), uv="rect", rect=R["sign_hotel"])
    if lod == 0:
        mb.box((-3.45, y, 3.6), (3.45, y + 0.06, 4.5), "Timber", skip=("-y", "+y"))
        # entrance canopy: glass-and-steel on two posts
        mb.box((-1.8, -b.hy - 1.8, 3.05), (1.8, -b.hy, 3.2), "MetalDark")
        for x in (-1.6, 1.6):
            mb.cylinder((x, -b.hy - 1.65, 0.0), 0.06, 3.05, "MetalDark", seg=8)
    return b


# ------------------------------------------------------------------------------------------------
# Cafe
# ------------------------------------------------------------------------------------------------

def cafe() -> Building:
    return Building(
        hx=5.8, hy=2.9, seed=8,
        storeys=[Storey(3.5)],
        roof=Roof(axis="y", pitch=26, eave=0.9, gable=1.1, thick=0.26, mat="RoofShingle"),
        plinth=0.35, tint=CREAM, shutter=BROWN_SHUT, frame="b", gable_mat="Timber",
        items={
            "front": [Item("shop", -3.3, 3.0, 2.3, 0, z=0.6, shut=False), Item("glassdoor", 0.0, 1.3, 2.4, 0, shut=False),
                      Item("shop", 3.3, 3.0, 2.3, 0, z=0.6, shut=False), Item("attic", 0.0, 0.9, 0.9, z=5.0, shut=False)],
            "back": [Item(D, -3.0, 1.0, 2.1, 0, shut=False), Item(W, 0.5, 0.9, 1.1, 0, 1.2, shut=False), Item(W, 3.2, 0.9, 1.1, 0, 1.2, shut=False)],
            "px": [Item(W, -1.4, 1.2, 1.5, 0, 0.95, shut=True, fb=True), Item(W, 1.4, 1.2, 1.5, 0, 0.95, shut=True, fb=True)],
            "nx": [Item(W, -1.4, 1.2, 1.5, 0, 0.95, shut=True), Item(W, 1.4, 1.2, 1.5, 0, 0.95, shut=True)],
        },
        chimneys=[(2.8, 1.2, 0.5)],
    )


def build_cafe(mb: MB, lod: int):
    """Cafe body at the back of the 12 x 9 m footprint, a timber terrace (3 m) in front toward +Z/game."""
    b = cafe()
    start = len(mb.faces)
    b.build(mb, lod)
    mb.translate((0, 1.55, 0), start)
    y0 = -b.hy + 1.55          # front wall
    yt = -4.5                  # terrace edge
    # sign on the front gable
    mb.face([V(-2.6, y0 - 0.05, 3.62), V(2.6, y0 - 0.05, 3.62), V(2.6, y0 - 0.05, 4.32), V(-2.6, y0 - 0.05, 4.32)], "Details",
            out=(0, -1, 0), uv="rect", rect=R["sign_cafe"])
    # terrace deck (raised 0.35) on a stone base
    mb.box((-5.9, yt, -0.3), (5.9, y0, 0.27), "Stone", skip=("+y",), mats={"+z": "Stone"})
    mb.box((-5.9, yt, 0.27), (5.9, y0, 0.35), "TimberWeathered", skip=("+y", "-z"), rot=90)
    # awning over the terrace (striped fabric), sloping down from the wall
    mb.face([V(-5.6, y0 - 0.02, 3.05), V(5.6, y0 - 0.02, 3.05), V(5.6, y0 - 2.4, 2.45), V(-5.6, y0 - 2.4, 2.45)], "Details",
            out=(0, -0.3, 1), uv="rect", rect=R["awning"]) if lod == 0 else None
    if lod == 0:
        mb.face([V(-5.6, y0 - 2.4, 2.45), V(5.6, y0 - 2.4, 2.45), V(5.6, y0 - 2.4, 2.2), V(-5.6, y0 - 2.4, 2.2)], "Details",
                out=(0, -1, 0), uv="rect", rect=R["awning"])
        mb.face([V(-5.6, y0 - 0.02, 3.05), V(5.6, y0 - 0.02, 3.05), V(5.6, y0 - 2.4, 2.45), V(-5.6, y0 - 2.4, 2.45)], "Details",
                out=(0, 0.3, -1), uv="rect", rect=R["awning"])
        # railing with slats along the terrace edge (gap for the steps in the middle)
        v0, v1 = RM["bal_b"][1], RM["bal_b"][3]
        for (xa, xb) in ((-5.85, -1.0), (1.0, 5.85)):
            mb.face([V(xa, yt + 0.05, 0.4), V(xb, yt + 0.05, 0.4), V(xb, yt + 0.05, 1.25), V(xa, yt + 0.05, 1.25)], "DetailsMask",
                    out=(0, -1, 0), uvs=[(0, v0), ((xb - xa) / 1.6, v0), ((xb - xa) / 1.6, v1), (0, v1)])
            mb.box((xa, yt, 1.25), (xb, yt + 0.12, 1.32), "Timber")
            for x in (xa, xb):
                mb.box((x - 0.05, yt, 0.35), (x + 0.05, yt + 0.1, 1.3), "Timber")
        for x in (-5.85, 5.85):
            mb.face([V(x, yt + 0.05, 0.4), V(x, y0, 0.4), V(x, y0, 1.25), V(x, yt + 0.05, 1.25)], "DetailsMask",
                    out=(1 if x > 0 else -1, 0, 0), uvs=[(0, v0), ((y0 - yt) / 1.6, v0), ((y0 - yt) / 1.6, v1), (0, v1)])
        # steps
        mb.box((-1.0, yt - 0.35, -0.2), (1.0, yt, 0.17), "Stone")
        # tables with parasols
        for (x, y) in ((-3.8, -3.3), (0.0, -2.6), (3.8, -3.3)):
            mb.cylinder((x, y, 0.35), 0.38, 0.03, "TimberWeathered", seg=10, smooth=False)
            mb.box((x - 0.4, y - 0.4, 1.06), (x + 0.4, y + 0.4, 1.1), "Timber")
            mb.cylinder((x, y, 0.35), 0.035, 2.2, "MetalDark", seg=6)
            mb.lathe([(0.03, 2.75), (1.25, 2.3), (1.2, 2.22)], "Hull", seg=8, c=(x, y, 0.0), smooth=False, tint=(0.62, 0.6, 0.55))
            for k in range(4):
                a = k * math.pi / 2 + 0.4
                cx, cy = x + math.cos(a) * 0.75, y + math.sin(a) * 0.75
                mb.box((cx - 0.2, cy - 0.2, 0.78), (cx + 0.2, cy + 0.2, 0.82), "MetalDark")
                mb.box((cx - 0.2, cy - 0.2, 0.35), (cx - 0.17, cy - 0.17, 0.8), "MetalDark")
                mb.box((cx + 0.17, cy + 0.17, 0.35), (cx + 0.2, cy + 0.2, 0.8), "MetalDark")
    else:
        mb.box((-5.9, yt, 0.35), (5.9, yt + 0.1, 1.3), "Timber", skip=("-z",))
        mb.face([V(-5.6, y0, 3.05), V(5.6, y0, 3.05), V(5.6, y0 - 2.4, 2.45), V(-5.6, y0 - 2.4, 2.45)], "Details",
                out=(0, -0.3, 1), uv="rect", rect=R["awning"])
    return b


# ------------------------------------------------------------------------------------------------
# Church
# ------------------------------------------------------------------------------------------------

def church_nave() -> Building:
    arch = [Item("arch", x, 1.3, 3.6, 0, 2.6, shut=False, depth=0.45) for x in (-5.4, -1.8, 1.8, 5.4)]
    return Building(
        hx=6.0, hy=8.5, seed=9,
        storeys=[Storey(8.6)],
        roof=Roof(axis="y", pitch=47, eave=0.55, gable=0.45, thick=0.3, mat="RoofSlate", edge_mat="Plaster", soffit_mat="Plaster",
                  purlins=False, rafters=False, snowguard=True, gutters=True),
        plinth=0.7, gable_mat="Plaster", gable_rot=0.0, gable_off=0.0, tint=WHITE, frame="w",
        items={"px": arch, "nx": arch,
               "front": [Item("arch", -3.8, 1.1, 3.0, 0, 3.0, shut=False, depth=0.45), Item("arch", 3.8, 1.1, 3.0, 0, 3.0, shut=False, depth=0.45)],
               "back": []},
    )


def onion(mb: MB, cx, cy, z0, mat="Copper", lod=0):
    prof = [(2.05, z0), (2.4, z0 + 0.55), (2.65, z0 + 1.1), (2.78, z0 + 1.7), (2.72, z0 + 2.15), (2.5, z0 + 2.6), (2.05, z0 + 3.25),
            (1.6, z0 + 3.6), (1.2, z0 + 3.9), (0.85, z0 + 4.15), (0.62, z0 + 4.35), (0.42, z0 + 4.8)]
    if lod:
        prof = prof[::2] + [prof[-1]]
        mb.lathe(prof, mat, seg=10, c=(cx, cy, 0))
        mb.cylinder((cx, cy, z0 + 4.8), 0.5, 2.6, mat, seg=6, r2=0.05)
        mb.box((cx - 0.04, cy - 0.04, z0 + 7.4), (cx + 0.04, cy + 0.04, z0 + 8.6), "MetalDark")
        mb.box((cx - 0.38, cy - 0.04, z0 + 7.95), (cx + 0.38, cy + 0.04, z0 + 8.05), "MetalDark")
        return
    mb.lathe(prof, mat, seg=32, c=(cx, cy, 0))
    # lantern
    zl = z0 + 4.8
    mb.cylinder((cx, cy, zl), 0.55, 1.3, "Plaster", seg=10, caps=(False, False))
    mb.lathe([(0.75, zl + 1.3), (0.85, zl + 1.55), (0.75, zl + 1.8), (0.55, zl + 2.05), (0.32, zl + 2.3), (0.18, zl + 2.5), (0.08, zl + 2.8)], mat, seg=20, c=(cx, cy, 0))
    mb.cylinder((cx, cy, zl + 2.8), 0.045, 1.6, "MetalDark", seg=6)
    mb.lathe([(0.0, zl + 3.2), (0.14, zl + 3.3), (0.0, zl + 3.42)], "Metal", seg=8, c=(cx, cy, 0))
    # cross
    mb.box((cx - 0.035, cy - 0.035, zl + 3.4), (cx + 0.035, cy + 0.035, zl + 4.55), "MetalDark")
    mb.box((cx - 0.38, cy - 0.035, zl + 3.95), (cx + 0.38, cy + 0.035, zl + 4.03), "MetalDark")


def build_church(mb: MB, lod: int):
    nave = church_nave()
    start = len(mb.faces)
    nave.build(mb, lod)
    ny = 1.4                                   # nave centre (y); tower in front, apse behind
    mb.translate((0, ny, 0), start)
    # apse: half octagon behind the nave
    ya = ny + nave.hy
    ra = 4.6
    pts = [(ra * math.cos(math.radians(a)), ya + ra * math.sin(math.radians(a))) for a in (0, 45, 90, 135, 180)]
    poly = pts
    za = 7.4
    n = len(poly)
    for i in range(n - 1):
        (xa, ya_), (xb, yb) = poly[i], poly[i + 1]
        mb.face([V(xa, ya_, -0.3), V(xb, yb, -0.3), V(xb, yb, 0.7), V(xa, ya_, 0.7)], "Stone", out=(xa + xb, ya_ + yb - 2 * ya, 0))
        mb.face([V(xa, ya_, 0.7), V(xb, yb, 0.7), V(xb, yb, za), V(xa, ya_, za)], "Plaster", out=(xa + xb, ya_ + yb - 2 * ya, 0))
        if lod == 0 and i in (1, 2):
            # tall window on the diagonal faces
            mx, my = (xa + xb) / 2, (ya_ + yb) / 2
            d = V(xb - xa, yb - ya_, 0).normalized()
            nn = V(d.y, -d.x, 0)
            if nn.dot(V(mx, my - ya, 0)) < 0:
                nn = -nn
            c = V(mx, my, 0) + nn * 0.03
            mb.face([c - d * 0.55 + V(0, 0, 2.6), c + d * 0.55 + V(0, 0, 2.6), c + d * 0.55 + V(0, 0, 5.9), c - d * 0.55 + V(0, 0, 5.9)],
                    "Details", out=nn, uv="rect", rect=R["win_arch"])
    # apse roof: cone-like facets to an apex level with the nave eave
    apex = V(0, ya, za + 3.6)
    ov = 0.45
    for i in range(n - 1):
        (xa, ya_), (xb, yb) = poly[i], poly[i + 1]
        ea = V(xa, ya_, za) + (V(xa, ya_ - ya, 0).normalized() * ov) - V(0, 0, ov * 0.78)
        eb = V(xb, yb, za) + (V(xb, yb - ya, 0).normalized() * ov) - V(0, 0, ov * 0.78)
        mb.face([ea, eb, apex], "RoofSlate", out=((ea + eb) / 2 - apex) + V(0, 0, 2.0))
        mb.face([ea, eb, V(xb, yb, za - 0.02), V(xa, ya_, za - 0.02)], "Plaster", out=(0, 0, -1))
    # tower in front of the nave
    th = 2.7
    ty = ny - nave.hy - th + 0.2
    zt = 24.0
    tower = Building(hx=th, hy=th, seed=10, storeys=[Storey(zt)],
                     roof=Roof(axis="y", pitch=1, eave=0.0, gable=0.0, thick=0.01, purlins=False, rafters=False, snowguard=False, gutters=False),
                     plinth=0.8, gable_mat="Plaster", gable_rot=0.0, gable_off=0.0, tint=WHITE,
                     items={k: [Item("church", 0.0, 1.8, 3.3, 0, shut=False)] if k == "front" else [Item("arch", 0.0, 0.8, 2.2, 0, 7.0, shut=False, depth=0.4)]
                            for k in ("front", "back", "px", "nx")})
    for k in ("front", "back", "px", "nx"):
        if k != "back":
            tower.items[k] += [Item("belfry", 0.0, 1.5, 3.2, 0, 19.2, shut=False, depth=0.35)]
        else:
            tower.items[k] = [Item("belfry", 0.0, 1.5, 3.2, 0, 19.2, shut=False, depth=0.35)]
    start = len(mb.faces)
    # build only the walls (no roof)
    mb.tint = WHITE
    for fac in ("front", "back", "px", "nx"):
        tower._facade(mb, fac, lod)
    mb.translate((0, ty, 0), start)
    # clock faces
    for (n_, c) in (((0, -1, 0), V(0, ty - th - 0.05, 16.6)), ((1, 0, 0), V(th + 0.05, ty, 16.6)), ((-1, 0, 0), V(-th - 0.05, ty, 16.6))):
        nn = V(n_)
        u = V(0, 0, 1).cross(nn)
        mb.face([c - u * 0.85 - V(0, 0, 0.85), c + u * 0.85 - V(0, 0, 0.85), c + u * 0.85 + V(0, 0, 0.85), c - u * 0.85 + V(0, 0, 0.85)],
                "Details", out=nn, uv="rect", rect=R["clock"])
    # cornices
    for z, d, h in ((zt - 0.35, 0.22, 0.35), (14.6, 0.1, 0.2)):
        mb.box((-th - d, ty - th - d, z), (th + d, ty + th + d, z + h), "Plaster", tint=(0.9, 0.9, 0.88))
    # tower top: flat cap, copper skirt to the drum, onion dome
    mb.box((-th - 0.22, ty - th - 0.22, zt), (th + 0.22, ty + th + 0.22, zt + 0.05), "Copper")
    corners = [V(-th - 0.22, ty - th - 0.22, zt + 0.05), V(th + 0.22, ty - th - 0.22, zt + 0.05), V(th + 0.22, ty + th + 0.22, zt + 0.05), V(-th - 0.22, ty + th + 0.22, zt + 0.05)]
    rr = 2.05
    seg = 20 if lod == 0 else 8
    ring = [V(rr * math.cos(2 * math.pi * i / seg), ty + rr * math.sin(2 * math.pi * i / seg), zt + 1.0) for i in range(seg)]
    # skirt: from each square edge to the arc of ring points facing it
    for k in range(4):
        a, b = corners[k], corners[(k + 1) % 4]
        mid = (a + b) / 2
        dirv = V(mid.x, mid.y - ty, 0).normalized()
        sel = [p for p in ring if V(p.x, p.y - ty, 0).normalized().dot(dirv) > 0.68]
        sel.sort(key=lambda p: (p - a).length)
        mb.face([a, b] + list(reversed(sel)), "Copper", out=dirv + V(0, 0, 1.5))
        # corner triangles
        nxt = corners[(k + 1) % 4]
        ra_ = min(ring, key=lambda p: (p - nxt).length)
        mb.face([nxt, sel[-1] if (sel[-1] - nxt).length < (sel[0] - nxt).length else sel[0], ra_], "Copper", out=V(nxt.x, nxt.y - ty, 3))
    mb.cylinder((0, ty, zt + 0.05), rr, 0.96, "Plaster", seg=seg, caps=(False, False))
    onion(mb, 0, ty, zt + 1.0, lod=lod)
    return nave, ty, th


def church_colliders():
    nave = church_nave()
    ny = 1.4
    th = 2.7
    ty = ny - nave.hy - th + 0.2
    return [((-6.06, ny - 8.56, 0), (6.06, ny + 8.56, 8.6)), ((-th - 0.05, ty - th - 0.05, 0), (th + 0.05, ty + th + 0.05, 24.0)),
            ((-4.6, ny + 8.5, 0), (4.6, ny + 8.5 + 4.6, 7.4))]


SPECS = {
    "hotel_lake": lambda: {"build": build_hotel, "category": "building", "lods": (120, 1200),
                           "colliders": [((-12.96, -6.66, 0), (12.96, 6.66, 12.5))]},
    "cafe_lake": lambda: {"build": build_cafe, "category": "building", "lods": (120, 1200),
                          "colliders": [((-5.86, -1.4, 0), (5.86, 4.5, 3.5)), ((-5.9, -4.5, 0), (5.9, -1.35, 1.3))]},
    "church": lambda: {"build": build_church, "category": "building", "lods": (120, 1200), "colliders": church_colliders()},
}
