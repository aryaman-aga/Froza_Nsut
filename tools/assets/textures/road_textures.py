"""Road surface texture sets from Poly Haven CC0 scans.

    .venv/bin/python tools/assets/textures/road_textures.py [--only asphalt]

Writes public/data/textures/road/<kind>_{albedo,normal,arm}.webp, the `roadSurfaces` section of
public/data/manifests/textures.json and previews in assets-src/previews/textures/road/.
Albedo targets (linear mean): asphalt 0.05-0.09, gravel 0.15-0.25 (plan).
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pbrset  # noqa: E402
import texlib as T  # noqa: E402
from pbrset import SetSpec  # noqa: E402

D = "textures/road/"
SPECS = [
    SetSpec("asphalt", "asphalt_pit_lane", D + "asphalt", albedo=0.065, saturation=0.45,
            flatten_sigma=1 / 32, normal_flatten_px=20,
            rough=(0.6, 0.95, 1.0, 0.0), notes="fine-aggregate asphalt in good condition (2 m)"),
    SetSpec("asphalt_old", "tarred_gravel", D + "asphalt_old", albedo=0.085, saturation=0.55,
            flatten_sigma=1 / 24, normal_flatten_px=24,
            rough=(0.6, 0.95, 1.0, 0.0), notes="weathered chip-seal asphalt (2.2 m)"),
    SetSpec("cobble", "cobblestone_floor_08", D + "cobble", albedo=0.15, saturation=0.85,
            rough=(0.45, 0.95, 1.0, 0.0), notes="granite setts (2 m)"),
    SetSpec("gravel", "stadium_limestone_gravel_floor", D + "gravel", albedo=0.20, saturation=0.9,
            flatten_sigma=1 / 16, normal_flatten_px=40,
            rough=(0.7, 1.0, 1.0, 0.0), notes="compacted limestone gravel (2 m)"),
    SetSpec("dirt", "rocky_trail_02", D + "dirt", albedo=0.13, saturation=0.9,
            rough=(0.75, 1.0, 1.0, 0.0), notes="compacted earth track with stones (2 m)"),
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    only = [s for s in a.only.split(",") if s] or None
    pbrset.run(SPECS, "roadSurfaces", T.PREVIEWS / "textures" / "road", only)


if __name__ == "__main__":
    main()
