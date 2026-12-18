# Tarnwald — design

An open-world driving game that runs in the browser, aiming as close to photo-real as a browser allows, at the highest resolution and frame rate the player's machine can hold.

Status: approved by the owner on 2026-12-18 ("solo challenges for now, design sounds right, go ahead"; "display resolution based on system capabilities").

**Addendum (2026-12-18):** `docs/superpowers/specs/2026-12-18-other-cars-design.md` adds traffic, a garage of five cars and a ghost car on timed routes. Where they differ, the addendum wins.

---

## 1. Intent

The owner saw a browser driving game with a near photo-real look and wants their own game in that style, built so they can keep developing it. What they asked for, in their words:

- "a browser native game like Forza"
- "make it load in 4k 120 fps", later refined to "display resolution based on system capabilities"
- "getting as close to photo-real as possible even if it loads slower"
- "for 3D graphics use Blender", with approach A: every model made in Blender, the world laid out by code
- "I want an open-world design"
- "solo challenges for now"

Why it matters to them: they want to learn how these games are made and to own something real. A demo that looks good for one screenshot isn't enough. They need a working codebase and an asset pipeline that make sense to extend.

## 2. Goals

1. **Looks:** as close to photo-real as a browser can render. Real sky photos, photo-scanned ground, rock, bark and plant materials, physically based lighting, long golden-hour shadows, haze over distant peaks, reflections on the lake and the car paint.
2. **Runs smoothly:** holds the display's refresh rate (120 Hz on a ProMotion Mac; 60, 144 and so on elsewhere) without hitches. **The render resolution adapts to the machine:** it starts as high as the machine can hold, up to the display's native resolution (4K on a 4K screen), and drops a little when needed to keep the frame rate. It is never stuck at a fixed 4K.
3. **Open world:** one connected map, about 8 × 8 km, with about 40 km of roads. You can drive anywhere: on roads, across fields and forest floor, up gravel tracks.
4. **Driving feels good:** physics between arcade and simulation. Weight transfer, grip that differs by surface, handbrake slides, assists you can switch off.
5. **Things to do:** solo challenges (timed routes, speed traps, viewpoints to discover), a full map with fast travel and a route planner.
6. **Owned and extensible:** readable TypeScript source, Blender `.blend` files plus the Python scripts that made them, and a repeatable asset and world build pipeline, documented in a README.
7. **Original:** its own name, car, places and look. Nothing copied from the reference game (Strada Passo Sera), from Forza, or from real car brands.

## 3. Non-goals (for this version)

- AI opponents, multiplayer. (Traffic and a garage of five cars were added by the addendum.)
- A live day/night cycle or live weather. Three fixed lighting presets instead.
- Visible damage, tuning or upgrades.
- Mobile and touch as a target. It may run there at low settings, but isn't designed for it.
- VR.

## 4. Anti-goals (failures even if it technically works)

- Stutter: shader compiles, garbage-collection spikes or texture uploads mid-drive. Smoothness counts as much as average fps.
- Visible popping when detail levels switch, floating or sunken trees, roads flickering against terrain (z-fighting), seams between terrain tiles.
- Copying another game's names, car design or visual identity, or using real brands.
- Claiming a frame rate that hasn't been measured. The build container has no GPU, so the game ships a benchmark the owner runs on their own machine.
- A HUD that becomes tiny at 4K. UI is sized in CSS pixels.
- Assets of unknown or restrictive license. Only CC0 sources and our own work.

## 5. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | **Blender for every model; code builds the world** (terrain, roads, placement) | Same split as studio games. Download stays manageable. The engine can manage detail levels to hold the frame rate. | **Chosen by owner** |
| B | Whole world built in Blender and exported as one scene | Map editable by hand, but hundreds of MB, slow to load, very hard to hold 120 fps, and physics would still need the road data pulled back out | Rejected |
| C | Blender for the car only; everything else generated in code | Smallest and quickest, but vegetation and rocks look clearly less real | Rejected |

