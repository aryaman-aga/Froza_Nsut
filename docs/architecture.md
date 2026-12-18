# Tarnwald — architecture and contracts

Read `docs/design.md` first (what we're building and why). This file is the contract every builder works against: units, data formats, module boundaries, interfaces, performance rules and how to test. If you need to change a contract, don't silently diverge. Note it in your report and keep a compatible shim.

## 1. Conventions

- **Units:** metres, seconds, kilograms, radians. Speeds are m/s internally; km/h and mph only in UI.
- **Axes:** right-handed, **+Y up**, **+X east**, **+Z south** (north is −Z).
- **Heading** of an object: `heading = atan2(dirX, dirZ)`. Heading 0 faces +Z. An object facing heading ψ has quaternion `setFromAxisAngle(Y, ψ)`.
- **Model space** for every asset, including the car: **front faces +Z**, **+Y up**, **+X is the object's left**. The origin is on the ground at the footprint centre. This is what Blender's glTF exporter produces from Blender's usual convention (−Y forward, Z up). Scale is real-world metres.
- **Road lateral coordinate `u`:** metres from the centreline, **positive to the right** of the direction of increasing arc length `s`. Right vector `R = (−tz, 0, tx)` for unit tangent `(tx, 0, tz)`.
- **Time:** the frame loop measures `performance.now()`. Physics runs at a fixed **240 Hz** (`PHYSICS_HZ` in `src/core/config.ts`).
- **Colour:** linear workflow. Albedo textures are sRGB (`texture.colorSpace = SRGBColorSpace`). Normal, roughness/AO/metal and data textures are linear (`NoColorSpace`). Output is AgX tone mapped by the post pipeline (`renderer.toneMapping = NoToneMapping`; the post pipeline does it).

## 2. Hosting constraints that shape formats

The game is published as a claude.ai artifact. The page serves **only** these extensions from its own files: `png webp jpg jpeg json js mjs css wasm txt csv svg woff2 mp3 wav ogg webm mp4 xml md`. Anything else returns HTTP 415.

- **No `.glb`, `.gltf`, `.bin`, `.ktx2`, `.hdr`, `.exr`.**
- Binary payloads ship as **container PNGs**: an 8-bit grey PNG whose rows, concatenated, are the payload. tEXt carries `container=1`, `length`, `kind`. Write them with `tools/pack/pngio.py` (`pack_container`) or `tools/pack/pngpack.mjs` (`packContainer`). Read them with `src/core/png.ts` (`unpackContainer`), which is byte-exact.
- **Models:** an optimised GLB (meshopt-compressed and quantised by glTF-Transform) wrapped as `<id>.glb.png`. Loaded by `AssetLoader.loadGLTF(id)`: it unpacks the container and calls `GLTFLoader.parse` with `MeshoptDecoder` (WebAssembly works).
- **Textures:** `.webp` (albedo, normal, ARM) and `.jpg` (sky background). They're decoded with `createImageBitmap`. Embedded textures inside GLBs are WebP (`EXT_texture_webp`).
- **HDR data** (sky radiance for image-based lighting): **RGBE in an 8-bit RGBA PNG** (Radiance encoding: RGB mantissas, shared exponent in A, value = rgb·2^(e−136) per channel, e=0 means black). Decoded with `decodePng`.
- **Data images** (heightmaps 16-bit grey, weight maps and masks 8-bit RGBA) are PNGs decoded with `decodePng`, never via `<img>`/canvas (those may colour-manage).
- Fullscreen, pointer lock and audio start only from a click handler.
- Per publish call: files up to 32 MiB each, 64 MiB and 256 files in total. A single file must stay **≤ 30 MiB**.

## 3. Repository layout

```
docs/                design.md, architecture.md (this), superpowers/plans/2026-12-18-tarnwald.md (the plan)
index.html           page shell (canvas, UI root)
src/
  main.ts            bootstrap + frame loop (owner: integrator)
  app/               app state machine, settings store, save data, boot sequence
  core/              contracts.ts, config.ts, png.ts, assets.ts, events.ts, math.ts
  render/            renderer, capability probe, quality presets, dynamic resolution,
                     post pipeline, environment (sky, IBL, sun, shadows, atmosphere,
                     patchMaterial), perf overlay, benchmark
  world/             worldData.ts (CPU queries), terrain, roads, water, props/structures
  vegetation/        scatter, instancing, LOD, impostors, ground cover, wind
  vehicle/           physics (pure TS), drivetrain, tires, assists, surfaces, autopilot
  car/               car model (GLB), materials, wheel/steering animation, gauges, lights
  camera/            camera rig modes, cinematic flyover, photo mode
  gameplay/          challenges, map + GPS routing, fast travel, progress
  ui/                DOM UI: loading, title, HUD, minimap, menus, map screen, toasts, CSS
  input/             keyboard + gamepad
  audio/             Web Audio synthesis
public/data/         built runtime data (copied verbatim to dist/data)
  manifest.json      merged asset manifest (generated: tools/assets/merge_manifest.mjs)
  manifests/*.json   per-producer manifest fragments (merged into manifest.json)
  world/             world files (section 5)
  models/            *.glb.png (+ impostor atlases *.webp)
  textures/          terrain/, road/, water/, misc/ (*.webp)
  sky/<preset>/      background .jpg, radiance .png (RGBE), sun.json
tools/
  pack/              pngio.py, pngpack.mjs (container + data PNG writers)
  world/             Python world builder -> public/data/world/*
  blender/           common.py (shared bpy helpers) + one folder per area (vegetation/, car/, architecture/, roadkit/)
  assets/            catalog.json (the model ids), optimize_glb.mjs, merge_manifest.mjs, check_assets.mjs, texture/sky processing
  test/              smoke.mjs (headless browser check), chromium.mjs (its browser launcher), test_cpu.sh, helpers
  setup/             setup.sh (one-time setup: .venv, node_modules, Playwright's Chromium; --check verifies)
  cpu.sh             runs a heavy job in a limited number of CPU slots
assets-src/          downloads cache (cache/, git-ignored), .blend sources (blend/), preview renders (previews/)
tests/               vitest unit tests
```

## 4. Python, Blender, Node tooling

- Python venv: `.venv/bin/python`, run from the repository root (Python 3.13, `bpy` 5.3.1, numpy, scipy, numba, pillow). The versions are pinned in `requirements.txt`, and `tools/setup/setup.sh` makes the venv. Import Blender with `import bpy` in that interpreter. There's no `blender` executable.
- Blender runs headless, so renders and bakes use **Cycles** (keep samples low for previews). EEVEE is unavailable. The device comes from `common.set_cycles_device(scene)`: the GPU through Metal on macOS when Blender finds a Metal device, otherwise the CPU (the Linux cloud container has no GPU). `TARNWALD_CYCLES_DEVICE=CPU` or `GPU` overrides it. `reset_scene()` and `render_preview()` call it; a script that sets up its own render calls it instead of setting `scene.cycles.device`.
- Text baked into textures (architecture signs, tyre lettering) uses DejaVu from `common.dejavu_font(name)`, downloaded once into `assets-src/cache/fonts/dejavu/`. DejaVu's licence is the Bitstream Vera one, not OFL: new text should use an OFL font fetched the same way, as `tools/blender/roadkit/signs.py` does with Barlow.
- Blender's bundled glTF exporter has no Draco or meshopt. Export a plain GLB, then optimise with glTF-Transform in Node (`@gltf-transform/*` are dev dependencies; `sharp` is available for WebP).
- Poly Haven API: `https://api.polyhaven.com` (assets, files), downloads from `https://dl.polyhaven.org`. ambientCG: `https://ambientcg.com/api/v2/full_json?...` and its download links. All CC0. Cache downloads under `assets-src/cache/`.
- **CPU is scarce (in the cloud container, 4 cores shared by all builders).** Keep Cycles samples and resolutions modest, never run more than one heavy render or bake at a time in your task, and run long jobs through `tools/cpu.sh <command…>`. It runs them at `nice -n 10` in one of a limited number of slots (`CPU_SLOTS`, default three quarters of the cores and at least 2), waiting for a free one.

## 5. World data (written by `tools/world`, read by `src/world/worldData.ts`)

All files are in `public/data/world/`.

### 5.1 `world.json`

```jsonc
{
  "version": 1,
  "name": "Tarnwald",
  "core":  { "min": -4096, "size": 8192,  "res": 4096, "file": "height.png",     "hMin": -100, "hMax": 2400 },
  "far":   { "min": -16384, "size": 32768, "res": 1024, "file": "height_far.png", "hMin": -100, "hMax": 2400 },
  "boundary": 3950,                 // soft wall: |x| or |z| beyond this pushes the car back
  "waterLevel": 0,                  // lake surface height
  "lakes":  [ { "name": "Lake Vellen", "level": 0, "bounds": [xmin, zmin, xmax, zmax] } ],
  "rivers": [ { "name": "Ilsbach", "points": [[x, ySurface, z, width], ...] } ],
  "maps": { "res": 2048, "splat0": "splat0.png", "splat1": "splat1.png", "masks": "masks.png" },
  "layers": ["grass", "forest", "rock", "scree", "snow", "dirt", "beach", "field"],
  "regions": [ { "id": "vellhaven", "name": "Vellhaven", "polygon": [[x, z], ...] } ],
  "spawn": { "x": 0, "z": 0, "heading": 0 },
  "roads": "roads.json", "placements": "placements.json", "challenges": "challenges.json",
  "mapImage": "map.webp"            // shaded relief for the map screen and minimap, covers the core square
}
```

### 5.2 Heightmaps

- `height.png` is **16-bit grey, res×res**. Sample `(i, j)` (column i, row j) sits at `x = min + (i + 0.5)·size/res`, `z = min + (j + 0.5)·size/res`. Row 0 is the most northern row (smallest z). Height in metres is `hMin + v/65535·(hMax − hMin)`.
- GPU: upload as a float texture with `flipY = false`, so `uv = ((x − min)/size, (z − min)/size)` samples exactly like the CPU's bilinear interpolation.
- `height_far.png` (1024², 32 m spacing) is the backdrop to ±16 km. Inside the core square it equals the core heightmap downsampled, so the two blend without a seam.
- Under every road footprint (|u| ≤ width/2 + shoulder + 0.5 m), the heightmap sits **≥ 0.15 m below** the road surface, including bilinear interpolation between texels. Road meshes therefore never z-fight with terrain. Under bridge spans the terrain is left alone.

### 5.3 Maps (`res`² = 2048², covering the core square, same texel convention)

- `splat0.png` (RGBA8) holds weights of layers 0–3; `splat1.png` (RGBA8) holds layers 4–7. Weights per texel sum to ~255.
  - Layer order: `grass, forest (forest floor), rock, scree, snow, dirt, beach (pebbles/sand), field (farmland)`.
- `masks.png` (RGBA8):
  - R: forest density (0–255, drives tree scatter and far canopy shading)
  - G: wetness/flow (darkens and smooths soil, moss)
  - B: macro variation (large-scale colour noise)
  - A: vegetation allowed (255) / excluded (0). Exclusions: roads plus margin, buildings, yards, water, harbour, fields' interiors for trees.

### 5.4 `roads.json`

```jsonc
{
  "version": 1,
  "sampleSpacing": 2.0,
  "roads": [{
    "id": 0, "name": "Lakeshore Road",
    "kind": "asphalt",            // asphalt | asphalt_old | cobble | gravel | dirt
    "width": 7.0, "shoulder": 0.8,
    "markings": "center_dashed+edges",  // none | edges | center_dashed+edges | center_solid+edges
    "samples": [[x, y, z, bank], ...],  // ~every 2 m; y = centreline surface height; bank = rise per metre toward +u (right)
    "bridges": [[s0, s1], ...],         // arc-length ranges that are decks (no terrain below)
    "barriers": { "left": [[s0, s1, "guardrail"|"parapet"], ...], "right": [...] },
    "startNode": 0, "endNode": 3
  }],
  "nodes": [ { "id": 0, "x": 0, "y": 0, "z": 0, "roads": [0, 2] } ]
}
```

Surface height at lateral `u` is `y + bank·u`. Roads meeting at a node share the node height. Arc length `s` starts at 0 at `samples[0]`.

### 5.5 `placements.json` (all static, non-vegetation objects)

```jsonc
{
  "version": 1,
  "items": [ { "asset": "house_alpine_a", "x": 0, "y": 0, "z": 0, "rotY": 0, "scale": 1, "variant": 0 } ],
  "oriented": [ { "asset": "guardrail_4m", "p": [x, y, z], "q": [qx, qy, qz, qw], "scale": 1 } ]
}
```

`items` are yaw-only. `oriented` carries a full rotation (guardrail and parapet segments following road slope, posts, signs). The world builder produces road furniture, buildings, harbour and bridge pieces. Asset ids must exist in the manifest (section 6).

### 5.6 `challenges.json`

```jsonc
{
  "version": 1,
  "routes": [{
    "id": "r1", "name": "Kaltenjoch Climb",
    "path": [[x, y, z], ...],                      // polyline to follow (along roads)
    "checkpoints": [ { "x": 0, "y": 0, "z": 0, "heading": 0, "width": 12 } ],  // last = finish
    "start": { "x": 0, "y": 0, "z": 0, "heading": 0 },
    "medals": { "gold": 95.0, "silver": 105.0, "bronze": 120.0 },  // seconds
    "lengthM": 4200
  }],
  "speedTraps": [ { "id": "s1", "name": "Hofstetten Straight", "x": 0, "y": 0, "z": 0, "heading": 0, "radius": 10, "stars": [140, 180, 220] } ],
  "viewpoints": [ { "id": "v1", "name": "Seeblick", "x": 0, "y": 0, "z": 0, "lookAt": [x, y, z], "radius": 25 } ],
  "fastTravel": [ { "id": "harbor", "name": "Vellhaven harbour", "x": 0, "y": 0, "z": 0, "heading": 0, "alwaysUnlocked": true } ]
}
```

## 6. Asset manifest

`public/data/manifest.json` is generated by `node tools/assets/merge_manifest.mjs`. The script merges every `public/data/manifests/*.json` fragment (one per producer, so builders never edit the same file) and fills `bytes` for every file it references. The runtime reads only the merged manifest.

```jsonc
{
  "version": 1,
  "models": {
    "<id>": {
      "file": "models/<id>.glb.png",
      "category": "tree" | "shrub" | "groundcover" | "rock" | "building" | "prop" | "bridge" | "car" | "boat",
      "lods": [ { "node": "LOD0", "maxDistance": 60 }, { "node": "LOD1", "maxDistance": 250 } ],
      "impostor": { "albedo": "models/<id>.imp.webp", "normal": "models/<id>.impn.webp", "grid": 8, "frame": 256,
                    "radius": 6.5, "center": [0, 6, 0] },              // octahedral impostor, optional
      "colliders": [ { "type": "cylinder", "radius": 0.35, "height": 12, "offset": [0,0,0] },
                     { "type": "box", "size": [w, h, d], "offset": [x, y, z] } ],
      "bounds": { "min": [..], "max": [..] },
      "castShadow": true, "wind": 1.0 }                             // wind: sway strength for vegetation
  },
  "terrainLayers": { "<layer>": { "albedo": "...webp", "normal": "...webp", "arm": "...webp", "tile": 3.0 } },
  "roadSurfaces":  { "<kind>":  { "albedo": "...webp", "normal": "...webp", "arm": "...webp", "tile": 4.0 } },
  "textures":      { "<id>": "textures/...webp" },                  // misc (water normals, decals, markings)
  "sky": { "<preset>": { "background": "sky/<p>/bg.jpg", "radiance": "sky/<p>/env.png",
                         "sun": { "direction": [x, y, z], "color": [r, g, b], "illuminance": 1.0, "exposure": 0.0 } } },
  "files": { "<path>": { "bytes": 123 } }                           // filled by merge for progress bars
}
```

- **Model ids** are fixed in `tools/assets/catalog.json` (id, producer, category, nominal size `[w, h, d]`). Producers build exactly those ids, the world builder places only those ids, and the runtime draws a neutral placeholder box of the catalog size for any id that has no model yet.
- **Impostors** for trees are baked by the runtime at load time (`src/vegetation/`) from each tree's lowest mesh LOD, so asset producers don't make impostor atlases. The manifest's `impostor` field is reserved.
- **GLB node conventions:**
  - Detail levels are child nodes named `LOD0`, `LOD1`, … under the scene root.
  - Colliders may also be described as empties named `COLLIDER_box_*` / `COLLIDER_cyl_*` (the manifest wins).
  - **Named nodes are pivots.** `optimize_glb.mjs` moves every mesh held by a named node onto an unnamed child (quantization bakes a scale and offset into whichever node holds a mesh). So find meshes by traversing a named node's children; never assume the named object is itself a `Mesh`.
  - **Kits:** a kit file (`models/architecture.glb.png`, `models/roadkit.glb.png`) holds many models as root-level nodes named by id (manifest `node`). The runtime uses each kit node's *local* space as model space and ignores the node's own transform, so items can sit side by side in the .blend.
  - **Quantized geometry:** attributes are normalized integers (KHR_mesh_quantization). To bake a mesh into model space (instancing, merging), convert attributes to Float32 first: use `bakeGeometry()` from `src/core/gltfUtil.ts`.
  - **Wind data (vegetation, optional):** custom vertex attribute `_WIND` (vec3, exported by Blender from a float-colour attribute named `_WIND`; arrives as `geometry.attributes._wind`): x = trunk/branch sway weight (0 at the ground, 1 at the crown top), y = leaf flutter weight (1 on leaf cards), z = per-card random phase 0..1. Without it the runtime falls back to height-based sway.
  - Materials are glTF PBR (`MeshStandardMaterial` / `MeshPhysicalMaterial` after loading).
  - Alpha-tested foliage uses `alphaMode: MASK`.
- **ARM textures:** R = ambient occlusion, G = roughness, B = metalness (glTF's ORM order).
- **Terrain layer albedo** (`terrainLayers.*.albedo`) is RGBA: RGB = sRGB albedo, A = height (displacement, 0..1) for height-based blending between layers. Road surface albedo may also carry height in A (opaque 255 if not).
- **Equirect convention (env.png and bg.jpg), same as three.js `equirectUv`:** pixel column `c` has `u = (c + 0.5)/W` and azimuth `φ = (u − 0.5)·2π`; a pixel's direction is `(cos φ·cos θ, sin θ, sin φ·cos θ)` with elevation θ. Row 0 is the top. `sun.direction` (unit vector toward the sun) uses the same world frame (+X east, +Y up, +Z south). Producers may rotate a panorama in yaw to put the sun where it looks best on the map.
- **Sky radiance:** `env.png` is RGBE equirectangular (2048×1024, rows +90° to −90°), linear scene-referred. **The sun disc is removed** (in-painted with the surrounding sky) from both `env.png` and `bg.jpg`; its energy goes into `sun.illuminance` (same units as the radiance), which drives the directional light. The runtime draws the visible sun disc analytically. `sun.color` is normalised linear RGB (max component 1).
- **Sky background:** `bg.jpg` is the upper hemisphere only (8192×2048, rows from zenith (θ = 90°) down to the horizon (θ = 0°)). It is encoded as `sRGB( L' / (1 + L') )` per channel with `L' = L · 2^exposure` (L = linear radiance in env.png units, `exposure` from sun.json). The shader decodes `L = (c / (1 − c)) / 2^exposure` after sRGB decoding. The post pipeline then applies the preset's camera exposure (`sun.exposure` stops) before tone mapping, so a correctly exposed sky lands around mid-grey.
- **Car GLB node names** (the car runtime depends on these):
  - Body and trim: `Body` (paint material named `Paint`), `Glass`, `Interior`.
  - Steering wheel: `SteeringWheel` (pivot at hub, rotates about its local Z).
  - Wheels:
    - Steering pivots: `Wheel_FL`, `Wheel_FR`, `Wheel_RL`, `Wheel_RR` (pivot at the wheel centre).
    - Children: `Wheel_XX_Spin` (rotates about local X) and `Caliper_XX` (does not spin).
  - Lights:
    - `Headlights`, `Taillights` and `BrakeLights`, with emissive materials `HeadlightEmissive`, `TaillightEmissive` and `BrakeEmissive`.
    - `ReverseLights` (`ReverseEmissive`).
  - Gauges: `GaugeScreen`, material `GaugeScreen`, whose map is replaced at runtime with a canvas.
  - Camera sockets: `CAM_Cockpit`, `CAM_Hood`, `CAM_Bumper` (empties).
  - The model's origin is on the ground at the centre between the axles. The wheels sit at rest ride height.

## 7. Runtime modules and interfaces

All shared types live in `src/core/contracts.ts`. Summary:

- **`GameContext`** (one shared object): `canvas, renderer, scene, camera, caps, settings, quality, assets, world, env, colliders, events, time {now, dt, frame}, focus (Vector3: streaming centre, usually the camera position)`.
- **`GameSystem`**: `name`, optional `prerender(ctx)` (e.g. water reflection), `update(ctx)` (once per rendered frame), `applySettings(ctx)` (quality, lighting or settings changed), `dispose()`.
  - Every runtime module exports an async factory `createX(ctx, …) → Promise<X>` returning a `GameSystem`.
  - Factories must be safe when optional assets are missing: fall back to placeholders and warn once.
- **`World`** (`src/world/worldData.ts`, CPU queries, no three.js scene objects):
  - Height and surface: `heightAt(x, z)`, `normalAt(x, z, out)`, `layerWeightsAt(x, z, out[8])`, `surfaceAt(x, z)`.
  - Water: `waterDepthAt(x, z, y)`.
  - Roads: `roads.nearest(x, z, hint?)` → `{road, s, u, y, bank, tangent, onRoad, onBridge, kind}`.
  - Combined ground: `groundAt(x, z, yRef, out)`, the highest surface (road deck or terrain) at or below `yRef + 0.5`.
  - Regions: `regionAt(x, z)`.
  - Raw data: heightmap and data arrays for systems that upload textures.
- **`ColliderWorld`** (`src/world/colliders.ts`): static obstacles. Circles (trunks, poles), oriented boxes (buildings, rocks), and thick segments (guardrails, walls, parapets), each with a vertical span `y0..y1`. A uniform grid supports fast radius queries. Vegetation and props register colliders; physics queries them.
- **`Environment`** (`src/render/environment.ts`):
  - Lighting: `sun {direction, color, intensity}`, `sunLight` (with cascaded shadows), sky background, image-based lighting.
  - `patchMaterial(material, opts)` makes any material match the world: cascaded shadows, aerial perspective and height fog, large-scale terrain shadow. It is idempotent, and it chains an existing `onBeforeCompile` and `customProgramCacheKey`.
    - **Every system must call it on every material it adds to the scene** (except the sky and UI).
  - Shared uniforms: `uTime`, `uWind` (vegetation sway), `uSunDir`.
  - `setLighting(preset)` changes the lighting preset.
- **`RenderPipeline`** (`src/render/pipeline.ts`): `render(ctx)`, `setRenderScale(s)`, `renderScale`, `stats()`. Owns the post chain (AO, bloom, AgX tone mapping, grade, SMAA, vignette, grain).
- **`ResolutionController`** (`src/render/resolution.ts`): dynamic resolution between floor (50 % of native pixels) and native, targeting the measured refresh rate (or the user's target).
- **`VehicleSim`** (`src/vehicle/sim.ts`, pure TypeScript, three.js math only):
  - `step(dt, input)` at 240 Hz.
  - `state: VehicleState` (pose, velocities, rpm, gear, wheels[4] in FL, FR, RL, RR order, slip, surface, flags).
  - `teleport(x, z, heading)`, `resetToRoad()`.
- **`CarVisual`** (`src/car/carVisual.ts`): `object`, `sync(state, dt)`, `setPaint(id)`, `sockets {cockpit, hood, bumper}`.
- **`CameraRig`** (`src/camera/cameraRig.ts`): modes chase, far, hood, cockpit, cinematic, photo; `update(ctx, state, input)`.
- **`Input`** (`src/input/input.ts`): `poll() → InputState`, covering driving axes and edge-triggered actions; keyboard plus gamepad.
- **`Gameplay`** (`src/gameplay/gameplay.ts`): challenges, speed traps, viewpoints, GPS routing on the road graph, fast travel, progress persistence. It emits events on `ctx.events`.
- **`UI`** (`src/ui/ui.ts`): loading/title screens, HUD, minimap, menus, map screen, settings, toasts, perf overlay host. It is DOM-based and listens to `ctx.events`.
- **`AudioSystem`** (`src/audio/audio.ts`): `resume()` (from a click), `update(ctx, state)`.

**Frame order** (`src/main.ts`):

1. `input.poll()`
2. Fixed-step physics (accumulator, ≤ 8 steps per frame)
3. `car.sync`
4. `camera.update` (sets `ctx.focus`)
5. Each system's `update` (env first: shadow cascades follow the camera; then terrain, roads, water, vegetation, props, gameplay, ui, audio)
6. Each system's `prerender`
7. `pipeline.render`
8. `resolution.update(frameMs)`

**Events** (`ctx.events`, typed in `contracts.ts`): `region:enter`, `challenge:start | checkpoint | finish | fail`, `speedtrap`, `viewpoint:discover`, `toast`, `settings:changed`, `quality:changed`, `lighting:changed`, `state:pause | resume`, `camera:mode`, `map:open | close`, `photo:enter | exit`.

## 8. Performance rules (4K / 120 Hz budget: 8.3 ms per frame)

- No per-frame allocations in hot paths (no `new Vector3()` in `update`, no array literals, no closures created per frame). Reuse scratch objects.
- **Compile every shader during loading**: `renderer.compileAsync(scene, camera)`, plus explicit warm-up renders of off-screen objects. No first-use compiles while driving.
- **Instancing for anything repeated.** Main-pass draw calls under ~800; prefer fewer, larger instanced batches. Use `frustumCulled` with correct bounding spheres for instanced batches.
- **Detail levels for everything far away.** Cross-fade with dithered transitions (screen-door on a hash), never hard pops in view.
- **Texture memory:** respect `quality.textureMaxSize`. Use mipmaps and anisotropy (`quality.anisotropy`).
- **Shadows:** casters are culled per cascade. Far cascades may update at a lower rate. Vegetation uses its lower detail level in shadow passes.
- **Streaming work** (scatter, buffer uploads) runs in workers or is spread over frames (at most ~1 ms per frame on the main thread).
- **Quality presets** are in `src/render/quality.ts`. Every system reads its knobs from `ctx.quality` and reacts in `applySettings`.

## 9. Testing protocol (every builder)

- **Unit tests:** `npx vitest run` (Node). Keep pure logic (physics, world queries, routing, PNG) covered.
- **Type check:** `npm run typecheck` must pass before you report done.
- **Tools:** `tools/setup/setup.sh --check` checks the toolchain; `sh tools/test/test_cpu.sh` tests `tools/cpu.sh`.
- **Headless browser check:** `node tools/test/smoke.mjs [--url /?test=<scenario>] [--shots name:x,y,z,tx,ty,tz ...]`. It starts Vite (or uses `SMOKE_URL`), loads the page in headless Chromium, waits for `window.__tarnwald.ready`, captures console errors, writes screenshots to `tools/test/out/`, and prints renderer stats.
  - WebGL 2 runs on the real GPU on macOS (ANGLE on Metal) and on software rendering on Linux (ANGLE on SwiftShader): `tools/test/chromium.mjs` picks the launch flags, and `TARNWALD_GL=software` forces software rendering anywhere.
  - Software rendering is about 50–100× slower than a real GPU, so on Linux judge correctness and the look from it, never frame rate.
  - Use small viewports for speed (default 960×540).
- **Debug hooks:** `window.__tarnwald` exposes `ready`, `ctx`, `setCamera(x, y, z, tx, ty, tz)`, `teleport(x, z, heading)`, `scenario(name)`, `stats()`. Add hooks you need, but don't remove others'.
- **Look at your output.** Use the Read tool on the screenshots and preview renders you produce. Photo-realism is the goal: compare against real-world references from memory, and iterate.
- **Blender previews:** render with Cycles at low samples (e.g. 32 with denoise) at ~800 px. Save them to `assets-src/previews/<asset>/*.png` and look at them.

## 10. Ownership

Each builder owns the folders named in its task in `docs/superpowers/plans/2026-12-18-tarnwald.md` and edits nothing else, except:

- **Shared files that only the integrator edits:** `src/main.ts`, `src/core/contracts.ts`, `src/core/config.ts`.
  - If you need a contract change, add it in your own module and describe it in your report. The integrator merges it.
- **Additive edits by anyone:** adding a manifest fragment `public/data/manifests/<you>.json`, adding debug hooks, adding tests under `tests/`.
