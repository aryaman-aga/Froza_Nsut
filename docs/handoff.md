# Handoff: continuing Tarnwald on the Mac

Written on 18 Dec 2026 by the cloud session that started the build. Read `CLAUDE.md` first for the project's standing rules.

**Since 19 Dec 2026, `TODO.md` is the work queue and `CLAUDE.md` the guide.** This file is background: where it disagrees with them, they win.

## Status on 19 Dec 2026, evening: trees and road benches (on the owner's Windows PC)

- **The project now also runs on Windows.** `.venv` (Python 3.13, bpy 5.3.1) is installed; use
  `.venv/Scripts/python`. `tools/test/chromium.mjs` runs headless Chromium on the GPU through Direct3D 11.
  `tools/cpu.sh` was not used: run heavy jobs one at a time, with `NUMBA_NUM_THREADS=12`.
- **World:** full build with erosion is committed. Terrain noise now starts ~180 m from a road and the macro terrain
  blends toward the roads over up to 220 m, so roads run on benches, not in 20-60 m trenches.
  Road cut/fill banks below ~1600 m are grass, not rock (maps.py).
- **Trees:** `src/vegetation/vegetation.ts` is live (see docs/progress/T9.md). Unbuilt species use stand-ins.
- **Design:** the owner asked for a bold vision; a draft is in docs/superpowers/specs/2026-12-19-tarnwald-vision.md
  (not approved).
- **Next, by visible impact:**
  1. Fuller conifers: the Poly Haven scans are sparse (see assets-src/previews/vegetation/conifers_lineup.png).
  2. Tree impostors, then restore the plan's LOD bands; trim the 859k colliders to trees near roads or stream them.
  3. Buildings: Vellhaven still shows placeholder boxes.
  4. Light: warmer sun and longer shadows; motion blur.
  5. Camera shot "pass_above" in the T8 smoke command renders black; not checked.

## Status on 19 Dec 2026: v0.1 tagged (driving only)

Sections 1–3 are done; the task table in section 6 predates this. Read this first.

- **Batch 1 (Tasks 7, 8, 5) is built and reviewed.** See docs/progress/T5.md, T7.md and T8.md. The Task 10–13 browser checks passed; results are at the end of their progress notes.
- **Checked on the owner's MacBook Air M2 (60 Hz display):**
  - 157 tests and the typecheck pass;
  - autopilot drives at Vellhaven, the lakeshore, the pass, the forest and the gorge, on all four presets, keep the car on the ground;
  - chase, far, hood and cockpit cameras, handbrake and reset to road work;
  - the console shows no errors.
- **Performance:** only low holds 60 fps on the M2, so the auto preset picks low there (`PRESET_COST` medium 3.6).
  - Medium runs 48–50 fps at 1280×720 and 31–43 fps at 1920×1080.
  - The cost is the terrain fragment shader (`terrainSurface()`), plus a frame-time spike every 5–6 frames whose cause isn't found yet.
  - Details are in docs/progress/T7.md, "Performance pass (19 Dec)".
- **Known gaps in v0.1:**
  - no trees yet: Task 9 is in batch 2;
  - the owner hasn't yet listened to the engine sound or driven with a gamepad;
  - the Retina native size (2560×1664) hasn't been measured;
  - Chrome's Energy Saver caps every page at 30 fps on battery at 20% or less.
- **Next:** `TODO.md`, in its order. It starts with leveling the roads with the ground beside them, then the add-ons (16a–d with 17a and 18a, then 17b, then 18b), then scenery and challenges.
- **When the account's usage limit runs out:** stop and don't resume automatically. Pass `stopOnFailure: true` to tools/workflows/build.js.

## What happened

- The design and plans were approved, then about twenty builder agents worked in parallel in a cloud container. After about 50 minutes, the account's usage limit stopped all of them mid-task.
- Everything they had written is committed: their milestone commits, plus "Checkpoint: unfinished work of the builders stopped by the usage limit". Nothing was lost. The reviewers that follow each builder never ran.
- The owner then asked to move the project to their Mac and carry on there. The cloud session couldn't reach the Mac (remote tool calling is off for the account), so the project arrived as a git bundle with its full history.
- Downloads were not part of the bundle: `assets-src/cache/` (about 4 GB of Poly Haven and ambientCG files) stayed behind. The tools download again whatever they need, on a cache miss.

