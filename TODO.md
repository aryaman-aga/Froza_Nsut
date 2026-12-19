# Tarnwald to-do list

The owner's work queue, set on 19 Dec 2026 when the project moved to a new developer. **Do these items in order, from the top, before any other work.** Each item says what is left, which files it touches, what it needs first, and the checks that prove it done.

## How to use this list

- **Take the first open item.** The tasks inside one item can run together as one batch of builder agents, unless the item says otherwise.
- **Done means checked and committed.** Tick a box in the same commit as its work, and add the short commit hash after it.
- **Other requests wait.** If you're asked for something else while items remain, say which item is next and that the owner wants the list finished first, then carry on with the list. Answering questions, and fixing whatever blocks the current item, is fine at any time.
- **Batches run through the builder workflow** (CLAUDE.md, "Building with agents"). Pass only the tasks the item names, with `stopOnFailure: true`.
- **Plans:** "main plan" is `docs/superpowers/plans/2026-12-18-tarnwald.md` (Tasks 1–15) and "cars plan" is `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md` (Tasks 16a–18b). A task's section pins its files, interfaces, values and checks. Progress notes are `docs/progress/T<id>.md`.
- **Starting point (v0.1 plus fixes):** 157 tests pass (1 skipped), the typecheck is clean, the world and texture pytest suites pass (20 of 20), and the Ravelle GT passes `check_car`. Tasks 0, 1, 2, 4a, 5, 7, 8, 10 and 13 are done.

## 1. Level the roads with the ground beside them

The owner asked for this after playing v0.1 (19 Dec 2026). It all happens in the world build, in Task 3's files: `tools/world/*`, and the data it writes to `public/data/world/*`. It's one task: do it directly, or as a one-task workflow. Land it before Task 3's first full build in item 5, which uses the same code.

**What's wrong.** These numbers were measured on the shipped data with the runtime's own height math, at 41.7k points along the road edges, away from bridges and junctions:

- **Every road floats above the ground beside it.** At the road's edge the drop is 0.64 m (median), 0.75 m (p90) and 1.05 m at most. Within 2 m of the edge the road is higher than the ground at every sample.
- **The drop grows with the slope:** about 0.24 m + 3.9 × the grade. That's 0.27 m on the flat and 0.71 m on climbs over 10.5 %. The worst spots are the Kaltenjoch hairpins at 11.3 %, at about 1 m.
- **There's a slit under the edge.** The road mesh's skirt ends 0.6 m below the edge, 0.4 m out. On 15 % of the samples its foot hangs more than 0.1 m above the ground (0.45 m at most).
- **The terrain mesh isn't the cause:** nothing pokes through within about 600 m of the camera. Neither is the ground's tilt across the road.

**Why.** `carve_roads_kernel` and `hard_cap_kernel` in `tools/world/terrain.py` both have the same bug.

- They loop over the road's 2 m segments, take the road height at the *clamped* projection onto each one, and keep the lowest.
- A terrain texel inside the round end cap of the next segment downhill therefore gets that segment's lower end height.
- So the ground ends up 0.30 m + the grade × 4–7 m below the road, instead of the intended 0.30 m. `docs/progress/T2.md` logged the symptom.

**The fix.** It was tested during the handoff on scratch rebuilds, and all 11 world tests still passed.

- [ ] **Fix both kernels.** Take y from the unclamped projection when the road continues through that end of the segment, meaning the next or previous row shares the end point and turns less than about 25°.
  - Keep the distance and the bank clamped.
  - Limit the extrapolation to the footprint + 4.8 m in the carve, and to the kernel's own reach in the hard cap.
  - Keep clamping at true road ends: junction and dead-end caps.
  - It's about 20 lines.
