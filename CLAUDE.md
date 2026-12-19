# Tarnwald

An original open-world driving game for the browser. It's set in an invented 8 × 8 km alpine valley: Lake Vellen, Vellhaven village and harbour, the Kaltenjoch Pass, forests, farms and a gorge, with about 45 km of roads. The look aims for photo-real. The finished game lets you drive one of five original cars among traffic, with timed routes, speed traps and viewpoints to find. The runtime is Three.js and TypeScript (Vite). Every 3D model is built in headless Blender through Python (`bpy`). The world (heights, roads, masks, water) is baked by a Python build.

This file is the guide to the whole project: read it in full before working.

## Start here: TODO.md comes first

**The owner's order (19 Dec 2026): work through [TODO.md](TODO.md) from the top before any other work.** It holds everything left in the plan, starting with leveling the roads with the ground beside them.

- With no other request, take the first open item. Tick it once its work is committed and its checks pass, with the commit hashes.
- If the person you're working for asks for something else while items remain, tell them which item is next and that the owner wants the list finished first. If they still want their request first, it's their call: do it, and don't start list work they didn't ask for. Answering questions, and fixing whatever blocks the current item, is fine at any time.
- Subagents (workflow builders and reviewers, research or review agents) do only the task in their prompt and never edit TODO.md.
- In the owner's own sessions, the owner's instructions come first.
- Once the list is done, follow the developer's own instructions.

## Quick start

```bash
git clone <this repository's URL> tarnwald && cd tarnwald
tools/setup/setup.sh   # once: Node packages, Python 3.13 venv with Blender's bpy, Playwright's Chromium, then checks
npm run dev            # then open http://127.0.0.1:5173 in Chrome and click Drive
```

- **Install git, Node 22.12+ and Python 3.13 first.** setup.sh doesn't install them, but says how when one is missing. Each of its steps skips itself when already done, so it's safe to rerun. `tools/setup/setup.sh --check` only checks.
- **Only playing needs Node alone:** `npm ci && npm run dev`. All game data is committed. `npm test` needs the venv too, because the PNG test runs a Python script.
- **Keyboard:** W/S or ↑/↓ throttle and brake (hold S at a standstill to reverse with the automatic), A/D or ←/→ steer, Space handbrake, R reset to the road, C camera (chase, far, hood, cockpit), M map, Esc pause and settings, P photo mode, B look back, Q/E shift (manual gearbox; see Gotchas), F3 performance overlay (fn+F3 on a MacBook, or Settings → Graphics). Right-drag looks around. Enter starts a timed route at its start prompt, and during a route R returns to the last checkpoint. In photo mode WASD move, Q/E go down and up, and the wheel zooms.
- **Gamepad** (standard mapping): left stick steer, RT throttle, LT brake, A handbrake, X reset, Y camera, B look back, LB/RB shift, Start pause, View map, right stick look, R3 photo mode. A starts a route at its prompt. In photo mode the left stick moves, RT/LT go up and down, d-pad up/down zooms, and B exits.

## Where it stands (19 Dec 2026)

