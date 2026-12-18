# Tarnwald

An original open-world driving game for the browser. It's set in an invented 8 × 8 km alpine valley: Lake Vellen, Vellhaven village and harbour, the Kaltenjoch Pass, forests, farms and a gorge, with about 45 km of roads. The look aims for photo-real. You drive one of five original cars among traffic, with timed routes, speed traps and viewpoints to find. The runtime is Three.js and TypeScript (Vite). Every 3D model is built in headless Blender through Python (`bpy`). The world (heights, roads, masks, water) is baked by a Python build.

**Start with `docs/handoff.md`.** It says where every task stands and what to do next. The build was moved here from a cloud session part-way through.

## Documents

- `docs/design.md`: the approved design. `docs/superpowers/specs/2026-12-18-other-cars-design.md` is the approved addendum: traffic, a garage of five cars, and a ghost car.
- `docs/architecture.md`: contracts between the parts: axes and units, file formats, model node names, budgets, file ownership.
- Plans: `docs/superpowers/plans/2026-12-18-tarnwald.md` (Tasks 1–15) and `docs/superpowers/plans/2026-12-18-tarnwald-other-cars.md` (Tasks 16a–18b). Each task pins its files, interfaces, values and checks.
- `docs/progress/T<id>.md`: each builder's notes (done, next, how to run, known issues).
- `src/core/contracts.ts`: the TypeScript contracts. `src/core/cars.json` holds the car table.

## Setup and commands

- One-time setup: `tools/setup/setup.sh`, which installs Node packages, the Python 3.13 venv with Blender's `bpy`, and Playwright's Chromium. `tools/setup/setup.sh --check` verifies the setup.
- Play: `npm run dev`, then open http://127.0.0.1:5173 in Chrome.
- Checks: `npm test`, `npm run typecheck`, `npm run smoke` (headless Chromium run of the game, with screenshots in `tools/test/out/`).
- Build: `npm run build`, then `npm run preview`.
- Python and Blender tools: `.venv/bin/python tools/<area>/<script>.py`, run from the repository root.
- Wrap heavy jobs in `tools/cpu.sh <command…>`: Blender renders and bakes, world builds, big texture batches, smoke runs. It limits how many run at once (`CPU_SLOTS` overrides). On macOS, Blender renders on the GPU through Metal; set `TARNWALD_CYCLES_DEVICE=CPU` to force the CPU.
- Parallel builders: `tools/workflows/build.js`. Ready-made task lists are in `docs/handoff.md`.

## The owner's decisions (binding)

- Get as close to photo-real as possible, even if loading is slower.
- Blender makes every model. Code lays out the world from those models.
- Open world, with solo challenges: timed routes, speed traps and viewpoints. Traffic and a garage of five drivable cars were added later. Timed routes show a see-through ghost of your best run and stay fair: no new traffic enters the road ahead. No AI rivals, no multiplayer.
- Render resolution adapts to the machine. It scales dynamically between native resolution and a floor, and is never forced to 4K. The game aims for the screen's refresh rate (120 Hz on ProMotion Macs). The owner plays in Chrome on a Mac.

## Rules

- **Licensing and originality:** use only CC0 sources (Poly Haven, ambientCG), free fonts (OFL, or DejaVu's Bitstream Vera licence for texture lettering), and our own work. No real car brands or badges, and nothing that looks like a real car model. Copy nothing from any existing game: the owner's reference was another browser driving game, and this one must not recreate its places, cars or look.
- **Privacy:** never put the owner's name, email or personal folder paths in files, commits, or requests to outside services.
- **Git:** commit locally as the plans describe. Never push, and never open a pull request, unless the owner asks and names the repository.
- **UI text:** sentence case, no tracked capitals, no monospace eyebrow labels, nothing smaller than 13 CSS px.
- **Libraries:** three, postprocessing and n8ao load from jsDelivr through an import map in builds (`vite.config.ts`). `TARNWALD_LOCAL_LIBS=1 npm run build` bundles them, for offline checks only. Don't add runtime npm dependencies without a good reason.
- **Shipped files** (`public/`, `dist/`) must stay within the claude.ai artifact host's rules, which the playable link needs: each file ≤ 30 MiB, and only these extensions: png, webp, jpg, jpeg, json, js, mjs, css, wasm, txt, csv, svg, woff2, mp3, wav, ogg, webm, mp4, xml, md. Binary data ships inside container PNGs (`tools/pack/`). `tools/publish/prepare.mjs` checks this and plans the upload batches.
- **Ownership:** each task edits only its own paths (see its plan section). The integrator files are `src/main.ts`, `src/core/contracts.ts`, `src/core/config.ts`, `index.html` and `package.json`.