## The owner's latest decisions

- **First version: driving only.** That means the Ravelle GT on the valley's roads, with its cameras, controls, engine sound and driving HUD.
- **Paused until after the first version:**
  - "No other drivers": traffic (Tasks 17a–b), the four extra cars (16a–d) and the garage (18a–b). Their code stays in the repository. Traffic is still the integrator's no-op stub, so nothing of it runs.
  - Timed routes, speed traps and viewpoints (the gameplay half of Task 12).
- **Speed matters.** Reach a drivable first version quickly, then improve the look.

## 1. Set up the Mac (once)

1. **Xcode Command Line Tools:** `xcode-select --install` (this gives you git).
2. **Node 22.12 or later:** either
   - `brew install node@22`, then put it on the PATH, since that formula is keg-only: `echo 'export PATH="/opt/homebrew/opt/node@22/bin:$PATH"' >> ~/.zshrc`, then open a new terminal;
   - or the Node 22 LTS installer from nodejs.org.

   Check with `node -v`.
3. **Python 3.13:** `brew install python@3.13`, or the python.org 3.13 installer, or `uv python install 3.13`. Blender's `bpy` 5.3.1, numba and llvmlite have Apple Silicon wheels only. On an Intel Mac the Blender and world tools can't run, though the game and its TypeScript side still work.
4. **The repository:** the owner unpacked the bundle into the project folder (`git init -b main && git pull <tarnwald.bundle> main`, or `git clone <tarnwald.bundle> <folder>`). Don't copy `.venv` or `node_modules` from anywhere.
5. **`tools/setup/setup.sh`:**
   - creates `.venv` with Python 3.13 and installs `requirements.txt` (the `bpy` wheel is several hundred MB);
   - runs `npm ci`;
   - installs Playwright's Chromium into `~/Library/Caches/ms-playwright`;
   - runs its checks.

   It's safe to run again.
6. **`tools/setup/setup.sh --check`:** every line should say ok. On Apple Silicon, expect:
   - "Cycles renders on the GPU (METAL: Apple M…)";
   - "headless Chromium: WebGL 2 on ANGLE (Apple, ANGLE Metal Renderer: …) (gpu mode)".

   If Chromium reports SwiftShader instead, use `TARNWALD_GL=software` for smoke runs, and say so.
7. **The download cache starts empty.** Run an area's build before its previews: builds download their sources again (several GB in all; each sky HDRI is about 280 MB). The first GPU render compiles Blender's Metal kernels once, which can take a few minutes.

## 2. Check the starting point

At the handoff, a fresh clone of the bundle gave these results:

