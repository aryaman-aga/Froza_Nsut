# Tarnwald

An original open-world driving game for the browser, set in an invented 8 × 8 km alpine valley with a lake, a village and harbour, a mountain pass, forests, farms and a gorge. The runtime is Three.js and TypeScript; every 3D model is built in Blender through Python, and the world is baked by a Python build.

**Version 0.1 is driving only:** one car, the valley's roads, four cameras, synthesised engine sound. Trees, most buildings, more cars and traffic are being built. Timed routes, speed traps and viewpoints run but haven't been reviewed yet.

## Play

You need git and Node 22.12 or later. Use Chrome.

```bash
git clone <this repository's URL> tarnwald
cd tarnwald
npm ci
npm run dev
```

Open http://127.0.0.1:5173 and click Drive.

- **Keyboard:** W/S throttle and brake, A/D steer, Space handbrake, R back to the road, C camera, M map, Esc pause, P photo mode, F3 performance overlay.
- **Gamepad:** left stick steer, RT and LT throttle and brake, A handbrake, Y camera, X reset, Start pause.

## Work on it

The full toolchain (Blender's `bpy`, the world build, tests) needs macOS 13+ on Apple Silicon, or Linux x86_64, plus Python 3.13. Install git, Node 22.12+ and Python 3.13 first (on Linux also Playwright's system libraries: `sudo npx playwright install-deps chromium`). Then one command installs the rest and checks everything:

```bash
tools/setup/setup.sh
```

Then:

- [CLAUDE.md](CLAUDE.md) explains the whole project: stack, layout, pipelines, commands, debugging, performance and the rules.
- [TODO.md](TODO.md) is the work queue, in the order the owner set. It comes first.

## Licence notes

Photo textures, scans and skies are CC0 from Poly Haven, and the other textures come from our own scripts; fonts are OFL or DejaVu's Bitstream Vera licence. The cars, places and look are original: no real brands, and nothing copied from another game.
