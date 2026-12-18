"""Model registry: catalog id -> {build(mb, lod), category, colliders [(min, max) Blender AABBs], lods}."""
from __future__ import annotations

import houses


def _building_spec(fn, category="building"):
    def make():
        b = fn()
        pad = 0.06
        col = [((-b.hx - pad, -b.hy - pad, 0.0), (b.hx + pad, b.hy + pad, b.z_eave))]
        return {"build": lambda mb, lod, b=b: b.build(mb, lod), "category": category, "colliders": col, "lods": (120, 1200)}
    return make


def all_specs() -> dict:
    specs = {}
    for mid, fn in houses.MODELS.items():
        specs[mid] = _building_spec(fn)()
    for mod_name in ("village", "farm", "harbour", "bridges"):
        try:
            mod = __import__(mod_name)
        except ImportError:
            continue
        for mid, make in mod.SPECS.items():
            specs[mid] = make()
    return specs
