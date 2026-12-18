# Tarnwald — other cars (design addendum)

Status: approved by the owner on 2026-12-18 ("yes its perfect, use multiple agents to speed up").
Extends `docs/design.md`; where the two differ, this addendum wins.

## Intent

The owner asked for "solo races, timed routes, viewpoints to discover, if you can add other cars that will be great". The challenges stay solo, against the clock. The valley should feel lived-in rather than empty, and there should be more than one car to drive.

## Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | **Traffic**: cars driving the roads and parked in the village | Makes the world feel alive; needs new Blender cars, a traffic system and car-to-car contacts | **Chosen** |
| B | **Garage**: more cars to drive, each with its own handling, sound and cockpit | Reuses A's models; extra cost is cockpits and handling | **Chosen, together with A** |
| C | **Rivals**: AI cars racing you on the timed routes | Turns solo routes into head-to-head races; racing AI tuned per route | Not now |

## What the player gets

1. **Four new original cars, modeled in Blender** (names, types and dimensions are the builder's calls, see below):
   - **Pica Sprint**: a five-door hot hatchback, front-wheel drive.
   - **Varne Touring**: an estate, all-wheel drive.
   - **Gams 4×4**: a boxy off-roader with high ground clearance, all-wheel drive.
   - **Alcina 1600**: a 1960s-style 2+2 coupé, rear-wheel drive, chrome and analog dials.
2. **Traffic:**
   - Cars drive on the right at sensible speeds, slowing in the village and on hairpins. They give way at junctions, queue behind slower cars, and park in Vellhaven, at the harbour and on the farms.
   - About 20 moving cars around you at a time, fewer on gravel and dirt.
   - Hit one and it is shoved aside (by momentum: a heavy car moves less), stops with its hazard lights on, then drives on.
   - Setting: traffic off, light or normal (default normal).
3. **Timed routes stay solo and fair:** while a route runs, no new traffic enters the road ahead. Your best run on each route drives alongside as a see-through ghost car to race (setting: on by default).
4. **Garage** (in the pause menu): choose from five cars, the Ravelle GT and the four new ones, each with its own drive (front, rear or all-wheel), handling, engine sound, cockpit and the same 8 paint colours (each car remembers its own). Best times record which car set them.

## Non-goals

AI rivals, multiplayer, damage, pedestrians, traffic lights, police, buses, trucks and tractors.

## Anti-goals

- Traffic that clips through other cars, floats or sinks, pops into view nearby, drives on the wrong side, or blocks a hairpin for good.
- Traffic that spoils medal times or costs a visible slice of the frame rate.
- Any car that resembles a real model, or carries a real brand.

## Calls made by the integrator (owner can correct)

- **Dimensions and character** (model space as in architecture §1/§6: origin on the ground between the axles, front +Z, left +X):

  | id | Name | Body | Drive | L × W × H (m) | Wheelbase | Track F/R | Wheel radius | Mass | Power |
  |---|---|---|---|---|---|---|---|---|---|
  | `pica_sprint` | Pica Sprint | 5-door hot hatch | FWD | 4.10 × 1.80 × 1.43 | 2.58 | 1.55 / 1.53 | 0.318 | 1,290 kg | 147 kW (200 hp) |
  | `varne_touring` | Varne Touring | estate | AWD | 4.85 × 1.87 × 1.47 | 2.85 | 1.60 / 1.59 | 0.340 | 1,720 kg | 220 kW (300 hp) |
  | `gams_4x4` | Gams 4×4 | 3-door boxy off-roader | AWD | 4.45 × 1.92 × 1.90 | 2.70 | 1.62 / 1.62 | 0.400 | 2,150 kg | 184 kW (250 hp) |
  | `alcina_1600` | Alcina 1600 | 1960s 2+2 coupé | RWD | 4.08 × 1.58 × 1.31 | 2.35 | 1.31 / 1.28 | 0.300 | 990 kg | 85 kW (115 hp) |
  | `ravelle_gt` | Ravelle GT | GT coupé | RWD | 4.55 × 1.95 × 1.25 | 2.62 | 1.65 / 1.62 | 0.345 | 1,550 kg | 373 kW (500 hp) |

- **Handling targets** (asphalt, assists on): Pica 0–100 km/h 6.2–7.0 s, top speed 235–250 km/h, understeer at the limit. Varne 4.8–5.6 s, 245–255 km/h, stable. Gams 7.5–8.8 s, 190–205 km/h, the most body roll and the best grip on gravel and dirt relative to its asphalt grip. Alcina 10.5–12.5 s, 175–190 km/h, narrow tyres (0.75–0.85 g), lively rear.
- **Models:** each new car ships twice: a full drivable model with the same node and material contract as the Ravelle GT (architecture §6) plus `IndicatorsLeft`/`IndicatorsRight` (material `IndicatorEmissive`), and a lighter traffic model with four detail levels. The Ravelle GT does not appear in traffic (it has no detail levels).
- **Traffic:** right-hand traffic. Two-lane roads (6 m and wider) have a lane each way; narrower gravel, dirt and village roads are shared, and cars keep right and slow down when meeting. Speeds: village 40 km/h, lake roads 80, pass 60 (less on hairpins), valley road 90, gravel 35, dirt 25. Parking spots are derived from the world (village streets, harbour, near farm buildings). Headlights on for golden hour and overcast. A realistic paint mix for traffic (mostly white, black, greys and silver).
- **Ghost car:** the best run per route is recorded at 20 samples a second and kept in the browser; the ghost fades when you are right next to it.
- **Performance:** at normal density on the highest preset, traffic costs at most about 60 draw calls, 600k triangles and 0.3 ms of CPU per frame; lower presets keep fewer cars.