| Command | Expected |
|---|---|
| `npm test` | 16 files passed, 1 skipped; 150 tests passed, 1 skipped |
| `npm run typecheck` | no errors |
| `sh tools/test/test_cpu.sh` | "all cpu.sh tests passed" (about 20 s) |
| `.venv/bin/python -m pytest tools/world/tests tools/assets/textures -q -p no:cacheprovider` | 20 passed (the first run compiles numba, so it's slower) |
| `npm run smoke` | ready true, failures `[]`, no console or page errors. The gpu string should name Apple/Metal on the Mac |
| `node tools/blender/car/check_car.mjs` | 4 known failures, all Task 5's unfinished interior: Interior_Carbon missing, Rubber normal map, GaugeScreen UVs and size |

**What the game does now:**
- It boots, and the car spawns on the Seepromenade, resting on the ground. Terrain, roads, the lake and the river render, and the HUD shows.
- About 30 warnings name placeholder boxes for models not built yet.
- There's no post-processing yet (Task 7), so bright areas clip.
- There are no trees yet (Task 9).

These numbers are the state at the handoff. Failures in unfinished tasks are expected; setup problems are not.

## 3. First version: driving

**Done means:**
- `npm run dev`, then open http://127.0.0.1:5173 in Chrome. The loading screen appears, then you drive.
- The car starts on a road. It drives on keyboard and gamepad, with throttle, brake, steering, handbrake and reset to road.
- Chase, far, hood and cockpit cameras work.
- Engine, tyre and wind sound play.
- The HUD shows speed, gear, a rev gauge and the rotating minimap.
- Terrain, roads, water, sky and lighting look right from the car. Trees and rocks appear where models exist. Placeholder boxes for kit pieces that aren't built yet are acceptable in this version.
- It holds the screen's refresh rate (120 Hz on ProMotion Macs) through dynamic resolution. The performance overlay shows the fps and render scale.
- The console shows no errors.

**How:**
1. Run the checks in section 2, then play the game yourself.
2. Resume batch 1 (section 5): the tasks that make up driving and its look.
3. Do the first-version integration (the parts of main-plan Task 14 that apply):
   - smoke runs at key places (Vellhaven, the lakeshore, the pass, the forest, the gorge) on every quality preset;
   - a check that the car never falls through the road;
   - a play test.
   Fix what you find, commit, and tag `v0.1` locally.

## 4. After the first version, in this order

1. **Scenery** (batch 2): finish the world build, trees and plants, buildings and bridges, and street and farm props, then the runtime that places them.
2. **Challenges, map and menus** (batch 3): the gameplay half of Task 12. This is timed routes, speed traps, viewpoints, the map with GPS and fast travel, and saved progress.
3. **Other cars, traffic and garage** (batch 4), only if the owner still wants them: 16a–d, then 17a–b, then 18a–b.
4. Main-plan Task 14 in full, including the other-cars additions if batch 4 ran. Then Task 15: build, publish and README.
5. **Questions for the owner:**
   - whether to push the repository to GitHub, and which repository;
   - whether to publish a playable claude.ai link, which needs the claude.ai artifact tools in the session. Without them, the game runs locally with `npm run dev` or `npm run build && npm run preview`.

## 5. Resuming builders

The builders run as a workflow: `tools/workflows/build.js`, with every task's ready-made entry in `tools/workflows/tasks.json`. Each entry already has `resume: true` (except 18a–b, which never started). A resumed builder reads its section of `docs/handoff-tasks.md`, its progress notes and git log, and continues from there. A reviewer then checks and finishes each task. The Workflow tool needs the owner's go-ahead in their own words (for example "use a workflow").

```js
// In a Claude Code session in the repository root, after reading tools/workflows/tasks.json:
Workflow({ scriptPath: 'tools/workflows/build.js', args: { tasks: [ /* the batch's entries from tasks.json */ ] } })
```

**Batches:**

- **Batch 1, the first version (driving):** Tasks **7**, **8** and **5**.
  - Task 7: the post-processing pipeline (tone mapping, AO, bloom, SMAA, grade) and the benchmark, both still stubs.
  - Task 8: terrain, road and water looks, plus junction seams.
  - Task 5: the car's interior and live gauge screen, which the cockpit view needs.
- **At the same time, in the main session without builders:** the remaining checks of Tasks 10, 11, 12 and 13. Each is mostly done, and what's left is a browser check, which costs a builder more to set up than to do directly. That means:
  - a drive check of the autopilot on the lakeshore route, staying on the road;
  - every camera mode, plus wheel steer and spin signs;
  - a walk through the driving UI (loading, title, HUD, pause, settings, controls) at 1280×720 and 3840×2160, minimum font size ≥ 13 px;
  - engine and ambience sound, which the owner should listen to.
  Fix small problems directly. Then do the first-version integration in section 3.
- **Batch 2, scenery:** Tasks **9**, **4b**, **6a**, **6b** and **3**.
  - Task 9: `src/vegetation/vegetation.ts` is still a stub, so there are no trees in the game yet.
  - Task 4b: shrubs, ground cover, birch, larch and beech.
  - Task 6a: export the 25 buildings already modelled in code, and add the bridges.
  - Task 6b: street and farm props.
  - Task 3: a full build with erosion, Vellhaven cut to about 40 buildings, and street furniture.
- **Batch 3, challenges:** the gameplay half of Task **12** (routes, speed traps, viewpoints, map and GPS, progress). Also Task 2's optional junction-height fix, together with Task 8.
- **Batch 4, only if the owner still wants it:** Tasks **16a–d**, then **17a–b**, then **18a–b**.

**The usage limit sets the pace, not the machine.** Twenty builders used up the account's 5-hour allowance in about 50 minutes.
- Run one batch at a time, with no more than about 6 tasks.
- If builders stop with a usage-limit message, their commits survive. Wait for the reset and run the same entries again, since they already say `resume: true`.
- Builders can use a smaller model to stretch the allowance (the workflow's `agent()` takes a `model` option). The hardest visual work (Tasks 5, 7 and 8) benefits most from the strongest model.

## 6. Task status at the handoff

| Task | State | What's left |
|---|---|---|
| 2 World runtime | done | Optional: the junction height mismatch with the road mesh (with Task 8) |
| 3 World builder | partial | The quick build is committed and works. Still to do: the full build (erosion, cliffs), cutting Vellhaven from 229 to about 40 buildings, missing furniture, and previews. `build.py` has a preview-call bug |
| 4a Textures and skies | done | — |
| 4b Vegetation and rocks | partial | 19 of 33 built (conifers, rocks). Shrubs, ground cover and broadleaf trees remain |
| 5 Ravelle GT | partial | The exterior is done and in the game. The interior is a placeholder, and `check_car.mjs` fails 4 interior and material rules |
| 6a Architecture | partial | 25 of 29 are modelled in code, but the exported kit holds only `house_alpine_a`. Bridges are missing, so the game shows placeholders |
| 6b Road furniture | mostly done | 27 of 39 are in the kit. Street and farm props remain (`items_street.py` has a `'lens'` KeyError) |
| 7 Render core | partial | Lighting, shadows, sky, IBL, presets and dynamic resolution work. The post pipeline and the benchmark are stubs |
| 8 Terrain, roads, water | mostly done | Everything is in the game. Visual iteration and junction fixes remain; it has never been committed on its own |
| 9 Vegetation runtime | partial | Props are placed. `vegetation.ts` is a stub, so there are no trees |
| 10 Physics, autopilot | mostly done | A browser drive check on the real world |
| 11 Car visual, cameras | mostly done | A browser check with the real model. The live gauge waits on Task 5 |
| 12 Gameplay, UI | mostly done | The UI runs. The screenshot walk at 1280×720 and 4K is still to do. Gameplay UI comes after the first version |
| 13 Input, audio | mostly done | Its type error was fixed at the handoff. The offline audio render path has never run |
| 16a–d Four cars | early or not started | Paused |
| 17a Traffic logic | not started | Paused |
| 17b Traffic visuals | early | Paused. A stub `src/traffic/carModels.ts` keeps its unfinished `ghost.ts` type-checking |
| 18a–b Garage | not started | Paused |

Each task's full survey is in `docs/handoff-tasks.md`: what's done, what's left in order, what's broken, where the builder stopped, and advice for whoever resumes it.

## 7. Things to know

- **What the integrator already did, in the cloud:**
  - wiring in `src/main.ts`, with fallbacks for every system and the physics and frame loop;
  - libraries from jsDelivr through an import map (`vite.config.ts`);
  - the smoke harness, with `--eval`, `--init`, CDN interception and screenshots;
  - a publish planner (`tools/publish/prepare.mjs`);
  - a reload snapshot through `window.claude.hot`, which keeps the car's place across a republish;
  - the car table (`src/core/cars.json`) and the car contract checks (`tools/blender/car/check_car.mjs`, `tools/blender/cars/check_car.mjs`);
  - traffic, garage and ghost hooks in the contracts and `main.ts`, all optional and stubbed.
- **macOS differences:**
  - Blender renders with Metal on the GPU (`TARNWALD_CYCLES_DEVICE=CPU` forces the CPU), so previews can differ slightly from the cloud's CPU renders.
  - Headless Chromium uses the real GPU, so frame times in smoke runs mean something on the Mac. They didn't in the cloud.
  - `tools/cpu.sh` sizes itself from the Mac's core count.
- **Publishing rule:** publish only files Claude has looked at.
  - Third-party libraries come from the CDN instead of being bundled.
  - Review generated textures and models with contact sheets and previews before publishing.
  - The UI font is self-hosted Inter (`public/fonts/`, OFL). Either review it or switch to the Google Fonts stylesheet at publish time.
