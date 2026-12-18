# T6b — Road furniture and props kit (Blender)

## Status

Done (committed):
- Kit pipeline `tools/blender/roadkit/` (geometry helpers, procedural CC0 textures, Pillow sign atlas,
  materials, item registry, kit export with LOD fix-up, manifest fragment, previews).
- Road-edge set: `guardrail_4m`, `guardrail_end`, `parapet_4m`, `delineator`, `snow_pole`, `km_stone`,
  `chevron_left/right`, warning signs (`sign_curve_left/right`, `sign_hairpins`, `sign_steep`,
  `sign_cattle`), place-name plates (8), direction signs a–f.

Next: street props (lamp, bench, picnic table, binoculars, bus stop, bin, mailbox, utility pole), farm/road
props (fence, hay bale, wood pile, concrete barrier), lineup preview, final check.

## How to run

```
tools/cpu.sh .venv/bin/python tools/blender/roadkit/build_roadkit.py            # build + export everything
tools/cpu.sh .venv/bin/python tools/blender/roadkit/build_roadkit.py --only guardrail_4m,guardrail_end
tools/cpu.sh .venv/bin/python tools/blender/roadkit/build_roadkit.py --no-export --preview guardrail_curve
node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T6b
```

Previews: `guardrail_curve` (3 renders), `signs`, `lineup` (names) or a path; `--samples N`.
Outputs: `public/data/models/roadkit.glb.png`, `public/data/manifests/roadkit.json`,
`assets-src/blend/roadkit/roadkit.blend`, `assets-src/previews/roadkit/*.png`.
Generated textures are cached in `assets-src/cache/roadkit/` (git-ignored); fonts in `assets-src/cache/fonts/`
(Barlow Semi Condensed and Overpass, OFL, fetched from raw.githubusercontent.com/google/fonts).

## Placement conventions (model space: +Y up, front +Z, +X = object's left)

- `guardrail_4m`: double-sided W-beam (beams at x = ±0.162, centre 0.60 m above the origin) on centred
  I-posts, so it is correct on either road side with runs oriented along +s (as `tools/world/placements.py`
  does). Beam z ∈ [-2.16, 2.16]: the last 0.32 m is a splice lap 6 mm proud that rides over the next
  segment's beam start; one post at z = -2. Chain: origin = midpoint of barrier points 4 m apart, +Z along
  the chord (yaw + pitch). Gaps/overlaps up to ±0.16 m per joint (slope chords, curves) stay closed.
- `guardrail_end`: origin 0.75 m beyond a run's end joint, +Z pointing away from the run (rotated 180° at
  the run start) — exactly what placements.py does. Its beams start with a 12 mm proud lap at z = -0.91
  (rides over the run's beam at either end), a post at z = -0.30, then ramp into a concrete anchor.
- `parapet_4m`: symmetric stone wall z ∈ [-2, 2] with revolved round ends (close wedge gaps on curves);
  body reaches 0.8 m below the origin.
- `delineator`: +Z along the near lane's travel direction (placements.py: right side yaw = heading, left
  side heading + π); drivers see the −Z face (rectangular reflector), oncoming traffic the two round ones.
- Signs, chevrons, km stones: readable face toward +Z.
- Colliders: box offset = box centre; cylinders base-anchored (offset y = 0).

## Known issues / requests to other tasks

- placements.py puts `guardrail_end` at the segment *centre's* height with pitch 0, so on a grade g the
  end piece starts 2·g m (0.18 m at 9 %) above/below the run's beam. Proposed fix: origin = joint point
  (pa of the first chord / pb of the last) + 0.75 m horizontally outward, y = joint height − 0.2.
  The anchor reaches 0.5 m below the origin to hide small floats.
- placements.py sinks barriers 0.2 m below the road plane, so the beam centre sits ~0.4 m above the
  road edge (real W-beam ~0.6 m). If the terrain at the barrier line is at road level, drop the −0.2.
- ambientCG downloads are blocked by the network proxy here, so CC0 textures come from Poly Haven
  (stone_wall, rough_wood, concrete_floor_worn_001, pine_bark) plus procedural ones (galvanised zinc,
  paint, hay, log ends, sign sheeting).