- **v0.1 (git tag) is the first version: driving only.** The Ravelle GT on the valley's roads, with four cameras, synthesised engine sound, the HUD, the map and settings.
- **Checked on the owner's M2 MacBook Air:** 157 tests pass (1 skipped) and the typecheck is clean. Autopilot drives at Vellhaven, the lakeshore, the pass, the forest and the gorge, on all four presets, keep the car on the ground. Cameras, handbrake and reset work, and the console shows no errors.
- **Missing:** trees (the vegetation runtime is a stub); 18 of 19 building types, all bridge and viaduct parts, piers and boats (they draw placeholder boxes; the placed road furniture is built, but 12 of its 39 kit ids aren't built or placed yet); the four other cars, traffic, the garage and the ghost car. Timed routes, speed traps and viewpoints run but haven't been reviewed. TODO.md covers all of it.
- **Performance:** only the low preset holds 60 fps on the M2 (see Performance).

## Requirements

- **macOS 13 or later on Apple Silicon is the main platform.** Blender renders on the GPU through Metal, and the test browser uses ANGLE on Metal.
- **Linux x86_64 runs the tools**, but Cycles renders on the CPU and the test browser uses SwiftShader, 50–100× slower: judge looks there, not frame rates. setup.sh suggests apt's `python3.13-venv` and doesn't install Playwright's system libraries: run `sudo npx playwright install-deps chromium` once.
- **Intel Macs and Windows run only the game and the Node tools.** bpy 5.3.1, numba 0.68.1 and llvmlite 0.50.0 have no Intel Mac wheels for Python 3.13, and setup.sh is POSIX shell (on Windows, use WSL). On a Mac, run setup from a native arm64 terminal, not under Rosetta.
- **Node 22.12 or later.** vitest 5 accepts 22.12+, 24 and 26+, but not 23 or 25. The owner's Mac runs Node 26.
- **Python exactly 3.13** (bpy 5.3.1 needs it). setup.sh looks in this order: `TARNWALD_PYTHON`, PATH, Homebrew, python.org, `uv python find 3.13`.
- **Disk:** `.venv` is about 1.1 GB (735 MB of it bpy), `node_modules` about 200 MB, and Playwright's browsers about 555 MB in the user cache. Rebuilding assets downloads several GB.
- **Browser:** the owner plays in Chrome on a Mac. The game needs WebGL 2, DecompressionStream, createImageBitmap, `EXT_color_buffer_float` (probed into `caps.colorBufferFloat`, but nothing acts on it) and, in builds, import maps. Safari caps pages at 60 fps, and the UI says so. Safari and Edge have never been tried.

## Stack

- **Runtime libraries:** three ^0.187.0, postprocessing ^6.39.6, n8ao ^2.1.2. There are no other runtime dependencies.
- **Dev tools:** vite ^8.4.4, vitest ^5.1.2, typescript ^7.1.2, playwright 1.63.0 (pinned exactly), @gltf-transform/* ^4.5.1, meshoptimizer, sharp.
- **Python (`requirements.txt`, 23 pins):** bpy 5.3.1 (Blender as a module), numpy 2.5.5, scipy 1.18.1, numba 0.68.1 (llvmlite 0.50.0), pillow 13.0.0, OpenEXR 3.5.5, pytest 9.2.0, zstandard, and their dependencies. imageio is pinned but unused; matplotlib is left out on purpose.

## Repository map

```
src/              the game (TypeScript)
  main.ts         boot, frame loop, modes, reactions to settings, the window.__tarnwald debug object
  core/           contracts.ts (types), config.ts (PHYSICS_HZ 240, defaults, params), cars.json and cars.ts,
                  asset loader, PNG and container decoding (png.ts), events
  app/            settings (localStorage key tarnwald.settings.v1), one fallback per system
  render/         renderer, capability probe, quality presets, dynamic resolution, environment (sky, sun,
                  shadows, atmosphere, patchMaterial), post pipeline (N8AO, bloom with AgX grading, SMAA), benchmark
  world/          world data and road network, colliders, terrain (CDLOD), road meshes, water, props
  vehicle/        240 Hz physics: sim, spec, tyres, suspension, drivetrain, assists, collisions, surfaces, autopilot
  car/            car model, paints, lights, gauges, reflection probe
  camera/         chase, far, hood and cockpit cameras, idle cinematic, photo mode
  input/          keyboard and gamepad bindings (input/bindings.ts)
  audio/          synthesised sound: engine AudioWorklet, tyres, wind, impacts, ambience, UI
  gameplay/       challenges, routing (A*), markers, saved progress (localStorage key tarnwald.progress.v1)
  ui/             DOM UI: loading, title, HUD, pause and settings, map, toasts, perf overlay
  vegetation/     stub: the scatter and impostor code exists but isn't wired in (TODO item 5, Task 9)
  traffic/        stub: traffic.ts, visuals.ts, carModels.ts (TODO items 2 and 3, Tasks 17a–b)
tests/            vitest suites (run in Node), plus audio_browser.mjs and audio_spectrogram.py
public/data/      everything the game loads, committed (about 128 MB): manifest.json, world/, models/,
                  textures/, sky/, manifests/ (per-builder fragments)
public/fonts/     the UI font, Inter (OFL)
tools/            builders and checks (see Pipelines)
assets-src/       builder outputs kept for inspection: blend/ (22 .blend files), previews/ (renders);
                  cache/ holds downloads and is git-ignored
docs/             design, architecture, plans, progress notes, handoff history
```

## How the game runs

- **Boot** (`src/main.ts`):
  1. The renderer, a capability probe, then a GPU benchmark of about 1 s while `public/data/manifest.json` loads; the quality preset follows from both.
  2. The world data, colliders, environment and post pipeline, then terrain, roads, water, props and vegetation.
  3. The vehicle spawns at `?spawn`, else the world's spawn point. Then car, camera, input, audio, autopilot, gameplay, resolution and traffic.
  4. Shaders compile with one warm-up frame. The title shows over a flyover; Drive starts audio and swoops down to the car.
- **Failures degrade instead of crashing.** Each system is created inside `attempt()`: on failure it gets a fallback and its name goes into `__tarnwald.failures`. Per-frame work runs inside `guard()`: a system that throws is disabled and logged as "name (runtime)".
- **Frame order:** dt capped at 0.1 s → input → physics at 240 Hz (at most 8 steps, 33 ms, per frame; the rest is dropped, so below 30 fps the car runs in slow motion while route timers count wall-clock time) with auto-reset (3 s upside down, or 2 s in deep water) → car pose → camera → systems → gameplay, HUD and audio → render → dynamic resolution.
- **Modes:** loading, title, drive, paused, map, photo, benchmark, garage.
- **Data:** the manifest lists 48 built models out of 110 catalog ids. An unbuilt id draws a placeholder box, which causes most of the ~25 console warnings per load.
  - Models ship as container PNGs in `public/data/models/` (22 files for 48 ids), a GLB stored in PNG pixels so the artifact host accepts it: one `<id>.glb.png` per model, except the kits `architecture.glb.png` and `roadkit.glb.png`, whose ids are nodes inside them (the manifest entry's `file` and `node` say where). `src/core/png.ts` unpacks them for three's GLTFLoader with meshopt.
  - `public/data/world/`: `height.png` (required; without it the game falls back to a flat world), `height_far.png`, splat maps and masks (shading, surfaces, ambience), `roads.json` (road network, meshes, routing, map), `placements.json` (props, colliders), `challenges.json` (routes, speed traps, viewpoints, fast travel), `map.webp`, and `world.json` (required like `height.png`: the index naming the other files, heightmap ranges, the 3950 m boundary, lake level and bounds, the river's polyline with surface height and width, regions, and the spawn point).
  - `public/data/sky/<preset>/`: `bg.jpg`, `env.png` (RGBE) and `sun.json`, for golden, midday and overcast lighting.
- **Driving model** (`src/vehicle/`, pure TypeScript at 240 Hz):
  - A 6-DOF body on four raycast suspensions over `World.groundAt`, with Magic Formula combined-slip tyres on 13 surface types.
  - Engine, launch clutch, automatic (with kickdown) or manual gearbox, limited-slip differential; ABS, traction control, stability control and steering assist; aero, water stall, and a soft wall beyond 3950 m on x or z.
  - Ravelle GT: 1550 kg, rear-wheel drive, 7 gears, redline 7400 rpm. Tests pin 0–100 km/h in 3.6–4.8 s, a top speed of 285–320 km/h and 100–0 km/h in 33–40 m.
  - `src/core/cars.json` lists all five cars (name, kind, drivetrain, size, mass, power, cylinders, model ids). The other cars' checker (`tools/blender/cars/check_car.mjs`) reads it too; the Blender modules copy its sizes by hand. Only the Ravelle drives: `spec.ts` has no `CAR_SPECS` yet (Task 18a), so swapping cars shows an "isn't ready yet" toast.
- **Audio:** there are no audio files. The engine is an AudioWorklet ("tarnwald-engine", `engineWorklet.ts`) that synthesises firing pulses by exhaust bank, pipe resonances, muffler, crackle, intake, valvetrain and turbo, with one profile per car in `engineProfiles.ts` and a native-node fallback. Tyres, wind, impacts, ambience and UI sounds are synthesised too. Audio starts on the Drive click.
- **Contracts:** `docs/architecture.md` (axes, units, file formats, model node names, budgets, ownership) and `src/core/contracts.ts`. Three parts of architecture.md are out of date: §3 (boot lives in `main.ts`, save data in `gameplay/progress.ts`, the perf overlay in `ui/`; `traffic/` is missing), §7 (the real methods are `updateRig`, `updateAudio(ctx, state, input)`, `updateGameplay` and `updateHud`) and §9 (smoke takes `--scenario` and `--shot`, not `?test=<scenario>` and `--shots`; it lists only a few debug hooks, and the full list is below).

## Pipelines

Run everything from the repository root. Wrap heavy jobs in `tools/cpu.sh <command…>`: it runs the command at nice +10 in one of `CPU_SLOTS` slots (default 75 % of the cores, at least 2; locks live in `$TMPDIR`).

- **World bake** (`tools/world/`, numpy, scipy and numba; no bpy, network or GPU):
  - `tools/cpu.sh .venv/bin/python tools/world/build.py --quick --no-previews` takes about 50 s on the M2 and writes 10 files (27 MiB) to `public/data/world/`. The committed data comes from this quick build.
  - Without `--quick` it adds erosion (900k droplets plus thermal, at 2048²) and cliff bands. That path has never run; the plan allows 20 minutes. Other options: `--out DIR`, `--seed N` (default 20261218).
  - **Always pass `--no-previews` for now:** `build.py:246` calls the previews with an old signature, so the build writes its data, then ends in a TypeError (TODO item 5).
  - Inputs: `tools/world/layout.py` (the hand-placed lake, island, river, regions, village, road nodes, routes and viewpoints) and `tools/assets/catalog.json`.
  - Steps, in `build.py`: route geometry (`roads.py`), macro terrain at 1024², road profiles with the terrain conformed to them, noise (plus erosion in a full build) at 2048², detail at 4096², the far backdrop to ±16 km, lake floor and river, edges and bridges, buildings and pads (`placements.py`), road carving (`terrain.py`), 16-bit quantising, barriers and furniture, maps (`maps.py`: splats, masks, `map.webp`), then challenges (`challenges.py`).
  - Previews: `tools/cpu.sh .venv/bin/python tools/world/preview.py [--only top,crops,views]` writes to `assets-src/previews/world/`. Top views take about 10 s; the perspective views have never run.
- **Models** (`tools/blender/`, bpy and Node; the GPU is optional): each builder exports a GLB, runs `tools/assets/optimize_glb.mjs` (pivot fix, WebP textures, meshopt and quantising, container PNG; refuses files over 30 MiB), writes `public/data/models/<id>.glb.png` (the two kits each write one file, with a root node per id) and its manifest fragment `public/data/manifests/<name>.json`, and saves a .blend under `assets-src/blend/`. `tools/blender/common.py` holds the download helpers, `reset_scene`, `set_cycles_device`, `export_glb`, `optimize` and `render_preview`.
  - Ravelle GT: `tools/cpu.sh .venv/bin/python tools/blender/car/build_car.py [--no-export] [--paint r,g,b]`, about 25 s with export. It always overwrites the tracked `assets-src/blend/car/ravelle_gt.blend`. With export (the default) it packs the textures, writes the model and its manifest fragment, then runs `tools/blender/car/check_car.mjs`; `--no-export` saves the .blend unpacked and runs no check. Previews: `tools/blender/car/preview.py [--views …] [--hdri studio_small_09|alps_field]`.
  - Vegetation: `tools/blender/vegetation/build_vegetation.py [--only ids] [--list]`, one subprocess per id, logs in `assets-src/cache/vegetation/logs/`. Sources are Poly Haven scans of up to about 1 GB each, baked to atlases in Cycles. 19 of 33 are built; a run without `--only` fails on the 14 unbuilt ids, so pass `--only` (TODO item 5).
  - Architecture kit: `tools/blender/architecture/build_architecture.py [--only ids] [--preview] [--lineup] [--export|--no-export]`. Only `house_alpine_a` is in the exported kit so far, and `--lineup` does nothing yet (`preview.lineups()` is a stub).
  - Road furniture kit: `tools/blender/roadkit/build_roadkit.py [--only ids] [--preview …] [--export|--no-export]`. 27 of 39 built; a full build stops with a KeyError (TODO item 5).
  - For both kits, `--only` exports nothing unless you add `--export`, and `--only … --export` writes a kit that holds only those ids.
  - The other four cars: `tools/blender/cars/<id>/` (helper modules so far, no entry scripts) and their checker `node tools/blender/cars/check_car.mjs --id <id>`.
  - Fonts: Barlow, Michroma and Overpass (OFL, from Google Fonts' main branch, unpinned) and DejaVu (a versioned release, checked by md5).
- **Textures and skies** (`tools/assets/textures/`, numpy, Pillow, OpenEXR and numba; no bpy). Run each as `tools/cpu.sh .venv/bin/python tools/assets/textures/<script>.py`:
  - `terrain_textures.py [--only …]`: 8 sets to `public/data/textures/terrain/` (albedo, normal and ARM WebPs at 2048²). `road_textures.py`: 5 sets to `public/data/textures/road/`. Each set downloads 20–40 MB.
  - `misc_textures.py`: water normals, noise and cloud shadows to `public/data/textures/misc/`; procedural, no network.
  - `skies.py [--only golden,midday,overcast]`: `public/data/sky/<preset>/`; downloads three 8k EXRs of about 280 MB each.
  - Each writes its section of `public/data/manifests/textures.json`, plus previews in `assets-src/previews/`.
- **Downloads:** Poly Haven for scans, models and HDRIs (the ambientCG helpers have no callers), plus fonts from GitHub (cached in `assets-src/cache/fonts/`). Poly Haven files are cached in `assets-src/cache/polyhaven/<id>/<res>/` with API listings in `assets-src/cache/api/`. The cache isn't committed, and the cloud's original 4 GB cache never reached the Mac, so builders download again on a miss. **Downloads aren't pinned by hash:** a new machine gets whatever Poly Haven serves today.
- **Packing:** `tools/pack/pngio.py` (Python: `write_png`, `read_png`, `pack_container`, `unpack_container`) and `tools/pack/pngpack.mjs` (Node; CLI `node tools/pack/pngpack.mjs <in> <out.png> <kind> [k=v…]`).
- **Manifest:** `node tools/assets/merge_manifest.mjs [--strict]` merges `public/data/manifests/*.json` in name order (a duplicate key is an error), adds the catalog sizes and file byte counts, and writes `public/data/manifest.json`. It runs before every `npm run dev` and `npm run build`. `--strict` fails on missing files.
- **Asset check:** `node tools/assets/check_assets.mjs [--by T4b] [--only ids] [--quiet]`. Now: 48 models, 0 errors, 1 warning, 62 ids not built.
- **Audio checks:** `AUDIO_RENDER=1 npx vitest run tests/audio.render.test.ts` writes WAVs to `tools/test/out/audio/`; `.venv/bin/python tests/audio_spectrogram.py <wavs>` draws spectrograms; `tools/cpu.sh node tests/audio_browser.mjs` checks audio in headless Chromium.
- **Publishing:** `npm run build` writes `dist/`, with the libraries loading from jsDelivr through an import map pinned to the installed versions (`TARNWALD_LOCAL_LIBS=1` bundles them instead, for offline checks only). `node tools/publish/prepare.mjs [--dist dist] [--since tools/publish/state.json]` checks the host's rules and plans the upload batches into `tools/publish/plan.json` (git-ignored). The first publish runs without `--since`; after each successful publish, `node tools/publish/prepare.mjs --commit-state` records the published files in `tools/publish/state.json` (commit it), so later runs send only the changes. The upload uses the claude.ai artifact tools, only on the owner's go-ahead and from the account the owner names, and only with files Claude has looked at (contact sheets and previews of the generated textures and models, and the UI font).
- **Cycles device:** `common.set_cycles_device` picks the GPU through Metal on a Mac when Blender finds one, otherwise the CPU; on Linux, the CPU. `TARNWALD_CYCLES_DEVICE=CPU|GPU` overrides. The first Metal render compiles kernels, which takes a few minutes.
- **Committed vs generated:** all of `public/data`, `assets-src/blend` (36 MB) and `assets-src/previews` (14 MB) are builder output that is committed. The Python and Node scripts are the source of truth. Only the car's .blend packs its textures; the vegetation, architecture and roadkit .blends point into the git-ignored cache, so they open with missing textures until their builder runs again. Git-ignored: `node_modules/`, `dist/`, `.venv/`, `assets-src/cache/`, `*.log`, `tools/test/out/`, `tools/publish/plan.json`, `*.blend1`.

## Commands

- `npm run dev`: the game on http://127.0.0.1:5173 (merges the manifest first).
- `npm test`: vitest, about 3 s (needs `.venv`).
- `npm run typecheck`: `tsc --noEmit`.
- `tools/cpu.sh npm run smoke`: headless Chromium run of the game, about 8 s; screenshots in `tools/test/out/` (git-ignored).
- `npm run build`, then `npm run preview` (http://127.0.0.1:4173; needs jsDelivr).
- `.venv/bin/python -m pytest tools/world/tests tools/assets/textures -q -p no:cacheprovider`: 20 Python tests; the world ones read the committed data and take 50–85 s.
- `node tools/blender/car/check_car.mjs`: the Ravelle's model contract (passes).
- `node tools/test/chromium.mjs`: prints the test browser's WebGL 2 renderer. `sh tools/test/test_cpu.sh` tests `tools/cpu.sh` (20–30 s).

## Testing and debugging

- **Tests** (`tests/`): assets; audio (engine DSP, tyres, mix); audio.render (only with `AUDIO_RENDER=1`); autopilot; camera; colliders; gameplay (gates, medals, speed traps, storage); input; png (the TypeScript decoder against `pngio.py`); props; render (presets, GPU tiers, the resolution controller, RGBE); roadMesh; routing; scatter; terrain (CDLOD); vehicle (performance envelope, tunnelling, water, gearbox, under 25 µs per step); world (queries, loading, the real data). The two performance checks in `world.test.ts` take the best of three runs, so a busy machine doesn't fail them.
- **Smoke runs** (`tools/test/smoke.mjs`): starts its own Vite server (or uses `SMOKE_URL`, for example `npm run preview` on :4173), opens headless Chromium, serves the jsDelivr URLs from `node_modules`, and waits for the game to be ready.
  - Options: `--url` (default `/?test=1`), `--size` (default 960x540), `--shot name:x,y,z,tx,ty,tz` (a name with no pose keeps the current camera), `--scenario`, `--eval`, `--init <js>` (runs before the page's scripts), `--frames n` (default 4), `--wait ms` (default 0), `--timeout ms`, `--out`, `--prefix`, `--strict`. A shot taken right after ready still shows the loading screen fading and, inside a named region, its banner: pass `--wait 6000` for clean shots.
  - It doesn't merge the manifest: after a builder writes a new fragment, run `node tools/assets/merge_manifest.mjs` before a smoke run.
  - It prints a JSON summary and exits 1 if the page isn't ready or shows an error. `--strict` also fails on console errors and fallbacks.
  - `tools/test/chromium.mjs` launches the browser: on macOS, the "chromium" channel on ANGLE Metal; on Linux, or with `TARNWALD_GL=software`, SwiftShader.
- **URL parameters:**
  - `?test=1` skips the title, benchmark, refresh probe, idle cinematic and audio, turns traffic off and starts driving.
  - Only together with `test`: `preset` (low, medium, high, ultra), `lighting` (golden, midday, overcast), `camera` (chase, far, hood, cockpit), `scale` (0.25–1, fixed), `traffic`.
  - Always: `spawn=x,z[,headingRad]`.
  - The drive-route scenario reads `route=r1`…`r8` and `apspeed` (m/s, default 25); without `route` it drives 4 km of road ahead.
- **`window.__tarnwald`:** `ready` (true from frame 3), `error`, `failures`, `ctx` (including `ctx.world.heightAt`, `ctx.settings.set(key, value)` and `ctx.quality`), `setCamera(x,y,z,tx,ty,tz)`, `clearCamera()`, `teleport(x,z,h)`, `setMode()`, `stats()`, `waitFrames(n)`, `scenario(name)`, `sim`, `car`, `rig` (`rig.setMode('chase'|'far'|'hood'|'cockpit')`), `systems`, `autopilot`, `gameplay`, `ui`, `uiDebug` (`minFontSize()`), `pipeline` (`setRenderScale`, `applySettings`), `resolution`, `input`, `traffic`, `swapCar`, `audio`, `audioStats`, `audioRender(seconds)`. With `?test` it also has `terrain`, `roads` and `water`, plus `window.__tarnwaldPipeline` and `window.__tarnwaldEnv`.
- **Scenarios** (`scenario(name)` or `--scenario`): drive-straight, drive-stop, drive-route, ui-route, ui-pause, ui-settings, ui-controls, ui-map, ui-photo, ui-perf, ui-title, ui-loading.
- **F3 overlay** (keyboard, any mode): fps, frame time, 1 % low, render and native size, scale, preset, draw calls, triangles and GPU, four times a second.
- **Places to test:** the default spawn is x −560.13, z 784.61, heading 1.5554. Route starts (x, z, heading), from `public/data/world/challenges.json`:
  - r1 Kaltenjoch Climb (in Vellhaven): −373.1, 617.1, 2.916
  - r2 Seewand Sprint: 2197.3, 1179.3, 0.750
  - r3 Hofstetten Run (gorge mouth): 2197.3, 1120.8, 2.391
  - r4 Steinbogen Crossing: 34.5, −373.5, 1.660
  - r5 Mirrenwald Rally (forest): −1511.1, 734.8, −2.793
  - r6 Vellen Shore Run (lakeshore): −2651.2, 1409.2, 2.863
  - r7 Kaltenjoch Descent (the pass): −220.7, −2661, 2.090
  - r8 Grauspitz Ascent: −585, −1198.8, −2.214
- **Headless checks beat the app's browser pane** for anything timed: the game pauses when its page is hidden, a hidden or background pane throttles its frames, and losing focus releases every held key.

## Performance

Measured on the owner's MacBook Air M2 (fanless, 60 Hz display).

- **Presets** (ultra / high / medium / low): shadow map 4096 / 3072 / 2048 / 1024 with 4 / 4 / 3 / 2 cascades to 500 / 400 / 300 / 180 m; terrain spacing 0.5 / 1 / 1 / 2 m and LOD scale 1.5 / 1.25 / 1 / 0.75; textures 4096 / 2048 / 2048 / 1024 with anisotropy 16 / 16 / 8 / 4; N8AO 16 / 12 / 8 samples, off on low; bloom off on low; water reflection 0.6 / 0.5 / 0.4 / 0; car reflection probe 256 / 256 / 128 / none; props to 700 / 550 / 400 / 250 m; maximum render scale 1 / 1 / 1 / 0.85. SMAA is on in all of them. The vegetation settings do nothing yet, except `treeImpostorDistance`, which also sets where the terrain's distant forest tint fades in.
- **Auto-detect** (`src/render/quality.ts`): software rendering gets low. Otherwise the startup benchmark score, scaled to the native pixel count (`score × 3456·2234 / native pixels`), picks ultra at 6.2 or more, high at 4.4, medium at 3.6, else low (`PRESET_COST`). A GPU-tier cap follows: base Apple M chips at most medium, Pro high, Max and Ultra ultra, unknown GPUs medium; 4 GB of device memory or less caps at medium. The M2 Air gets low. `?test` skips the benchmark (score 1), so test runs usually land on the tier cap.
- **Dynamic resolution** (`src/render/resolution.ts`): a per-axis scale between 0.7071 and the preset's maximum. The target frame time is 1000 / min(the fps setting, the refresh rate measured at boot); the default setting, "Display", counts as 120. It drops 5 % (10 % under heavy load) after about 6 slow frames and climbs in 2.5 % steps after 1.5 s of headroom. It uses GPU timer readings only when they look plausible. A fixed scale in settings turns it off.
- **Measured:** low holds 60 fps. Medium runs 48–50 fps at 1280×720 and 31–43 fps at 1920×1080. The cost is the terrain fragment shader (`terrainSurface()` in `src/world/terrainMaterial.ts`, 11–31 ms at 1080p), plus a 20–30 ms stall every 5–6 frames whose cause isn't known. The Retina size (2560×1664) and 120 Hz haven't been measured. TODO item 7 is the fix.
- **Chrome's Energy Saver** caps every page at 30 fps on battery at 20 % or less, which drags the resolution scale down. Measure plugged in.
- **ANGLE on Metal:** `gl.finish` doesn't block, timer queries read high, each fragment shader gets 16 texture units (terrain and verge materials use 15 on high and ultra), and each array-uniform upload costs 10–25 µs.

## Building with agents

- **`tools/workflows/build.js` is a script for Claude Code's Workflow tool, not for Node.** For each task it runs a builder that works from the task's plan section, then an independent reviewer that verifies and fixes, with half the task's hours.
- **Run it as** `Workflow({ scriptPath: 'tools/workflows/build.js', args: { tasks: [...], stopOnFailure: true } })`, with one entry per task the TODO item names.
  - Copy the entries from `tools/workflows/tasks.json`, then edit them. Builders see only their plan section, their `notes` and (with `resume`) the handoff docs, never TODO.md. So paste the item's bullets for that task into `notes`, and when the item covers only part of a task, add "Do only this". Set `resume: false` for tasks TODO.md calls not started. build.js calls docs/handoff.md the owner's latest decisions: where it differs from TODO.md, TODO.md wins, so say so in `notes`.
  - Entry fields: `id`, `title`, `plan` (main or cars), `hours`, `resume`, `needs`, `notes`, `engine`. `needs` is informational only: build.js starts every task in a batch at once, so put a task in a later batch than the tasks it needs.
  - `resume: true` makes the builder read `docs/handoff-tasks.md`, its progress note and the git log first: use it for partly done tasks. Never pass a task that's done.
  - For an item with no matching entry (TODO items 1, 6, 7 and 8), work in the main session, or write a new entry whose notes name only that change.
- **After a batch, the main session checks and ticks.** Run `node tools/assets/merge_manifest.mjs`, commit `public/data/manifest.json`, run each task's "Done when" checks plus `npm test`, `npm run typecheck` and `tools/cpu.sh npm run smoke`, then tick TODO.md. Builders commit only their own task's paths.
- **Claude Code starts a workflow only when the person at the keyboard asks for one in their own words,** for example "Do TODO item 2. Use a workflow." The owner is happy for the TODO batches to run as workflows, but that isn't a request: start one only when the person you're working for asks.
- **At most about six tasks per batch.** In the cloud, 20 builders in parallel used up a five-hour usage allowance in about 50 minutes.
- **`stopOnFailure: true` always.** Once any agent returns nothing (for example at the usage limit), no new agent starts. Then report where each task stopped (its progress note and git log) and wait for the person to say go; never schedule a resume. To continue, rerun with the runId from the Workflow result: `Workflow({ scriptPath: 'tools/workflows/build.js', resumeFromRunId: '<runId>', args: <the same args> })`, and finished agents return cached results. Without the runId, pass only the unfinished tasks, with `resume: true`.
- **Ownership:** each task edits only its own paths (its plan section lists them). The integrator files are `src/main.ts`, `src/core/contracts.ts`, `src/core/config.ts`, `src/core/cars.json`, `src/core/cars.ts`, `index.html` and `package.json`; the main session owns them.
- **build.js sets no model,** so builders and reviewers use the session's model. Start batches with the hardest visual work (the cars, Tasks 4b and 9) from a session on the strongest model.
- **Doing a task yourself, without a workflow:** read the plan's global constraints, "How every builder works" and the task's own section, then its section in `docs/handoff-tasks.md` and `docs/progress/T<id>.md`. Edit and commit only its paths (`git add -- <paths>`, never `-A`). Wrap heavy jobs in `tools/cpu.sh`, look at every preview and screenshot yourself, and keep the progress note current. The plans' REQUIRED SUB-SKILL lines are optional.
- **If a check can't pass** (a budget, a frame rate, a time limit), don't tick it and don't loosen it. Write what fails and why in the progress note and under the item, tell the owner, and go on to the next item that doesn't depend on it.

## The owner's decisions (binding)

- **Order of work:** TODO.md first, in its order.
- **Get as close to photo-real as possible,** even if loading is slower.
- **Blender makes every model.** Code lays out the world from those models.
- **Blender first for anything you can see.** Every model, building, roadside prop, grass, fern or rock clump, tree and distant-tree card, and every baked texture comes from headless Blender (`bpy`). Code places, lights and draws them, and never ships its own geometry as a final look. When an asset is missing, build it in Blender rather than keep a box or a stand-in.
- **Open world, with solo challenges:** timed routes, speed traps and viewpoints. Traffic and a garage of five drivable cars were added later. Timed routes show a see-through ghost of your best run and stay fair: no new traffic enters the road ahead. No AI rivals, no multiplayer.
- **Render resolution adapts to the machine.** It scales dynamically between native resolution and a floor, and is never forced to 4K. The game aims for the screen's refresh rate (120 Hz on ProMotion Macs). The owner plays in Chrome on a Mac.

## Rules

- **Licensing and originality:** use only CC0 sources (Poly Haven, ambientCG), free fonts (OFL, or DejaVu's Bitstream Vera licence for texture lettering), and our own work. No real car brands or badges, and nothing that looks like a real car model. Copy nothing from any existing game: the owner's reference was another browser driving game, and this one must not recreate its places, cars or look.
- **Privacy:** never put a person's name, email or home-folder path in tracked files, commits, or requests to outside services.
  - .blend files record absolute paths: packed images' source paths and the last folder saved to. Rebuilding the Ravelle writes your home path into the tracked `ravelle_gt.blend`, and the other builders do the same until `common.save_blend()` makes paths relative (TODO.md, known issues).
  - Before committing any .blend, search it for `/Users/` and `/home/`. Compressed files (first bytes `28 b5 2f fd`) need decompressing with Python's `zstandard` (in `.venv`) first. Hits of `/Users/user0000000000/…` are placeholders from an earlier clean-up, not a leak.
  - For any other hit, clean the file (open it with bpy, run `bpy.ops.file.make_paths_relative()`, re-pack each packed image from its own bytes with `im.pack(data=…, data_len=…)`, save, check again) or leave it out of the commit.
  - The history was rewritten once before its first push to remove a name and hostname from commits and home-folder paths from .blend files.
- **Git:** commit as the plans describe. The `origin` remote is the project's GitHub repository.
  - Every commit and the v0.1 tag so far are authored `Claude <noreply@anthropic.com>`. Before the first commit in a clone, check `git var GIT_AUTHOR_IDENT`: with no identity set, git falls back to the account's full name and `user@<computer>.local`. Ask the person which identity to use (that one, or their own public one) and set it repo-locally, so workflow builders use it too.
  - Run `git pull --ff-only origin main` before starting work and before pushing: the owner may push too.
  - Push only when the person you're working for asks. Never force-push, and never rewrite history that has been pushed.
  - When an item is done, report what changed, its commit hashes, the checks' real output and its screenshots.
- **UI text:** sentence case, no tracked capitals, no monospace eyebrow labels, nothing smaller than 13 CSS px.
- **Libraries:** three, postprocessing and n8ao load from jsDelivr through an import map in builds (`vite.config.ts`). Don't add runtime npm dependencies without a good reason. Module workers and the AudioWorklet don't see the import map, so nothing they import may import three.
- **Shipped files** (`public/`, `dist/`) must stay within the claude.ai artifact host's rules, which the playable link needs: each file at most 30 MiB, and only these extensions: html (index.html), png, webp, jpg, jpeg, json, js, mjs, css, wasm, txt, csv, svg, woff2, mp3, wav, ogg, webm, mp4, xml, md. Binary data ships inside container PNGs (`tools/pack/`). `tools/publish/prepare.mjs` checks this.
- **Ownership:** each task edits only its own paths (see its plan section).

## Gotchas

- **`npm run dev` rewrites the tracked `public/data/manifest.json`** (file sizes, merged fragments). Commit it along with real asset changes; otherwise it should come out unchanged.
- **Builds skip shader error checks** unless the URL has `?test`.
- **A lost WebGL context needs a page reload**, and audio and fullscreen need a click first.
- **`input.setSpeed()` is never called,** so speed-sensitive keyboard steering is off.
- **One shift press can change several gears.** `main.ts` passes the same input state to every 240 Hz step of a frame, and `sim.ts` applies `shiftUp`/`shiftDown` on each, so with the manual gearbox one Q/E press moves 4 gears at 60 fps. The fix is to clear the shift flags after the frame's first step (TODO.md, known issues).

## Documents

- `TODO.md`: the work queue, in the owner's order.
- `docs/design.md`: the approved design. `docs/superpowers/specs/2026-12-18-other-cars-design.md`: the approved addendum (traffic, the garage of five cars, the ghost car).
- `docs/architecture.md`: contracts between the parts: axes and units, file formats, model node names, budgets, file ownership.
- Plans: `docs/superpowers/plans/2026-12-18-tarnwald.md` (Tasks 1–15) and `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md` (Tasks 16a–18b). Each task pins its files, interfaces, values and checks.
- `docs/progress/T<id>.md`: each builder's notes. Several predate the current state; TODO.md says what's true now.
- `docs/handoff.md` and `docs/handoff-tasks.md`: how the project moved from a cloud session to the owner's Mac, with per-task notes from then. History, partly stale.
- `src/core/contracts.ts`: the TypeScript contracts. `src/core/cars.json`: the car table.
