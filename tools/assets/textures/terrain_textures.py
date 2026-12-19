"""Terrain layer texture sets (architecture 5.3 layer order) from Poly Haven CC0 scans.

    .venv/bin/python tools/assets/textures/terrain_textures.py [--only grass,rock]

Writes public/data/textures/terrain/<layer>_{albedo,normal,arm}.webp, the `terrainLayers` section of
public/data/manifests/textures.json and previews in assets-src/previews/textures/terrain/.
Albedo targets are linear mean luminance (plan: grass 0.06-0.12, forest floor 0.05-0.09,
rock 0.12-0.25, snow 0.7-0.85).
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pbrset  # noqa: E402
import texlib as T  # noqa: E402
from pbrset import SetSpec  # noqa: E402

D = "textures/terrain/"
SPECS = [
    SetSpec("grass", "forrest_ground_01", D + "grass", albedo=0.085, saturation=1.15, tint=(0.72, 1.0, 0.75),
            rough=(0.75, 1.0, 1.0, 0.0), notes="green meadow grass with twigs (2 m)"),
    SetSpec("forest", "sparse_grass", D + "forest", albedo=0.07, saturation=0.95,
            rough=(0.75, 1.0, 1.0, 0.0), notes="mossy forest floor with sparse grass (2 m): reads green under the canopy, not bare soil"),
    SetSpec("rock", "rock_boulder_dry", D + "rock", albedo=0.19, saturation=0.8,
            rough=(0.55, 0.95, 1.0, 0.0), notes="grey limestone with lichen (1.8 m)"),
    SetSpec("scree", "rocks_ground_01", D + "scree", albedo=0.17, saturation=0.85,
            rough=(0.6, 0.95, 1.0, 0.0), notes="loose grey stones (2 m)"),
    SetSpec("snow", "snow_02", D + "snow", albedo=0.78, saturation=0.9,
            rough=(0.35, 0.8, 1.0, 0.0), ao_strength=0.5, despeckle=0.06, chroma_flatten=0.5, detail_contrast=0.75, albedo_quality=92,
            notes="clean snow (2 m); dark twig marks in-painted so the tile repeats less visibly"),
    SetSpec("dirt", "dry_mud_field_001", D + "dirt", albedo=0.11, saturation=0.85,
            rough=(0.8, 1.0, 1.0, 0.0), notes="trampled dry soil, small clods (3 m)"),
    SetSpec("beach", "ganges_river_pebbles", D + "beach", albedo=0.16, saturation=0.85,
            rough=(0.45, 0.95, 1.0, 0.0), notes="rounded lake-shore pebbles (2.2 m)"),
    SetSpec("field", "grass_ground", D + "field", albedo=0.09, saturation=1.0,
            rough=(0.8, 1.0, 1.0, 0.0), notes="mown hay meadow / dry grass (2.5 m): alpine farmland is mostly grassland"),
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    only = [s for s in a.only.split(",") if s] or None
    pbrset.run(SPECS, "terrainLayers", T.PREVIEWS / "textures" / "terrain", only)


if __name__ == "__main__":
    main()
