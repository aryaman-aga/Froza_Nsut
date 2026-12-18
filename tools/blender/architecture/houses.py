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


MODELS = {
    "house_alpine_a": house_alpine_a,
}
