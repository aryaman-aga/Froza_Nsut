# Tarnwald other cars — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add traffic, a garage of five drivable cars and a best-run ghost car to Tarnwald, alongside the main build already in progress.

**Architecture:** Four new cars are modeled in headless Blender like the Ravelle GT, each shipped as a drivable model plus a four-level traffic model. A new `src/traffic/` runtime drives traffic on the road graph (lanes, junctions, car following, parking, contacts with the player) and draws it with pooled detail levels and instancing. After the vehicle, audio, car-visual, camera, gameplay and UI tasks of the main plan finish, two follow-up tasks generalise them to five cars and add the garage and ghost.

**Tech Stack:** Blender 5.3 `bpy` (Python 3.13), glTF-Transform + meshopt, Three.js 0.187, TypeScript 7, Vitest, Playwright smoke harness.

**Spec:** `docs/superpowers/specs/2026-12-18-other-cars-design.md` (addendum to `docs/design.md`). Main plan: `docs/superpowers/plans/2026-12-18-tarnwald.md`.

## Global Constraints

- Everything in the main plan's "Global Constraints" and "How every builder works" applies unchanged (licensing, hosting formats, axes, performance, physics rate, UI rules, commit protocol, `tools/cpu.sh`, progress notes, reports).
- Car facts (names, ids, dimensions, wheel layout, mass, power, cylinders, model ids, traffic shares) come only from `src/core/cars.json` via `src/core/cars.ts` (`CARS`, `CAR_IDS`, `wheelPositions`, `TRAFFIC_PAINTS`, `CLASSIC_PAINTS`). Integrator-owned: report needed changes, don't edit.
- New contract types are already in `src/core/contracts.ts`: `CarId`, `Drivetrain`, `TrafficDensity`, `CarInfo`, `TrafficCarView`, `TrafficSystem`, `TrafficVisuals`, settings `car`/`paintByCar`/`traffic`/`ghost`, events `traffic:contact`/`garage:open`/`garage:close`/`car:changed`, mode `'garage'`, and the optional members `VehicleSim.applyImpulse/translate/setSpec`, `CarVisual.setCar`, `AudioSystem.setCar`, `Gameplay.ghost`, `UI.openGarage/closeGarage`. `src/main.ts` already wires them (traffic created after gameplay, `collide` after every physics step, ghost each frame, route clearing on challenge events, `reset` on fast travel, garage mode, in-place car swap via `CAR_SPECS`).
- Originality: no car may resemble a real model; badges are our own wordmarks (PICA, VARNE, GAMS, ALCINA). Left-hand drive (driver on the car's +X side).
- Right-hand traffic. Speeds (km/h): village 40, lake roads 80, pass 60, valley road 90, gravel 35, dirt 25, other asphalt 70; ±8 % per driver; curves limited to 2.8 m/s² lateral.
- Traffic budget at normal density on ultra: ≤ 60 draw calls, ≤ 600k triangles, ≤ 0.3 ms CPU per frame; target moving cars normal = ultra 24 / high 22 / medium 16 / low 10, light = 45 % of that, off = 0.
- Tests run with traffic off unless the URL has `?traffic=light|normal`.

## Review Focus

1. **Junctions and hairpins:** two cars reaching a junction together, or a car waiting on a minor road while traffic keeps coming, must never deadlock; whoever has waited longest goes within 5 s. Test in Task 17a (`junction deadlock resolves within 5 s`).
2. **The player stops in a lane or across a hairpin:** traffic behind stops 3–6 m back, waits, and passes on the opposite lane only when it is clear for 150 m; it never drives through the player. Test in Task 17a (`stops behind a stopped player and passes when the opposite lane is clear`).
3. **Fast travel, a reset or a teleport that lands inside a traffic or parked car:** the cars separate within 10 physics steps with no launch (impulse ≤ player mass × 12 m/s, separation ≤ 0.5 m per step). Test in Task 17a (`spawn inside a car resolves without a large impulse`).
4. **Changing car during a timed route, or choosing a car whose spec is missing:** the route ends with `challenge:fail` reason "Car changed"; a missing spec shows a toast and keeps the current car. Test in Task 18b (`changing car mid-route fails the route`); main.ts already toasts.
5. **Ghost data in storage that is corrupt, from an older format, too large, or storage blocked or full:** the game ignores it and keeps going; a failed ghost save never loses the new best time. Tests in Task 18b (`corrupt ghost data is ignored`, `ghost save failure keeps the best time`).

---

## Shared pieces already in place (Task 0, integrator — done)

- `src/core/cars.json` + `src/core/cars.ts`, contract additions above, `DEFAULT_SETTINGS` (`car: 'ravelle_gt'`, `paintByCar: {}`, `traffic: 'normal'`, `ghost: true`).
- Stubs `src/traffic/traffic.ts` (`createTraffic(ctx): Promise<TrafficSystem>`) and `src/traffic/visuals.ts` (`createTrafficVisuals(ctx): Promise<TrafficVisuals>`), fallback `fallbackTraffic()` in `src/app/fallbacks.ts`.
- Catalog ids `pica_sprint`, `varne_touring`, `gams_4x4`, `alcina_1600` and `<id>_traffic` (category `car`, size from cars.json).
- Contract check `node tools/blender/cars/check_car.mjs --id <id>` (both models; read its header for every rule). If you believe the check is wrong, don't edit it: work to this plan's text and say so in your report.

---

### Tasks 16a–16d: Four cars (Blender), one builder per car

| Task | id | Car | Character (original design; no resemblance to a real model) |
|---|---|---|---|
| 16a | `pica_sprint` | Pica Sprint, 5-door hot hatchback, FWD | Short overhangs, steep tailgate with a roof spoiler, slim LED headlights joined by a thin black bar, honeycomb lower grille, twin exhausts in a rear diffuser, 18-inch multi-spoke rims, red calipers. Sport seats with Alcantara centres, flat-bottom steering wheel, digital cluster. |
| 16b | `varne_touring` | Varne Touring, estate, AWD | Long low roof with slim roof rails, long rear overhang, wide grille with horizontal slats, L-shaped tail lamps, quad exhaust tips, 19-inch five-twin-spoke rims. Leather interior with aluminium trim, digital cluster. |
| 16c | `gams_4x4` | Gams 4×4, 3-door boxy off-roader, AWD | Flat panels, clamshell bonnet, rectangular LED headlights with a horizontal-bar grille, black wheel-arch cladding, short overhangs, side-hinged tailgate carrying a spare wheel (part of `Body`/trim, never named `Wheel_*`), roof rails, chunky all-terrain tyres on 17-inch rims, high seating (`CAM_Cockpit` y ≈ 1.5). Upright dash, grab handles, rubber floor mats. |
| 16d | `alcina_1600` | Alcina 1600, 1960s 2+2 coupé, RWD | Thin pillars and a large glass area, chrome blade bumpers, single round headlamps in shallow scoops, a low oval grille with a thin chrome surround, round tail lamps in pairs, 14-inch slotted steel rims with chrome caps, narrow tyres. Wood-rim three-spoke wheel (extra material `Interior_Wood` allowed), leather seats with piping; round analog dials: two chrome bezels with glass over a `GaugeScreen` panel (the runtime draws the dials on it). |

**Files (each builder, `<id>` = its car):**
- Create: `tools/blender/cars/<id>/` (`build.py` entry with `--only drivable|traffic|previews`, plus modules for body, wheels, lights, interior, materials, badge, lods).
- Output: `public/data/models/<id>.glb.png`, `public/data/models/<id>_traffic.glb.png`, fragment `public/data/manifests/cars_<id>.json`, `assets-src/blend/cars/<id>.blend`, previews `assets-src/previews/cars/<id>/`.
- Read-only references: `tools/blender/common.py`, the Ravelle GT builder `tools/blender/car/` (in progress; ideas only, don't import from it), `tools/blender/car/check_car.mjs`.

**Interfaces:**
- Consumes: `src/core/cars.json` (dimensions), architecture §6 "Car GLB node names", `tools/blender/common.py` (`reset_scene`, `export_glb`, `optimize`, `save_blend`, `render_preview`, `preview_world`, `decimated_copy`, `triangle_count`, `polyhaven_texture`).
- Produces, used by Tasks 17b and 18b:
  - **Drivable model `<id>`**: exactly the Ravelle GT contract (main plan Task 5: pivots are empties with the car's axes, meshes are their children, no negative scales; `Wheel_XX`/`Wheel_XX_Spin`/`Caliper_XX`, `SteeringWheel`, `CAM_Cockpit`/`CAM_Hood`/`CAM_Bumper`, `Body`, `Glass`, `Interior`, `Headlights`, `Taillights`, `BrakeLights`, `ReverseLights`, `GaugeScreen` (2:1, UV 0..1); materials of the GT list) **plus** nodes `IndicatorsLeft` and `IndicatorsRight` (front, rear and side-repeater lamps of that side, material `IndicatorEmissive`, amber). Wheel centres at `wheelPositions(CARS[id])`. Triangles ≤ 160k, file ≤ 10 MiB, textures ≤ 2048. Manifest: `category: "car"`, `castShadow: true`, `colliders: [{ "type": "box", "size": [width, height, length], "offset": [0, height / 2, 0] }]`, no `lods`.
  - **Traffic model `<id>_traffic`**: root-level `LOD0`…`LOD3`, each the whole car at rest: ≤ 30k / 8k / 2k / 400 triangles. Every LOD has `Body` (material `Paint`). LOD0 and LOD1 keep `Wheel_XX` and `Wheel_XX_Spin` pivots (no calipers needed). LOD0–LOD2 keep `Headlights`, `Taillights`, `BrakeLights`, `IndicatorsLeft`, `IndicatorsRight` as separate nodes with their emissive materials. LOD0 keeps simple seat and dashboard shapes behind the glass; LOD1+ have no interior (dark glass). Textures ≤ 1024, file ≤ 3 MiB. Manifest: `category: "car"`, `castShadow: true`, no colliders, `lods: [{"node":"LOD0","maxDistance":35},{"node":"LOD1","maxDistance":110},{"node":"LOD2","maxDistance":350},{"node":"LOD3","maxDistance":1500}]`.

- [ ] **Step 1: Run the failing check**
  Run: `node tools/blender/cars/check_car.mjs --id <id>`
  Expected: FAIL with "does not exist" for both models.
- [ ] **Step 2:** Body shell, glass and wheels at the cars.json dimensions; export the drivable model with `export_glb` + `optimize`; run the check (expect remaining failures for parts not built yet); previews at ≤ 800 px (front 3/4, rear 3/4, side, top); look, compare against real cars of the type from memory, iterate on proportions and silhouette before detail. Commit.
- [ ] **Step 3:** Lights including indicators, badge, panel gaps, mirrors (`Mirror*` nodes), wipers, grilles, exhausts, brake discs and calipers, tyre tread and sidewall normal texture, materials; previews; commit.
- [ ] **Step 4:** Interior and the cockpit view rendered from `CAM_Cockpit`; previews; commit.
- [ ] **Step 5:** Traffic model: LOD0 from the drivable model with the interior reduced to silhouettes, LOD1–LOD3 by removal and decimation (merge wheel parts in LOD2+, keep the light nodes separate through LOD2); export with `optimize --max-texture 1024`; LOD lineup preview; commit.
- [ ] **Step 6: Run the checks to verify they pass**
  Run: `node tools/assets/merge_manifest.mjs && node tools/blender/cars/check_car.mjs --id <id> && node tools/assets/check_assets.mjs --only <id>,<id>_traffic`
  Expected: `check_car <id>: PASS` and 0 errors. Final previews; commit.

---

### Task 17a: Traffic system (logic)

**Files:**
- Modify: `src/traffic/traffic.ts` (replace the stub; keep the signature)
- Create: `src/traffic/{lanes,driver,junctions,spawner,parking,contacts,pool}.ts`
- Test: `tests/traffic.test.ts` (synthetic road networks built in the test: a straight two-lane road, a T junction, a hairpin, a narrow gravel road)

**Interfaces:**
- Consumes: `World.roads` (`roads[]` with `samples`, `s`, `width`, `kind`, `startNode`, `endNode`; `nodes[]`; `nearest()`; `pointAt()`), `World.groundAt`, `World.regionAt`, `World.placements`, `World.challenges.fastTravel`, `CARS`, `TRAFFIC_PAINTS`, `CLASSIC_PAINTS`, `ctx.camera`, `ctx.vehicle`, `ctx.quality.id`, `ctx.mode`, `ctx.settings.value.lighting`; `VehicleSim.state`, `.spec`, optional `.applyImpulse` and `.translate`; `createTrafficVisuals(ctx)` from Task 17b (`src/traffic/visuals.ts`, a stub until 17b lands).
- Produces: `createTraffic(ctx: GameContext): Promise<TrafficSystem>` (all members of the contract), events `traffic:contact` (impulse ≥ 300 N·s, at most every 0.25 s), debug `window.__tarnwald.trafficDebug = { spawn(x, z, heading, car?), list(), clear() }` and scenario `traffic-demo` (six cars ahead of the player in view).

**Decisions pinned here:**
- Lanes: roads ≥ 5.6 m wide have a lane each way with its centre at u = ±width/4 (+ = right of the direction of travel). Narrower roads are shared: cars keep to u = +min(0.9, width/2 − 1.1); when an oncoming car is within 60 m both slow to ≤ 25 km/h and move to u = width/2 − carWidth/2 − 0.15.
- Speed classes by region id (case-insensitive substring: `vellhaven` village, `kaltenjoch` pass, `hofstetten` valley road), then by kind (`cobble` village, `gravel`, `dirt`), else lake roads 80 for the lakeshore regions and 70 elsewhere. Curvature look-ahead 60 m.
- Car following: Intelligent Driver Model, a = 1.6 m/s², comfortable braking b = 2.5 m/s², time headway 1.6 s, s0 = 2.5 m, δ = 4, emergency braking ≤ 7 m/s².
- Junctions: nodes with ≥ 3 roads; the widest road through the node (then the lower id) is the major road; minor-road cars stop 4 m before the node while any other car is within 5 s of it or inside it; the longest waiter goes after 4 s. Exits are chosen at random by road weight, never a U-turn; dead ends only when there is no alternative, and a car at a dead end despawns once out of view.
- Spawning: ring 280–1200 m from the player, never within 200 m of the camera nor inside its frustum closer than 600 m, gap ≥ 40 m in the lane, road weight × 0.3 on gravel and dirt; despawn beyond 1500 m, or out of view and more than 700 m behind the player. Car type by `trafficWeight`; paint from `TRAFFIC_PAINTS` (`CLASSIC_PAINTS` for `alcina_1600`).
- Parking: 18–30 deterministic spots (seeded from the world): village streets at u = ±(width/2 + 1.1), near the harbour fast-travel point, and 6–10 m from placements whose asset id contains `farm` or `barn`; parked cars exist within 700 m of the player.
- Pose: ground-fitted from four wheel-contact samples of `world.groundAt` (pitch and roll), smoothed over 0.15 s.
- Contacts (`collide`): SAT between oriented rectangles (length × width from `CARS`, player from `CARS[sim.spec.id ?? 'ravelle_gt']`) plus vertical overlap; restitution 0.15, friction 0.35; masses from `CARS`; 80 % positional correction split by inverse mass, ≤ 0.5 m per step; impulse ≤ player mass × 12 m/s. A struck car slides as a planar rigid body (friction deceleration 7 m/s², yaw damping), then shows hazards for 6 s, then rejoins the nearest lane at ≤ 15 km/h if within 3 m of it, else keeps its hazards on and despawns when out of view.
- Route clearing: roads with a sample within 25 m of the path are closed to spawning and to turning onto; moving cars on them ahead of the player despawn once out of view; parked cars stay.
- Lights: headlights for golden and overcast lighting (70 % of drivers, never parked cars); brake when decelerating > 1 m/s² or stopped; indicator from 3 s before a junction turn and when pulling out; hazards after a contact.
- Traffic advances only when `ctx.mode` is `drive`, `title` or `benchmark`. `update` calls `visuals.sync(ctx, cars, ghost)` every frame.

- [ ] **Step 1: Write the failing tests** in `tests/traffic.test.ts`: `keeps right on a two-lane road` (|u − width/4| < 0.3 m in the travel direction); `follows a slower car without closing below 6 m`; `slows to at most 25 km/h in a hairpin`; `minor road yields at a T junction`; `junction deadlock resolves within 5 s`; `stops behind a stopped player and passes when the opposite lane is clear` (stops 3–6 m back; passes only with 150 m clear); `narrow road: oncoming cars slow and pass without overlapping`; `spawns out of view and keeps the target count` (normal/light/off for each preset); `route clear: no spawns on or turns onto route roads`; `contact conserves momentum and separates the cars` (mock sim with `applyImpulse`/`translate`; total momentum within 2 %); `spawn inside a car resolves without a large impulse`; `huge dt stays finite` (dt 0, 1e-6, 0.1, 5: no NaN in any view); `update costs < 0.3 ms with 24 cars` (mean over 600 updates).
- [ ] **Step 2: Run them to verify they fail**
  Run: `npx vitest run tests/traffic.test.ts`
  Expected: FAIL (the stub has no traffic).
- [ ] **Step 3:** Implement the modules above; no allocations per frame (pooled `TrafficCarView`s and scratch vectors).
- [ ] **Step 4: Run them to verify they pass**
  Run: `npx vitest run tests/traffic.test.ts && npm run typecheck`
  Expected: PASS; no type errors in `src/traffic/` or the test.
- [ ] **Step 5:** Browser check on the real world: `tools/cpu.sh node tools/test/smoke.mjs --url "/?test=1&traffic=normal&spawn=<x,z,h>" --scenario traffic-demo --shot ...` at Vellhaven, on the pass hairpins and at a junction, plus `--eval "window.__tarnwald.trafficDebug.list()"`; look at every screenshot (placeholders or stand-ins until Tasks 16 and 17b land); commit.

---

### Task 17b: Traffic visuals and the ghost car

**Files:**
- Modify: `src/traffic/visuals.ts` (replace the stub; keep the signature)
- Create: `src/traffic/{carModels,lod,lights,ghost}.ts`, `tests/fixtures/trafficCar.ts` (a procedural stand-in car with the traffic node structure, used until Tasks 16a–d deliver)
- Test: `tests/trafficVisuals.test.ts`

**Interfaces:**
- Consumes: `modelTemplate`, `lodRoots`, `bakeAndMergeByMaterial`, `bakeGeometry` (`src/core/gltfUtil.ts`), `ctx.env.patchMaterial`, manifest `lods` of `<id>_traffic`, `CARS`, `TrafficCarView`, `ctx.quality.id`, `ctx.camera`, `ctx.vehicle`.
- Produces: `createTrafficVisuals(ctx: GameContext): Promise<TrafficVisuals>`; pure helpers `pickLod(distance, previous, scale): 0|1|2|3|-1`, `lightState(view, timeSeconds): { head: number; tail: number; brake: number; left: number; right: number }`, `ghostOpacity(distanceToPlayer): number`, `trafficBudget(counts): { drawCalls: number; triangles: number }`.

**Decisions pinned here:**
- LOD distances from the manifest (35 / 110 / 350 / 1500 m) × quality scale (ultra 1.0, high 0.9, medium 0.75, low 0.6), 10 % hysteresis, hidden beyond the last.
- LOD0–LOD1: pooled per-car objects sharing geometry; paint by a cached material per colour; wheels steer about local +Y (`Wheel_FL`/`FR`) and spin about local +X (`Wheel_XX_Spin`); light materials cloned per pooled car.
- LOD2–LOD3: one `InstancedMesh` per car type, LOD and material, with `instanceColor` for paint; LOD2 lights through a per-instance `vec4` attribute (head, tail/brake, left, right) read by a chained `onBeforeCompile` on the emissive materials; LOD3 shows only headlights.
- Emissive levels: headlights 4, tail 0.6 when headlights are on, brake 3, indicators 1.5 Hz at 55 % duty, hazards both sides.
- Shadows: LOD0–LOD1 cast; LOD2–LOD3 don't; a soft contact-shadow quad under every car within 150 m (instanced, shared texture).
- Ghost: the ghost's car at traffic LOD0 with one shared see-through material (tint #cfe6ff, fresnel rim, opacity 0.32, no depth write, no shadows); opacity × `ghostOpacity(d)` = 0 at ≤ 3 m rising to 1 at ≥ 8 m from the player's car.
- Every material goes through `ctx.env.patchMaterial`. Shaders must compile during loading: `renderer.compileAsync(scene, camera)` in main.ts only sees visible objects, so keep one instance of every LOD and the ghost visible at y = −10000 until the first frame after loading, then hide them.

- [ ] **Step 1: Write the failing tests** in `tests/trafficVisuals.test.ts`: `chooses LOD by distance with hysteresis` (e.g. `pickLod(36, 0, 1) === 0`, `pickLod(40, 0, 1) === 1`, `pickLod(100, 1, 0.6) === 2`, `pickLod(1700, 3, 1) === -1`); `indicator blinks at 1.5 Hz and hazards light both sides`; `brake light follows the brake flag`; `ghost fades near the player` (`ghostOpacity(2) === 0`, `ghostOpacity(10) === 1`); `draw-call and triangle budget at normal density` (24 moving + 25 parked cars spread over distances with the 30k/8k/2k/400 LOD budgets: ≤ 60 draw calls, ≤ 600k triangles); `builds from the stand-in fixture with every LOD` (node lookup succeeds).
- [ ] **Step 2: Run them to verify they fail**
  Run: `npx vitest run tests/trafficVisuals.test.ts`
  Expected: FAIL.
- [ ] **Step 3:** Implement; without built models, use the fixture's stand-in when the manifest lacks a traffic id (warn once) instead of catalog boxes, so lights and wheels can be checked.
- [ ] **Step 4: Run them to verify they pass**
  Run: `npx vitest run tests/trafficVisuals.test.ts && npm run typecheck`
  Expected: PASS.
- [ ] **Step 5:** Browser check with `?traffic=normal`: screenshots of a lineup (`trafficDebug.spawn` once Task 17a lands, or a debug lineup of your own `window.__tarnwald.trafficVisualsDebug.lineup()`), LOD changes at 30/100/300/1000 m, brake/indicator/hazard lights, golden-hour headlights, and the ghost beside the player's car; look at every screenshot; commit.

---

### Task 18a: Garage physics and engine sounds (starts when main-plan Tasks 10 and 13 are finished)

**Files:**
- Modify: `src/vehicle/spec.ts`, `src/vehicle/sim.ts` and the Task 10 modules they use (drivetrain, tyres, suspension, collision), `src/audio/audio.ts`, `src/audio/engine.ts` and the Task 13 modules they use
- Test: `tests/garage-physics.test.ts`, `tests/engine-profiles.test.ts`

**Interfaces:**
- Consumes: Task 10's sim and `RAVELLE_GT`, Task 13's audio, `CARS`.
- Produces: `CAR_SPECS: Record<CarId, CarSpec>` exported from `src/vehicle/spec.ts` (`CAR_SPECS.ravelle_gt === RAVELLE_GT`, unchanged handling), each with `id`, `drivetrain` and, for AWD, `frontTorqueShare` (Varne 0.4, Gams 0.5); `VehicleSim.setSpec(spec)`, `applyImpulse(impulse, point)`, `translate(dx, dz)`; `AudioSystem.setCar(spec)`.

**Decisions pinned here:**
- Handling targets (asphalt, assists on): Pica 0–100 km/h 6.2–7.0 s, top 235–250 km/h; Varne 4.8–5.6 s, 245–255 km/h; Gams 7.5–8.8 s, 190–205 km/h, softest suspension; Alcina 10.5–12.5 s, 175–190 km/h, steady cornering 0.75–0.85 g. Gams keeps ≥ 0.8 of its asphalt grip on gravel and dirt; the others keep ≤ 0.7.
- `setSpec` keeps position and heading, zeroes velocities, resets gear to 1 and rpm to idle, and re-derives every internal parameter from the new spec.
- Engine profiles by `CARS[id].cylinders`, firing frequency = rpm/60 × cylinders/2: Pica turbo four (turbo whistle, wastegate chatter on lift-off), Varne turbo five (uneven warble), Gams turbo six (smooth, deep), Alcina twin-carburettor four (raspy, induction howl), Ravelle V8 unchanged. Switching profile reuses the running AudioContext.

- [ ] **Step 1: Write the failing tests:** `tests/garage-physics.test.ts`: per car `0–100 km/h`, `top speed` and `steady cornering` within the targets; `fwd drives only the front wheels`; `awd splits torque by frontTorqueShare`; `gams keeps its grip on gravel`; `setSpec keeps pose and zeroes velocity`; `applyImpulse changes momentum by the impulse`; `translate moves without changing velocity`; `huge dt stays finite for every car`. `tests/engine-profiles.test.ts`: `firing frequency follows rpm and cylinders`; `profile switch keeps the audio context`.
- [ ] **Step 2: Run them to verify they fail**
  Run: `npx vitest run tests/garage-physics.test.ts tests/engine-profiles.test.ts`
  Expected: FAIL.
- [ ] **Step 3:** Implement; keep Task 10's and Task 13's existing tests passing.
- [ ] **Step 4: Run all vehicle and audio tests**
  Run: `npx vitest run tests/vehicle.test.ts tests/autopilot.test.ts tests/audio.test.ts tests/garage-physics.test.ts tests/engine-profiles.test.ts && npm run typecheck`
  Expected: PASS.
- [ ] **Step 5:** Browser check: drive each car with the autopilot on the lakeshore road (`--eval` swapping `ctx.settings.set('car', id)`), screenshots; commit.

---

### Task 18b: Garage, per-car visuals and the ghost run (starts when main-plan Tasks 11 and 12 and Task 17b are finished)

**Files:**
- Modify: `src/car/*` (model by `spec.id`, `setCar`, per-car gauges), `src/camera/*` (garage orbit while `ctx.mode === 'garage'`), `src/ui/*` (pause-menu Garage entry, garage panel, settings rows), `src/gameplay/*` (ghost recording and playback, car on best times, mid-route car change)
- Create: `src/gameplay/ghost.ts`
- Test: `tests/ghost.test.ts`, `tests/garage.test.ts`

**Interfaces:**
- Consumes: `CARS`, `CAR_SPECS` (Task 18a; until then only `ravelle_gt` swaps), drivable models from Tasks 16a–d, `TrafficCarView`, settings `car`/`paint`/`ghost`/`traffic`, events `garage:open`/`garage:close`/`car:changed`.
- Produces: `CarVisual.setCar(spec): Promise<void>` (loads `CARS[spec.id].model`, keeps the same `object` and updates `sockets`); gauge styles digital (four modern cars) and analog (`alcina_1600`, drawn on the `GaugeScreen` canvas); `UI.openGarage()`/`closeGarage()`; the pause menu emits `garage:open`, the garage's Drive button and Esc emit `garage:close`, choosing a car calls `ctx.settings.set('car', id)`, a swatch calls `ctx.settings.set('paint', id)`; settings rows "Traffic" (Off, Light, Normal) and "Ghost car" (On, Off); `Gameplay.ghost`; progress `routes[id].car`.

**Decisions pinned here:**
- Garage panel: the five cars (name, kind, drive, power in hp or kW by units, mass), the current one marked; 8 paint swatches for the shown car; keyboard and gamepad navigable; the camera circles the car at 6.5 m distance and 1.4 m height, one turn per 40 s.
- Ghost recording: 20 samples per second while a route runs; each sample Float32 x, y, z, Int16 yaw, pitch, roll (rad × 10000), Int8 steer (× 127); stored on a new best only, as base64 under localStorage key `tarnwald.ghosts.v1` = `{ version: 1, routes: { [routeId]: { car, time, data } } }`, ≤ 120 KB per route; playback interpolates linearly by run time; the ghost exists only while that route runs, a best exists and `settings.ghost` is on.
- Choosing a different car while a route runs ends it with `challenge:fail` reason "Car changed".

- [ ] **Step 1: Write the failing tests:** `tests/ghost.test.ts`: `ghost round-trips through storage within 2 cm and 0.5°`; `ghost pose interpolates between samples`; `corrupt ghost data is ignored` (garbage, wrong version, truncated base64); `ghost save failure keeps the best time` (storage throws on write); `stores at most 120 KB per route`. `tests/garage.test.ts`: `best time records the car`; `changing car mid-route fails the route`; `garage panel lists five cars and eight swatches` (the way Task 12's UI tests check markup; no new dependencies).
- [ ] **Step 2: Run them to verify they fail**
  Run: `npx vitest run tests/ghost.test.ts tests/garage.test.ts`
  Expected: FAIL.
- [ ] **Step 3:** Implement; keep Tasks 11's and 12's tests passing.
- [ ] **Step 4: Run them to verify they pass**
  Run: `npx vitest run tests/ghost.test.ts tests/garage.test.ts tests/camera.test.ts && npm run typecheck`
  Expected: PASS.
- [ ] **Step 5:** Browser check: open the garage from the pause menu, swap through all five cars and two paints, drive a route twice to see the ghost; screenshots of the garage at 1280×720 and 3840×2160 (text ≥ 13 CSS px), the cockpit of each car, the analog dials, the ghost; commit.

---

### Additions to main-plan Task 14 (integrator)

- [ ] Smoke with `?traffic=normal` at Vellhaven, the pass and Hofstetten on every preset; budgets from `trafficVisuals.stats` within the Global Constraints; no traffic popping inside 600 m in view.
- [ ] Garage end to end (five cars, paint memory per car, reload keeps the car), ghost on a route, traffic cleared ahead of a running route, fast travel into a parked car.
- [ ] Re-run the main review workflow with the traffic and garage files included.