- [ ] **Set the road down onto the ground.**
  - Lower `CLEAR` in `tools/world/roads.py` from 0.30 to 0.20.
  - Lower the conform offset in `conform_to_roads` (`terrain.py`, the last argument to `_conform_kernel`) from 0.6 to 0.2.
  - Keep the 40° cut and 32° fill slopes, the 10–28 m fade, the hard cap (0.18 m, out to the footprint + 2.9 m) and the road clearance of at least 0.15 m that `test_road_clearance` checks.
- [ ] **Add checks** to `tools/world/tests/test_world.py`. The shipped data fails every one of them.
  - `test_road_edge_level`, at points away from bridges and junctions:
    - 0.5 m beyond the edge, the drop's median is at most 0.30 m, its p99 at most 0.40 m and its maximum at most 0.70 m;
    - within 1 m of the edge, at most 0.5 % of points drop more than 0.5 m;
    - no skirt slit is over 0.1 m;
    - the median drop on grades over 9 % is within 0.08 m of the median on grades under 1 %;
    - 4 m out, the median drop is at most 0.30 m.
  - A kernel unit test: a straight road at 10 % over high, flat ground. The carved centre line must sit at the road surface − `CLEAR`, ± 0.02 m. Today it sits about 0.8 m below.
  - Keep `test_road_clearance` as it is.
- [ ] **Rebuild and test.** Run `tools/cpu.sh .venv/bin/python tools/world/build.py --quick --no-previews` (about 50 s), then `.venv/bin/python -m pytest tools/world/tests -q`, `npm test` and `tools/cpu.sh npm run smoke`.
- [ ] **Take screenshots before and after** at `?test=1&preset=low&spawn=x,z,heading`. The drops are the measured values before, then the scratch rebuild's:
  - `2651.0,385.6,-2.917`: the Hofstetten valley road at 9.5 % (0.64 → 0.23 m);
  - `-582.1,-2043.6,-1.857`: a Kaltenjoch straight at 9.5 % (0.69 → 0.21 m);
  - `-1806.5,266.5,-2.912`: the Mirrenwald gravel road at 13 % (0.81 → 0.21 m);
  - `129.5,-1555.2,-2.616`: the worst hairpin (1.05 → 0.53 m);
  - `-560.1,784.6,1.556`: the flat harbour spawn, as a control (0.25 → 0.20 m; it must not get worse).