Within A, the owner chose **"as close to photo-real as possible even if it loads slower"** over "instant load, all generated". So a total download of roughly 100–200 MB is acceptable, provided loading shows real progress and the game starts before every last high-resolution texture has arrived.

## 6. What the player experiences

### 6.1 Start

1. Opening the page shows the title over a slow cinematic flyover of the valley, rendered live. Loading progress shows bytes received and the current step.
2. A capability check runs during loading. It detects the display's native resolution and refresh rate, identifies the GPU class, and runs a short render benchmark. It then picks a graphics preset and a starting render resolution.
3. The player presses **Drive** (a click is needed to unlock audio and fullscreen). The camera swoops down to the car parked at the Vellhaven harbor.

### 6.2 The world: the Tarnwald valley (original, fictional)

An alpine valley around a long lake, in low evening sun by default. It is roughly 8 × 8 km, centered on the origin (x, z in [−4000, 4000] m; north = −z, east = +x). The lake surface is at y = 0 m; the highest drivable point is about +1,000 m and the peaks around the map rise to about +2,000 m.

| Area | Character |
|---|---|
| **Lake Vellen** | Long lake (~4.4 km × 1.4 km) in the south-center, with a small wooded island, shoreline beaches and reed edges. The water reflects the mountains. |
| **Vellhaven** | Lakeside village on the north shore: about 40 buildings (alpine houses with timber upper floors and balconies, a church with an onion-dome tower, a hotel, a café). Harbor with wooden piers, boathouses and boats. Cobbled square. |
| **Kaltenjoch Pass** | Road climbing north from the village through about 8 hairpins to a saddle at ~+820 m. Stone parapet walls, snow poles, snow patches near the top, a wayside chapel and a mountain hut at the summit. |
| **Grauspitz** | Snow peak north-west of the pass. A gravel spur road from the saddle ends at a viewpoint around +1,000 m. |
| **Mirrenwald** | Forested hills in the west: dense spruce and fir, gravel roads, logging clearings with wood piles. |
| **Sonnhang** | Alpine meadows above the village, with scattered hay barns and flowers. Viewpoint over the lake. |
| **Hofstetten** | Farmland valley in the east: patchwork fields, farm clusters, timber barns, fences, hay bales, long country straights. |
| **Ilsbach Gorge** | River canyon running south into the lake's east end. Crossed high up by the **Steinbogen Viaduct** (stone arches, ~60 m above the river) and near the lake by a low bridge. |
| **South shore** | Steep mountains straight out of the water. A narrow cliff road with guardrails and rock cuts completes the loop around the lake. |

The map's edges are steep mountain walls. A soft invisible boundary at ±3,950 m stops the car from leaving. Beyond the drivable map, a low-detail backdrop of mountains continues to the horizon (to about ±16 km).

**Road network (~45 km):**

| Road | Length | Surface | Notes |
|---|---|---|---|
| North lakeshore road | ~5.5 km | asphalt, 7.0 m | through Vellhaven; low bridge at the gorge mouth |
| South lakeshore cliff road | ~5 km | asphalt, 6.0 m | guardrails, rock cuts; with the north road forms an ~11 km loop |
| Kaltenjoch Pass road | ~10 km | asphalt, 6.5 m | ~8 hairpins; stone parapets; descends east to Hofstetten |
| Hofstetten valley road | ~4.5 km | asphalt, 7.0 m | long straights and sweepers (speed traps) |
| Steinbogen connector | ~3.5 km | asphalt, 6.5 m | across Sonnhang and the viaduct |
| Mirrenwald gravel loop | ~6 km | gravel, 4.5 m | forest, ridge link to the pass road |
| Village streets | ~2 km | asphalt/cobble, 5 m | harbor promenade, square |
| Farm tracks | ~3 km | dirt, 3.5 m | between Hofstetten farms |
| Grauspitz spur | ~2 km | gravel, 4 m | to the summit viewpoint |

No tunnels. Junctions are T or Y shaped, and the roads meeting at a junction share its height.

### 6.3 The car

