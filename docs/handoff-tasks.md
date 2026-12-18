# Task state at the handoff (survey of 18 Dec 2026)

Read-only survey of every task the cloud builders were working on when the usage limit stopped them. Each section: state, what is done, what is left (in order), what is broken, where the builder stopped, advice for the builder who resumes, and the checks the surveyor ran with their real results. docs/handoff.md has the plan for what to do next.

## Whole project

Paths are relative to the repository root, /home/user/tarnwald here. HEAD is 369696b (the checkpoint). No task source file changed after the checkpoint. The uncommitted changes in the tree belong to the macOS portability work: package.json, package-lock.json, tools/*, tests/audio_browser.mjs, docs/design.md, the main plan, and the untracked CLAUDE.md, docs/handoff.md, requirements.txt, tools/test/chromium.mjs, tools/test/test_cpu.sh and tools/workflows/.

TYPECHECK. `npx tsc --noEmit -p tsconfig.json` exits 2 with 2 errors in 2 files, everything else is clean (about 0.7 s):
- src/audio/audio.ts(121,26) TS2740: FrameContext passed to AmbienceVoice.update(ctx: GameContext), declared at src/audio/ambience.ts:128. Task 13, unfinished refactor.
- src/traffic/ghost.ts(9,79) TS2307: Cannot find module './carModels'. Task 17b; nothing imports ghost.ts, so the game is unaffected.

TESTS. `npx vitest run` (= `npm test`): 16 files passed, 1 skipped; 150 tests passed, 1 skipped, 0 failed (about 3.5 s). The skipped file is tests/audio.render.test.ts, which runs only with AUDIO_RENDER=1. Per file: assets 3, audio 18, autopilot 3, camera 8, colliders 4, gameplay 16, input 14, png 1, props 3, render 23, roadMesh 5, routing 4, scatter 5, terrain 8, vehicle 18, world 17. tests/traffic.test.ts (17a) and tests/trafficVisuals.test.ts (17b) don't exist yet. Python tests belong to the other surveyors' task groups.

SMOKE. One run, with the committed tools/test/smoke.mjs (the portability agent changed it afterwards):
`tools/cpu.sh node tools/test/smoke.mjs --url "/?test=1" --prefix s- --shot "chase:" --shot "lake:-400,55,420,-400,0,1300" --shot "pass:10,1116,-2300,-240,766,-2650" --shot "forest:-1737,264.9,-373,-1697,262.5,-403"`, plus 6 --eval probes.
- Result: exit 0 in 69 s. The game boots: ready true, error null, failures [] (no system threw), 0 console errors, 0 page errors, 30 console warnings. smoke.mjs counts warnings without keeping their text; src/core/gltfUtil.ts warns '[models] "<id>" not built yet: placeholder' once per unbuilt model, and 25 placement ids are unbuilt.
- Preset: auto low (SwiftShader, tier 0), scale 0.7071, render 678×381.
- Spawn: x -560.13, z 784.61, on road 23 (Seepromenade, cobble) at u -0.003. The car rests at y 2.4004 with onGround true.
- Scene: sun-cascades:4, sky mesh (scene.background is null), terrain and terrain-far, 234 road chunks (160 visible), the lake 'Lake Vellen', the river Ilsbach, 54 prop batches, the car and its contact shadow, 2 gameplay markers. There are no vegetation or traffic objects.
- Stats: drawCalls 19,503 and triangles 46,986,048 are cumulative since load, not per frame. src/render/renderer.ts:26 sets info.autoReset = false, and the stub pipeline never resets it.

STUBS. These still run as stubs or fallbacks without being counted as failures:
- src/render/pipeline.ts (fallbackPipeline): a direct render with NoToneMapping, so there is no AgX, exposure, bloom, AO or SMAA, and highlights clip.
- src/render/benchmark.ts: the startup score is fixed (1, or 0.02 on software GL), and the settings benchmark ends after 1 s with empty results.
- src/vegetation/vegetation.ts (nullSystem): no trees, rocks or ground cover.
- src/traffic/traffic.ts (fallbackTraffic) and src/traffic/visuals.ts.
- Audio is skipped in ?test (audioStats state 'none'), and so is the title screen.

SCREENSHOTS. I looked at all four:
- chase: usable. The white WIP Ravelle GT sits on Vellhaven cobbles with lit tail lamps and the driver's head visible. The HUD shows the region banner 'Vellhaven / Lakeside village', the rotating minimap, the speed and rev arc, and control hints. Unbuilt buildings are tan placeholder boxes, the golden-hour sky is dark, and a marker pillar is visible.
- lake (above Vellhaven, looking south): real house_alpine_a models mixed with placeholder boxes. The lake is a flat bright band, and the upper half is a fogged mountain face with clipped sun glare.
- pass: rock and snow terrain and the winding pass road with shadows, but the snow and rock boundaries are blocky stair-steps.
- forest: bare dark ground, no trees, blocky snow patches.

VERDICT. The game boots and drives with no errors, but it looks rough, mainly because the post chain (Task 7) and vegetation (Task 9) are still stubs and the terrain look hasn't been iterated (Task 8). The builders' screenshots taken between 12:53 and 12:58 (Task 8's t8b-*, Task 11's and Task 12's scratch shots) are all covered by a Vite error overlay, 'Failed to resolve import ./audioScenario from src/audio/audio.ts', caused by Task 13's mid-edit. That file exists now and the overlay no longer appears, so those shots only need retaking. Headless frame times here came from SwiftShader and mean nothing; on the Mac, Chromium uses the GPU.

CLEANUP. The harness started its own Vite server (cache node_modules/.vite-smoke/<pid>), removed it afterwards, and left no server or browser running. My logs and screenshot copies are in /tmp/claude-0/s/174944927833/scratchpad/engine_survey_g1/ (tsc2.txt, vitest_verbose.txt, smoke.log, smoke/s-*.png); they don't travel with the repository.

## Task 2: World runtime (CPU data and queries) (done)

src/world/worldData.ts, roadNetwork.ts and colliders.ts are complete and committed (801521c, 9697ca2, 20b7f68; the checkpoint added nothing). All 21 tests pass, including the test that loads the real public/data/world files. In the running game the world loads and the car spawns on a road, resting on the ground. The only open item is optional: physics groundAt and Task 8's visual road mesh disagree on height at some junctions.

**Done**
- worldData.ts loads public/data/world/* in both Node and the browser. groundAt picks the highest surface at or below yRef + 0.5 m, with JUNCTION_TIE 0.75 m, 0.4 m skirts, bridge decks at least 4.25 m half-width, and terrain winning where it is above the road. regionAt, placements and challenges are in place.
- roadNetwork.ts has nearest() and pointAt() with persistent hints. s is horizontal arc length and +u is to the right.
- colliders.ts provides the collider world.
- Tests: tests/world.test.ts (17) and tests/colliders.test.ts (4). 100k hinted groundAt calls take 71 ms.
- docs/progress/T2.md is current. It lists the behaviour rules and the data problems it found for Task 3.
- Plan Step 4 confirmed in my smoke run: the car spawns on road 23 (Seepromenade, cobble) at u -0.003 and rests at y 2.4004 with onGround true.

**Left to do, in order**
- Optional, together with Task 8: reduce the junction height mismatch between physics and the visual mesh. Measured on 36,003 junction points: 7.34% are more than 5 cm off (max 2.6 m). Rule A in src/world/roadNetwork.ts (ground selection around JUNCTION_TIE, lines ~560-580): at a node with 3 or more roads, skip a minor road wherever one of the node's two major roads covers the point. That gives 2.04% more than 5 cm off (max 1.09 m). Adding Task 8's roadMesh.ts:253 fix gives 1.51% (max 0.73 m).
- Re-run `npx vitest run tests/world.test.ts tests/colliders.test.ts` whenever Task 3 regenerates public/data/world.
- If anything changes: run the typecheck, update docs/progress/T2.md and commit.

**Broken or unfinished**
- (none)

**Where the builder stopped**
Its last commit was at 12:47. After that it compared physics groundAt with Task 8's road mesh heights at junctions, using scratch vitest files under /tmp (junction.test.ts, a patched copy of roadMesh). Those files did not move with the project. The numbers are in 'remaining'. It applied nothing to the repo and was stopped at 12:57:38.

**Advice for the builder who resumes**
Treat the task as finished; don't rewrite it. Known Task 3 data problems are listed in docs/progress/T2.md: on Steinbogen Road (id 19) the bridge deck at s≈2084-2130 sits inside the hill, the terrain is 0.28-2.9 m below some roads, and junction overlaps reach ~0.7 m. Fix those in Task 3's data, not here. Callers should keep one persistent hint per wheel and pass a large yRef after a teleport. To reproduce the junction comparison, run roadMesh.ts processJunctions on the real roads and compare its vertex heights with world.groundAt at the same x,z points.

**Checks run by the surveyor**
- `npx vitest run tests/world.test.ts tests/colliders.test.ts`: 2 files, 21 passed, 0 failed. 'loads the real world if present' took 1588 ms; 100k hinted groundAt took 71 ms.
- `npx tsc --noEmit -p tsconfig.json (filtered to src/world/{worldData,roadNetwork,colliders}.ts and tests/{world,colliders}.test.ts)`: 0 errors
- `smoke run /?test=1 with --eval of the spawn, groundAt and nearest`: spawn x -560.13, z 784.61, heading 1.5554. groundAt height 2.40, surface 2 (Cobble). nearest: road 23, u -0.003, onRoad true. Car y 2.4004, onGround true.

**Key files**
- `src/world/worldData.ts`
- `src/world/roadNetwork.ts`
- `src/world/colliders.ts`
- `tests/world.test.ts`
- `tests/colliders.test.ts`
- `docs/progress/T2.md`

## Task 3: World builder (Python bake of heights, roads, masks, water) (partial)

The Python world builder runs end to end. `build.py --quick` (about 80 s) writes every file in public/data/world/ (27.06 MiB), and all 11 pytest checks pass on the committed data, so the runtime tasks can use it now. The committed data is still the quick build, though. Hydraulic/thermal erosion and cliff bands are coded but have never run in a build. No previews exist yet (preview.py was written at the moment of the stop). About half of the furniture and prop types are not placed. Vellhaven has 229 buildings, where the design says about 40.

**Done**
- tools/world/{build,layout,terrain,roads,maps,placements,challenges,util}.py and tools/world/tests/test_world.py (11 tests), committed in 1ac92d0 (milestone 0, 12:53)
- public/data/world/: world.json, height.png (4096², 16-bit), height_far.png (1024², ±16 km), splat0.png, splat1.png, masks.png, roads.json, placements.json, challenges.json, map.webp (2048²): 27.06 MiB total, from `build.py --quick` (no erosion)
- Terrain: macro layout (Lake Vellen at 0 m with an island, the village plateau, the Kaltenjoch valley and saddle, the Hofstetten valley, the Ilsbach gorge and river, Mirrenwald, peaks), ridged + fBm noise, building pads, road carving (cut/fill cones plus hard caps), a 'corridor conform' step (the macro terrain follows the road profiles), and the far backdrop
- Roads: 14 routes, 31 edges, 24 nodes, 44.2 km in total (asphalt 33.6, gravel 7.0, cobble 1.2, dirt 2.5 km). Profiles are grade-limited and banked. There are bridges (the Steinbogen viaduct, plus automatic bridges where fill > 8 m) and barrier runs
- Maps: 8-layer splat, masks (R forest, G wetness, B variation, A allowed) and map.webp
- Placements: 349 items and 2508 oriented. Of these, 257 are buildings (Vellhaven houses, church, hotel, café, garages; harbour piers, boathouses, boats; Hofstetten farms; 9 Sonnhang hay barns; chapel_wayside). Also placed: viaduct and bridge pieces with piers, 706 guardrail_4m, 26 guardrail_end, 184 parapet_4m, 1024 delineators, 385 snow poles, 30 km stones, chevrons, 14 sign_hairpins and 1 sign_curve_left
- Challenges: 8 routes with medal times from the speed-profile model, 6 speed traps, 12 viewpoints, 13 fast-travel points (harbour always unlocked)
- tools/world/preview.py (611 lines), added in checkpoint 369696b and never run by the builder. This survey checked that its top views and placement crops work

**Left to do, in order**
- Fix the preview call in tools/world/build.py (around line 245). It calls `preview.all_previews(hq, mres, edges, rp, placer, ch, ROOT/'assets-src'/'previews'/'world', quick=quick)`, but preview.py now defines `all_previews(world_dir, out)`. Change it to `preview.all_previews(out, ROOT / 'assets-src' / 'previews' / 'world')`. Until then, any build without --no-previews ends in a TypeError (the data files are written before that point).
- Render the perspective views once: `tools/cpu.sh .venv/bin/python tools/world/preview.py --only views`. The views are vellhaven_south, pass_down, lake_north, hofstetten_north, steinbogen and aerial_sw, and the numba renderer behind them is untested. Then write all previews to assets-src/previews/world/ (the default --out) and look at them.
- Run the first full build: `tools/cpu.sh .venv/bin/python tools/world/build.py --no-previews` (T.erode does 900k droplets plus thermal erosion on 2048², then T.cliff_bands). Time it against the plan's limit of 20 min or less. Then run `.venv/bin/python -m pytest tools/world/tests -q` and fix any road clearance or geometry failures that erosion causes.
- Shrink Vellhaven to about 40 buildings (design §6.2) in placements.place_village. The street loop lines both sides of every street edge inside layout.VILLAGE_CORE with houses and has no cap; only the back-lane fill stops at 46. The village now has 229 buildings. Also place fountain_village (VILLAGE_SPECIAL skips it with `continue`) and mountain_hut (place_saddle fails silently, so only chapel_wayside is at the saddle).
- Add the missing furniture in placements.place_furniture: street_lamp, bench, trash_bin and mailbox in Vellhaven; sign_place_<name> at region entries; sign_direction_a–f at junctions; utility_pole lines along valley roads; fence_wood_4m and hay_bale_round in Hofstetten; wood_pile in Mirrenwald clearings; bench, picnic_table and viewpoint_binoculars at the viewpoints; bus_stop at 3–4 stops. Also check the sign_curve_* logic: only one sign_curve_left and no sign_curve_right are placed. test_placements_valid must keep passing.
- Apply Task 6b's requests from docs/progress/T6b.md to place_barriers. Today guardrail_end goes at the chord-centre height with pitch 0. Its origin should be the run's end joint + 0.75 m outward, with y = joint height − 0.2, pitched with the run. Also reconsider the −0.2 m sink of every barrier: it puts the beam centre about 0.4 m above the road, where a real one is about 0.6 m.
- Visual iteration (plan Step 8), from the map and top previews. The lake is an almost perfect ellipse with a tiny elliptical island. Meadow, village and forest regions end in straight polygon edges. Road corridors show as wide terraced benches in the hillshade. Iterate until the valley reads like design §6.2.
- Finish: full build, pytest 11/11, `node tools/assets/merge_manifest.mjs`. Rewrite docs/progress/T3.md: it claims about 45 Vellhaven buildings and calls the full build untimed. Commit tools/world, public/data/world, assets-src/previews/world and docs/progress/T3.md.

**Broken or unfinished**
- tools/world/build.py calls preview.all_previews(hq, mres, edges, rp, placer, ch, <dir>, quick=quick), which doesn't match the new tools/world/preview.py signature all_previews(world_dir, out). A build without --no-previews therefore raises a TypeError after writing the data.
- tools/world/preview.py: the perspective renderer (render_views/_render) has never run; only the top views and crops have been run (by this survey).
- The committed world data is the quick build: no hydraulic or thermal erosion and no cliff bands. The full build path has never been executed.
- Vellhaven has 229 buildings against the design's about 40 (docs/progress/T3.md wrongly says about 45). mountain_hut and fountain_village are not placed.

**Where the builder stopped**
At 12:53 the builder committed milestone 0 (1ac92d0) after getting 11/11 tests passing. Before that it had fought infeasible road profiles: a 39 % grade on the Hofstetten valley road at node G, and a 497 % spike on the Steinbogen connector after the viaduct. It fixed them by moving node F north, lengthening the connector's descent and adding the corridor-conform step. It then wrote docs/progress/T3.md and read terrain.py, build.py, maps.py, placements.py and roads.py to write tools/world/preview.py. The Write finished at 12:57:20 and the usage limit hit immediately, so preview.py was never run and build.py was never updated to its new entry point. Its notes list as next: a full eroded build with timing, previews and visual iteration, then the remaining furniture.

**Advice for the builder who resumes**
- For fast iteration use `tools/cpu.sh .venv/bin/python tools/world/build.py --quick --no-previews` (about 80 s); the tests read the built files in public/data/world/ and take 50–85 s.
- Watch the build log's per-route `max grade` and `minR` lines after any change to layout.py control points or node positions. Profiles are solved on the smooth macro terrain and then the terrain is conformed to them, so moving a node can make a profile infeasible (the builder saw spikes such as 497 %).
- The first run on a new machine compiles the numba kernels: they cache into tools/world/__pycache__ (git-ignored), so expect a slower first run.
- Erosion is called in build.py with protect = 0.25 + 0.75·road attenuation (0.2× under water). If the road clearance or geometry tests fail after the first full build, look there and at the carve order (carving happens after erosion on the 4096² grid).
- Barrier and sign conventions the roadkit expects (guardrail runs along +s, chord origins, delineator facing) are written up in docs/progress/T6b.md; placements.py already follows them except for the guardrail_end and −0.2 m points above.
- Catalog ids for all the missing furniture exist, so they can be placed before Task 6b builds them (the runtime draws grey placeholder boxes).
- preview.py is self-contained (reads public/data/world) and can write to any --out.

**Checks run by the surveyor**
- `PYTHONDONTWRITEBYTECODE=1 NUMBA_CACHE_DIR=/tmp/... .venv/bin/python -m pytest tools/world/tests -q --no-header -p no:cacheprovider`: 11 passed in 51.59s (against the committed quick-build data)
- `PYTHONDONTWRITEBYTECODE=1 NUMBA_CACHE_DIR=/tmp/... .venv/bin/python tools/world/preview.py --only top,crops --out /tmp/<scratch>/worldprev`: exit 0. Wrote 7 PNGs in about 10 s: top_satellite, top_hillshade_roads, top_forest_mask, top_splat_layers, top_placements_vellhaven, top_placements_pass and top_placements_steinbogen. Perspective views (--only views) were not run, because that is a render
- `bpy-free smoke script in /tmp: terrain.erode(256² synthetic grid, 20,000 drops) and terrain.cliff_bands(...)`: Both ran (0.9 s droplet + 0.5 s thermal, 0.4 s cliffs); output finite. The numba kernels compile, but they have never run at full size or inside build.py
- `python inspection of public/data/world/*.json (roads, placements by asset and by region polygon, challenges)`: Roads: 31 edges, 24 nodes, 44.2 km. Placements: 349 items + 2508 oriented. Buildings per region: Vellhaven 229, Hofstetten 18, Sonnhang 9, Kaltenjoch 1. Not placed at all: street_lamp, bench, trash_bin, mailbox, fountain_village, utility_pole, fence_wood_4m, hay_bale_round, wood_pile, picnic_table, viewpoint_binoculars, bus_stop, mountain_hut, every sign_place_* and every sign_direction_*. Challenges: 8 routes, 6 traps, 12 viewpoints, 13 fast-travel points
- `npx tsc --noEmit -p tsconfig.json`: 2 errors project-wide, both outside this task (src/audio/audio.ts:121, src/traffic/ghost.ts:9). Task 3 has no TypeScript files; tsconfig covers only src, tests and vite.config.ts

**Key files**
- `tools/world/build.py`
- `tools/world/layout.py`
- `tools/world/terrain.py`
- `tools/world/roads.py`
- `tools/world/maps.py`
- `tools/world/placements.py`
- `tools/world/challenges.py`
- `tools/world/util.py`
- `tools/world/preview.py`
- `tools/world/tests/test_world.py`
- `public/data/world/world.json`
- `public/data/world/placements.json`
- `public/data/world/roads.json`
- `public/data/world/challenges.json`
- `public/data/world/map.webp`
- `docs/progress/T3.md`
- `docs/progress/T6b.md`

## Task 4a: Terrain, road and water textures; skies (done)

This task is complete. There are 8 terrain layers and 5 road surfaces: 2048² WebP albedo (alpha = height), normal and ARM maps from Poly Haven CC0 scans, calibrated, flattened and seamless. There are also two water normal maps, a noise texture and a cloud-shadow texture, plus three skies (golden, midday, overcast) with the sun in-painted out and measured into sun.json. The textures.json fragment is in place. All 9 texture tests pass, and the asset check decodes all 49 texture and sky files with 0 errors. Everything was committed in fa79529; only optional polish remains.

**Done**
- tools/assets/textures/{terrain_textures,road_textures,misc_textures,skies,pbrset,texlib,test_textures}.py (committed in 18826d5 and fa79529)
- Terrain layers (grass, forest, rock, scree, snow, dirt, beach, field) and road surfaces (asphalt, asphalt_old, cobble, gravel, dirt): public/data/textures/{terrain,road}/<name>_{albedo,normal,arm}.webp, all 2048², tile 1.8–3 m, calibrated linear albedo means
- Misc: water_normal_a/b (1024², from a Phillips wave spectrum, lossless), noise (256² RGBA), cloud_shadow (1024²)
- Skies: public/data/sky/{golden,midday,overcast}/{bg.jpg 8192×2048, env.png 2048×1024 RGBE, sun.json}. Golden: elevation 12.8°, heading −45° (south-west, x<0 z>0). Midday: 47.9°, heading −12°. Overcast: glow at 21.9°
- public/data/manifests/textures.json (terrainLayers, roadSurfaces, textures, sky), merged into public/data/manifest.json
- Previews: assets-src/previews/textures/{terrain,road}/*_3x3.jpg, *_ground.jpg and *_ground_sheet.jpg; misc/misc_sheet.jpg; assets-src/previews/sky/*_bg.jpg and *_view.jpg. This survey judged them usable: realistic ground at eye height, and the sky has the sun marked and removed

**Left to do, in order**
- Nothing the plan requires is left.
- Optional: soften the snow normal map's repeating dents, visible at 10–30 m under a low sun (or leave it to runtime anti-tiling in Task 8).
- Optional: shrink the ~61 MiB terrain/road/misc payload (normals at q 88 save about 14 % at equal error), then re-run `.venv/bin/python -m pytest tools/assets/textures -q` and `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs`, and commit.

**Broken or unfinished**
- (none)

**Where the builder stopped**
The builder had finished. It committed everything at 12:55 (fa79529) after fixing the last seam-test failures: snow albedo raised to q 92, cloud_shadow made lossless and softened. It was then checking its commit's file list (public/data/manifest.json was left for the integrator and is now in the checkpoint) and the elapsed time, before deciding on optional polish, when the limit hit at 12:56.

**Advice for the builder who resumes**
- Don't re-run the generators unless you are changing looks. The source scans are cached only in the cloud container's git-ignored assets-src/cache/polyhaven/: skies.py downloads three EXRs of about 280 MB each, and each terrain or road set is 20–40 MB.
- Consumers must decode albedo WebPs and noise.webp with premultiplyAlpha 'none' and no colour-space conversion. The alpha channel is height (or cellular noise in noise.webp) and is never 0.
- Snow albedo at q 92 and lossless water, noise and cloud maps are deliberate (they pass the seam test). The normal maps are lossy WebP (4:2:0 chroma), giving about 9.5° mean error at mip 0.
- ambientCG downloads were blocked in the cloud, so all sets are Poly Haven CC0.

**Checks run by the surveyor**
- `PYTHONDONTWRITEBYTECODE=1 .venv/bin/python -m pytest tools/assets/textures -q --no-header -p no:cacheprovider`: 9 passed in 23.76s
- `node tools/assets/merge_manifest.mjs (run in a scratch copy of tools/assets + public/data/manifests, so the repository was not written)`: manifest.json: 48 models, 8 terrain layers, 5 road surfaces, 4 textures, 3 skies, 81 files, 126.8 MiB. Identical to the committed public/data/manifest.json
- `node tools/assets/check_assets.mjs (all sections, in the same scratch copy)`: 48 models checked, 49 textures, 1 warning, 0 errors. Every terrain, road, misc and sky file decodes at the expected size; the one warning is Task 4b's rock_b
- `npx tsc --noEmit -p tsconfig.json`: Task 4a has no TypeScript files. The project has 2 errors, both in other tasks' files

**Key files**
- `tools/assets/textures/terrain_textures.py`
- `tools/assets/textures/road_textures.py`
- `tools/assets/textures/misc_textures.py`
- `tools/assets/textures/skies.py`
- `tools/assets/textures/pbrset.py`
- `tools/assets/textures/texlib.py`
- `tools/assets/textures/test_textures.py`
- `public/data/manifests/textures.json`
- `public/data/sky/golden/sun.json`
- `docs/progress/T4a.md`

## Task 4b: Vegetation and rock models (Blender) (partial)

19 of the 33 ids are built, checked and in the vegetation.json fragment: the six conifers (fir and pine, each with young and sapling versions; the full-size and young trees have LOD0/1/2) and all 13 rocks, cliffs, stumps, deadwood and branches. The check shows 0 errors and one extent warning, on rock_b. The 10 shrub and ground-cover ids have code (plants.py and foliage.py) that has never run, and moss_patch has no spec. The modules for the procedural birch, larch and beech and for tree_broadleaf_small don't exist. The builder never committed; all of this work is in checkpoint 369696b.

**Done**
- tools/blender/vegetation/build_vegetation.py (entry point, --only/--list, one subprocess per id, logs in assets-src/cache/vegetation/logs/<id>.log), gltf_np.py (numpy glTF reader for the multi-million-triangle Poly Haven trees), vegtools.py (meshes, materials, Cycles atlas baking, crossed cards, crown AO, export/optimise, manifest writer), conifers.py, rocks.py and preview.py (lods/lineup/closeup/patch modes)
- Conifers built from Poly Haven scans with baked needle-spray cards: tree_fir (42,114 / 8,697 / 2,417 tris, 3.8 MiB), tree_pine (35,458 / 8,700 / 2,417), tree_fir_young, tree_pine_young, tree_fir_sapling and tree_pine_sapling
- Rocks etc.: rock_moss_a/b/c, boulder_a, rock_a, rock_b, cliff_a, cliff_b (19.4k / 2.9k tris, 2048 textures), stone_small, stump_a, stump_b, deadwood_trunk and branches_dry. All were rebuilt at 12:49–12:50 with a warm-hue desaturation
- public/data/models/<id>.glb.png for those 19 ids, assets-src/blend/vegetation/<id>.blend, and public/data/manifests/vegetation.json with 19 entries. LOD distances, colliders, castShadow and wind match the plan, except that the cliffs use LOD 60/600
- Previews in assets-src/previews/vegetation/: conifers_lineup, tree_fir_lods, tree_fir_closeup, rocks_lineup, rocks_lineup_noon, cliffs_lineup, and fir_test_exp (a test render). Judged rough but usable: LOD silhouettes match, but the fir and pine crowns read sparse and see-through above long bare trunks, and the rocks and cliffs are warm sandstone-coloured
- foliage.py (generic foliage → card LODs, crown AO, geometry wind, RGBA leaf textures) and plants.py (SPECS for shrub_a–d, fern, grass_tuft_a/b, flower_dandelion and flower_celandine), both written at 12:53–12:54 and never run

**Left to do, in order**
- Debug the plant pipeline on one id, as the builder was about to: `tools/cpu.sh .venv/bin/python tools/blender/vegetation/build_vegetation.py --only shrub_b`, then read assets-src/cache/vegetation/logs/shrub_b.log.
- Add a 'moss_patch' entry to plants.SPECS: catalog source polyhaven:moss_01, size 1×0.1×1, ground-cover budgets 2.5k/600, cast=False, wind 1.0. build_vegetation.FAMILY routes moss_patch to plants, but SPECS has no entry, so it would raise a KeyError.
- Build the other plants: shrub_a, shrub_c, shrub_d, fern, grass_tuft_a, grass_tuft_b, flower_dandelion, flower_celandine, moss_patch. Check the budgets (shrub 9k/2.5k, ground cover 2.5k/600), wind (shrubs 0.6, ferns 0.7, grass and flowers 1.0), castShadow false for grass, flowers and moss, and the extents against the catalog. Preview them.
- Create tools/blender/vegetation/trees_procedural.py with build(model_id) for tree_birch, tree_larch and tree_beech. They need procedural tapered branching with natural gnarl, Poly Haven bark at 1024 or less, leaf or needle cards (reuse foliage.card_lods), LOD0/1/2 of at most 45k/9k/2.5k tris, the _WIND attribute, a cylinder collider (radius = trunk radius at 1 m, height 8), and wind values 1.4 (birch), 0.9 (larch) and 1.1 (beech).
- Create tools/blender/vegetation/broadleaf.py for tree_broadleaf_small (from polyhaven:tree_small_02, wind 1.2), modelled on conifers.py. FAMILY already points at both module names.
- Fix the rock_b extent warning (x = 0.75 m against a catalog size of 2 m). In rocks.py, rock_b is the rock_09 slab scaled ×13, tilted 38° and sunk; rescale it or pick another source.
- Previews: re-render the rocks and cliffs lineups (the current PNGs predate the 12:49 desaturation rebuild), improve the sparse conifer crowns if you can, then render a lineup of all trees and a forest patch (`preview.py lineup <ids>`, `preview.py patch`, sun 15°) and fix anything that reads as fake.
- Run `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T4b` until it shows 0 errors, 0 warnings and nothing 'not built yet'.
- Rewrite docs/progress/T4b.md (it still says only the fir is built). Commit tools/blender/vegetation, public/data/models/<ids>.glb.png, public/data/manifests/vegetation.json, assets-src/blend/vegetation, assets-src/previews/vegetation and docs/progress/T4b.md.

**Broken or unfinished**
- tools/blender/vegetation/trees_procedural.py and broadleaf.py don't exist, but build_vegetation.FAMILY routes tree_birch, tree_larch, tree_beech and tree_broadleaf_small to them. A full `build_vegetation.py` run (no --only) reports those ids FAILED and exits non-zero.
- plants.SPECS has no 'moss_patch' entry, so building it raises a KeyError.
- plants.py and foliage.py have never run. The first test build (`--only shrub_b`) was cut off before it produced any output.
- rock_b triggers an extent warning (0.75 m against the catalog's 2 m).
- The committed rocks_lineup*.png and cliffs_lineup.png show the models from before the final desaturation rebuild. fir_test_exp.png is a leftover test render.

**Where the builder stopped**
The builder had finished the conifers and was partway through the shrubs and ground cover. At 12:49 it rebuilt all rocks with desaturation (all OK). It then inspected the Poly Haven sources for shrub_01–04, fern_02, grass_medium_01/02, dandelion_01, celandine_01 and moss_01 (node names, alpha maps, workbench views), wrote foliage.py (12:53) and plants.py (12:54:39), and at 12:54:47 launched the first plant test, `tools/cpu.sh ... build_vegetation.py --only shrub_b`. The limit hit at 12:56:48 before any output. Its own task list had next: finish ground cover and shrubs; then procedural birch, larch and beech plus tree_broadleaf_small; then the lineup and forest-patch previews and the final check.

**Advice for the builder who resumes**
- Avoid rebuilding the conifers and rocks unless needed. Their Poly Haven sources (fir_tree_01 504 MB, pine_tree_01 948 MB, pine_sapling_medium 277 MB, etc.) were cached only in the cloud's git-ignored assets-src/cache/polyhaven/, so a rebuild on the Mac downloads them again. The same goes for the baked atlases in assets-src/cache/vegetation/.
- Build one id at a time with --only and read its log.
- plants.py imports tex_info and apply_uv_transform from conifers.py and card_lods, leaf_groups, crown_volume and geometry_wind from foliage.py. Its node names in SPECS came from a scratch script that listed glTF nodes; that script was in the cloud's /tmp and is gone, but gltf_np.Gltf(...).primitives(node) does the same job.
- Several rocks are scaled up a lot (rock_a ×6, rock_b ×13), which lowers texel density up close.
- The cliffs use LOD distances 60/600 instead of the plan's 40/150. That was the builder's choice for large faces; keep it or revert it.
- tree_fir and tree_pine report the identical trunk collider (r 0.16), computed per model; the two scans probably share a trunk.
- ambientCG was blocked in the cloud, so bark and leaf textures are from Poly Haven.
- Heavy Cycles atlas bakes go through tools/cpu.sh.

**Checks run by the surveyor**
- `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T4b (in a scratch copy so the repository's manifest.json is untouched)`: 19 models checked, 0 errors, 1 warning ('rock_b: extent x = 0.75 m, catalog size 2 m'). Not built yet (14): tree_broadleaf_small, tree_birch, tree_larch, tree_beech, shrub_a, shrub_b, shrub_c, shrub_d, fern, grass_tuft_a, grass_tuft_b, flower_dandelion, flower_celandine, moss_patch
- `python ast.parse of tools/blender/vegetation/*.py, plus a review of FAMILY and SPECS`: All 8 files parse. trees_procedural.py and broadleaf.py are referenced by FAMILY but missing. plants.SPECS has no moss_patch
- `Inspection of public/data/manifests/vegetation.json`: 19 entries. Trees: LOD 45/160/400, cylinder colliders, height 8, wind 0.8. Rocks, stumps and deadwood: 40/150 with box or cylinder colliders. Ground cover: 30/60, no collider, stone_small castShadow false. Cliffs: 60/600 (the plan says 40/150)
- `Shared scratch logs (/tmp/claude-0/s/174944927833/scratchpad/rocks3.log and pl.log; assets-src/cache/vegetation/logs/)`: The rock rebuild finished, all OK, at 12:49–12:50. The shrub_b test build left an empty pl.log and no shrub_b.log, so it never ran. The 'ERROR Draco/MeshOptimizer is not available' lines in the logs are harmless bpy exporter messages
- `npx tsc --noEmit -p tsconfig.json`: Task 4b has no TypeScript files. The project has 2 errors, both in other tasks' files

**Key files**
- `tools/blender/vegetation/build_vegetation.py`
- `tools/blender/vegetation/vegtools.py`
- `tools/blender/vegetation/conifers.py`
- `tools/blender/vegetation/rocks.py`
- `tools/blender/vegetation/plants.py`
- `tools/blender/vegetation/foliage.py`
- `tools/blender/vegetation/gltf_np.py`
- `tools/blender/vegetation/preview.py`
- `public/data/manifests/vegetation.json`
- `assets-src/previews/vegetation/conifers_lineup.png`
- `docs/progress/T4b.md`

## Task 5: The car: Ravelle GT (Blender) (partial)

A complete exterior Ravelle GT exists and exports: lofted body with panel gaps, glass, wheels on the contract pivots, lights, mirrors, wipers, grille, exhausts and diffuser. public/data/models/ravelle_gt.glb.png (0.38 MiB, 117,101 triangles) already passes every node, pivot, wheel-position, steering, camera-socket and bounds rule, but check_car.mjs still fails 4 material/interior rules. The interior is a placeholder, there is no badge, and the model has no textures. The previews show a credible long-hood GT, but its reflections still ripple like fingerprints on the nose and front fenders. All work after Step 1 is only in the checkpoint commit.

**Done**
- Step 1: tools/blender/car/check_car.mjs contract check (committed 70213fd).
- build_car.py entry: materials, body, wheels, lights, details, placeholder interior, camera sockets; export via common.export_glb, post_export.mjs (alpha modes, clearcoat, extension cleanup), common.optimize, manifest fragment, then runs the check.
- geom.py (spline/loft/mesh/boolean helpers, SmoothRef + transfer_normals, grid_normals); body.py (lower body and greenhouse lofted from rails, Manifold union, arch/cabin/window booleans).
- details.py: 24 cutters (4 mm panel gaps for doors/hood/cowl/deck/tail/fuel/bumpers, headlight and tail-light recesses, intakes, handle pockets, fender vent) and 37 add-on parts (hex grille, cowl, wipers, Mirror_L/Mirror_R, handles, 4 exhaust tips, diffuser fins, splitter, sills, window chrome).
- lights.py: lenses from the uncut surface, LED DRLs, twin projectors, full-width tail bar with four round pods, brake pods + CHMSL, reverse lamps.
- wheels.py: revolved tyre with tread grooves and UVs, twin-spoke concave rim with bolts, disc, caliper; Wheel_XX / Wheel_XX_Spin / Caliper_XX per contract.
- materials.py defines all 19 named materials (Paint metallic 0.6/rough 0.35/clearcoat 1.0/0.03, Glass alpha 0.35 BLEND, Interior_Carbon, etc.).
- preview.py: HDRI studio previews, views front34/rear34/side/top/cockpit/detail_front/detail_rear, --tag prefix; previews v1_..v8_ in assets-src/previews/car/.
- Outputs: ravelle_gt.glb.png (exported 12:48), public/data/manifests/car.json (category car, box 1.95x1.25x4.55 at y 0.625, castShadow, no lods; already in the merged public/data/manifest.json), assets-src/blend/car/ravelle_gt.blend (saved 12:57 from the newest code).
- The exported model passes node names, hierarchy, wheel positions, steering axis (22 deg, hub 0.370/0.860/0.160), sockets, bounds L 4.545 x H 1.249 x W 1.943 (2.170 with mirrors), and 117k of 220k triangles.

**Left to do, in order**
- Run `tools/cpu.sh .venv/bin/python tools/blender/car/build_car.py` once: the exported GLB and manifest (12:48) predate the last body.py/geom.py edits (12:52-12:55). Expect the same 4 failures.
- Fix the reflection ripples on the nose and front fenders beside the headlights (compare assets-src/previews/car/v7_detail_front.jpg and v8_detail_front.jpg); verify with `tools/cpu.sh .venv/bin/python tools/blender/car/preview.py --views detail_front,front34 --tag v9_`.
- Create tools/blender/car/textures.py with apply_textures(M, log); build_car.py loads it automatically. Needed: a Rubber normal map (tread plus sidewall with original lettering, no real brands), seat stitching normals, any other detail maps; all <= 2048.
- Create tools/blender/car/badge.py with build_badges(M, log): an original 'Ravelle' wordmark and emblem, front and rear. Use an OFL font downloaded into assets-src/cache/fonts/ the way tools/blender/roadkit/signs.py does, not /usr/share/fonts.
- Create tools/blender/car/interior.py with build_interior(M, log) to replace placeholder_interior(). Under the existing 'Interior' empty: a dashboard with a GaugeScreen mesh exactly 2:1 with UVs 0..1 behind the wheel, a real steering wheel under the existing SteeringWheel pivot, centre console, two seats with stitching detail, door cards, and pedals visible from CAM_Cockpit. Use Interior_Carbon on at least one mesh. Stay <= 220k triangles and <= 12 MiB.
- Render and look at the cockpit view: `tools/cpu.sh .venv/bin/python tools/blender/car/preview.py --views cockpit --tag v9_`.
- Run the full build, then `node tools/blender/car/check_car.mjs` (needs 0 failures) and `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --only ravelle_gt` (needs 0 errors).
- Render final previews (front34, rear34, side, top, cockpit), rewrite docs/progress/T5.md (it still says only Step 1 is done), and commit only T5 paths.

**Broken or unfinished**
- check_car.mjs fails on 4 rules (listed in checks).
- Placeholder interior from build_car.placeholder_interior(): Dash, SeatL, a steering ring and a GaugeScreen quad without UVs (shows as a white rectangle behind the windscreen in v8_front34.jpg). These cause both GaugeScreen failures.
- Interior_Carbon is defined in materials.py but no mesh uses it, so the glTF export drops it.
- Fingerprint-like reflection ripples on the front fender/nose next to the headlights in v6/v7/v8_detail_front.jpg. The builder's last fix (grid_normals in geom.py) did not change them: v7 and v8 look identical there.
- The model has no texture maps at all: no tyre lettering, no badge, no stitching.
- The exported GLB and manifest are older than the code and the .blend.
- docs/progress/T5.md is stale: it lists only Step 1.

**Where the builder stopped**
Polishing the body surface (look iteration within Steps 2-3). Its last edits were the smoothstep/smootherstep nose rounding in geom.py, the roof keys G4y/G5y and GH_TENSION in body.py, a higher diffuser in details.py, and at 12:55 a new grid_normals() in geom.py: normals from averaged unit chords of the loft grid, meant to remove 'fingerprint ripples in reflections where the grid is sheared'. It rebuilt with --no-export (rc 0, 'reference grid normals: 74360 + 20856 loops', .blend saved 12:57) and rendered v8_detail_front and v8_front34. It hit the limit before looking at them. Its last export with the check was at 12:48 (the same 4 failures). Textures, badge and interior (Steps 3-4) were next.

**Advice for the builder who resumes**
- Build: `tools/cpu.sh .venv/bin/python tools/blender/car/build_car.py [--no-export] [--paint r,g,b]` (about 5 s of modelling, about 25 s with export). Even --no-export overwrites assets-src/blend/car/ravelle_gt.blend.
- Previews: `tools/cpu.sh .venv/bin/python tools/blender/car/preview.py --views front34,rear34,side,top,cockpit,detail_front,detail_rear --tag vN_`. They render at 800x450 with 24 samples to assets-src/previews/car/<tag><view>.jpg. preview.py hard-codes `sc.cycles.device = "CPU"` (line 108). The HDRIs studio_small_09 and alps_field are fetched by common.polyhaven_hdri into the git-ignored assets-src/cache/, so a new machine downloads them again.
- build_car.py loads the optional modules `textures` (apply_textures(M, log)), `interior` (build_interior(M, log)) and `badge` (build_badges(M, log)) by name. Just add the files; nothing else needs wiring.
- How the normals work: body.py returns REF_ smooth reference surfaces. build_car wraps them in SmoothRef and calls transfer_normals(body, refs, {'Paint'}, max_dist=0.003). Only Paint loops within 3 mm of a reference get reference normals; the rest keep smooth-by-angle normals. The refs are deleted before export. The ripples sit beside the headlight and intake cutters, so check whether those loops miss the 3 mm window or the tessellation is sheared there. grid_normals alone did not help; it builds fine, so keep or revert it.
- Pivots, sockets and bounds already pass. Don't move Wheel_*, SteeringWheel or CAM_* when adding the interior (CAM_Cockpit 0.37/1.06/-0.30).
- The previews v1..v8 are iteration snapshots, v8 the newest. The builder's probe scripts (probe_nose.py, probe_roof.py) were in /tmp and are gone.
- The Trim group has 50 separate child meshes. Merging them by material would save draw calls (not a contract rule).
- Tasks 16a-16d read this builder for ideas only; keep its file names stable.

**Checks run by the surveyor**
- `node tools/blender/car/check_car.mjs`: exit 1, 'check_car: 4 failure(s)': material "Interior_Carbon" missing; Rubber has no normal texture (sidewall lettering/tread); GaugeScreen UVs span (Infinity, Infinity)..(-Infinity, -Infinity) (must be 0..1); GaugeScreen is 0.300 x 0.108 m (must be 2:1). Notes: file 0.38 MiB, 117101 triangles, 17 materials, 0 textures; bounds L 4.545 H 1.249 W 1.943 (2.170 with mirrors); steering tilt 22.0 deg, hub (0.370, 0.860, 0.160).
- `node tools/assets/check_assets.mjs --only ravelle_gt`: exit 0: 1 model checked, 0 warnings, 0 errors (385 KB, 117101 tris, extents 2.17x1.25x4.55).
- `surveyor in-memory rebuild of the current code (build_car.build + common.export_glb + post_export.mjs + common.optimize into /tmp/survey_cars/ravelle/, nothing written in the repo), then node tools/blender/car/check_car.mjs /tmp/survey_cars/ravelle/ravelle_gt.glb.png`: build log clean (24 cutters, 67,561 loops of transferred normals, 37 detail parts); same 4 failures; 117,030 triangles, 17 materials, 0 textures.
- `npx tsc --noEmit -p tsconfig.json`: exit 2, 2 errors project-wide (src/audio/audio.ts(121,26) TS2740, src/traffic/ghost.ts(9,79) TS2307); none in T5 (the task has no TypeScript files).
- `.venv/bin/python AST parse of tools/blender/car/*.py`: all 8 files parse.
- `search tests/*.test.ts and tools/**/test_*.py for this task`: no unit tests exist for T5; its gates are check_car.mjs and check_assets.mjs.

**Key files**
- `tools/blender/car/build_car.py`
- `tools/blender/car/body.py`
- `tools/blender/car/geom.py`
- `tools/blender/car/details.py`
- `tools/blender/car/lights.py`
- `tools/blender/car/wheels.py`
- `tools/blender/car/materials.py`
- `tools/blender/car/preview.py`
- `tools/blender/car/post_export.mjs`
- `tools/blender/car/check_car.mjs`
- `public/data/models/ravelle_gt.glb.png`
- `public/data/manifests/car.json`
- `assets-src/blend/car/ravelle_gt.blend`
- `assets-src/previews/car/v8_front34.jpg`
- `assets-src/previews/car/v8_detail_front.jpg`
- `docs/progress/T5.md`

## Task 6a: Architecture kit (Blender) (partial)

25 of the 29 catalog ids are modelled in code: houses a-d, town houses a-b, church, hotel, café, boathouses, farmhouses, barns, hay barn, garage shed, chapel, mountain hut, fountain, stone wall, piers and boats. Their previews read as convincing alpine buildings. But the committed kit public/data/models/architecture.glb.png, its manifest and the .blend still contain only house_alpine_a: every run after 12:36 used --only, which never exports. The four bridge pieces and the lineup/viaduct previews are not started, and the rowboat preview is broken.

**Done**
- Steps 1-2 (committed 85ab622): materials.py and textures.py (Poly Haven photo textures processed into assets-src/cache/architecture/tex/), atlas.py (2048x2048 Details atlas including signs; 1024x2048 DetailsMask), geom.py (MB mesh builder with UVs and vertex-colour weathering), building.py (generic storeys, openings, shutters, balconies and roofs, with an LOD1 path), house_alpine_a + LOD1, the export pipeline (Blender glTF -> fix_names.mjs -> optimize_glb.mjs -> architecture.glb.png) and the manifest fragment.
- In the checkpoint only: houses.py (house_alpine_b/c/d, house_town_a/b); village.py (hotel_lake, cafe_lake, and the church with a copper onion dome and its own colliders); farm.py (farmhouse_a/b, barn_a/b, hay_barn, garage_shed, chapel_wayside, mountain_hut); harbour.py (boathouse_a/b, pier_straight_8m, pier_end, boat_rowboat, boat_sail_small, fountain_village, stone_wall_4m). registry.py picks up houses.MODELS plus the SPECS of village/farm/harbour/bridges automatically.
- Previews for all 25 built ids in assets-src/previews/architecture/<id>.jpg (house_alpine_a has _front and _lod1). Judged from a contact sheet, the houses, hotel, church, farm buildings and harbour pieces are usable.
- All 25 build cleanly with the current code, and every collider footprint is within +-20% of the catalog size. All are far under the building budget (largest: hotel_lake 7,552/1,038 against 40k/8k).

**Left to do, in order**
- Fix tools/blender/architecture/atlas.py line 30: FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf' has no fallback. The atlas cache is git-ignored, so the first build on the Mac repaints the atlases, and draw_sign() crashes on the signs 'Seehotel Vellen', 'Café am Hafen', 'Zimmer frei' and 'Kaltenjochhütte'. Use an OFL serif TTF downloaded into assets-src/cache/fonts/, the way tools/blender/roadkit/signs.py does.
- Re-render and inspect the boats: `tools/cpu.sh .venv/bin/python tools/blender/architecture/build_architecture.py --only boat_rowboat,boat_sail_small --preview`. The hull rewrite in harbour.py has never been rendered; the old rowboat preview has an open, cut-off stern.
- Bring LOD1 to <= 20% of LOD0 (a plan rule that check_assets does not test): chapel_wayside 38%, fountain_village 47%, pier_straight_8m 27%, boathouse_a 24%, boathouse_b 23%.
- Create tools/blender/architecture/bridges.py with SPECS, which registry.py imports by name:
  - viaduct_arch_20m: grey stone arch segment, deck top at y = -0.06, parapets built in at x = +-4.25 (9 m wide), arch spanning z -10..10 down to y = -12.
  - viaduct_pier_10m: stackable stone pier, top y 0, bottom y -10.
  - bridge_concrete_20m: deck top y -0.06, steel railings.
  - bridge_pier_10m.
  All use category 'bridge', lods (300, 2500), and colliders made of parapet boxes at x = +-4.25 plus the pier footprints. Make a preview of each.
- Implement preview.lineups() (currently `pass`), run by --lineup: a village lineup and a 5-arch viaduct assembled from the pieces.
- Run the full kit build without --only: `tools/cpu.sh .venv/bin/python tools/blender/architecture/build_architecture.py`. It exports public/data/models/architecture.glb.png (must stay <= 30 MiB; split into architecture_b.glb.png only if needed), writes public/data/manifests/architecture.json and saves assets-src/blend/architecture/architecture.blend.
- Run `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T6a`: it needs 0 errors, 0 warnings and nothing 'not built yet'.
- Update docs/progress/T6a.md (it still lists only house_alpine_a) and commit only T6a paths.

**Broken or unfinished**
- The kit, manifest and .blend (12:36) contain only house_alpine_a, so check_assets reports 28 ids 'not built yet'.
- Bridges (4 ids) are not implemented. public/data/world/placements.json uses them heavily (viaduct_arch_20m 16, viaduct_pier_10m 45, bridge_concrete_20m 17, bridge_pier_10m 21), so the runtime draws placeholders there.
- preview.lineups() is a stub (`pass`).
- assets-src/previews/architecture/boat_rowboat.jpg shows an open half-pipe hull with a cut-off stern. The rewritten hull is unrendered.
- LOD1 is above 20% of LOD0 for chapel_wayside, fountain_village, pier_straight_8m, boathouse_a and boathouse_b.
- atlas.py uses a Linux-only font path with no fallback, so it will crash on macOS when the git-ignored texture cache is rebuilt.
- docs/progress/T6a.md is stale.

**Where the builder stopped**
Iterating on the harbour pieces after reviewing its last preview batch at 12:52 (boathouses, piers, boats, fountain, wall, hay barn, barn_a). From 12:54 to 12:56 it rewrote the boat hull in harbour.py: a new half_beam() plan shape (pointed bow, widest point at tm, transom ratio) and denser stations towards the bow. At 12:57 it was reading MB.face UV handling in geom.py and the DetailsMask strip regions (RM/MASK_LAYOUT in atlas.py, used for balustrades and flower boxes), apparently to put a mask strip on a new part. No edit followed, and the boats were not re-rendered. Still ahead: bridges (Step 5), lineups and the final export and check (Step 6).

**Advice for the builder who resumes**
- `--only <ids>` never exports or saves the .blend unless `--export` is added. Only a full run (no --only) exports the kit, writes the manifest fragment and saves the .blend. A full run builds exactly the registered specs and silently skips missing modules; with --only, missing ids print 'not implemented yet'.
- Iterate with `tools/cpu.sh .venv/bin/python tools/blender/architecture/build_architecture.py --only <ids> --preview [--views front,close,lod1] [--samples N]`. Previews are Cycles 800x600: PNGs in the git-ignored assets-src/cache/previews/architecture/, JPGs in assets-src/previews/architecture/. The builder reviewed batches as PIL contact sheets.
- SPECS entry format, from registry.py and village.py: id -> zero-arg callable returning {'build': fn(mb, lod), 'category', 'lods': (near, far), 'colliders': [(min, max) Blender AABBs]}. build_model() puts each id under a root empty named by the id with <id>__LOD0/1 children; fix_names.mjs renames those to LOD0/LOD1.
- Blender axes: the front faces Blender -Y (game +Z). For bridges, game z runs along Blender -Y.
- building.py (Building/Storey/openings/balconies/roof with an LOD1 path) is shared by houses, village and farm; harbour pieces use MB primitives directly. Weathering is per-vertex COLOR_0, multiplied in every material.
- Photo textures and atlases rebuild only when missing (assets-src/cache/architecture/tex/, git-ignored). On a new machine the first run downloads Poly Haven sources (needs network) and repaints the atlases, which is where the font fix matters.
- The committed .blend references cache textures by relative path (known issue in the progress file).
- check_assets does not test the LOD1 <= 20% rule, and it exempts categories bridge and boat from the origin-on-ground check.

**Checks run by the surveyor**
- `node tools/assets/check_assets.mjs --by T6a`: exit 0: 1 model checked (house_alpine_a: kit 4371 KB, 3890 tris, LODs 3498/392, extents 13.3x11.13x12.44), 0 warnings, 0 errors; 'not built yet (28)': every other T6a id.
- `.venv/bin/python tools/blender/architecture/build_architecture.py --only <all 29 T6a ids>  (surveyor; with --only and no --preview/--export nothing is written)`: exit 0 in 6 s. 'not implemented yet: viaduct_arch_20m, viaduct_pier_10m, bridge_concrete_20m, bridge_pier_10m'. LOD0/LOD1 triangles: house_alpine_a 3498/392, house_alpine_b 2694/264, house_alpine_c 4566/476, house_alpine_d 2226/230, house_town_a 3300/332, house_town_b 2786/242, church 1990/380, hotel_lake 7552/1038, cafe_lake 1972/150, boathouse_a 933/224, boathouse_b 1271/286, farmhouse_a 3150/350, farmhouse_b 2966/396, barn_a 1620/220, barn_b 1344/208, hay_barn 792/156, garage_shed 326/64, chapel_wayside 432/166, mountain_hut 3192/248, fountain_village 426/200, stone_wall_4m 142/10, pier_straight_8m 176/48, pier_end 592/68, boat_rowboat 980/126, boat_sail_small 718/134.
- `surveyor in-memory footprint check (build_architecture.manifest_entry colliders vs tools/assets/catalog.json size)`: all 25 within +-20% (largest deviation: church width -13%); boats/piers/boathouses dip to y -1.4 (piles) as designed.
- `npx tsc --noEmit -p tsconfig.json`: no errors in T6a (no TypeScript files); 2 project-wide errors elsewhere (src/audio/audio.ts, src/traffic/ghost.ts).
- `.venv/bin/python AST parse of tools/blender/architecture/*.py`: all 12 files parse; no unit tests exist for this task.

**Key files**
- `tools/blender/architecture/build_architecture.py`
- `tools/blender/architecture/registry.py`
- `tools/blender/architecture/building.py`
- `tools/blender/architecture/houses.py`
- `tools/blender/architecture/village.py`
- `tools/blender/architecture/farm.py`
- `tools/blender/architecture/harbour.py`
- `tools/blender/architecture/geom.py`
- `tools/blender/architecture/materials.py`
- `tools/blender/architecture/textures.py`
- `tools/blender/architecture/atlas.py`
- `tools/blender/architecture/preview.py`
- `tools/blender/architecture/fix_names.mjs`
- `public/data/models/architecture.glb.png`
- `public/data/manifests/architecture.json`
- `assets-src/blend/architecture/architecture.blend`
- `assets-src/previews/architecture/`
- `docs/progress/T6a.md`

## Task 6b: Road furniture and props kit (Blender) (mostly done)

The roadkit pipeline works, and roadkit.glb.png (2.57 MiB, 13,073 tris, 12 textures) holds 27 of the 39 ids with 0 errors and 0 warnings, committed in d02f682 with previews. The 27 are the guardrail set, parapet, delineator, snow pole, km stone, chevrons, 5 warning signs, 8 place-name plates and 6 direction signs. items_street.py (8 street props) was written at the moment of the stop and never built. Its geometry builds in a bpy smoke test, but it uses a 'lens' material that doesn't exist, which will break the next full kit build. The 4 farm and road props are not started.

**Done**
- tools/blender/roadkit/{build_roadkit,geom,kit,materials,textures,signs,items_road,previews}.py: kit assembly, GLB export with the LOD-name fix-up, optimisation, manifest fragment, Pillow sign atlas (Barlow Semi Condensed and Overpass, OFL), procedural plus Poly Haven textures. Committed in d02f682
- public/data/models/roadkit.glb.png, public/data/manifests/roadkit.json (27 entries) and assets-src/blend/roadkit/roadkit.blend. Built ids: guardrail_4m, guardrail_end, parapet_4m, delineator, snow_pole, km_stone, chevron_left, chevron_right, sign_curve_left, sign_curve_right, sign_hairpins, sign_steep, sign_cattle, sign_place_* ×8, sign_direction_a–f
- Previews: assets-src/previews/roadkit/guardrail_curve.png, guardrail_joints.png, guardrail_end.png and signs.png, judged usable (a convincing W-beam on a curve with delineators and an end terminal; readable triangle, chevron, place and direction signs; km stone)
- docs/progress/T6b.md: placement conventions for each piece and requests to Task 3
- tools/blender/roadkit/items_street.py (331 lines, in checkpoint 369696b), registering street_lamp (LOD1 400 m), bench, picnic_table, viewpoint_binoculars, bus_stop, trash_bin, mailbox and utility_pole with colliders

**Left to do, in order**
- Add M["lens"] to kit_materials() in tools/blender/roadkit/materials.py (for example dark coated glass), or point items_street.py line 154 (binoculars) at an existing material. Until then every full build fails with KeyError: 'lens', because build_roadkit.load_items() imports items_street automatically.
- Build and look at the street props without exporting: `tools/cpu.sh .venv/bin/python tools/blender/roadkit/build_roadkit.py --only street_lamp,bench,picnic_table,viewpoint_binoculars,bus_stop,trash_bin,mailbox,utility_pole --preview lineup`. --only never exports.
- Write tools/blender/roadkit/items_farm.py; load_items() already imports it when it exists. It needs fence_wood_4m (chains end to end, z −2..2, box collider), hay_bale_round, wood_pile and road_barrier_concrete (catalog source polyhaven:concrete_road_barrier, or model it). Register each with kit.item(...) and use the existing wood, bark, logend, hay_side, hay_end and concrete materials.
- Run a full build with export and a lineup preview: `tools/cpu.sh .venv/bin/python tools/blender/roadkit/build_roadkit.py --preview lineup`. It rewrites roadkit.glb.png, roadkit.json and roadkit.blend.
- Run `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T6b` until it shows 0 errors, 0 warnings and 0 'not built yet'.
- Update docs/progress/T6b.md and commit tools/blender/roadkit, public/data/models/roadkit.glb.png, public/data/manifests/roadkit.json, assets-src/blend/roadkit and assets-src/previews/roadkit.

**Broken or unfinished**
- tools/blender/roadkit/items_street.py:154 uses M["lens"], but materials.kit_materials() returns a plain dict without 'lens'. The next full build_roadkit.py run (with export) would stop with KeyError: 'lens' at viewpoint_binoculars.
- items_street.py has never been built in the real pipeline; only its geometry has been smoke-tested.
- tools/blender/roadkit/items_farm.py (fence_wood_4m, hay_bale_round, wood_pile, road_barrier_concrete) doesn't exist yet.

**Where the builder stopped**
At 12:53 the builder committed the road-edge set (d02f682) and wrote docs/progress/T6b.md. It then looked up catalog sizes for the 12 remaining ids, checked how tools/world/placements.py uses them (only the edge-furniture prefix list mentions street_lamp and utility_pole), and reviewed the kit materials, atlas swatches and the geom.py and items_road helpers. At 12:57:30 it finished writing tools/blender/roadkit/items_street.py, and the limit hit before it imported or built it. Next in its notes: build the street props, then the fence, hay bale, wood pile and concrete barrier, a lineup preview, and the final check.

**Advice for the builder who resumes**
- The kit is a single file that must always hold every id. `--only` builds a subset for previews only; `--export` or a full run (no --only) writes the kit and manifest.
- Generated textures (procedural galvanised zinc, paint, hay, log ends, sign sheeting, plus Poly Haven stone_wall, rough_wood, concrete_floor_worn_001 and pine_bark) and fonts (Barlow Semi Condensed and Overpass from raw.githubusercontent.com/google/fonts) are cached in the git-ignored assets-src/cache/roadkit and assets-src/cache/fonts. The first build on the Mac regenerates and downloads them; the committed roadkit.blend points at those cache paths.
- The builder noted early that the log-end texture 'needs work later'; it matters for wood_pile.
- Placement conventions (model +Z front, guardrail chaining, delineator facing, colliders: box offset = box centre, cylinders base-anchored) are in docs/progress/T6b.md. Keep the new props consistent and ground origins within check_assets' limits (lowest point between −1.5 and +0.3 m).
- The world builder (Task 3) doesn't place most of these props yet; that is Task 3's job.

**Checks run by the surveyor**
- `node tools/assets/merge_manifest.mjs && node tools/assets/check_assets.mjs --by T6b (in a scratch copy so the repository's manifest.json is untouched)`: 27 models checked, 0 warnings, 0 errors. Not built yet (12): street_lamp, bench, picnic_table, viewpoint_binoculars, fence_wood_4m, hay_bale_round, wood_pile, bus_stop, trash_bin, mailbox, utility_pole, road_barrier_concrete
- `bpy smoke script in /tmp: import kit, items_road and items_street; build LOD0 and LOD1 of each street item in memory with placeholder materials (nothing written)`: 8/8 items register and build. LOD0/LOD1 tris: street_lamp 574/218, bench 568/156, picnic_table 772/204, viewpoint_binoculars 840/360, bus_stop 1060/339, trash_bin 404/211, mailbox 240/96, utility_pole 804/211. Extents are within the catalog sizes. The items use the material key 'lens', which materials.kit_materials() doesn't define
- `npx tsc --noEmit -p tsconfig.json`: Task 6b has no TypeScript files. The project has 2 errors, both in other tasks' files

**Key files**
- `tools/blender/roadkit/build_roadkit.py`
- `tools/blender/roadkit/items_road.py`
- `tools/blender/roadkit/items_street.py`
- `tools/blender/roadkit/materials.py`
- `tools/blender/roadkit/kit.py`
- `tools/blender/roadkit/geom.py`
- `tools/blender/roadkit/signs.py`
- `tools/blender/roadkit/textures.py`
- `tools/blender/roadkit/previews.py`
- `public/data/manifests/roadkit.json`
- `public/data/models/roadkit.glb.png`
- `docs/progress/T6b.md`

## Task 7: Render core (partial)

These exist and run in the game: renderer, capability probe, quality presets, dynamic resolution, and the environment (sun with 4 cascaded shadow maps, sky dome, atmosphere and fog, terrain shadow, PMREM IBL, procedural sky fallback, RGBE decode, patchMaterial). The 23 tests pass and there are no type errors. src/render/pipeline.ts and src/render/benchmark.ts are still the integrator's stubs, so the game has no post chain: no AgX, bloom, AO, SMAA or grade, and bright areas clip. There is no real benchmark. Nothing was ever committed outside the checkpoint, there is no progress note, and no screenshot was ever taken.

**Done**
- renderer.ts: WebGL2 with antialias false, stencil false, reversedDepthBuffer true, NoToneMapping, sRGB output, PCFShadowMap, and info.autoReset = false.
- capabilities.ts (GPU tier classification, refresh-rate measurement), quality.ts (PRESETS, choosePreset with REFERENCE_PIXELS 3456×2234), resolution.ts (createResolutionController, SCALE_STEP 0.025).
- environment.ts (rewritten 12:55): patchMaterial, fogGlsl and uniforms; cascades from shadows.ts (CascadedShadows, MAX_CASCADES 4); sky.ts (sky dome, analytic sun, procedural golden/midday/overcast fallback); atmosphere.ts (aerial perspective, height fog, FOG_APPLY_ADDITIVE / twFogTransmittance for additive materials); terrainShadow.ts (propagated terrain shadow with offset-encoded heights); rgbe.ts.
- In the browser: the scene holds sun-cascades:4 and the sky mesh, and the debug env object exposes csm, sky, envMap, pmrem, atm, cloud, preset and source. Terrain, roads, water, car and markers all patch their materials through it.
- tests/render.test.ts: 23 tests, including every choosePreset case in the plan.

**Left to do, in order**
- Write src/render/pipeline.ts, keeping the createPipeline(ctx) signature. Use a pmndrs EffectComposer with HalfFloat buffers; N8AO at half resolution when quality.ao; mipmap bloom with an HDR threshold of ~1; AgX tone mapping with a small per-preset exposure bias; a per-preset grade (lift, gamma, gain, saturation, warmth); SMAA when quality.smaa; vignette; subtle grain; and a subtle radial speed blur above ~120 km/h from ctx.vehicle.speed. Implement renderScale, setRenderScale, resize and applySettings the way fallbackPipeline does (src/app/fallbacks.ts:79). stats().low1Ms is the 99th percentile over the last ~2 s. Call renderer.info.reset() once per frame.
- Write src/render/benchmark.ts. runStartupBenchmark(renderer, caps): a ~1 s offscreen render of a heavy synthetic scene at native resolution, timed with gl.finish; a score of 1.0 is M1 Pro class. startBenchmark(ctx, getStats, 60): a fixed 60 s camera flight built from world data (over the lake toward Vellhaven, along the pass road at 2 m, through forest) that records frame times and scale into BenchmarkResult. main.ts drives both (lines ~113-121, 137, 387).
- Plan Step 4: take screenshots with lighting=golden|midday|overcast at preset medium or high (low turns off AO and bloom). Poses: Vellhaven looking south (-400,55,420 -> -400,0,1300), the pass (10,1116,-2300 -> -240,766,-2650) and a material test pose. Also check the procedural fallback with the sky assets missing. Iterate on sky, sun, exposure, fog depth and shadows.
- Keep `npx vitest run tests/render.test.ts` (23) green and the typecheck clean, write docs/progress/T7.md (none exists), and commit. The task has never had a commit of its own.

**Broken or unfinished**
- src/render/pipeline.ts (8 lines) is still the stub returning fallbackPipeline(ctx): a direct render with NoToneMapping, so HDR values clip.
- src/render/benchmark.ts (18 lines) is still the stub: the startup score is a fixed 1 (0.02 on software GL), and the settings benchmark ends after 1 s with an empty result.
- RenderStats drawCalls and triangles are wrong (cumulative) until a pipeline calls renderer.info.reset() each frame.
- No docs/progress/T7.md, and no screenshots were ever taken or reviewed.

**Where the builder stopped**
At 12:55:17 it rewrote environment.ts and cleaned up its imports. Just before that it had added FOG_APPLY_ADDITIVE / twFogTransmittance to atmosphere.ts and offset-encoded shadow heights to terrainShadow.ts. It then read the postprocessing typings (EffectComposer, Effect, BloomEffect, encodeOutput / ENCODE_OUTPUT) and N8AOPostPass's configuration defaults (aoSamples 16, halfRes, depthAwareUpsampling always on), in preparation for pipeline.ts, which it never started. It was stopped at 12:56:42 and never ran a smoke test.

**Advice for the builder who resumes**
The scene is pre-exposed: environment.ts multiplies every light, the env map and the sky by 2^sun.exposure (see its header comment), so a white sunlit wall is about 0.8 in the HDR buffer. The pipeline must add only a small per-preset exposure bias before AgX and must not apply sun.exposure again. The renderer uses reversedDepthBuffer: true, so check that N8AO and any effect that reads depth handle reversed depth. Other systems rely on Environment.patchMaterial, fogGlsl and uniforms (terrain, roads, water, car, markers), so keep them working at every step. resolution.ts already exists and drives pipeline.setRenderScale. ?lighting=golden|midday|overcast selects the sky; golden is the default.

**Checks run by the surveyor**
- `npx vitest run tests/render.test.ts`: 1 file, 23 passed, 0 failed
- `npx tsc --noEmit -p tsconfig.json (filtered to src/render/ and tests/render.test.ts)`: 0 errors
- `smoke run /?test=1 (headless Chromium, SwiftShader)`: Auto preset low (tier 0), scale 0.7071, render 678x381. No 'pipeline' failure, because the stub returns fallbackPipeline without throwing. Reported drawCalls 19503 and triangles 46,986,048 are cumulative since load, because info.autoReset is false and nothing resets it. In the screenshots, sun glare and bright fog clip with no tone mapping, and the golden-hour sky reads dark.

**Key files**
- `src/render/pipeline.ts`
- `src/render/benchmark.ts`
- `src/render/renderer.ts`
- `src/render/environment.ts`
- `src/render/atmosphere.ts`
- `src/render/sky.ts`
- `src/render/shadows.ts`
- `src/render/terrainShadow.ts`
- `src/render/quality.ts`
- `src/render/resolution.ts`
- `src/render/capabilities.ts`
- `src/render/rgbe.ts`
- `src/app/fallbacks.ts`
- `tests/render.test.ts`

## Task 8: Terrain, roads and water rendering (mostly done)

All eight runtime files and both test files exist (2,941 lines) and run in the game: CDLOD terrain with a far ring, 234 road chunks, Lake Vellen and the Ilsbach river. The 13 tests pass and the files typecheck. The builder never made its own commit (the files exist only in checkpoint 369696b) and wrote no progress note. Most of the visual iteration in plan Steps 3-5 is still to do: its only screenshot batch was hidden by a Vite error overlay, and junctions use a stand-in approach instead of the plan's trim plus patch.

**Done**
- terrain.ts and terrainLod.ts: CDLOD quadtree with morphing, core, shadow and far tiles. terrain.ts sets ctx.scene.userData.heightTexture = { texture, min, size, res }, which water.ts reads.
- terrainMaterial.ts: 8 splat layers blended as continuous top-4 weights, height-sharpened, with a domain-warped 4 m splat lookup, macro variation and wetness. The far ring uses procedural weights.
- roads.ts, roadMesh.ts and roadMaterial.ts: ribbons per ~200 m chunk with shoulders, 0.4 m skirts and markings. 234 chunks, 220,920 triangles.
- water.ts and waterMaterial.ts: lake and river meshes with a planar reflection render target, on medium and higher only (272×152 on medium; 4×4 with no reflection on low).
- Terrain, roads and water all go through ctx.env.patchMaterial.
- Tests: tests/terrain.test.ts (8) and tests/roadMesh.test.ts (5).
- The builder's smoke run at medium/golden (12:49-12:52) reached ready with no failures: terrain {coreTiles 173, shadowTiles 132, farTiles 45}, roads visible 234.

**Left to do, in order**
- Retake the spoiled terrain shots and look at each one: `tools/cpu.sh node tools/test/smoke.mjs --url "/?test=1&preset=medium&lighting=golden" --prefix t8- --frames 3 --shot vellhaven_s:-400,55,420,-400,0,1300 --shot pass_above:10,1116,-2300,-240,766,-2650 --shot forest_2m:-1737,264.9,-373,-1697,262.5,-403 --shot far_mtn:0,60,1500,-800,900,-3000 --shot cliffs:-1162,676,-906,-1312,616,-1056`. Repeat on high.
- Fix the terrain look. In my low-preset smoke run, snow and rock boundaries on the pass and in the forest form blocky stair-steps. Suspects: the height-sharpened blend in src/world/terrainMaterial.ts (~line 307: window 0.22, kw*24) and the 4 m splat lookup and warp (~line 184), against Task 3's splat data.
- Roads (plan Step 4): take shots at 1.2 m eye height (road_1p2:-1202.5,8.2,727.9,-1163.0,8.7,721.5), hairpins from above, a junction and a bridge. In src/world/roadMesh.ts:253 replace `Math.abs(hit.u) <= half` with the Euclidean `hit.d <= half`; this cuts the junction mismatch with physics from 7.34% to 5.60% of points more than 5 cm off. Then decide whether to implement the plan's junction rule (trim the minor road at the major road's edge and fill a junction patch). Today the minor road is pushed 4 cm under the major road's footprint and loses its markings there.
- Water (plan Step 5): take shots of the lake from the harbour, the shoreline at a low angle and the Ilsbach river in the gorge (around x 2257, z -64), on medium and high. Seen from above Vellhaven on low, the lake reads as a flat bright band.
- Run `npx vitest run tests/terrain.test.ts tests/roadMesh.test.ts` (13 must pass) and the typecheck, write docs/progress/T8.md (none exists), and commit.

**Broken or unfinished**
- The builder's screenshot batch (t8b-*) is unusable: a Vite error overlay covers it.
- Junction handling differs from the plan: the minor road is lowered 4 cm instead of trimmed plus patched, and roadMesh.ts:253 uses |u| where it should use the Euclidean distance.
- Blocky stair-step splat boundaries (snow and rock) are visible in my smoke screenshots.
- No docs/progress/T8.md, and no commit of its own.

**Where the builder stopped**
It was running a 6-shot smoke batch (12:53:47-12:58:04; poses in 'remaining', with --prefix t8b- and spawn=-1200,728,1.5) and never looked at the results, which a Vite overlay covered anyway. Its next steps were to judge those shots, then roads and water. It was stopped at about 12:58.

**Advice for the builder who resumes**
Don't rewrite the code: it works in the game. Spend the time on looking and iterating. water.ts depends on ctx.scene.userData.heightTexture, and main.ts creates terrain before water. Reflection is off on low (waterReflectionScale 0), so judge water on medium or high. Splat byte textures use LinearMipmapLinear filtering; the height float texture uses linear or nearest filtering. The tone mapping you see is wrong until Task 7's post chain exists: the stub pipeline renders without tone mapping, so bright areas clip. Judge colours with that in mind, or after Task 7 lands. Task 2's groundAt must agree with this mesh: if you change junction heights, re-check how the car sits at a junction.

**Checks run by the surveyor**
- `npx vitest run tests/terrain.test.ts tests/roadMesh.test.ts`: 2 files, 13 passed, 0 failed
- `npx tsc --noEmit -p tsconfig.json (filtered to T8 files)`: 0 errors
- `smoke run /?test=1 (auto preset low, SwiftShader), --eval of the terrain, roads and water debug objects`: terrain {coreTiles 119, shadowTiles 50, farTiles 72}; roads {chunks 234, visible 160, triangles 220920}; water {meshes 2, reflection 0, rt 4x4}. Pass and forest shots show the terrain textured and lit with road shadows, but with blocky stair-step snow and rock boundaries.
- `looked at the builder's tools/test/out/t8b-vellhaven_s.png and t8b-road_1p2.png (12:53-12:58)`: Both are covered by the Vite overlay 'Failed to resolve import ./audioScenario from src/audio/audio.ts' (Task 13 was mid-edit). That cause is gone now, so they only need retaking. t8a-overview.png (12:52) shows only a close-up of a grass hillside.

**Key files**
- `src/world/terrain.ts`
- `src/world/terrainLod.ts`
- `src/world/terrainMaterial.ts`
- `src/world/roads.ts`
- `src/world/roadMesh.ts`
- `src/world/roadMaterial.ts`
- `src/world/water.ts`
- `src/world/waterMaterial.ts`
- `tests/terrain.test.ts`
- `tests/roadMesh.test.ts`

## Task 9: Vegetation and props runtime (partial)

Props work: placements are instanced by id, with placeholders for unbuilt models and colliders (commit dadabf7). Species rules, deterministic scatter and instancing are committed and tested. src/vegetation/vegetation.ts, the core of the task, is still the 8-line stub returning nullSystem, so the game has no trees, rocks or ground cover. The impostor baker, impostor material, wind, ground-cover rules and scatter worker were written in the last minutes (checkpoint only) and have never run.

**Done**
- species.ts: 33 species ids (19 have built models) with rules by forest density, altitude, slope and region.
- scatter.ts: deterministic per-cell scatter. It has no three.js imports, so the worker can import it.
- instancing.ts: InstanceStore and createSharedUniforms. In the checkpoint, its wind GLSL moved to wind.ts (${WIND_GLSL}) and it gained a per-instance far limit in iMisc.z (InstanceStore.set(..., far = 0)).
- src/world/props.ts and propsInstancing.ts: world.placements items (349) and oriented (2508) are grouped by id into instanced batches with colliders, and unbuilt ids draw placeholders. In the game the scene has props:54.
- Checkpoint only, never run: impostorBaker.ts (242 lines), impostorMaterial.ts (259), wind.ts (53), scatter.worker.ts (30) and groundCover.ts (rules for grass tufts, flowers, ferns, moss, dry branches and small stones).
- Tests: tests/scatter.test.ts (5) and tests/props.test.ts (3).

**Left to do, in order**
- Write src/vegetation/vegetation.ts, replacing the stub but keeping the createVegetation(ctx) signature. Start scatter.worker.ts and stream 64 m cells around ctx.focus out to quality.treeImpostorDistance, with density × quality.vegetationDensity. Build one InstanceStore per (species, LOD, material). Use these LOD bands: LOD0 below 0.3 × treeMeshDistance, LOD1 below treeMeshDistance, impostor below treeImpostorDistance, with dithered cross-fades. Bake impostors at load with impostorBaker.ts and impostorMaterial.ts, apply wind through wind.ts, and add ground cover from groundCover.ts (quality.groundCover). Register tree-trunk colliders near the car in ctx.colliders. Keep incremental updates within 1 ms per frame.
- Send every vegetation and props batch material through ctx.env.patchMaterial. Today props.ts only takes uTime and uWind through createSharedUniforms, so props lack the world's fog, aerial perspective and cascaded shadows.
- Keep one instance of every LOD material visible during loading, so renderer.compileAsync compiles it, then hide them.
- Screenshots for plan Step 4: forest edge from the road, the Mirrenwald gravel road, the pass looking down on forest, a meadow with flowers. For Step 5: Vellhaven square and harbour, guardrails on the pass, the Steinbogen viaduct. Iterate on what they show.
- Run `npx vitest run tests/scatter.test.ts tests/props.test.ts` (8) and the typecheck, update docs/progress/T9.md (stale: it still says world data is unavailable), and commit.

**Broken or unfinished**
- src/vegetation/vegetation.ts is still the stub (nullSystem('vegetation(stub)')), so no trees, rocks or ground cover appear in the game.
- impostorBaker.ts, impostorMaterial.ts, wind.ts, groundCover.ts and scatter.worker.ts have never been executed or tested.
- Props batch materials don't call ctx.env.patchMaterial.
- docs/progress/T9.md is stale.

**Where the builder stopped**
It had just written scatter.worker.ts (12:56:44) and groundCover.ts (12:56:50). The next step was vegetation.ts, which ties streaming, LODs, impostors, wind and colliders together. It was stopped at 12:56:50.

**Advice for the builder who resumes**
The builder learned three things. Module workers can't see the import map, so scatter.ts and anything the worker imports must stay free of three.js imports. renderer.compileAsync only compiles visible objects, so warm materials up with visible instances. Draws with instanceCount 0 are cheap, so pre-creating every batch is fine. Models with no build yet draw as placeholders through modelTemplate. Species with no model yet: tree_larch, tree_beech, tree_birch, tree_broadleaf_small, shrub_a-d, grass_tuft_a/b, flower_dandelion, flower_celandine, fern, moss_patch. Placement ids with no model yet: 25 of 36, including bridge and viaduct piers and spans, church, hotel_lake, cafe_lake, house_town_a/b, house_alpine_b-d, farm buildings, barns, boats and boathouses. Run `node tools/assets/merge_manifest.mjs` as Tasks 4b, 6a and 6b deliver more models. Quality presets: low has treeMeshDistance 110, treeImpostorDistance 900, groundCover 35 and propDistance 250. Buildings and bridges are never culled by propDistance. Per docs/handoff.md, trees and rocks should appear in the first version wherever models exist.

**Checks run by the surveyor**
- `npx vitest run tests/scatter.test.ts tests/props.test.ts`: 2 files, 8 passed, 0 failed
- `npx tsc --noEmit -p tsconfig.json (filtered to src/vegetation/, src/world/props*.ts and the two tests)`: 0 errors
- `smoke run /?test=1, scene children and the forest screenshot`: Scene has props:54 and no vegetation object. The forest pose (-1737,264.9,-373) shows bare dark ground with no trees. Village shots mix real house_alpine_a models with tan placeholder boxes.

**Key files**
- `src/vegetation/vegetation.ts`
- `src/vegetation/species.ts`
- `src/vegetation/scatter.ts`
- `src/vegetation/scatter.worker.ts`
- `src/vegetation/instancing.ts`
- `src/vegetation/impostorBaker.ts`
- `src/vegetation/impostorMaterial.ts`
- `src/vegetation/wind.ts`
- `src/vegetation/groundCover.ts`
- `src/world/props.ts`
- `src/world/propsInstancing.ts`
- `tests/scatter.test.ts`
- `tests/props.test.ts`
- `docs/progress/T9.md`

## Task 10: Vehicle physics and autopilot (mostly done)

The 6-DOF vehicle sim and the autopilot are complete and committed (876cbf8, 12:56) with a current progress note, and all 21 tests pass with the plan's numbers met. In the running game the car spawns on the road and rests on the ground. The only plan step left is the browser drive check on the real world, with screenshots.

**Done**
- sim.ts (826 lines), plus spec, body, suspension (raycast), tyre (combined slip), drivetrain, assists, collision, surfaces and autopilot. Water, the world boundary and reset are handled.
- Measured: 0-100 km/h in 4.27 s, top speed 310.9 km/h, 100-0 km/h in 33.9 m, skidpad 1.02 g on asphalt and 0.67 g on gravel, about 16 µs per step. The autopilot holds max |u| 0.91 m and 0.74 m on the test loops.
- Scenarios drive-straight, drive-stop and drive-route. URL params ?route=<id> and ?apspeed=<m/s> (default 25).
- VehicleSimExt extras. paramsFor(spec) honours drivetrain and frontTorqueShare, for the other cars later.
- tests/vehicle.test.ts (18), tests/autopilot.test.ts (3), test doubles in tests/helpers/vehicleWorld.ts. docs/progress/T10.md is current.

**Left to do, in order**
- Plan Step 4 browser check on the real world: drive the lakeshore with the autopilot, for example `tools/cpu.sh node tools/test/smoke.mjs --url "/?test=1&route=r6&apspeed=25" --scenario drive-route --wait <ms> --shot chase: ...`. Route r6 'Vellen Shore Run' starts at (-2651.21, 10.46, 1409.23). Take several screenshots along the way and check that the car stays on the road surface (onGround, small |u|). Also check reset-to-road and the world boundary.
- Optional: swap the test doubles in tests/helpers/vehicleWorld.ts for Task 2's real roadNetwork and colliders, which are now committed.
- Keep the 21 tests green, run the typecheck, update docs/progress/T10.md and commit.

**Broken or unfinished**
- (none)

**Where the builder stopped**
It had committed at 12:56. It was preparing the real-world browser check and had looked at routes[5] = r6 'Vellen Shore Run' to choose the drive. It was stopped at 12:56:46, before running the check.

**Advice for the builder who resumes**
Don't add applyImpulse, translate or setSpec to the sim: the other-cars plan gives them to Task 18a, and traffic contacts will use them. Conventions from T10.md: a box collider's rot turns local +X about +Y; lateralG is positive for acceleration to the car's right; velocity is the CG velocity. Headless Chromium on the Mac uses the real GPU, so frame timings there mean something; in the cloud they used SwiftShader.

**Checks run by the surveyor**
- `npx vitest run tests/vehicle.test.ts tests/autopilot.test.ts`: 2 files, 21 passed, 0 failed
- `npx tsc --noEmit -p tsconfig.json (filtered to src/vehicle/ and the tests)`: 0 errors
- `smoke run /?test=1, --eval of the sim state`: The car rests at spawn at y 2.4004 with onGround true, on road 23. Mode is drive, and the drive scenarios are registered.

**Key files**
- `src/vehicle/sim.ts`
- `src/vehicle/autopilot.ts`
- `src/vehicle/spec.ts`
- `src/vehicle/tyre.ts`
- `src/vehicle/suspension.ts`
- `src/vehicle/drivetrain.ts`
- `src/vehicle/assists.ts`
- `src/vehicle/collision.ts`
- `src/vehicle/surfaces.ts`
- `src/vehicle/body.ts`
- `tests/vehicle.test.ts`
- `tests/autopilot.test.ts`
- `tests/helpers/vehicleWorld.ts`
- `docs/progress/T10.md`

## Task 11: Car visual and cameras (mostly done)

Cameras (chase, far, hood, cockpit, photo, cinematic, flyover) and the car visual (GLB binding, 8 paints, gauges, lights, probe, contact shadow, fallback model) are committed (2904999, 67e107d) and the progress note is current. The 8 tests pass. In my smoke run the WIP Ravelle GT renders correctly placed in the chase view with lit tail lamps. The visual check in plan Step 4 is not done: the builder's shots were covered by a Vite overlay. The live gauge also depends on fixes to Task 5's model.

**Done**
- cameraRig.ts (modes, transitions, look input, idle and viewpoint cinematics, flyover, swoop), chase.ts (critically damped springs), onboard.ts (hood, cockpit with G-force head motion), cinematic.ts, photo.ts (60 m radius), flyover.ts (Catmull-Rom loop at 40-200 m).
- carVisual.ts: binds ravelle_gt.glb.png or fallbackModel.ts, extrapolates the 240 Hz physics pose, animates wheels, steering wheel and lamps. Also paints.ts (8 paints: clearcoat, flake, flop), gauges.ts (512×256 canvas, at most 30 Hz), lights.ts, probe.ts and contactShadow.ts. Car materials go through patchMaterial.
- tests/camera.test.ts: 8 tests.
- Smoke chase shot: the car sits on the cobbles, tail lamps are lit and the driver's head is visible.

**Left to do, in order**
- Redo the browser verification on the real model. Check the steer and spin signs of the wheel pivots, that the steering wheel follows the input, the contact shadow, and the cockpit with its live gauge. Shoot every camera mode at the spawn (debug: `__tarnwald.rig.setMode('cockpit')` etc.) and a lineup of all 8 paints (`__tarnwald.car.setPaint('rosso_vivo')` etc.).
- The live gauge needs Task 5's GaugeScreen fixed. The current GLB fails check_car: GaugeScreen UVs are invalid, and it is 0.300 × 0.108 m instead of 2:1. Coordinate with Task 5, or verify against fallbackModel.ts meanwhile.
- Iterate on the chase camera's feel, which is what players see 90% of the time. Run `npx vitest run tests/camera.test.ts` (8) and the typecheck, update docs/progress/T11.md, and commit.

**Broken or unfinished**
- The builder's Step 4 screenshots are unusable (Vite overlay). Its verification scripts lived in /tmp and are gone.
- The live cockpit gauge can't be verified until Task 5 fixes GaugeScreen.

**Where the builder stopped**
After the 12:52 commit it ran a browser verification script (top_rest, low_side, steer_top, cockpit_turn, turn_chase, drive_read shots). The run ended with a Node require error at 12:57:04, and the shots it did get were covered by the overlay. It was stopped right after that.

**Advice for the builder who resumes**
InputState conventions (T11.md): lookX > 0 looks right; lookY > 0 looks down; in photo mode moveX is right, moveY up and moveZ forward. The idle cinematic is disabled in ?test so screenshots are deterministic. main.ts exposes no interpolation alpha, so carVisual.sync mirrors main.ts's fixed-step accumulator from ctx.time.simTime; keep the two in step if main.ts changes. The handoff's first version needs the chase, far, hood and cockpit cameras working.

**Checks run by the surveyor**
- `npx vitest run tests/camera.test.ts`: 1 file, 8 passed, 0 failed
- `npx tsc --noEmit -p tsconfig.json (filtered to src/car/, src/camera/ and tests/camera.test.ts)`: 0 errors
- `node tools/blender/car/check_car.mjs (Task 5's Ravelle GT)`: exit 1, 4 failures: material Interior_Carbon missing; Rubber has no normal texture; GaugeScreen UVs span Infinity..-Infinity (must be 0..1); GaugeScreen is 0.300 × 0.108 m (must be 2:1).
- `looked at the builder's verification shots (cockpit_turn.png, low_side.png, 12:54-12:57) and my smoke s-chase.png`: The builder's shots are covered by the Vite './audioScenario' overlay. My chase shot is usable: the car is correctly placed, with lamps lit and the HUD on top.

**Key files**
- `src/car/carVisual.ts`
- `src/car/paints.ts`
- `src/car/gauges.ts`
- `src/car/lights.ts`
- `src/car/probe.ts`
- `src/car/contactShadow.ts`
- `src/car/fallbackModel.ts`
- `src/camera/cameraRig.ts`
- `src/camera/chase.ts`
- `src/camera/onboard.ts`
- `src/camera/cinematic.ts`
- `src/camera/photo.ts`
- `src/camera/flyover.ts`
- `tests/camera.test.ts`
- `docs/progress/T11.md`

## Task 12: Gameplay and UI (mostly done)

The gameplay half (challenges, routing, progress, markers) is committed (9680363) with 20 passing tests. The whole UI (HUD, minimap, map screen, menus, settings, toasts, loading, title, perf overlay, benchmark dialog, styles, self-hosted Inter font) exists only in the checkpoint and runs: my smoke chase shot shows a clean HUD. Plan Step 4 is not done: the UI screenshots at 1280×720 were covered by a Vite overlay, and the 3840×2160 pass and the font-size check never ran.

**Done**
- gameplay.ts, challenges.ts, routing.ts, progress.ts, markers.ts. gameplay.ts also records a coarse 2D ghost (GHOST_DT 0.5 s; ghostPosition and hasGhost).
- src/ui/{ui,dom,hud,minimap,mapData,mapScreen,menus,settingsMenu,toasts,loading,title,perfOverlay,benchmarkDialog}.ts, src/ui/styles.css (every font size at least 13 px), public/fonts/inter-latin.woff2 and inter-OFL.txt.
- ui.ts registers window.__tarnwald.uiDebug (minFontSize, loading(), title(), settings(tab), toast, region, benchmarkResult, padHints, mapView) and the scenarios ui-pause, ui-settings, ui-controls, ui-map, ui-photo, ui-perf, ui-title, ui-loading and ui-route.
- Tests: tests/gameplay.test.ts (16) and tests/routing.test.ts (4).
- Smoke chase shot: the region banner 'Vellhaven / Lakeside village', the rotating minimap, the speed and rev arc, and control hints all render.

**Left to do, in order**
- Redo the UI walk at 1280×720 and at 3840×2160 with deviceScaleFactor 1, using the scenarios ui-loading, ui-title, ui-pause, ui-settings, ui-controls, ui-map, ui-photo, ui-perf and ui-route plus a HUD-while-driving shot. For example: `tools/cpu.sh node tools/test/smoke.mjs --url "/?test=1" --scenario ui-settings --size 3840x2160 --shot ui:`.
- At both sizes, check `--eval "window.__tarnwald.uiDebug.minFontSize()"` is at least 13, and check sentence case: no tracked capitals and no monospace eyebrow labels.
- For the driving-first version (docs/handoff.md), polish the loading screen, driving HUD (speed, gear, rev gauge, rotating minimap), pause and settings, and the perf overlay (fps and render scale) first. Challenge UI is paused by the owner but already written; leave it working.
- Keep the 20 tests green, run the typecheck, update docs/progress/T12.md (stale: says the UI is next), and commit src/ui/*, src/ui/styles.css and public/fonts/*.

**Broken or unfinished**
- The 1280×720 UI screenshots are unusable (Vite overlay). The builder's walk script (ui_shots.mjs) was in /tmp and is gone.
- docs/progress/T12.md is stale.
- The UI is uncommitted except in the checkpoint.

**Where the builder stopped**
It was running its UI walk at 1280×720 (12:54-12:58) with a scratch Playwright script. The Vite overlay ruined the shots, and it was stopped before the 3840×2160 pass and the font check.

**Advice for the builder who resumes**
The UI switches modes through window.__tarnwald.setMode. The builder proposed adding UIDeps.setMode to the contract; that is the integrator's call, since main.ts and contracts.ts are integrator files. Inter is self-hosted under the OFL; docs/handoff.md says to review it or switch to the Google Fonts stylesheet at publish time. The 2D ghost in gameplay.ts is coarse; Tasks 17b and 18b own the see-through ghost car. ?test skips the title screen.

**Checks run by the surveyor**
- `npx vitest run tests/gameplay.test.ts tests/routing.test.ts`: 2 files, 20 passed, 0 failed
- `npx tsc --noEmit -p tsconfig.json (filtered to src/gameplay/, src/ui/ and the tests)`: 0 errors
- `grep of font-size values in src/ui/styles.css`: all at least 13 px
- `looked at the builder's shots/1280x720-map.png, -settings.png and -title.png (12:54-12:58)`: All covered by the Vite './audioScenario' overlay; behind it, a styled map screen, settings sheet and title are visible. The 3840×2160 walk never ran.

**Key files**
- `src/gameplay/gameplay.ts`
- `src/gameplay/challenges.ts`
- `src/gameplay/routing.ts`
- `src/gameplay/progress.ts`
- `src/gameplay/markers.ts`
- `src/ui/ui.ts`
- `src/ui/hud.ts`
- `src/ui/minimap.ts`
- `src/ui/mapScreen.ts`
- `src/ui/menus.ts`
- `src/ui/settingsMenu.ts`
- `src/ui/loading.ts`
- `src/ui/title.ts`
- `src/ui/perfOverlay.ts`
- `src/ui/benchmarkDialog.ts`
- `src/ui/styles.css`
- `public/fonts/inter-latin.woff2`
- `tests/gameplay.test.ts`
- `tests/routing.test.ts`
- `docs/progress/T12.md`

## Task 13: Input and audio (mostly done)

Input (keyboard, mouse, gamepad, bindings) and audio (worklet engine, tyres, wind, ambience, impacts, UI sounds, mixer) are committed (a67b191, 5798127, 5073797). A browser check at 12:51 passed. The checkpoint added an unfinished refactor: audio.ts now builds an AudioGraph that also works on an OfflineAudioContext, and the new audioScenario.ts renders a scripted drive offline. That refactor left one type error and has never been run. The progress note is stale.

**Done**
- src/input/{input,keyboard,gamepad,bindings,mouse}.ts: ramps, deadzones and curves, release on blur, edge-triggered actions.
- src/audio/{engine,engineDsp,engineProfiles,engineWorklet,dsp,mixer,tyres,wind,ambience,impacts,noise,uiSounds}.ts.
- Tests: tests/input.test.ts (14) and tests/audio.test.ts (18). tests/audio.render.test.ts (opt-in, AUDIO_RENDER=1) writes WAVs; tests/audio_spectrogram.py makes spectrograms.
- tests/audio_browser.mjs passed at 12:51, before the refactor: AudioContext running, worklet engine loaded, maxPeak 0.038.
- Checkpoint: audio.ts refactor (AudioGraph, `export type FrameContext = Pick<GameContext, 'camera' | 'settings' | 'mode' | 'world'>`, loadEngineWorklet) and audioScenario.ts (215 lines: a 21.5 s scripted drive rendered offline as the full mix). Debug hook: window.__tarnwald.audioRender(seconds?).

**Left to do, in order**
- Fix the type error. src/audio/ambience.ts:128 declares `update(ctx: GameContext, dt)`, but audio.ts:121 passes a FrameContext. Change the parameter to FrameContext (or the Pick of the fields it uses) and make sure AmbienceVoice reads only camera, settings, mode and world.
- Run the new offline path in the browser: `await window.__tarnwald.audioRender(21.5)`. Check its peaks stay below full scale and make spectrograms with tests/audio_spectrogram.py. Also run `AUDIO_RENDER=1 npx vitest run tests/audio.render.test.ts`.
- Re-run `npx vitest run tests/input.test.ts tests/audio.test.ts` (32) and `tools/cpu.sh node tests/audio_browser.mjs`, which needs AudioContext running, the engine worklet loaded and no clipping. The refactored AudioGraph has not been checked in a browser.
- Rewrite docs/progress/T13.md (stale: written 12:28, says 'starting'), then commit audio.ts and audioScenario.ts.

**Broken or unfinished**
- Type error at src/audio/audio.ts:121 (AmbienceVoice.update expects GameContext).
- audioScenario.ts and the audioRender hook have never been executed.
- docs/progress/T13.md is stale.
- While audioScenario.ts didn't exist yet (12:53-12:56), the import of ./audioScenario in audio.ts made Vite show an error overlay. That spoiled other builders' screenshots. The file exists now and the game loads cleanly.

**Where the builder stopped**
At 12:56:49 it wrote src/audio/audioScenario.ts to finish the AudioGraph refactor and was stopped. It never typechecked or ran the refactor.

**Advice for the builder who resumes**
tests/audio_browser.mjs is also being changed by the macOS portability work (which shares the Chromium launcher in tools/test/chromium.mjs). Use the current version and don't revert it. Audio can't be judged by ear: rely on pure, unit-tested mappings, peak and limiter checks, and spectrograms. The engine runs in an AudioWorklet loaded through loadEngineWorklet. The last measured browser maxPeak was 0.038, well below full scale; check that the overall level isn't too quiet once the full mix plays.

**Checks run by the surveyor**
- `npx vitest run tests/input.test.ts tests/audio.test.ts`: 2 files, 32 passed, 0 failed (tests/audio.render.test.ts is skipped unless AUDIO_RENDER=1)
- `npx tsc --noEmit -p tsconfig.json (filtered to src/input/, src/audio/ and the tests)`: 1 error: src/audio/audio.ts(121,26): error TS2740: Type 'FrameContext' is missing the following properties from type 'GameContext': canvas, renderer, scene, caps, and 8 more.
- `smoke run /?test=1, --eval of the debug keys`: Debug has audio, audioStats and audioRender. audioStats state is 'none' because ?test skips audio, so this run did not exercise the refactor.

**Key files**
- `src/audio/audio.ts`
- `src/audio/audioScenario.ts`
- `src/audio/ambience.ts`
- `src/audio/engine.ts`
- `src/audio/engineWorklet.ts`
- `src/audio/mixer.ts`
- `src/input/input.ts`
- `tests/input.test.ts`
- `tests/audio.test.ts`
- `tests/audio.render.test.ts`
- `tests/audio_browser.mjs`
- `tests/audio_spectrogram.py`
- `docs/progress/T13.md`

## Task 16a: Pica Sprint hot hatchback (Blender) (early)

Only two helper modules exist, committed in the checkpoint: tools/blender/cars/pica_sprint/geom.py (geometry helpers in game coordinates, 528 lines, 40 functions) and materials.py (21 named materials). There is no build entry, body, wheels, lights, interior, badge or LOD module, and no exported model, manifest fragment, preview, progress note or commit of its own. The builder worked for about 12 minutes (12:45-12:57).

**Done**
- Read the docs, tools/blender/cars/check_car.mjs, common.py, optimize_glb.mjs and the Ravelle builder (ideas only).
- Probed bpy 5.3 booleans. Solvers are FLOAT, EXACT and MANIFOLD. With material_mode INDEX the cutter's material is not carried through (TRANSFER exists). A custom INT face attribute survives MANIFOLD and EXACT unions, so it chose to tag regions with a face attribute (geom.py: set_region, region_array, assign_by_mask, separate_mask).
- geom.py: g2b/b2g, hermite_sections, pchip, chaikin, superellipse, rounded_rect, resample_polyline, sweep, revolve, tube_from_rings, grid_faces, mesh_from_arrays, boolean, weld, mirror_x_copy, smooth_by_angle, empty_at, parent_keep, BVH project/nearest_on. It imports cleanly under bpy.
- materials.py: make_materials(paint) creates Paint (metallic 0.6, rough 0.35, clearcoat 1/0.03), Glass (alpha 0.35 BLEND), Lens, Chrome, Trim_Black, Trim_Matte, Rubber, Rim, Disc, Caliper, Head/Tail/Brake/Reverse/IndicatorEmissive, Interior_Leather/Alcantara/Carbon/Plastic/Accent and GaugeScreen: all contract names. No texture maps yet; an attach_maps() helper exists.

**Left to do, in order**
- Start docs/progress/T16a.md.
- Step 2: body.py (shell + glass) and wheels.py at the src/core/cars.json dimensions (L 4.10, W 1.80, H 1.43, wheelbase 2.58, track 1.55/1.53, wheel radius 0.318; wheel centres from wheelPositions(CARS['pica_sprint'])). Add build.py with --only drivable|traffic|previews. Export with common.export_glb + common.optimize to public/data/models/pica_sprint.glb.png. Write public/data/manifests/cars_pica_sprint.json: category car, castShadow, box collider size [1.80, 1.43, 4.10] offset [0, 0.715, 0], no lods. Save assets-src/blend/cars/pica_sprint.blend, run the check, render previews (front34, rear34, side, top, <= 800 px) into assets-src/previews/cars/pica_sprint/, commit.
- Step 3: lights including IndicatorsLeft/IndicatorsRight (IndicatorEmissive, amber), slim LED headlights joined by a black bar, honeycomb lower grille, roof spoiler, twin exhausts in a diffuser, 18-inch multi-spoke rims, red calipers, PICA badge, panel gaps, Mirror* nodes, wipers, tyre tread/sidewall normal texture. Commit.
- Step 4: interior (sport seats with Alcantara centres, flat-bottom wheel, digital cluster on a GaugeScreen 2:1 with UV 0..1) and a cockpit render from CAM_Cockpit. Commit.
- Step 5: traffic model public/data/models/pica_sprint_traffic.glb.png with root LOD0..LOD3 at <= 30k/8k/2k/400 triangles. Keep the light nodes separate through LOD2 and the Wheel pivots in LOD0-1. Export with optimize --max-texture 1024, <= 3 MiB. Manifest: lods 35/110/350/1500, no colliders. LOD lineup preview, commit.
- Step 6: `node tools/assets/merge_manifest.mjs && node tools/blender/cars/check_car.mjs --id pica_sprint && node tools/assets/check_assets.mjs --only pica_sprint,pica_sprint_traffic` must print 'check_car pica_sprint: PASS' and 0 errors.

**Broken or unfinished**
- No model files exist, so check_car fails with 'does not exist' for both models (expected).
- materials.py has no textures yet (tyre normal map, badge, stitching).

**Where the builder stopped**
It had just written materials.py (12:57:25), after geom.py (12:55), and was stopped before writing the body or the build entry. Next per its plan: the body module and build entry (Step 2).

**Advice for the builder who resumes**
- geom.py works in GAME coordinates (x = car's left, y up, z forward) and converts with g2b/b2g only when it creates Blender data. Reuse it.
- Use face-attribute region tagging to keep part identity through booleans: material indices are lost with INDEX mode.
- References are read-only: tools/blender/common.py; tools/blender/car/* (Ravelle GT, ideas only, never import); tools/blender/cars/check_car.mjs (integrator-owned, never edit). The check's header lists every rule. Required materials: Paint, Glass, Lens, Chrome, Trim_Black, Rubber, Rim, Disc, Caliper, the five emissives including IndicatorEmissive, Interior_Leather, Interior_Plastic, GaugeScreen.
- Fonts for badge or tyre lettering: an OFL TTF downloaded into assets-src/cache/fonts/ the way tools/blender/roadkit/signs.py does, not /usr/share/fonts.
- Nothing is half-written; there is no progress note or preview folder yet.

**Checks run by the surveyor**
- `node tools/blender/cars/check_car.mjs --id pica_sprint`: exit 1: 'drivable FAIL: /home/user/tarnwald/public/data/models/pica_sprint.glb.png does not exist', 'traffic FAIL: .../pica_sprint_traffic.glb.png does not exist', 'check_car pica_sprint: 2 failure(s)' (the expected Step-1 state).
- `node tools/assets/check_assets.mjs --only pica_sprint,pica_sprint_traffic`: exit 0: 0 models checked, 'not built yet (2): pica_sprint, pica_sprint_traffic'.
- `surveyor import check under bpy (import bpy, then geom, materials) and make_materials() in a factory-empty scene`: both modules import; 21 materials, none of the contract names missing; 0 images.
- `npx tsc --noEmit -p tsconfig.json; python AST parse`: no TypeScript in this task (2 project-wide errors elsewhere); both .py files parse. No unit tests exist for this task.

**Key files**
- `tools/blender/cars/pica_sprint/geom.py`
- `tools/blender/cars/pica_sprint/materials.py`
- `tools/blender/cars/check_car.mjs`
- `src/core/cars.json`
- `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md`

## Task 16b: Varne Touring estate (Blender) (early)

Two modules exist, committed in the checkpoint: tools/blender/cars/varne_touring/geom.py (geometry helpers, 780 lines, 39 functions) and materials.py. materials.py makes 35 materials plus generated textures: a 2048x512 tyre normal map with tread and sidewall lettering, a leather normal map and a brake-disc albedo. There is no build entry, body, wheels, lights, interior or LOD module, and no outputs, previews, progress note or commit of its own. The builder worked for about 12 minutes (12:45-12:57).

**Done**
- Read the docs, the cars check, common.py, optimize_glb and the Ravelle builder (ideas only), and checked how src/car looks up node and material names.
- geom.py: g2b/b2g, loft, curve/resample/chaikin, rounded_poly, offset_poly, clip_convex, point_in_poly, prism, box, lathe, tube, ribbon_on_surface, project_points, mirror_grid/solid_from_half, boolean, join, transfer_normals, set_material, bake_transform, empty_at, parent_keep, tri_count. It imports cleanly under bpy.
- materials.py: make_materials(paint) creates 35 Principled materials. They include the contract names Paint, Glass, Lens, Chrome, Trim_Black, Rubber, Rim, Disc, Caliper, the Head/Tail/Brake/Reverse/Indicator emissives, Interior_Leather, Interior_Alcantara, Interior_Plastic and GaugeScreen, plus extras such as Aluminium, Interior_Aluminium, Interior_Leather_Dark, Interior_Carpet, Badge, MirrorGlass, Plate and LampHousing. add_textures() attaches the generated images tyre_normal (2048x512), leather_normal (512x512) and disc_base (512x512).

**Left to do, in order**
- Start docs/progress/T16b.md.
- Step 2: body.py (long low roof with slim roof rails, long rear overhang), glass, and wheels.py at the cars.json dimensions (L 4.85, W 1.87, H 1.47, wheelbase 2.85, track 1.60/1.59, wheel radius 0.34). Add build.py with --only drivable|traffic|previews. Export to public/data/models/varne_touring.glb.png. Write public/data/manifests/cars_varne_touring.json: box [1.87, 1.47, 4.85] offset [0, 0.735, 0], castShadow, no lods. Save assets-src/blend/cars/varne_touring.blend, run the check, render previews into assets-src/previews/cars/varne_touring/, commit.
- Step 3: wide grille with horizontal slats, L-shaped tail lamps, quad exhaust tips, 19-inch five-twin-spoke rims, IndicatorsLeft/IndicatorsRight, VARNE badge, panel gaps, Mirror* nodes, wipers. Commit.
- Step 4: leather interior with aluminium trim, digital cluster (GaugeScreen 2:1, UV 0..1), cockpit render. Commit.
- Step 5: traffic model varne_touring_traffic at LOD0-LOD3 (<= 30k/8k/2k/400), --max-texture 1024, <= 3 MiB, lineup preview. Commit.
- Step 6: `node tools/assets/merge_manifest.mjs && node tools/blender/cars/check_car.mjs --id varne_touring && node tools/assets/check_assets.mjs --only varne_touring,varne_touring_traffic` must print PASS and 0 errors.

**Broken or unfinished**
- No model files exist, so check_car fails with 'does not exist' for both models (expected).
- _text_mask() in materials.py defaults to the Linux font /usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf. On macOS it silently falls back to PIL's tiny default font, so the tyre sidewall lettering will be wrong.

**Where the builder stopped**
It had just written materials.py (12:57:22, 'including a procedurally generated tyre normal map'), after geom.py (12:53), and was stopped before any body or build code. It had also created the empty folders assets-src/previews/cars/varne_touring/ and assets-src/blend/cars/; git does not track empty folders, so they will not exist on the Mac.

**Advice for the builder who resumes**
- All shapes are written in GAME coordinates (architecture §1 model space) and converted when created. Materials are Principled-only, so they export as plain glTF PBR. Paint exports as mid grey; the runtime repaints it.
- tyre_normal UV layout: u runs around the tyre. v 0..0.34 is the outer sidewall (bead to shoulder), 0.34..0.66 the tread (four grooves, sipes), 0.66..1 the inner sidewall. The tyre mesh UVs must follow it.
- Replace the _text_mask font with an OFL TTF downloaded into assets-src/cache/fonts/ (see tools/blender/roadkit/signs.py).
- Consider adding Interior_Carbon so the model has the full GT list.
- Read-only references: tools/blender/common.py, tools/blender/car/* (ideas only), tools/blender/cars/check_car.mjs (integrator-owned).

**Checks run by the surveyor**
- `node tools/blender/cars/check_car.mjs --id varne_touring`: exit 1: 'drivable FAIL: .../varne_touring.glb.png does not exist', 'traffic FAIL: .../varne_touring_traffic.glb.png does not exist', 'check_car varne_touring: 2 failure(s)'.
- `node tools/assets/check_assets.mjs --only varne_touring,varne_touring_traffic`: exit 0: 0 models checked, 'not built yet (2)'.
- `surveyor import check under bpy and make_materials() in a factory-empty scene`: both import. 35 materials; every material the cars check requires is present. Interior_Carbon, part of the plan Task 5 GT list, is not defined (the cars check does not require it). 3 images generated.
- `npx tsc --noEmit -p tsconfig.json; python AST parse`: no TypeScript in this task; both .py files parse. No unit tests exist.

**Key files**
- `tools/blender/cars/varne_touring/geom.py`
- `tools/blender/cars/varne_touring/materials.py`
- `tools/blender/cars/check_car.mjs`
- `src/core/cars.json`
- `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md`

## Task 16c: Gams 4x4 off-roader (Blender) (not started)

Nothing exists for this task: no tools/blender/cars/gams_4x4/ folder, no outputs, no progress note, and nothing in the checkpoint commit. In about 13 minutes (12:46-12:59) its builder only read the documents, the contract check, common.py, the optimiser and parts of the Ravelle builder, and looked for fonts; it never wrote a file or ran the Step-1 check. A fresh builder starts from Step 1.

**Done**
- Nothing on disk. Reading only: the design doc; architecture §1-4 and §6-10; cars.json and cars.ts; contracts; catalog entries; tools/blender/cars/check_car.mjs; common.py; optimize_glb.mjs; cpu.sh; merge_manifest.mjs; parts of the Ravelle builder; and how src/car looks up nodes and materials (carVisual.ts, lights.ts, paints.ts).

**Left to do, in order**
- Step 1: run `node tools/blender/cars/check_car.mjs --id gams_4x4` (it fails with 'does not exist' for both models) and start docs/progress/T16c.md.
- Step 2: create tools/blender/cars/gams_4x4/: build.py with --only drivable|traffic|previews, plus modules for body, wheels, lights, interior, materials, badge and lods. Build the boxy 3-door body (flat panels, clamshell bonnet), glass and wheels at the cars.json dimensions (L 4.45, W 1.92, H 1.90, wheelbase 2.70, track 1.62/1.62, wheel radius 0.40). Export public/data/models/gams_4x4.glb.png. Write public/data/manifests/cars_gams_4x4.json: box [1.92, 1.90, 4.45] offset [0, 0.95, 0], castShadow, no lods. Save assets-src/blend/cars/gams_4x4.blend, run the check, render previews into assets-src/previews/cars/gams_4x4/, commit.
- Step 3: rectangular LED headlights with a horizontal-bar grille, black wheel-arch cladding, short overhangs, a side-hinged tailgate carrying a spare wheel (part of Body/trim, never named Wheel_*), roof rails, chunky all-terrain tyres on 17-inch rims, IndicatorsLeft/IndicatorsRight, GAMS badge, Mirror* nodes, wipers, panel gaps, tyre normal texture. Commit.
- Step 4: upright dash, grab handles, rubber floor mats, GaugeScreen 2:1 with UV 0..1, CAM_Cockpit at y about 1.5, cockpit render. Commit.
- Step 5: traffic model gams_4x4_traffic at LOD0-LOD3 (<= 30k/8k/2k/400; lights separate through LOD2; Wheel pivots in LOD0-1), --max-texture 1024, <= 3 MiB, lineup preview. Commit.
- Step 6: `node tools/assets/merge_manifest.mjs && node tools/blender/cars/check_car.mjs --id gams_4x4 && node tools/assets/check_assets.mjs --only gams_4x4,gams_4x4_traffic` must print PASS and 0 errors.

**Broken or unfinished**
- Nothing has been built: check_car fails with 'does not exist' for both models (the expected starting state).

**Where the builder stopped**
At 12:59:35 it wrote 'Now let me check the Ravelle builder's geometry helpers briefly for ideas (not importing), then start writing my own modules', ran one grep over tools/blender/car/geom.py and build_car.py, and was stopped. It had planned to write its own modules next.

**Advice for the builder who resumes**
- The other cars' partial modules (tools/blender/cars/pica_sprint/geom.py, varne_touring/geom.py, alcina_1600/geo.py and body.py) belong to other tasks. Read them for ideas but don't import them: each car owns its folder.
- Blender 5.3 boolean findings from Task 16a: solvers are FLOAT/EXACT/MANIFOLD, and INDEX material mode loses the cutter's material. Use TRANSFER or a custom face attribute, which survives booleans.
- Fonts for badge or tyre lettering: an OFL TTF downloaded into assets-src/cache/fonts/ (see tools/blender/roadkit/signs.py), not /usr/share/fonts.
- The check looks up Wheel_FL/FR/RL/RR, so the spare wheel must never be named Wheel_*.
- tools/blender/cars/check_car.mjs is integrator-owned: don't edit it.

**Checks run by the surveyor**
- `node tools/blender/cars/check_car.mjs --id gams_4x4`: exit 1: 'drivable FAIL: .../gams_4x4.glb.png does not exist', 'traffic FAIL: .../gams_4x4_traffic.glb.png does not exist', 'check_car gams_4x4: 2 failure(s)'.
- `node tools/assets/check_assets.mjs --only gams_4x4,gams_4x4_traffic`: exit 0: 0 models checked, 'not built yet (2): gams_4x4, gams_4x4_traffic'.
- `ls tools/blender/cars/; git log --oneline -- tools/blender/cars`: no gams_4x4 folder. The only commits are the integrator's bd71473 and 6ba19f7 (the check) and the checkpoint, which has nothing for gams_4x4.

**Key files**
- `tools/blender/cars/check_car.mjs`
- `src/core/cars.json`
- `src/core/cars.ts`
- `tools/blender/common.py`
- `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md`

## Task 16d: Alcina 1600 1960s coupe (Blender) (early)

Two modules exist, committed in the checkpoint: tools/blender/cars/alcina_1600/geo.py (geometry helpers, 528 lines, 34 functions) and body.py (473 lines). body.py builds a closed lofted lower body, cuts wheel wells, the cabin tub, an oval grille recess and headlamp scoops with EXACT booleans, and lofts a thin-pillar greenhouse. Its builder never ran it. My in-memory test shows it works: the shell stays watertight and the size matches cars.json. Materials, wheels, lights, interior, build entry, outputs, previews and the progress note are all missing.

**Done**
- Step 1: ran `node tools/blender/cars/check_car.mjs --id alcina_1600` at 12:51 (fails as expected).
- geo.py: g2b/b2g, interp, smoothstep, resample/chaikin, rounded_rect_profile, circle_profile, sweep, tube, revolve_x/revolve_mesh, grid_faces/grid_mesh, mirror_x, merge_close, recalc_outside, is_manifold, boolean (sets material_mode TRANSFER), join, transfer_normals, empty, parent_keep, world_verts_game.
- body.py has these parts:
  - Nine RAILS with hard-coded dimensions: Z_NOSE 1.935, Z_TAIL -2.065, AXLE 1.175, WHEEL_R 0.300, HALF_W 0.79.
  - body_grid() and shell_mesh(): mirrored, closed, superellipse end rounding plus a lean warp.
  - outlines(), band_surface() and build_greenhouse(): bands for windscreen, A-pillar, door glass, B-post, quarter glass, C-pillar and backlight, with a roof cap and a chrome B-post.
  - cut_body(): wells, upper and lower cabin, grille, scoops.
  - Lamp and grille constants HEAD_X 0.565, HEAD_Y 0.638, HEAD_Z 1.80, SCOOP_R 0.112, GRILLE_*.
- My in-memory test results:
  - shell_mesh: 10,296 faces, manifold.
  - cut_body: 8,702 faces, still manifold, about 1.3 s.
  - build_greenhouse: makes Greenhouse, GlassPanels and BPost.
  - Bounds: W 1.58, top at y 1.31, sheet-metal length 4.00 (game z -2.065..+1.935; the bumper blades are meant to bring it to 4.08), keel at y 0.179.
  - A quick snapshot reads as a plausible 1960s coupe shell (oval grille, round scoops, thin pillars).

**Left to do, in order**
- Start docs/progress/T16d.md.
- Fix the cabin/wheel-well overlap in body.py. cabin_outline_lower() has half-width 0.40 for z -0.86..-1.36, exactly where the rear well cutters start (cut_body x0 = 0.40). That leaves no wall, so the rear seat tub opens into both rear wheel wells (a rectangular hole shows through the rear arch). Narrow the seat pan or add wheel-house liners.
- Write materials.py: the GT list plus IndicatorEmissive, Interior_Wood allowed, Paint with clearcoat, a tyre normal texture. CC0 Poly Haven veneers it found: american_walnut_veneer, black_walnut_veneer_01..03, european_walnut_veneer_04/05.
- Write wheels.py: 14-inch slotted steel rims with chrome caps, narrow tyres, r 0.30, wheel centres from wheelPositions(CARS['alcina_1600']).
- Write lights.py and trim: single round headlamps in the scoops, round tail lamps in pairs, IndicatorsLeft/IndicatorsRight, chrome blade bumpers out to z +1.975/-2.105, a low oval grille with a thin chrome surround, ALCINA badge, Mirror* nodes, wipers.
- Write build.py with --only drivable|traffic|previews. It must provide the GAME-coordinate ray-caster that body.outlines() and build_greenhouse() call as surf.ray(origin, dir, dist) -> (loc, normal); nothing defines it yet. Export public/data/models/alcina_1600.glb.png and write public/data/manifests/cars_alcina_1600.json (box [1.58, 1.31, 4.08] offset [0, 0.655, 0], castShadow, no lods). Save assets-src/blend/cars/alcina_1600.blend, run the check, render previews into assets-src/previews/cars/alcina_1600/, commit (Steps 2-3).
- Step 4: interior with a wood-rim three-spoke wheel, leather seats with piping, and two chrome bezels with glass over a GaugeScreen panel (2:1, UV 0..1; the runtime draws the dials). Cockpit render, commit.
- Step 5: traffic model alcina_1600_traffic at LOD0-LOD3 (<= 30k/8k/2k/400), --max-texture 1024, <= 3 MiB. Step 6: merge_manifest, then `node tools/blender/cars/check_car.mjs --id alcina_1600` and `node tools/assets/check_assets.mjs --only alcina_1600,alcina_1600_traffic` must print PASS and 0 errors.

**Broken or unfinished**
- No model files exist, so check_car fails with 'does not exist' for both models (expected).
- The rear seat tub and the rear wheel wells share the plane x = 0.40, so the rear seat area opens into both rear wells.
- body.outlines() needs a `surf` ray-caster object that only the missing build entry was going to define.

**Where the builder stopped**
It had just written body.py (12:59:31), after geo.py (12:56), and was stopped before running it. Earlier it ran the failing Step-1 check (12:51) and queried Poly Haven's wood textures for Interior_Wood (139 results, including walnut veneers). Per its message, next were materials, wheels, lights and the build entry.

**Advice for the builder who resumes**
- body.py hard-codes the cars.json dimensions (L 4.08, W 1.58, H 1.31, wheelbase 2.35 -> AXLE 1.175, track 1.31/1.28, r 0.300). Keep them in sync with src/core/cars.json.
- outlines() only needs an object with ray(o, d, dist) in GAME coordinates. My test wrapped a BVHTree.FromObject of the shell and converted with geo.g2b/b2g; that was enough.
- SOLVER = 'EXACT' takes about 1.3 s for all cuts. geo.boolean sets material_mode TRANSFER, so cutter materials carry over.
- Never import from other cars' folders or tools/blender/car/ (ideas only). tools/blender/cars/check_car.mjs is integrator-owned.
- Fonts for the badge: an OFL TTF downloaded into assets-src/cache/fonts/ (see tools/blender/roadkit/signs.py), not /usr/share/fonts.

**Checks run by the surveyor**
- `node tools/blender/cars/check_car.mjs --id alcina_1600`: exit 1: 'drivable FAIL: .../alcina_1600.glb.png does not exist', 'traffic FAIL: .../alcina_1600_traffic.glb.png does not exist', 'check_car alcina_1600: 2 failure(s)'.
- `node tools/assets/check_assets.mjs --only alcina_1600,alcina_1600_traffic`: exit 0: 0 models checked, 'not built yet (2)'.
- `surveyor in-memory test (/tmp/survey_cars/alcina_body_test.py: shell_mesh, outlines with a BVH ray wrapper, cut_body, build_greenhouse; nothing written in the repo)`: all steps OK. Shell 10,296 faces, manifold; after cuts 8,702 faces, manifold; greenhouse objects Greenhouse, GlassPanels, BPost; Blender bounds x +-0.79, y -1.935..2.065, z 0.179..1.31.
- `surveyor import check under bpy; npx tsc --noEmit -p tsconfig.json; python AST parse`: geo and body import cleanly. No TypeScript in this task. Both files parse. No unit tests exist.

**Key files**
- `tools/blender/cars/alcina_1600/body.py`
- `tools/blender/cars/alcina_1600/geo.py`
- `tools/blender/cars/check_car.mjs`
- `src/core/cars.json`
- `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md`

## Task 17a: Traffic system (logic) (not started)

There is no code. src/traffic/traffic.ts is still the integrator's 8-line stub returning fallbackTraffic, there is no tests/traffic.test.ts, and none of lanes, driver, junctions, spawner, parking, contacts or pool exists. The builder (started 12:46) only read the plan and contracts and inspected the world data. Per docs/handoff.md, traffic is paused until after the driving-first version.

**Done**
- Nothing in the repository. From the transcript, the builder's world-data findings: there are 31 roads. 0-7 Vellen Lakeshore Road (asphalt, 7 m); 8 Seewand Road (6 m); 9-13 Hofstetten Valley Road (7 m); 14-18 Kaltenjoch Pass Road (6.5 m); 19 Steinbogen Road (6.5 m); 20-22 Mirrenwald Forest Road (gravel, 4.5 m); 23-24 Seepromenade and 25 Kirchgasse (cobble, 5 m); 26 Obergasse (asphalt, 5 m, in Vellhaven); 27-29 Farm tracks (dirt, 3.5 m, in Hofstetten); 30 Grauspitz Road (gravel, 4 m, its samples in the kaltenjoch region, minimum radius 12.9 m, 26 samples tighter than 20 m). There are 24 nodes, 18 of them with 3 or more roads; sample spacing is 2 m. Fast-travel ids are harbor and v1-v12.

**Left to do, in order**
- Write tests/traffic.test.ts first (plan Step 1), building synthetic networks in the test (two-lane straight, T junction, hairpin, narrow gravel). Required tests: keeps right on a two-lane road; follows a slower car without closing below 6 m; slows to at most 25 km/h in a hairpin; minor road yields at a T junction; junction deadlock resolves within 5 s; stops behind a stopped player and passes when the opposite lane is clear; narrow road: oncoming cars slow and pass without overlapping; spawns out of view and keeps the target count; route clear; contact conserves momentum and separates the cars (mock sim with applyImpulse/translate); spawn inside a car resolves without a large impulse; huge dt stays finite; update costs < 0.3 ms with 24 cars.
- Implement src/traffic/{lanes,driver,junctions,spawner,parking,contacts,pool}.ts and replace traffic.ts, keeping createTraffic(ctx). Use the values pinned in the plan: lanes at ±width/4 on roads at least 5.6 m wide; IDM with a 1.6, b 2.5, headway 1.6 s, s0 2.5 m, δ 4; spawn ring 280-1200 m; despawn beyond 1500 m; 18-30 parking spots; SAT contacts with restitution 0.15 and friction 0.35; the traffic:contact event; and window.__tarnwald.trafficDebug = { spawn, list, clear }. No allocations per frame. update() must call visuals.sync(ctx, cars, ghost).
- Add a traffic-demo scenario. Do the browser check with `tools/cpu.sh node tools/test/smoke.mjs --url "/?test=1&traffic=normal&spawn=<x,z,h>" --scenario traffic-demo --shot ...` at Vellhaven, on the pass and on the lakeshore.
- Run `npx vitest run tests/traffic.test.ts` and the typecheck, write docs/progress/T17a.md, and commit.

**Broken or unfinished**
- Nothing written; only the integrator stub src/traffic/traffic.ts exists.

**Where the builder stopped**
It was still exploring the world data: region polygons and lakes, which regions each road's samples fall in, and the minimum curve radius per road. It was stopped at 12:56:43 before writing any file.

**Advice for the builder who resumes**
Resume only once the owner restarts traffic: docs/handoff.md pauses Tasks 17a-b until after the first version. Task 17b owns src/traffic/visuals.ts, lod.ts, lights.ts, ghost.ts and carModels.ts; don't edit them. Call createTrafficVisuals(ctx) from traffic.ts. VehicleSim.applyImpulse, translate and setSpec don't exist yet (Task 18a adds them), so handle their absence in contacts, for example by skipping player impulses with a warn-once, and use a mock sim in the tests. Traffic advances only when ctx.mode is drive, title or benchmark. Speed classes match region ids by substring, and Grauspitz Road lies in the kaltenjoch region.

**Checks run by the surveyor**
- `npx vitest run tests/traffic.test.ts`: exit 1: No test files found
- `npx tsc --noEmit -p tsconfig.json (filtered to src/traffic/traffic.ts)`: 0 errors (still the stub)
- `smoke run /?test=1`: debug.traffic exists (fallbackTraffic); no traffic objects in the scene.

**Key files**
- `src/traffic/traffic.ts`
- `src/core/contracts.ts`
- `src/core/cars.json`
- `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md`

## Task 17b: Traffic visuals and the ghost car (early)

Three pure helper files were written in the last minute: lod.ts, lights.ts and ghost.ts. ghost.ts imports './carModels', which was never written, so it is one of the project's two type errors. visuals.ts is still the stub, and there are no tests, no fixture and no carModels.ts. Nothing imports these files yet, so the game is unaffected. Traffic is paused per docs/handoff.md.

**Done**
- src/traffic/lod.ts: TRAFFIC_LOD_DISTANCES [35,110,350,1500], TRAFFIC_LOD_TRIANGLES [30000,8000,2000,400], LOD_HYSTERESIS 0.1, QUALITY_LOD_SCALE (ultra 1, high 0.9, medium 0.75, low 0.6), pickLod, DRAWS_PER_LOD [2,1,1,1], trafficBudget.
- src/traffic/lights.ts: LAMP_LEVELS (head 4, tail 0.6, brake 3, indicator 2.5), BLINK_HZ 1.5, BLINK_DUTY 0.55, the LampChannel const enum, LAMP_NODES (Headlights, Taillights, BrakeLights, IndicatorsLeft, IndicatorsRight), golden-ratio blink phases, and lightState writing into shared scratch.
- src/traffic/ghost.ts: GHOST_TINT 0xcfe6ff, GHOST_OPACITY 0.32, ghostOpacity = smoothstep(3, 8, d), and createGhostMaterial (fresnel rim, uSpin, uSteer, uFade, uGlow), setGhostState, wrapSpin.
- My own scratch vitest, outside the repo, confirmed the plan's example values: pickLod(36,0,1)=0, pickLod(40,0,1)=1, pickLod(100,1,0.6)=2, pickLod(1700,3,1)=-1; the indicator blinks; hazards light both sides; the trafficBudget example stays at or under 60 draws.

**Left to do, in order**
- Write tests/trafficVisuals.test.ts and tests/fixtures/trafficCar.ts, a procedural stand-in with the traffic node structure: root LOD0..LOD3, Body and Paint in each LOD, wheel pivots in LOD0/1, separate light nodes in LOD0-2. Plan tests: chooses LOD by distance with hysteresis; indicator blinks at 1.5 Hz and hazards light both sides; brake light follows the brake flag; ghost fades near the player; draw-call and triangle budget at normal density (24 moving + 25 parked cars, at most 60 draws and 600k triangles); builds from the stand-in fixture with every LOD.
- Write src/traffic/carModels.ts. It must export WHEEL_VERTEX_PARS, WHEEL_NORMAL_VERTEX and WHEEL_POSITION_VERTEX, which ghost.ts already imports (that fixes TS2307), and load the per-LOD models of <id>_traffic from the manifest. Fall back to the fixture, with a warn-once, when an id is missing; no <id>_traffic models exist yet.
- Replace src/traffic/visuals.ts, keeping createTrafficVisuals(ctx). LOD0-1 are pooled per-car objects sharing geometry, with paint materials cached per colour, wheels steering about +Y and spinning about +X, and light materials cloned per car. LOD2-3 use one InstancedMesh per (car type, LOD, material) with instanceColor and a per-instance vec4 lamp attribute; LOD3 shows headlights only. Only LOD0-1 cast shadows. Add instanced contact shadows within 150 m, the ghost, and stats. Every material goes through ctx.env.patchMaterial. During loading, keep one instance of every LOD and the ghost visible at y -10000 so they compile, then hide them.
- Reconcile trafficBudget in lod.ts with the pooled LOD0-1 design: it currently counts every LOD as one instanced batch per car type.
- Run the tests and the typecheck. Do the browser check with ?traffic=normal (a lineup through trafficDebug.spawn once 17a lands, or your own window.__tarnwald.trafficVisualsDebug.lineup). Write docs/progress/T17b.md and commit.

**Broken or unfinished**
- src/traffic/ghost.ts imports the missing ./carModels, which breaks `npm run typecheck` for the whole project.
- src/traffic/visuals.ts is still the stub; tests/trafficVisuals.test.ts and tests/fixtures/trafficCar.ts don't exist.
- trafficBudget's draw model contradicts the plan's pooled LOD0-1.

**Where the builder stopped**
It wrote lod.ts (12:56:21), lights.ts (12:56:33) and ghost.ts (12:56:53), meaning to write carModels.ts next, then visuals.ts, the fixture and the tests. It was stopped at 12:56:53.

**Advice for the builder who resumes**
If the typecheck must be clean before traffic resumes, the smallest step that stays within this task's own files is to write carModels.ts with at least the three WHEEL_* GLSL exports. Task 17a owns traffic.ts and its helpers; don't edit them. The traffic model contract is in the header of tools/blender/cars/check_car.mjs: at most 30k/8k/2k/400 triangles per LOD, at most 3 MiB, textures at most 1024 px. This task needs Tasks 16a-d for real models; until then use the fixture. The ghost car uses the Ravelle GT at traffic LOD0 (the drivable model, since the Ravelle GT has no traffic model).

**Checks run by the surveyor**
- `npx vitest run tests/trafficVisuals.test.ts`: exit 1: No test files found
- `npx tsc --noEmit -p tsconfig.json (filtered to src/traffic/)`: 1 error: src/traffic/ghost.ts(9,79): error TS2307: Cannot find module './carModels' or its corresponding type declarations.
- `scratch vitest of lod.ts and lights.ts outside the repo (/home/user/tarnwald/node_modules/.bin/vitest run --root <scratch dir>)`: 3 passed: the plan's pickLod examples, lamp levels and blinking, and the budget example of at most 60 draws

**Key files**
- `src/traffic/lod.ts`
- `src/traffic/lights.ts`
- `src/traffic/ghost.ts`
- `src/traffic/visuals.ts`
- `src/core/gltfUtil.ts`
- `tools/blender/cars/check_car.mjs`
- `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md`
