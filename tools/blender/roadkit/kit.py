"""Registry of road-kit items (Task 6b).

Builders are written in Blender coordinates: Z up, model front (+Z in the game) = Blender -Y, +X = the
object's left (game +X). Each builder is called once per LOD and returns a MeshBuilder; colliders are
given in game model space (x, y up, z front), exactly as they go into the manifest.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

REGISTRY: dict[str, "Item"] = {}


@dataclass
class Item:
    id: str
    fn: Callable
    lod1: float = 250.0
    shadow: bool = True
    colliders: list = field(default_factory=list)
    width: float = 2.0          # spacing in the .blend lineup (metres along X)


def item(id: str, lod1: float = 250.0, shadow: bool = True, colliders=None, width: float = 2.0):
    def deco(fn):
        REGISTRY[id] = Item(id, fn, lod1, shadow, colliders or [], width)
        return fn
    return deco


def box_c(w, h, d, x=0.0, y=None, z=0.0):
    """Box collider in model space; y defaults to h/2 (standing on the ground)."""
    return {"type": "box", "size": [round(w, 3), round(h, 3), round(d, 3)],
            "offset": [round(x, 3), round(h / 2 if y is None else y, 3), round(z, 3)]}


def cyl_c(r, h, x=0.0, z=0.0, y=0.0):
    return {"type": "cylinder", "radius": round(r, 3), "height": round(h, 3), "offset": [round(x, 3), round(y, 3), round(z, 3)]}