- **Ravelle GT**: an original two-door front-engine sports coupe, ~500 hp, rear-wheel drive, 7-speed automatic with optional manual shifting. Modeled in Blender: exterior, wheels with brake discs and calipers, lights, and a cockpit interior with a working digital gauge display and a steering wheel that turns.
- Paint colors to choose from: about 8, metallic and pearl.
- Cameras (C cycles): chase, far chase, hood, cockpit, plus a cinematic camera when idle. Photo mode (P) gives a free camera with the HUD hidden.

### 6.4 Driving

- Weight transfer, tire grip that depends on load and slip, a drivetrain with engine torque curve and gears, aerodynamic drag and downforce, brakes with ABS.
- Surfaces differ in grip, rolling resistance and bumpiness: asphalt, cobble, gravel, dirt, grass, forest floor, sand, snow, rock. Deep water stalls the car (auto-reset).
- Assists, each switchable: ABS, traction control, stability control, steering assist. The default is all on, so the car is friendly to drive.
- Solid world: tree trunks, buildings, walls, guardrails, parapets, rocks and poles stop the car. Slopes that are too steep can't be climbed.
- **R** resets the car onto the nearest road, facing along it.
- Controls: keyboard (WASD/arrows, Space handbrake, Q/E shift in manual) and gamepad (analog steering and triggers).

### 6.5 Things to do (solo)

- **8 timed routes:** point-to-point runs on the roads, through checkpoint gates. Gold, silver and bronze times, a personal best, and a ghost line on the minimap.
- **6 speed traps:** radar zones on fast roads. Your top speed through each is recorded, with 1–3 stars.
- **12 viewpoints:** scenic spots to discover. Arriving triggers a short camera moment and unlocks fast travel there.
- **Map (M):** shaded-relief map of the valley with roads, water, place names and challenge icons. Set a waypoint and a GPS route follows the roads (shortest path), shown on the minimap. Fast travel to the village or any discovered viewpoint.
- Progress (best times, stars, discoveries, chosen paint, settings) is saved in the browser.

### 6.6 Look and lighting presets

Three fixed presets, switchable in settings:

1. **Golden hour** (default): low warm sun, long shadows, warm haze.
2. **Midday**: high sun, clear and crisp.
3. **Overcast**: soft light and moody clouds.

Each preset uses a real sky photo (an HDRI) for both the visible sky and the lighting. The sun's direction and color are derived from the photo itself, so the shadows match the sky.

### 6.7 HUD and menus

- **HUD:**
  - Speed with a rev gauge and gear indicator.
  - A minimap that rotates with the car and shows the GPS route.
  - The place name when entering an area.
  - Challenge timers and checkpoint splits.
  - Short notifications.
- **Menus:** title, pause, settings, map, photo mode, and controls help.
- **Settings:**
  - Graphics: preset, resolution mode (auto, or a fixed scale), target frame rate, and the fps/resolution counter.
  - Lighting preset.
  - Units (km/h or mph).
  - Driving assists.
  - Audio volumes.
  - Paint color.
