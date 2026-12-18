"""Village houses: four alpine chalets, two town houses (Vellhaven)."""
from __future__ import annotations

from building import (BROWN_SHUT, CREAM, GREEN_SHUT, GREY_SHUT, OCHRE, RED_SHUT, SALMON, TIMBER_DARK, WHITE,
                      Balcony, Building, Item, Roof, Storey)

W, F, D = "win", "french", "door"


def house_alpine_a() -> Building:
    """Classic lake-facing chalet: two plastered floors, a log upper floor, gable to the front with
    two balconies under a deep overhang."""
    return Building(
        hx=5.4, hy=4.5, seed=1,
        storeys=[Storey(2.75), Storey(2.65), Storey(2.55, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="y", pitch=23, eave=1.1, gable=1.7, thick=0.28, knee=1.0, mat="RoofShingle"),
        tint=WHITE, shutter=GREEN_SHUT, frame="w",
        items={
            "front": [Item(W, -3.4, 1.0, 1.3, 0, 1.0, fb=True), Item(W, -1.5, 1.0, 1.3, 0, 1.0, fb=True),
                      Item(D, 1.1, 1.05, 2.15, 0, shut=False), Item(W, 3.4, 1.0, 1.3, 0, 1.0, fb=True),
                      Item(W, -3.3, 1.0, 1.35, 1, 0.85), Item(F, 0.0, 0.95, 2.2, 1), Item(W, 3.3, 1.0, 1.35, 1, 0.85),
                      Item(W, -1.4, 0.95, 1.25, 2, 0.8, shut=True), Item(F, 0.6, 0.9, 2.1, 2, shut=False),
                      Item(W, 2.4, 0.95, 1.25, 2, 0.8), Item("attic", 0.0, 0.7, 0.8, z=8.25, shut=False)],
            "back": [Item(W, -3.0, 1.0, 1.3, 0, 1.0), Item(W, 0.0, 0.8, 1.0, 0, 1.2, shut=False), Item(W, 3.0, 1.0, 1.3, 0, 1.0),
                     Item(W, -3.0, 1.0, 1.3, 1, 0.85), Item(W, 0.0, 1.0, 1.3, 1, 0.85), Item(W, 3.0, 1.0, 1.3, 1, 0.85),
                     Item(W, -1.6, 0.9, 1.2, 2, 0.8), Item(W, 1.6, 0.9, 1.2, 2, 0.8)],
            "px": [Item(W, -2.6, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 0.0, 1.0, 1.3, 0, 1.0), Item(W, 2.6, 1.0, 1.3, 0, 1.0),
                   Item(W, -2.6, 1.0, 1.3, 1, 0.85, fb=True), Item(W, 0.0, 1.0, 1.3, 1, 0.85), Item(W, 2.6, 1.0, 1.3, 1, 0.85, fb=True),
                   Item(W, -1.5, 0.9, 0.95, 2, 0.45), Item(W, 1.5, 0.9, 0.95, 2, 0.45)],
            "nx": [Item(W, -2.6, 1.0, 1.3, 0, 1.0), Item(W, 2.6, 1.0, 1.3, 0, 1.0),
                   Item(W, -2.6, 1.0, 1.3, 1, 0.85, fb=True), Item(W, 0.0, 1.0, 1.3, 1, 0.85), Item(W, 2.6, 1.0, 1.3, 1, 0.85, fb=True),
                   Item(W, 0.0, 0.9, 0.95, 2, 0.45)],
        },
        balconies=[Balcony("front", 1, -4.5, 4.5, 1.25), Balcony("front", 2, -3.1, 3.1, 1.0)],
        chimneys=[(1.9, 1.6, 0.6)],
    )


def house_alpine_b() -> Building:
    """Long chalet with the eaves to the front: cream ground floor, log upper floor with a
    continuous balcony under the eave, steeper shingle roof."""
    return Building(
        hx=4.8, hy=5.7, seed=2,
        storeys=[Storey(2.8), Storey(2.6, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="x", pitch=31, eave=1.35, gable=1.2, thick=0.26, knee=0.5, mat="RoofShingle"),
        tint=CREAM, shutter=BROWN_SHUT, frame="b",
        items={
            "front": [Item(W, -3.2, 1.0, 1.3, 0, 1.0, fb=True), Item(D, -0.9, 1.05, 2.15, 0, shut=False, canopy=False),
                      Item(W, 1.4, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 3.4, 0.9, 1.3, 0, 1.0),
                      Item(W, -3.0, 0.95, 1.2, 1, 0.7), Item(F, -0.6, 0.9, 2.05, 1, shut=False), Item(W, 1.6, 0.95, 1.2, 1, 0.7),
                      Item(W, 3.5, 0.8, 1.0, 1, 0.8, shut=False)],
            "back": [Item(W, -2.5, 1.0, 1.3, 0, 1.0), Item(W, 2.5, 1.0, 1.3, 0, 1.0), Item(W, 0.0, 0.9, 1.1, 1, 0.8)],
            "px": [Item(W, -3.0, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 0.0, 1.0, 1.3, 0, 1.0), Item(W, 3.0, 1.0, 1.3, 0, 1.0),
                   Item(W, -2.2, 0.95, 1.2, 1, 0.8), Item(W, 2.2, 0.95, 1.2, 1, 0.8), Item("attic", 0.0, 0.8, 0.9, z=6.3, shut=False)],
            "nx": [Item(W, -2.0, 1.0, 1.3, 0, 1.0), Item(W, 2.0, 1.0, 1.3, 0, 1.0, fb=True),
                   Item(W, -2.2, 0.95, 1.2, 1, 0.8), Item(W, 2.2, 0.95, 1.2, 1, 0.8), Item("attic", 0.0, 0.8, 0.9, z=6.3, shut=False)],
        },
        balconies=[Balcony("front", 1, -4.2, 2.6, 1.1)],
        chimneys=[(-1.8, 1.2, 0.55)],
    )


def house_alpine_c() -> Building:
    """Large three-storey chalet with slate roof, balconies on two floors wrapping the gable front."""
    return Building(
        hx=6.9, hy=5.4, seed=3,
        storeys=[Storey(2.9), Storey(2.7, "Timber", off=0.05, logs=True), Storey(2.6, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="y", pitch=22, eave=1.3, gable=1.9, thick=0.3, knee=1.2, mat="RoofSlate"),
        tint=WHITE, timber_tint=TIMBER_DARK, shutter=RED_SHUT, frame="b",
        items={
            "front": [Item(W, -4.8, 1.0, 1.3, 0, 1.0, fb=True), Item(W, -2.8, 1.0, 1.3, 0, 1.0, fb=True),
                      Item(D, 0.0, 1.1, 2.2, 0, shut=False), Item(W, 2.8, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 4.8, 1.0, 1.3, 0, 1.0, fb=True),
                      Item(W, -4.4, 1.0, 1.25, 1, 0.8), Item(F, -1.6, 0.95, 2.1, 1, shut=False), Item(F, 1.6, 0.95, 2.1, 1, shut=False),
                      Item(W, 4.4, 1.0, 1.25, 1, 0.8),
                      Item(W, -2.8, 0.95, 1.2, 2, 0.8), Item(F, 0.0, 0.95, 2.05, 2, shut=False), Item(W, 2.8, 0.95, 1.2, 2, 0.8),
                      Item("attic", 0.0, 0.8, 0.9, z=9.6, shut=False)],
            "back": [Item(W, -4.0, 1.0, 1.3, 0, 1.0), Item(W, -1.3, 1.0, 1.3, 0, 1.0), Item(W, 1.3, 1.0, 1.3, 0, 1.0), Item(W, 4.0, 1.0, 1.3, 0, 1.0),
                     Item(W, -3.0, 1.0, 1.25, 1, 0.8), Item(W, 0.0, 1.0, 1.25, 1, 0.8), Item(W, 3.0, 1.0, 1.25, 1, 0.8),
                     Item(W, -1.6, 0.95, 1.2, 2, 0.8), Item(W, 1.6, 0.95, 1.2, 2, 0.8)],
            "px": [Item(W, -3.2, 1.0, 1.3, 0, 1.0, fb=True), Item(W, 0.0, 1.0, 1.3, 0, 1.0), Item(W, 3.2, 1.0, 1.3, 0, 1.0),
                   Item(F, -2.6, 0.95, 2.1, 1, shut=False), Item(W, 0.6, 1.0, 1.25, 1, 0.8), Item(W, 3.2, 1.0, 1.25, 1, 0.8),
                   Item(W, -2.6, 0.9, 0.9, 2, 0.4), Item(W, 1.4, 0.9, 0.9, 2, 0.4)],
            "nx": [Item(W, -3.2, 1.0, 1.3, 0, 1.0), Item(D, 0.4, 1.0, 2.1, 0, shut=False), Item(W, 3.2, 1.0, 1.3, 0, 1.0),
                   Item(W, -2.5, 1.0, 1.25, 1, 0.8), Item(W, 2.5, 1.0, 1.25, 1, 0.8), Item(W, 0.0, 0.9, 0.9, 2, 0.4)],
        },
        balconies=[Balcony("front", 1, -6.0, 6.0, 1.3), Balcony("front", 2, -4.2, 4.2, 1.1),
                   Balcony("px", 1, -4.6, -0.6, 1.2)],
        chimneys=[(-2.4, 2.0, 0.65), (3.0, -1.2, 0.5)],
    )


def house_alpine_d() -> Building:
    """Small cottage: plastered ground floor, timber upper floor and gable, one balcony."""
    return Building(
        hx=4.2, hy=4.2, seed=4,
        storeys=[Storey(2.6), Storey(2.45, "Timber", off=0.05, logs=True)],
        roof=Roof(axis="y", pitch=27, eave=0.9, gable=1.3, thick=0.24, knee=0.7, mat="RoofShingle"),
        tint=SALMON, shutter=GREEN_SHUT, frame="w",
        items={
            "front": [Item(W, -2.4, 0.9, 1.2, 0, 0.95, fb=True), Item(D, 0.3, 1.0, 2.1, 0, shut=False), Item(W, 2.5, 0.9, 1.2, 0, 0.95, fb=True),
                      Item(W, -2.0, 0.9, 1.15, 1, 0.7), Item(F, 0.4, 0.85, 2.0, 1, shut=False), Item(W, 2.5, 0.8, 1.0, 1, 0.8, shut=False),
                      Item("attic", 0.0, 0.6, 0.7, z=6.15, shut=False)],
            "back": [Item(W, -1.8, 0.9, 1.2, 0, 0.95), Item(W, 1.8, 0.9, 1.2, 0, 0.95), Item(W, 0.0, 0.9, 1.1, 1, 0.75)],
            "px": [Item(W, -1.6, 0.9, 1.2, 0, 0.95, fb=True), Item(W, 1.6, 0.9, 1.2, 0, 0.95), Item(W, 0.0, 0.85, 0.9, 1, 0.45)],
            "nx": [Item(W, 0.0, 0.9, 1.2, 0, 0.95), Item(W, 0.0, 0.85, 0.9, 1, 0.45)],
        },
        balconies=[Balcony("front", 1, -3.2, 3.2, 1.0, kind="b")],
        chimneys=[(1.5, 1.4, 0.5)],
    )


def house_town_a() -> Building:
    """Four-storey town house on the square: ochre render, painted window surrounds, slate roof, eaves to
    the street, shop door on the ground floor."""
    return Building(
        hx=5.3, hy=4.8, seed=5,
        storeys=[Storey(3.1), Storey(2.85), Storey(2.85), Storey(1.2)],
        roof=Roof(axis="x", pitch=40, eave=0.75, gable=0.45, thick=0.24, knee=1.2, mat="RoofSlate", edge_mat="Plaster",
                  soffit_mat="Plaster", purlins=False, rafters=False, snowguard=True),
        plinth=0.6, gable_mat="Plaster", gable_rot=0.0, gable_off=0.0,
        tint=OCHRE, shutter=GREY_SHUT, frame="w", surround=(0.14, (0.92, 0.9, 0.84)),
        items={
            "front": [Item("shop", -2.6, 2.3, 2.1, 0, z=0.75, shut=False), Item("glassdoor", 0.6, 1.1, 2.25, 0, shut=False),
                      Item(W, 3.3, 1.0, 1.45, 0, 1.0, shut=False),
                      Item(W, -3.6, 1.0, 1.5, 1, 0.85), Item(W, -1.2, 1.0, 1.5, 1, 0.85, fb=True), Item(W, 1.2, 1.0, 1.5, 1, 0.85, fb=True), Item(W, 3.6, 1.0, 1.5, 1, 0.85),
                      Item(W, -3.6, 1.0, 1.5, 2, 0.85), Item(W, -1.2, 1.0, 1.5, 2, 0.85), Item(W, 1.2, 1.0, 1.5, 2, 0.85), Item(W, 3.6, 1.0, 1.5, 2, 0.85)],
            "back": [Item(D, -3.0, 1.0, 2.2, 0, shut=False), Item(W, 0.0, 1.0, 1.4, 0, 1.0, shut=False), Item(W, 3.0, 1.0, 1.4, 0, 1.0, shut=False),
                     Item(W, -3.0, 1.0, 1.5, 1, 0.85), Item(W, 0.0, 1.0, 1.5, 1, 0.85), Item(W, 3.0, 1.0, 1.5, 1, 0.85),
                     Item(W, -3.0, 1.0, 1.5, 2, 0.85), Item(W, 0.0, 1.0, 1.5, 2, 0.85), Item(W, 3.0, 1.0, 1.5, 2, 0.85)],
            "px": [Item(W, -2.0, 1.0, 1.45, 0, 1.0, shut=False), Item(W, 2.0, 1.0, 1.45, 0, 1.0, shut=False),
                   Item(W, -2.0, 1.0, 1.5, 1, 0.85), Item(W, 2.0, 1.0, 1.5, 1, 0.85), Item(W, -2.0, 1.0, 1.5, 2, 0.85), Item(W, 2.0, 1.0, 1.5, 2, 0.85),
                   Item("attic", 0.0, 0.8, 1.0, z=10.4, shut=False)],
            "nx": [Item(W, -2.0, 1.0, 1.5, 1, 0.85), Item(W, 2.0, 1.0, 1.5, 1, 0.85), Item(W, -2.0, 1.0, 1.5, 2, 0.85), Item(W, 2.0, 1.0, 1.5, 2, 0.85),
                   Item("attic", 0.0, 0.8, 1.0, z=10.4, shut=False)],
        },
        balconies=[Balcony("front", 2, -2.0, 2.0, 0.8, kind="b", flowers=True)],
        chimneys=[(-2.5, 0.6, 0.6), (2.8, -0.4, 0.6)],
    )


def house_town_b() -> Building:
    """Narrow gabled town house with a shop: salmon render, white surrounds, slate roof."""
    return Building(
        hx=4.4, hy=5.8, seed=6,
        storeys=[Storey(3.2), Storey(2.8), Storey(2.8)],
        roof=Roof(axis="y", pitch=41, eave=0.7, gable=0.6, thick=0.24, knee=0.0, mat="RoofSlate", edge_mat="Plaster",
                  soffit_mat="Plaster", purlins=False, rafters=False),
        plinth=0.5, gable_mat="Plaster", gable_rot=0.0, gable_off=0.0,
        tint=SALMON, shutter=GREEN_SHUT, frame="w", surround=(0.13, (0.97, 0.96, 0.92)),
        items={
            "front": [Item("shop", -1.4, 2.6, 2.2, 0, z=0.7, shut=False), Item(D, 2.5, 1.05, 2.25, 0, shut=False, canopy=True),
                      Item(W, -2.6, 0.95, 1.45, 1, 0.85), Item(W, 0.0, 0.95, 1.45, 1, 0.85, fb=True), Item(W, 2.6, 0.95, 1.45, 1, 0.85),
                      Item(W, -2.6, 0.95, 1.45, 2, 0.85), Item(W, 0.0, 0.95, 1.45, 2, 0.85, fb=True), Item(W, 2.6, 0.95, 1.45, 2, 0.85),
                      Item("attic", -1.1, 0.8, 1.0, z=9.8), Item("attic", 1.1, 0.8, 1.0, z=9.8), Item("attic", 0.0, 0.6, 0.7, z=11.6, shut=False)],
            "back": [Item(W, -2.0, 0.95, 1.4, 0, 1.0, shut=False), Item(W, 2.0, 0.95, 1.4, 0, 1.0, shut=False),
                     Item(W, -2.0, 0.95, 1.45, 1, 0.85), Item(W, 2.0, 0.95, 1.45, 1, 0.85),
                     Item(W, -2.0, 0.95, 1.45, 2, 0.85), Item(W, 2.0, 0.95, 1.45, 2, 0.85), Item("attic", 0.0, 0.8, 1.0, z=9.8)],
            "px": [Item(W, -3.5, 0.95, 1.45, 1, 0.85), Item(W, 0.0, 0.95, 1.45, 1, 0.85), Item(W, 3.5, 0.95, 1.45, 1, 0.85),
                   Item(W, -3.5, 0.95, 1.45, 2, 0.85), Item(W, 0.0, 0.95, 1.45, 2, 0.85), Item(W, 3.5, 0.95, 1.45, 2, 0.85)],
            "nx": [Item(W, -2.0, 0.95, 1.45, 1, 0.85), Item(W, 2.0, 0.95, 1.45, 1, 0.85),
                   Item(W, -2.0, 0.95, 1.45, 2, 0.85), Item(W, 2.0, 0.95, 1.45, 2, 0.85)],
        },
        chimneys=[(1.6, 2.6, 0.6)],
    )


MODELS = {
    "house_alpine_a": house_alpine_a,
    "house_alpine_b": house_alpine_b,
    "house_alpine_c": house_alpine_c,
    "house_alpine_d": house_alpine_d,
    "house_town_a": house_town_a,
    "house_town_b": house_town_b,
}
