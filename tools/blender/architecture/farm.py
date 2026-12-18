"""Farm buildings (Hofstetten, Sonnhang), the wayside chapel and the mountain hut (Kaltenjoch)."""
from __future__ import annotations

import math

from atlas import R
from building import (BROWN_SHUT, CREAM, GREEN_SHUT, RED_SHUT, TIMBER_DARK, WHITE, Balcony, Building, Item, Roof, Storey)
from geom import MB, V
from village import onion

W, F, D = "win", "french", "door"
WEATHERED = (0.95, 0.93, 0.9)


def _spec(make, colliders, extra=None, shift=(0, 0, 0)):
    def build(mb: MB, lod: int):
        b = make()
        start = len(mb.faces)
        b.build(mb, lod)
        if extra:
            extra(mb, lod, b)
        if any(shift):
            mb.translate(shift, start)
        return b
    return lambda: {"build": build, "category": "building", "lods": (120, 1200), "colliders": colliders}


def _footprint(b: Building, shift=(0, 0, 0), h=None):
    sx, sy, _ = shift
    return [((-b.hx - 0.06 + sx, -b.hy - 0.06 + sy, 0), (b.hx + 0.06 + sx, b.hy + 0.06 + sy, h or b.z_eave))]


def farmhouse_a() -> Building:
    """Einhof: living quarters (left) and stable + hay loft (right) under one long roof."""
    return Building(
        hx=7.9, hy=6.2, seed=11,
        storeys=[Storey(3.0), Storey(2.8, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="x", pitch=29, eave=1.4, gable=1.5, thick=0.3, knee=0.5, mat="RoofShingle"),
        tint=WHITE, shutter=GREEN_SHUT, frame="w", timber_tint=TIMBER_DARK,
        items={
            "front": [Item(W, -6.4, 1.0, 1.3, 0, 1.0, fb=True), Item(W, -4.4, 1.0, 1.3, 0, 1.0, fb=True), Item(D, -2.4, 1.05, 2.15, 0, shut=False),
                      Item(W, -0.6, 1.0, 1.3, 0, 1.0), Item("small", 2.2, 0.7, 0.6, 0, 1.4, shut=False), Item("small", 4.2, 0.7, 0.6, 0, 1.4, shut=False),
                      Item(D, 6.2, 1.2, 2.2, 0, shut=False, region="door_a1"),
                      Item(W, -6.3, 1.0, 1.2, 1, 0.7), Item(F, -4.3, 0.95, 2.05, 1, shut=False), Item(W, -2.3, 1.0, 1.2, 1, 0.7),
                      Item("dark", 4.2, 2.6, 1.6, 1, 0.5, shut=False)],
            "back": [Item(W, 6.0, 1.0, 1.3, 0, 1.0), Item(W, 3.0, 1.0, 1.3, 0, 1.0), Item("small", -2.5, 0.7, 0.6, 0, 1.4, shut=False),
                     Item("small", -5.5, 0.7, 0.6, 0, 1.4, shut=False), Item(W, 5.0, 1.0, 1.2, 1, 0.7), Item(W, 2.0, 1.0, 1.2, 1, 0.7)],
            "px": [Item("barn", 0.0, 3.2, 3.1, 0, shut=False), Item("dark", 0.0, 1.8, 1.6, z=6.3, shut=False),
                   Item("louver", -3.0, 1.2, 0.6, z=4.6, shut=False), Item("louver", 3.0, 1.2, 0.6, z=4.6, shut=False)],
            "nx": [Item(W, -2.8, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 0.0, 1.0, 1.3, 0, 1.0), Item(W, 2.8, 1.0, 1.3, 0, 1.0, fb=True),
                   Item(W, -2.6, 1.0, 1.2, 1, 0.7), Item(W, 0.0, 1.0, 1.2, 1, 0.7), Item(W, 2.6, 1.0, 1.2, 1, 0.7),
                   Item("attic", 0.0, 0.8, 0.9, z=6.7, shut=False)],
        },
        balconies=[Balcony("front", 1, -7.6, -1.2, 1.2)],
        chimneys=[(-4.0, 1.0, 0.6)],
    )


def farmhouse_b() -> Building:
    """Gable-fronted farmhouse; the rear half is the barn (stable windows, hay door, barn door at the back)."""
    return Building(
        hx=6.8, hy=5.8, seed=12,
        storeys=[Storey(2.9), Storey(2.7, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="y", pitch=26, eave=1.2, gable=1.6, thick=0.28, knee=0.7, mat="RoofShingle"),
        tint=CREAM, shutter=BROWN_SHUT, frame="b",
        items={
            "front": [Item(W, -4.6, 1.0, 1.3, 0, 1.0, fb=True), Item(W, -2.4, 1.0, 1.3, 0, 1.0, fb=True), Item(D, 0.2, 1.05, 2.15, 0, shut=False),
                      Item(W, 2.6, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 4.7, 1.0, 1.3, 0, 1.0),
                      Item(W, -4.0, 1.0, 1.2, 1, 0.75), Item(F, -1.3, 0.95, 2.05, 1, shut=False), Item(F, 1.3, 0.95, 2.05, 1, shut=False),
                      Item(W, 4.0, 1.0, 1.2, 1, 0.75), Item("attic", 0.0, 0.8, 0.9, z=7.2, shut=False)],
            "back": [Item("barn", 0.0, 3.4, 2.8, 0, shut=False), Item("dark", 0.0, 2.2, 1.5, 1, 0.6, shut=False),
                     Item("louver", 0.0, 1.0, 0.8, z=7.0, shut=False)],
            "px": [Item(W, -3.6, 1.0, 1.3, 0, 1.0, fb=True), Item(W, -1.4, 1.0, 1.3, 0, 1.0), Item("small", 1.8, 0.7, 0.6, 0, 1.4, shut=False),
                   Item("small", 3.8, 0.7, 0.6, 0, 1.4, shut=False), Item(W, -3.0, 1.0, 1.1, 1, 0.6), Item("dark", 2.8, 1.6, 1.0, 1, 0.6, shut=False)],
            "nx": [Item("small", -3.8, 0.7, 0.6, 0, 1.4, shut=False), Item(D, -1.6, 1.1, 2.1, 0, shut=False, region="door_a1"),
                   Item(W, 1.6, 1.0, 1.3, 0, 1.0), Item(W, 3.8, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 3.0, 1.0, 1.1, 1, 0.6)],
        },
        balconies=[Balcony("front", 1, -5.6, 5.6, 1.2), Balcony("nx", 1, 0.8, 4.8, 1.0, kind="b", flowers=False)],
        chimneys=[(-2.2, -2.0, 0.6)],
    )


def barn(hx, hy, h0, h1, pitch, seed, side_n=5):
    sm = [Item("small", -hy + (2 * hy) * (k + 0.5) / side_n, 0.75, 0.55, 0, 1.5, shut=False) for k in range(side_n)]
    up = [Item("louver", x, 1.4, 0.7, 1, 1.4, shut=False) for x in (-hy * 0.5, hy * 0.5)]
    return Building(
        hx=hx, hy=hy, seed=seed,
        storeys=[Storey(h0, "Stone"), Storey(h1, "TimberWeathered", off=0.04, rot=0)],
        roof=Roof(axis="y", pitch=pitch, eave=1.1, gable=1.0, thick=0.26, mat="RoofShingle", edge_mat="TimberWeathered",
                  soffit_mat="TimberWeathered", snowguard=True, gutters=False),
        plinth=0.0, gable_mat="TimberWeathered", gable_rot=0, tint=(1, 1, 1), timber_tint=WEATHERED,
        items={
            "front": [Item("barn", -hx * 0.35, 3.4, min(3.2, h0 - 0.1), 0, shut=False), Item(D, hx * 0.5, 1.1, 2.1, 0, shut=False, region="door_a1"),
                      Item("dark", 0.0, 2.6, 2.0, 1, 0.8, shut=False), Item("louver", 0.0, 1.2, 0.8, z=h0 + h1 + 1.6, shut=False)],
            "back": [Item("barn", 0.0, 3.6, min(3.2, h0 - 0.1), 0, shut=False), Item("louver", 0.0, 1.2, 0.8, z=h0 + h1 + 1.4, shut=False)],
            "px": sm + up, "nx": sm + up,
        },
    )


def barn_a():
    return barn(8.8, 11.8, 3.2, 3.6, 29, 13, 6)


def barn_b():
    return barn(6.8, 8.8, 2.8, 3.1, 31, 14, 4)


def hay_barn() -> Building:
    return Building(
        hx=2.9, hy=3.9, seed=15,
        storeys=[Storey(2.7, "TimberWeathered", rot=90, logs=True, off=0.02)],
        roof=Roof(axis="y", pitch=27, eave=0.55, gable=0.6, thick=0.18, mat="RoofShingle", edge_mat="TimberWeathered",
                  soffit_mat="TimberWeathered", purlins=True, rafters=False, snowguard=False, gutters=False),
        plinth=0.45, gable_mat="TimberWeathered", gable_rot=90, gable_off=0.0, tint=(1, 1, 1), timber_tint=WEATHERED,
        items={"front": [Item("barn", 0.0, 1.6, 1.9, 0, z=0.5, shut=False), Item("dark", 0.0, 1.2, 0.7, z=3.0, shut=False)],
               "back": [Item("dark", 0.0, 1.0, 0.6, z=2.9, shut=False)]},
    )


def garage_shed() -> Building:
    return Building(
        hx=2.9, hy=3.4, seed=16,
        storeys=[Storey(2.6, "Timber", rot=90)],
        roof=Roof(axis="y", pitch=21, eave=0.5, gable=0.6, thick=0.18, mat="RoofShingle", purlins=True, rafters=False,
                  snowguard=False, gutters=True),
        plinth=0.25, gable_mat="Timber", gable_rot=90, gable_off=0.0, tint=(1, 1, 1),
        items={"front": [Item("garage", 0.0, 2.5, 2.2, 0, shut=False)], "px": [Item("small", 0.8, 0.7, 0.6, 0, 1.3, shut=False)],
               "nx": [Item(D, -1.2, 0.9, 2.0, 0, shut=False, region="door_a1")]},
    )


def chapel() -> Building:
    return Building(
        hx=1.85, hy=2.3, seed=17,
        storeys=[Storey(3.2)],
        roof=Roof(axis="y", pitch=50, eave=0.35, gable=0.55, thick=0.2, mat="RoofShingle", edge_mat="Timber", soffit_mat="Timber",
                  purlins=False, rafters=True, snowguard=False, gutters=False),
        plinth=0.35, gable_mat="Plaster", gable_rot=0.0, gable_off=0.0, tint=WHITE,
        items={"front": [Item("chapel", 0.0, 1.25, 2.3, 0, z=0.35, shut=False, depth=0.35)],
               "px": [Item("arch", 0.0, 0.55, 1.1, 0, 1.4, shut=False, region="win_chapel", depth=0.3)],
               "nx": [Item("arch", 0.0, 0.55, 1.1, 0, 1.4, shut=False, region="win_chapel", depth=0.3)]},
    )


def chapel_extra(mb: MB, lod: int, b: Building):
    """Bell turret on the front of the ridge with a small onion."""
    zr = b.ridge_z() + b.roof.thick
    y0 = -b.hy + 0.6
    mb.box((-0.35, y0 - 0.35, zr - 0.6), (0.35, y0 + 0.35, zr + 0.75), "Timber", skip=("-z",))
    if lod == 0:
        for (n, c) in (((0, -1, 0), V(0, y0 - 0.36, zr + 0.35)), ((0, 1, 0), V(0, y0 + 0.36, zr + 0.35))):
            nn = V(n)
            u = V(0, 0, 1).cross(nn)
            mb.face([c - u * 0.2 - V(0, 0, 0.3), c + u * 0.2 - V(0, 0, 0.3), c + u * 0.2 + V(0, 0, 0.3), c - u * 0.2 + V(0, 0, 0.3)],
                    "Details", out=nn, uv="rect", rect=R["belfry"])
    mb.box((-0.45, y0 - 0.45, zr + 0.75), (0.45, y0 + 0.45, zr + 0.82), "Copper")
    prof = [(0.32, zr + 0.82), (0.42, zr + 1.0), (0.38, zr + 1.2), (0.22, zr + 1.38), (0.1, zr + 1.5), (0.06, zr + 1.62)]
    mb.lathe(prof, "Copper", seg=12 if lod == 0 else 6, c=(0, y0, 0))
    mb.box((-0.02, y0 - 0.02, zr + 1.6), (0.02, y0 + 0.02, zr + 2.0), "MetalDark")
    mb.box((-0.12, y0 - 0.02, zr + 1.82), (0.12, y0 + 0.02, zr + 1.86), "MetalDark")


def hut() -> Building:
    return Building(
        hx=6.8, hy=4.7, seed=18,
        storeys=[Storey(2.8, "Stone"), Storey(2.6, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="x", pitch=25, eave=1.4, gable=1.5, thick=0.3, knee=0.6, mat="RoofShingle"),
        plinth=0.0, tint=(1, 1, 1), shutter=RED_SHUT, frame="b",
        items={
            "front": [Item(W, -5.0, 1.0, 1.2, 0, 1.0, depth=0.35), Item(W, -3.0, 1.0, 1.2, 0, 1.0, depth=0.35, fb=True),
                      Item(D, -0.6, 1.1, 2.1, 0, shut=False), Item(W, 1.6, 1.0, 1.2, 0, 1.0, depth=0.35, fb=True),
                      Item(W, 3.6, 1.0, 1.2, 0, 1.0, depth=0.35), Item(W, 5.4, 0.8, 1.0, 0, 1.1, depth=0.35, shut=False),
                      Item(W, -4.6, 0.95, 1.1, 1, 0.6), Item(F, -1.6, 0.9, 1.95, 1, shut=False), Item(F, 1.6, 0.9, 1.95, 1, shut=False),
                      Item(W, 4.6, 0.95, 1.1, 1, 0.6)],
            "back": [Item("small", -4.0, 0.7, 0.6, 0, 1.3, shut=False), Item(D, 0.0, 1.0, 2.0, 0, shut=False, region="door_a1"),
                     Item("small", 4.0, 0.7, 0.6, 0, 1.3, shut=False), Item(W, -3.0, 0.95, 1.1, 1, 0.6), Item(W, 3.0, 0.95, 1.1, 1, 0.6)],
            "px": [Item(W, -2.0, 1.0, 1.2, 0, 1.0, depth=0.35), Item(W, 2.0, 1.0, 1.2, 0, 1.0, depth=0.35),
                   Item(W, -1.6, 0.95, 1.15, 1, 0.75), Item(W, 1.6, 0.95, 1.15, 1, 0.75), Item("attic", 0.0, 0.8, 0.9, z=6.5, shut=False)],
            "nx": [Item(W, 0.0, 1.0, 1.2, 0, 1.0, depth=0.35), Item(W, -1.6, 0.95, 1.15, 1, 0.75), Item(W, 1.6, 0.95, 1.15, 1, 0.75)],
        },
        balconies=[Balcony("front", 1, -6.0, 6.0, 1.2)],
        chimneys=[(3.5, 1.0, 0.7)],
    )


def hut_extra(mb: MB, lod: int, b: Building):
    """Name board under the balcony and a flagstone terrace with benches and tables in front."""
    y = -b.hy
    mb.face([V(-3.6, y - 0.04, 2.05), V(-0.9 - 0.75, y - 0.04, 2.05), V(-0.9 - 0.75, y - 0.04, 2.55), V(-3.6, y - 0.04, 2.55)], "Details", out=(0, -1, 0),
            uv="rect", rect=R["sign_hut"]) if False else None
    mb.face([V(1.0, y - 0.05, 2.32), V(5.6, y - 0.05, 2.32), V(5.6, y - 0.05, 2.75), V(1.0, y - 0.05, 2.75)], "Details", out=(0, -1, 0),
            uv="rect", rect=R["sign_hut"])
    yt = y - 2.6
    mb.box((-6.9, yt, -0.35), (6.9, y, 0.12), "Stone")
    if lod > 0:
        return
    for x in (-4.2, 0.9, 4.4):
        # table + two benches (rustic, timber)
        mb.box((x - 0.9, yt + 0.9, 0.82), (x + 0.9, yt + 1.6, 0.88), "TimberWeathered")
        for dx in (-0.7, 0.7):
            mb.box((x + dx - 0.06, yt + 1.2, 0.12), (x + dx + 0.06, yt + 1.3, 0.82), "TimberWeathered")
        for by in (yt + 0.45, yt + 2.05):
            mb.box((x - 0.9, by - 0.15, 0.5), (x + 0.9, by + 0.15, 0.55), "TimberWeathered")
            for dx in (-0.7, 0.7):
                mb.box((x + dx - 0.05, by - 0.1, 0.12), (x + dx + 0.05, by + 0.1, 0.5), "TimberWeathered")


SPECS = {
    "farmhouse_a": _spec(farmhouse_a, _footprint(farmhouse_a())),
    "farmhouse_b": _spec(farmhouse_b, _footprint(farmhouse_b())),
    "barn_a": _spec(barn_a, _footprint(barn_a())),
    "barn_b": _spec(barn_b, _footprint(barn_b())),
    "hay_barn": _spec(hay_barn, _footprint(hay_barn())),
    "garage_shed": _spec(garage_shed, _footprint(garage_shed())),
    "chapel_wayside": _spec(chapel, _footprint(chapel()), chapel_extra),
    "mountain_hut": _spec(hut, _footprint(hut(), (0, 1.3, 0)) + [((-6.9, -4.7 + 1.3 - 2.6, 0), (6.9, -4.7 + 1.3, 0.12))], hut_extra, shift=(0, 1.3, 0)),
}