- **Performance overlay (toggle):** fps, frame time, 1 % low, current render resolution versus native, preset, GPU name, draw calls.
- **Benchmark (from settings):** a fixed 60-second flight and drive that reports average fps, 1 % low and the resolution held.
- **Design rules** (from the hosting platform's design guidance): sentence-case labels, no tracked-out capitals and no monospace eyebrow labels, readable sizes, and nothing below 13 CSS px.

### 6.8 Sound

All generated live with Web Audio (no recorded audio is available from allowed CC0 sources):
- Engine: follows rpm and load, with gear-shift blips.
- Tires: squeal from slip, plus crunch and rumble on gravel and dirt.
- Wind noise rising with speed.
- Suspension thumps and impacts.
- Ambience: wind, water lapping near the lake.
- UI sounds.

## 7. How it gets made (decided)

### 7.1 Split of responsibilities (approach A)

- **Blender** makes every 3D model and its materials:
  - the car (exterior and cockpit)
  - trees, shrubs and ground plants
  - buildings
  - bridges and the viaduct
  - road furniture: guardrails, parapet walls, delineators, signs, snow poles, lamps, benches, fences, hay bales, wood piles
  - boats and piers

  Each model is built by a Python script run in headless Blender. The script and the resulting `.blend` are both kept, and models are exported as glTF (GLB) with detail levels.
- **Photo-scanned CC0 libraries** supply the realism:
  - **Poly Haven** (textures, HDRI skies, scanned rocks and plant models)
  - **ambientCG** (textures, including bark and leaf sets)

  They are pulled in through Blender: materials are applied to models there, and scanned models are cleaned and given detail levels there.
- **Code** builds the world offline in a repeatable build step:
  - the terrain shape, including erosion
  - the lake and river
  - the road network
  - the material maps (where grass, rock and snow go)
  - vegetation density maps
  - the placement of buildings and road furniture
  - challenge definitions

  It ships the results as data files. At runtime the game streams and renders that data and scatters vegetation from the density maps.

### 7.2 Technology

- **Game:** TypeScript, Three.js (WebGL 2 renderer), Vite build. Post-processing with the `postprocessing` library (pmndrs) and N8AO for ambient occlusion. Custom vehicle physics; no physics engine.
- **World build:** Python 3.13 with NumPy (and Numba where a loop must be fast, e.g. erosion).
- **Models:** Blender 5.3 as a Python module (`bpy` from PyPI), run headless. Cycles on CPU for preview renders and bakes (the container has no GPU).
- **Asset optimization:** glTF-Transform (dedupe, prune, weld, meshopt compression and quantization, simplification for detail levels). Textures are WebP (JPEG for the sky). GPU-compressed KTX2 isn't possible: the hosting page refuses to serve it (see 8). VRAM is kept in check by the preset's texture-size cap, and all textures upload during loading, never mid-drive.
- **WebGPU** is explicitly out of scope for this version. WebGL 2 is the most predictable path to a stable, testable result. A later version can move to the WebGPU renderer.

### 7.3 Rendering features (what the look is built from)

- **Color pipeline:** linear HDR rendering, AgX tone mapping, a color grade per preset.
- **Sky:** the HDRI sky as background, with an analytic sun disc for a bright, bloom-ready sun.
- **Lighting:** image-based lighting from the HDRI. A sun directional light with cascaded shadow maps reaching ~500 m. Baked large-scale mountain shadows per preset, so whole slopes fall into shadow at golden hour.
- **Atmosphere:** height fog and distance haze tinted toward the sun, applied consistently to everything.
- **Terrain:** heightmap rendered with a camera-centered level-of-detail grid (no cracks, smooth transitions). Photo-scanned material layers blended by precomputed weight maps, with anti-tiling, triplanar rock on cliffs and macro color variation.
- **Roads:** separate meshes along the road splines. Photo-scanned asphalt, gravel and cobble, painted markings, shoulders blending into terrain.
- **Water:** planar reflection at reduced resolution, depth-based color, wave normals, sun glitter, gentle shoreline.
- **Vegetation:**
  - near: full meshes with wind sway and translucent leaves
  - middle distance: impostors (pre-rendered views of each tree)
  - far: forest canopy shading on the terrain
  - detail levels cross-fade with dithering, so there's no popping
- **Car:** clear-coat metallic paint, an occasionally updated local reflection probe (so the paint reflects the road and trees, not only the sky), proper glass and light materials.
- **Post-processing:** ambient occlusion (half resolution), bloom, SMAA anti-aliasing, vignette, subtle grain, subtle speed blur at high speed.

### 7.4 Performance and resolution policy

The owner's requirement: **display resolution based on system capabilities.**

- **Target frame rate:** the display's refresh rate, measured at startup, capped at 120 by default. The player can choose 60 or 144.
- **Render resolution:**
  - **Ceiling:** the display's native pixels (canvas size × devicePixelRatio). On a 4K screen that's 4K; on a MacBook Pro it's its native ~3.5K; on a 1080p screen, 1080p.
  - **Floor:** 50 % of native pixels.
  - **Start:** set by the capability check (GPU class plus a short benchmark during loading).
  - **During play:** dynamic resolution moves between floor and ceiling to hold the target frame rate.
- **Graphics presets** (Ultra / High / Medium / Low) are chosen automatically and can be overridden. They set shadow quality, vegetation density and distances, AO, reflection resolution and texture resolution.
- **No hitches:**
  - every shader compiled during loading
  - no per-frame allocations in hot paths
  - assets streamed in the background, with uploads spread over frames
- **Budgets on a high-end laptop GPU at native resolution:**
  - frame under 8.3 ms
  - main thread under 4 ms
  - under ~800 draw calls
  - under ~5 M triangles

These budgets can't be measured here (no GPU). The in-game benchmark and performance overlay let the owner verify them.

### 7.5 Delivery

1. **A playable link:** the built game published as a claude.ai artifact (multi-file).
2. **Source project:** this git repository. It was started in a temporary cloud container and moved to the owner's Mac (see `docs/handoff.md`); pushing it to a GitHub repository is the owner's call. It holds:
   - game source (`src/`)
   - world build pipeline (`tools/world/`)
   - Blender scripts (`tools/blender/`) and the `.blend` files they produced
   - asset fetch and optimization scripts
   - README: how to run it, how to rebuild assets and the world, how to edit a model in Blender and see it in the game

## 8. Constraints

- **Browsers:** desktop Chrome, Edge and Safari with WebGL 2. Chrome on Mac supports 120 Hz ProMotion; Safari limits pages to 60 fps by default, so the game says so when it detects Safari.
- **Owner's setup:** Chrome on a Mac (from their screenshots); exact chip unknown. Presets are calibrated conservatively, automatic scaling does the rest, and the owner can run the in-game benchmark once the first playable link exists.
- **Hosting (claude.ai artifact):**
  - The page may load its own files by relative path, plus scripts and fonts from a short list of CDNs. Everything else is blocked.
  - Fullscreen, pointer lock and audio must start from a click.
  - Per publish call: files up to 32 MiB each, 64 MiB and 256 files in total. A larger game is published in several calls.
  - **Tested on 2026-12-18 in the real viewer:** the page serves only `png webp jpg jpeg json js mjs css wasm txt csv svg woff2 mp3 wav ogg webm mp4 xml md`; `.glb .gltf .bin .ktx2 .hdr .exr` get HTTP 415. WebAssembly, Web Workers, module imports and WebGL 2 all work.
  - So every binary payload (models, heightmaps, typed arrays) ships inside a PNG and is decoded byte-exactly by the game (see `docs/architecture.md` §2). Textures are WebP/JPEG. All of these are ordinary image files, which also keeps the link shareable outside the organization.
- **Build container:**
  - 4 CPU cores, 15 GB RAM, no GPU.
  - Blender renders and bakes run on CPU.
  - Real-GPU frame rates can't be measured; correctness is tested with software WebGL (SwiftShader) in headless Chromium.
- **Network:** allowed hosts include npm, PyPI, GitHub, Poly Haven (`api.polyhaven.com`, `dl.polyhaven.org`) and ambientCG.
- **Licensing:** CC0 sources and original work only. No real car brands, logos or place-name copies from the reference game.

## 9. Left to the builder

- Exact world layout coordinates, noise and erosion parameters, road control points (within the areas and lengths above).
- Which Poly Haven and ambientCG assets to use, texture resolutions per preset, detail-level counts and distances.
- Model details of the car, trees and buildings, within the descriptions above.
- Shader and post-processing implementation details, cascade splits, impostor format.
- Physics constants and tuning (it must feel good with assists on and be controllable with them off).
- HUD and menu visual design within the rules in 6.7; fonts from Google Fonts.
- Challenge placement and medal times (tuned by driving them with an autopilot).
- File formats for world data, provided they load fast and decode in the page.
- The asset download budget, within roughly 100–200 MB total, loaded progressively.