- [ ] **Only if the screenshots still read as a curb:** in `src/world/roadMesh.ts` (Task 8's file), widen the skirt from 0.4 to 0.8 m and keep its 0.6 m drop. The last 0.2 m then becomes a 37° bevel instead of 56°.

**Expected result** (from the scratch rebuild):

- At the edge, the drop falls to 0.21 m (median), 0.30 m (p99) and 0.63 m at most, at every grade.
- The slit is gone.
- 4 m out, the ground sits 0.20 m below the road (median) instead of 0.57 m.

**Check these after the rebuild.**

- About 8 % of the heightmap's texels move, all within 120 m of roads (median 0.19 m, p99 0.42 m).
- Guardrails total 2986 m instead of 3598 m: check they still line the drops that need them.
- The river's surface heights in `world.json` change.
- 23 texels change from water to land.
- Viewpoint heights move by up to 0.4 m.
- These should stay identical: road samples, bridges, the spawn, routes, speed traps, fast travel, buildings, piers and boats.

**Not fixed by this.** Each belongs to a later item:

- drops of 1–2.3 m at bridge ends: the abutments, with Task 6a's bridges in item 5;
- junctions, which improve only from p99 0.96 m to 0.78 m (1.9 m at most): Task 2's rule A and Task 8's junction patch, in item 6;
- drops of up to 0.6 m on the inner side of hairpins, where the other leg of the road still caps the ground;
- distant terrain poking through roads at coarse LOD (Task 8).

## 2. Add-ons, wave 1: four more cars, traffic logic, garage physics

One batch: Tasks 16a, 16b, 16c, 16d, 17a and 18a from the cars plan. None of them needs another.

- [ ] **16a Pica Sprint** and **16b Varne Touring:** early; only `geom.py` and `materials.py` exist.
- [ ] **16c Gams 4×4:** not started.
- [ ] **16d Alcina 1600:** early (`geo.py`, `body.py`). Fix first: the rear seat tub opens into the rear wheel wells (both at x 0.40), and `outlines()` needs a ray-caster from `build.py`.

  **For each car**, the cars plan's Steps 2–6: `build.py` (`--only drivable|traffic|previews`); body, glass and wheels at the `cars.json` sizes; lights with IndicatorsLeft/Right; a wordmark badge; mirrors, wipers and a tyre normal map; an interior with a 2:1 GaugeScreen, and a cockpit render; traffic LOD0–3 (at most 30k, 8k, 2k and 400 triangles, and 3 MiB); previews; a progress note.
  Files: `tools/blender/cars/<id>/`, `public/data/models/<id>.glb.png` and `<id>_traffic.glb.png`, `public/data/manifests/cars_<id>.json`, `assets-src/blend/cars/<id>/`, `assets-src/previews/cars/<id>/`.
  Done when, for each car: `node tools/assets/merge_manifest.mjs && node tools/blender/cars/check_car.mjs --id <id> && node tools/assets/check_assets.mjs --only <id>,<id>_traffic` passes with 0 errors.

- [ ] **17a Traffic logic:** not started; traffic is still the integrator's no-op stub. Write the plan's 13 tests first, then `src/traffic/traffic.ts` with `lanes`, `driver`, `junctions`, `spawner`, `parking`, `contacts` and `pool`, plus trafficDebug and the traffic-demo scenario. Work without `applyImpulse` until 18a adds it. The current world data is enough.
  Done when: `npx vitest run tests/traffic.test.ts && npm run typecheck` pass, and smoke runs with `?traffic=normal` and the traffic-demo scenario look right at Vellhaven, the hairpins and a junction.

- [ ] **18a Garage physics and engine sounds:** not started. Edits `src/vehicle/*` and `src/audio/*`: `CAR_SPECS`, `setSpec`, `applyImpulse`, `translate`, `AudioSystem.setCar`, four engine profiles, and the plan's handling targets.
  Done when: `npx vitest run tests/vehicle.test.ts tests/autopilot.test.ts tests/audio.test.ts tests/garage-physics.test.ts tests/engine-profiles.test.ts && npm run typecheck` pass, and the autopilot drives each car.

The 18a and 18b entries in `tools/workflows/tasks.json` ask for Tasks 10–13 to have had their reviewers. Those tasks were checked by the main session on the Mac instead (see their progress notes); that counts.

## 3. Add-ons, wave 2: traffic visuals and the ghost car (Task 17b)

Needs 16a–d (a fixture stands in meanwhile).

- [ ] **17b Traffic visuals and ghost:** early. `lod.ts`, `lights.ts` and `ghost.ts` exist but are untested, and `carModels.ts` is an integrator stub. Write the plan's 6 tests and its fixture, a real `carModels.ts` (keep the `WHEEL_*` exports) and `visuals.ts`. Make `trafficBudget` match the pooled LOD0–1 design. The Ravelle has no traffic model, so the ghost uses the drivable one.
  Files: `src/traffic/{visuals,carModels,lod,lights,ghost}.ts`.
  Done when: `npx vitest run tests/trafficVisuals.test.ts && npm run typecheck` pass, plus lineup, LOD, light and ghost screenshots.

## 4. Add-ons, wave 3: the garage, per-car visuals and the ghost run (Task 18b)

Needs 11, 12, 16a–d, 17b and 18a.

- [ ] **18b Garage:** not started. Edits `src/{car,camera,ui,gameplay}/*`: `CarVisual.setCar`, digital and analog gauges, the garage panel and orbit camera, Traffic and Ghost settings, `src/gameplay/ghost.ts` (it replaces the coarse ghost at `gameplay.ts:90`), and the "Car changed" route fail.
  Done when: `npx vitest run tests/ghost.test.ts tests/garage.test.ts tests/camera.test.ts && npm run typecheck` pass, plus garage screenshots at 1280×720 and 3840×2160 (no text under 13 px), cockpits, analog dials and the ghost.
- [ ] **Task 11's open checks** (same files): the 8-paint lineup; wheel steer and spin directions and the steering wheel on the real model; the photo and cinematic shots. T11.md still mentions a dark-brown sphere in the cockpit: it predates Task 5's interior and v0.1's cockpit check found none, so confirm and delete the note.

## 5. Scenery: terrain, trees, buildings, road furniture

One batch of Tasks 3, 4b, 6a and 6b (main plan); then Task 9, which places what they make. Item 1's road leveling lives in Task 3's files: keep it working through Task 3's rebuilds.

- [ ] **3 World builder:** the committed data is still the quick build.
  - Fix `tools/world/build.py:246`: call `preview.all_previews(out, ROOT/'assets-src'/'previews'/'world')`. Without `--no-previews` a build writes the data, then ends in a TypeError.
  - Run `preview.py --only views` (never run yet), then the first full build (erosion and cliff bands have never run; the plan allows 20 minutes), and fix what the tests then catch.
  - Vellhaven has 229 buildings; the plan wants about 40 (`place_village`). Place `fountain_village` (skipped at `placements.py:371`) and `mountain_hut` (`place_saddle`).
  - Place lamps, benches, bins, mailboxes, `sign_place_*`, `sign_direction_a`–`f`, utility poles, fences, hay bales, wood piles, picnic tables, binoculars and bus stops. Fix `sign_curve_*` (1 left, 0 right).
  - Task 6b's requests: `guardrail_end` at joint + 0.75 m, y − 0.2, pitched; reconsider the −0.2 m barrier sink (`placements.py:206–211`).
  - Data bugs: the Steinbogen bridge deck sits inside a hill (s ≈ 2084–2130); junction overlaps of about 0.7 m; ribs about 15 m apart on the gorge walls.
  - Looks: the lake is too elliptical, region edges are straight, roads sit on terraced benches. Rewrite T3.md; run `merge_manifest`.
  - Files: `tools/world/*`, `public/data/world/*`, `assets-src/previews/world/`.
  - Done when: `.venv/bin/python -m pytest tools/world/tests -q` passes, the full build takes 20 minutes or less, and the previews match design §6.2.
- [ ] **4b Vegetation and rock models:** 19 of 33 built (conifers, rocks).
  - `plants.py` and `foliage.py` have never run: debug them on `shrub_b`. Add `moss_patch` to `plants.SPECS` (KeyError now). Build shrubs a–d, the fern, grass tufts, flowers and moss.
  - Write `trees_procedural.py` (birch, larch, beech) and `broadleaf.py` (`tree_broadleaf_small`). `FAMILY` already routes to them, so a full build fails.
  - Fix `rock_b`'s extent (0.75 m, should be 2 m); fuller conifer crowns; re-render the rock and cliff lineups (they predate the desaturation rebuild); a forest patch at sun 15°. Rewrite T4b.md.
  - Files: `tools/blender/vegetation/`, its models, `public/data/manifests/vegetation.json`, `assets-src/{blend,previews}/vegetation/`.
  - Done when: `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T4b` reports 0 errors, 0 warnings and nothing unbuilt (now 14 unbuilt, 1 warning).
- [ ] **6a Architecture kit:** 25 of 29 are modelled, but the kit exports only `house_alpine_a`.
  - Render the boats (the new rowboat hull has never been rendered). LOD1 at most 20 % for `chapel_wayside`, `fountain_village`, `pier_straight_8m` and `boathouse_a`/`b` (now 23–47 %).
  - Write `bridges.py`: `viaduct_arch_20m`, `viaduct_pier_10m`, `bridge_concrete_20m`, `bridge_pier_10m` (the plan's sizes, LODs at 300 and 2500 m, parapets at x ±4.25).
  - Implement `preview.lineups()` (`preview.py:125` is `pass`): the village and the 5-arch viaduct. Then a full build without `--only` (at most 30 MiB). Update T6a.md.
  - Files: `tools/blender/architecture/`, `public/data/models/architecture*.glb.png`, `public/data/manifests/architecture.json`.
  - Done when: `check_assets --by T6a` reports 0 errors, 0 warnings and nothing unbuilt (now 28 unbuilt).
- [ ] **6b Road furniture:** 27 of 39 built.
  - Add `M["lens"]` to `materials.kit_materials()`: its absence (`items_street.py:154`) breaks every full build.
  - Build the 8 street props. Write `items_farm.py`: `fence_wood_4m`, `hay_bale_round`, `wood_pile`, `road_barrier_concrete` (the log-end texture is weak). Full build and lineup.
  - Files: `tools/blender/roadkit/`, `public/data/models/roadkit.glb.png`, `public/data/manifests/roadkit.json`.
  - Done when: `check_assets --by T6b` reports 0 errors, 0 warnings and nothing unbuilt (now 12 unbuilt).
- [ ] **9 Vegetation runtime** (after 3, 4b, 6a and 6b): props, species, scatter and instancing are committed, but `src/vegetation/vegetation.ts` is still the stub, so there are no trees.
  - Write `vegetation.ts`: worker-streamed 64 m cells, an InstanceStore per species, LOD and material, dithered fades, impostors baked at load, wind, ground cover, trunk colliders, at most 1 ms per frame. `impostorBaker`, `impostorMaterial`, `wind`, `groundCover` and `scatter.worker` have never run.
  - Route vegetation and prop materials through `ctx.env.patchMaterial` (props get no fog or shadows today); add a shader compile warm-up.
  - Screenshots: forest edge, the Mirrenwald road, the pass, a meadow, Vellhaven, guardrails, the Steinbogen bridge. Rewrite T9.md.
  - Files: `src/vegetation/*`, `src/world/props*.ts`.
  - Done when: `npx vitest run tests/scatter.test.ts tests/props.test.ts` and the typecheck pass, with no popping and no floating trees.

## 6. Challenges: timed routes, speed traps, viewpoints

Needs Task 3's final world.

- [ ] **12, gameplay half:** play-check everything on the final world: routes (countdown, gates, medals, R back to the checkpoint, the 150 m fail), speed traps, viewpoints and fast travel, GPS, the map and saved progress. Take the ui-route and ui-photo screenshots. Rewrite T12.md.
- [ ] **2, junction rule A** (`src/world/roadNetwork.ts`, about lines 560–580): at nodes with 3 or more roads, skip a minor road where a major road covers the point. Junction height mismatches over 5 cm should drop from 5.6 % to about 1.5 %. Re-run `npx vitest run tests/world.test.ts tests/colliders.test.ts` after any world rebuild.
- [ ] **8, optional:** the main plan's junction trim and patch were never built.

## 7. Performance pass 2

After Task 9, because trees add load. The goal is the owner's: the screen's refresh rate, with dynamic resolution (60 Hz on the M2 Air, 120 Hz on ProMotion).

- [ ] **Terrain shading:** on the M2 only low holds 60 fps; medium runs 48–50 fps at 1280×720 and 31–43 fps at 1920×1080. `terrainSurface()` in `src/world/terrainMaterial.ts` costs 11–31 ms at 1080p. Suggested fix: a clipmap cache, a texture of the shaded ground rendered around the car, instead of shading every pixel from scratch (T7.md, "Performance pass (19 Dec)").
- [ ] **Frame spikes:** 20–30 ms GL stalls every 5–6 frames; p90 is about twice the median. Cause unknown.
- [ ] **Measure honestly:** `?test=1` pins the benchmark score at 1 (`src/main.ts`), so auto-preset runs in tests measure medium. Measure the Retina size (2560×1664) with the F3 overlay, and 120 Hz on a ProMotion Mac if one is available.
- [ ] **Texture units:** the terrain uses 15 of the 16 texture units on high and ultra (T8.md), so a new terrain texture needs one freed first.
- Done when: medium holds 60 fps on the M2 at 1280×720 and 1920×1080 in the smoke perf runs, without a visible loss of quality, and the auto preset is re-tuned to match (`PRESET_COST` in `src/render/quality.ts`).

## 8. Integration (Task 14), then publishing (Task 15)

- [ ] **14 Integration** (integrator files): v0.1 did only the key-place smoke runs, the fall-through check and a play test.
  - Merge the contract proposals: Task 12's `UIDeps.setMode`, Task 10's `drive()` without `dt`.
  - A smoke matrix of lighting × camera × preset. Budgets: under about 800 draw calls, about 5 M triangles, and 4 ms on the main thread.
  - Re-tune the medal times with the autopilot. Then a review workflow, and its fixes.
  - Other cars: `?traffic=normal` at Vellhaven, the pass and Hofstetten on every preset (at most 60 draws, 600k triangles and 0.3 ms, no popping within 600 m); the garage end to end; the ghost; route clearing; fast travel into a parked car; another review.
- [ ] **15 Publish:** `npm run build`; `npm run preview`, then `SMOKE_URL=http://127.0.0.1:4173 node tools/test/smoke.mjs`; `node tools/publish/prepare.mjs` (every file at most 30 MiB). Publish to claude.ai only when the owner says go. Extend README.md.

## 9. Checks only a person can do

Do these whenever there's a chance; they don't block the list.

- [ ] Listen: engine, tyres and wind, and the idle start (the offline render peaks at 0.84 at idle against 0.36 at full throttle in first gear, which suggests a click). Later, 18a's four engine profiles.
- [ ] Drive with a gamepad, and navigate the menus and the garage with it.
- [ ] 120 Hz on a ProMotion Mac; the Retina size with the F3 overlay.
- [ ] Play test: driving feel, the chase camera, medal fairness.
- [ ] Sign off the look and originality of every car and badge (no real brands, nothing that looks like a real model).
- [ ] Safari and Edge, which have never been tried.

## Known issues to fold in

Fix each with the item named, or sooner if it gets in the way.

- **Pale mountains at golden hour, and two unexplained black frames** (T7.md): item 7.
- **Near-black forest floor until the trees arrive, flat rock faces at 50–300 m, no river reflection** (T8.md): item 5.
- **Rocks scaled ×6 and ×13 lose texel density** (`docs/handoff-tasks.md`, T4b): item 5.
- **`architecture.blend` and `roadkit.blend` point at git-ignored cache textures**, so they open with missing textures until their builder runs again: item 5.
- **The autopilot assumes one `drive()` per 240 Hz step** (T10.md): item 8.
- **`input.setSpeed()` is never called,** so speed-sensitive keyboard steering is off: item 8.
- **`EXT_color_buffer_float` is required but never checked** (the post buffers are half-float): item 8.
- **`docs/architecture.md` §3 and §9 are out of date** (boot lives in `main.ts`, save data in `gameplay/progress.ts`, `traffic/` is missing, most debug hooks aren't listed): item 8.
- **Builders save .blend files with absolute paths in them,** which would put the builder's home folder into a public repository. Until the builders write relative paths, check every .blend before committing it (CLAUDE.md, "Privacy"). This matters from item 2 on.
- **Optional for Task 4a:** snow normal dents; trim the texture payload (about 61 MiB).
- **Downloads aren't pinned:** a new machine re-downloads several GB of Poly Haven sources by asset id and resolution, so it gets whatever Poly Haven serves today.
- **Stale notes:** `docs/handoff.md` §2 and §6 and several progress notes predate the current state. Each task rewrites its own note; trust the code and this list over them.
