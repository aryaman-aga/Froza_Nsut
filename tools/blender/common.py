"""Shared helpers for Tarnwald's headless Blender scripts.

Run scripts with the project venv from the repository root (Blender is the `bpy` module, there is no
`blender` binary):

    .venv/bin/python tools/blender/<area>/<script>.py

Keep area-specific helpers in your own folder; only add here what every area needs, and keep these
signatures stable (other builders use them).

Conventions (docs/architecture.md section 1 and 6):
  * Model in Blender's usual frame: Z up, object front facing -Y, real-world metres. The glTF exporter
    (Y up) turns that into the game's model space: front +Z, +X = the object's left.
  * Origin on the ground at the footprint centre.
  * Named nodes are pivots: put meshes as children of named empties when the runtime animates the node.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import ssl
import subprocess
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "assets-src" / "cache"          # downloads (git-ignored)
BLEND = ROOT / "assets-src" / "blend"          # .blend sources (committed)
EXPORT = ROOT / "assets-src" / "cache" / "export"  # raw GLBs before optimisation (git-ignored)
PREVIEWS = ROOT / "assets-src" / "previews"    # preview renders (committed, small PNG/JPG)
MODELS_OUT = ROOT / "public" / "data" / "models"
UA = {"User-Agent": "tarnwald-asset-build/1.0"}  # Poly Haven rejects urllib's default agent


# ----------------------------------------------------------------------------------------------
# Downloads (all CC0: Poly Haven, ambientCG). Cached under assets-src/cache/.
# ----------------------------------------------------------------------------------------------

def _tls_context() -> ssl.SSLContext | None:
    """None (the default) except on macOS, where certifi's CA bundle is added: a python.org Python has no CA
    certificates of its own until its "Install Certificates" step, and every download would fail."""
    if sys.platform != "darwin":
        return None
    ctx = ssl.create_default_context()
    try:
        import certifi
        ctx.load_verify_locations(certifi.where())
    except ImportError:
        pass
    return ctx


def fetch(url: str, dest: Path, md5: str | None = None) -> Path:
    """Download url to dest unless already there (and matching md5 if given)."""
    dest = Path(dest)
    if dest.exists() and dest.stat().st_size > 0:
        if not md5 or hashlib.md5(dest.read_bytes()).hexdigest() == md5:
            return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120, context=_tls_context()) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
            tmp.replace(dest)
            return dest
        except Exception as e:  # network hiccup: back off and retry
            if attempt == 3:
                raise RuntimeError(f"download failed: {url}: {e}") from e
            import time
            time.sleep(2 ** attempt)
    return dest


def fetch_json(url: str, cache_name: str | None = None):
    path = CACHE / "api" / (cache_name or hashlib.sha1(url.encode()).hexdigest() + ".json")
    if not path.exists():
        fetch(url, path)
    return json.loads(path.read_text())


def polyhaven_files(asset_id: str) -> dict:
    return fetch_json(f"https://api.polyhaven.com/files/{asset_id}", f"polyhaven_files_{asset_id}.json")


def polyhaven_model(asset_id: str, res: str = "2k") -> Path:
    """Download a Poly Haven model as glTF (+ its textures). Returns the .gltf path."""
    files = polyhaven_files(asset_id)
    g = files["gltf"][res]["gltf"]
    base = CACHE / "polyhaven" / asset_id / res
    for rel, info in g.get("include", {}).items():
        fetch(info["url"], base / rel, info.get("md5"))
    return fetch(g["url"], base / Path(g["url"]).name, g.get("md5"))


def polyhaven_texture(asset_id: str, res: str = "2k", maps=("Diffuse", "nor_gl", "arm", "Displacement"), fmt: str = "png") -> dict[str, Path]:
    """Download maps of a Poly Haven texture. Keys as in the API (Diffuse, nor_gl, Rough, AO, arm, Displacement...).
    Falls back to jpg when the requested format is missing."""
    files = polyhaven_files(asset_id)
    out = {}
    for m in maps:
        if m not in files:
            continue
        variants = files[m][res]
        f = variants.get(fmt) or variants.get("jpg") or variants.get("png") or next(iter(variants.values()))
        out[m] = fetch(f["url"], CACHE / "polyhaven" / asset_id / res / Path(f["url"]).name, f.get("md5"))
    return out


def polyhaven_hdri(asset_id: str, res: str = "4k", fmt: str = "exr") -> Path:
    files = polyhaven_files(asset_id)
    f = files["hdri"][res][fmt]
    return fetch(f["url"], CACHE / "polyhaven" / asset_id / Path(f["url"]).name, f.get("md5"))


def ambientcg_texture(asset_id: str, res: str = "2K", fmt: str = "PNG") -> Path:
    """Download and unzip an ambientCG material. Returns the folder with its maps
    (<id>_<res>-<fmt>_Color.png, _NormalGL, _Roughness, _AmbientOcclusion, _Displacement, _Opacity ...)."""
    name = f"{asset_id}_{res}-{fmt}"
    folder = CACHE / "ambientcg" / name
    if folder.exists() and any(folder.iterdir()):
        return folder
    z = fetch(f"https://ambientcg.com/get?file={name}.zip", CACHE / "ambientcg" / f"{name}.zip")
    with zipfile.ZipFile(z) as zf:
        zf.extractall(folder)
    return folder


DEJAVU_URL = "https://github.com/dejavu-fonts/dejavu-fonts/releases/download/version_2_37/dejavu-fonts-ttf-2.37.tar.bz2"
DEJAVU_MD5 = "d0efec10b9f110a32e9b8f796e21782c"


def dejavu_font(name: str) -> Path:
    """A DejaVu 2.37 font file by name, e.g. "DejaVuSerif-Bold.ttf", from the upstream release, downloaded once
    into assets-src/cache/fonts/dejavu/ so that every machine draws with the same file. (The scripts used Debian's
    /usr/share/fonts copy before, which Pillow draws pixel-identically.) DejaVu's licence is the Bitstream Vera
    one, not OFL: new text should use an OFL font, fetched like tools/blender/roadkit/signs.py fetches Barlow."""
    dest = CACHE / "fonts" / "dejavu" / name
    if not dest.exists():
        archive = fetch(DEJAVU_URL, CACHE / "fonts" / "dejavu-fonts-ttf-2.37.tar.bz2", DEJAVU_MD5)
        with tarfile.open(archive) as tf:
            data = tf.extractfile(f"dejavu-fonts-ttf-2.37/ttf/{name}").read()
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(dest)
    return dest


# ----------------------------------------------------------------------------------------------
# Scene and objects
# ----------------------------------------------------------------------------------------------

def reset_scene() -> None:
    """Empty scene, metric units, Cycles on this machine's render device (set_cycles_device)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.unit_settings.system = "METRIC"
    sc.unit_settings.scale_length = 1.0
    sc.render.engine = "CYCLES"
    set_cycles_device(sc)


# ----------------------------------------------------------------------------------------------
# Cycles render device
# ----------------------------------------------------------------------------------------------

_GPU_BACKENDS = ("METAL",) if sys.platform == "darwin" else ("OPTIX", "CUDA", "HIP", "ONEAPI")
_device_reported = False


def set_cycles_device(scene=None) -> str:
    """Set the Cycles render device of `scene` (default: the current scene); returns "GPU" or "CPU".

    TARNWALD_CYCLES_DEVICE=CPU or GPU overrides. By default macOS renders on the GPU through Metal when Blender
    finds a Metal device, and everything else on the CPU (Linux as before). Every render and bake goes through
    here: reset_scene() and render_preview() call it, and scripts that set up their own render call it instead
    of setting scene.cycles.device. Call it again after bpy.ops.wm.read_factory_settings(), which resets the
    device preferences (reset_scene() does).

    It also keeps the open .blend's absolute path and the hostname out of the rendered files' metadata: previews
    are committed, and those would name the machine's folders."""
    global _device_reported
    sc = scene or bpy.context.scene
    want = os.environ.get("TARNWALD_CYCLES_DEVICE", "").strip().upper()
    if want not in ("", "CPU", "GPU"):
        raise ValueError(f"TARNWALD_CYCLES_DEVICE must be CPU or GPU, not {want!r}")
    device, note = "CPU", ("TARNWALD_CYCLES_DEVICE=CPU" if want else "")
    if want == "GPU" or (not want and sys.platform == "darwin"):
        gpu = _enable_gpu_devices()
        if gpu:
            device, note = "GPU", gpu
        elif want == "GPU":
            raise RuntimeError(f"TARNWALD_CYCLES_DEVICE=GPU, but Blender found no {'/'.join(_GPU_BACKENDS)} device")
        else:
            note = "Blender found no Metal device"
    sc.cycles.device = device
    sc.render.use_stamp_filename = False
    sc.render.use_stamp_hostname = False
    if note and not _device_reported:
        print(f"cycles: rendering on the {device} ({note})", file=sys.stderr, flush=True)
        _device_reported = True
    return device


def _enable_gpu_devices() -> str | None:
    """Select the first GPU backend with a device in the Cycles add-on preferences (compute_device_type), refresh
    its device list and enable its GPUs (not the CPU: CPU + GPU together is slower with Metal). Returns e.g.
    "METAL: Apple M2 Pro (GPU - 19 cores)", or None if there is no GPU device."""
    addon = bpy.context.preferences.addons.get("cycles")
    if addon is None:
        return None
    prefs = addon.preferences
    before = prefs.compute_device_type
    for backend in _GPU_BACKENDS:
        try:
            prefs.compute_device_type = backend
        except TypeError:  # this Blender build has no such backend
            continue
        prefs.refresh_devices()
        gpus = [d for d in prefs.devices if d.type == backend]
        for d in prefs.devices:
            d.use = d.type == backend
        if gpus and prefs.has_active_device():
            return f"{backend}: " + ", ".join(d.name for d in gpus)
    try:
        prefs.compute_device_type = before
    except TypeError:
        pass
    return None


def import_gltf(path: Path | str) -> list:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path))
    return [o for o in bpy.data.objects if o not in before]


def triangle_count(obj) -> int:
    """Triangles of an object's evaluated mesh (modifiers applied)."""
    if obj.type != "MESH":
        return 0
    deps = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(deps)
    me = ev.to_mesh()
    n = sum(len(p.vertices) - 2 for p in me.polygons)
    ev.to_mesh_clear()
    return n


def tree_triangles(root) -> int:
    return triangle_count(root) + sum(tree_triangles(c) for c in root.children)


def apply_modifiers(obj) -> None:
    bpy.context.view_layer.objects.active = obj
    for m in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)


def decimated_copy(obj, ratio: float, name: str | None = None, collection=None):
    """Linked-data-free copy of obj with a collapse decimate applied."""
    c = obj.copy()
    c.data = obj.data.copy()
    c.name = name or f"{obj.name}_dec"
    (collection or obj.users_collection[0]).objects.link(c)
    mod = c.modifiers.new("dec", "DECIMATE")
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    apply_modifiers(c)
    return c


def empty(name: str, parent=None, location=(0, 0, 0)):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = 0.2
    e.location = location
    bpy.context.scene.collection.objects.link(e)
    if parent is not None:
        e.parent = parent
    return e


def select_tree(root) -> list:
    objs = [root, *root.children_recursive]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = root
    return objs


# ----------------------------------------------------------------------------------------------
# Export and save
# ----------------------------------------------------------------------------------------------

def export_glb(path: Path | str, roots: list | None = None) -> Path:
    """Export the given root objects (and their children) or the whole scene to a plain GLB.
    Optimise afterwards with:  node tools/assets/optimize_glb.mjs <glb> public/data/models/<id>.glb.png"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if roots:
        bpy.ops.object.select_all(action="DESELECT")
        for r in roots:
            for o in [r, *r.children_recursive]:
                o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        use_selection=bool(roots),
        export_apply=True,          # apply modifiers
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_attributes=True,     # custom attributes named "_xxx" (e.g. _WIND) are exported
        export_extras=True,
        export_cameras=False,
        export_lights=False,
        export_animations=False,
    )
    return path


def save_blend(path: Path | str) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    return path


def optimize(glb: Path | str, out_png: Path | str, max_texture: int = 2048, quality: int = 85) -> dict:
    """Run tools/assets/optimize_glb.mjs and return its stats."""
    r = subprocess.run(
        ["node", str(ROOT / "tools" / "assets" / "optimize_glb.mjs"), str(glb), str(out_png),
         "--max-texture", str(max_texture), "--quality", str(quality)],
        check=True, capture_output=True, text=True, cwd=ROOT)
    return json.loads(r.stdout.strip().splitlines()[-1])


# ----------------------------------------------------------------------------------------------
# Preview renders (Cycles on set_cycles_device: keep them small, the machine is shared by every builder)
# ----------------------------------------------------------------------------------------------

def preview_world(sun_elevation_deg: float = 25.0, sun_rotation_deg: float = 210.0, strength: float = 1.0) -> None:
    """Physical sky (no download) as preview lighting."""
    sc = bpy.context.scene
    world = bpy.data.worlds.new("preview") if not sc.world else sc.world
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    sky = nt.nodes.new("ShaderNodeTexSky")
    try:
        sky.sky_type = "NISHITA"
    except TypeError:
        pass
    if hasattr(sky, "sun_elevation"):
        sky.sun_elevation = math.radians(sun_elevation_deg)
        sky.sun_rotation = math.radians(sun_rotation_deg)
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(sky.outputs[0], bg.inputs[0])
    nt.links.new(bg.outputs[0], out.inputs[0])


def render_preview(path: Path | str, location, target, size=(800, 600), samples: int = 32, lens: float = 50.0,
                   ground: bool = True, exposure: float = 0.0) -> Path:
    """Render a Cycles preview (on set_cycles_device) from `location` looking at `target` (Blender coordinates)."""
    from mathutils import Vector

    sc = bpy.context.scene
    if not sc.world:
        preview_world()
    if ground and "PreviewGround" not in bpy.data.objects:
        bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, 0))
        g = bpy.context.active_object
        g.name = "PreviewGround"
        mat = bpy.data.materials.new("PreviewGround")
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = (0.18, 0.17, 0.15, 1)
        bsdf.inputs["Roughness"].default_value = 0.9
        g.data.materials.append(mat)
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = lens
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    sc.collection.objects.link(cam)
    cam.location = Vector(location)
    cam.rotation_euler = (Vector(target) - Vector(location)).to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam
    sc.render.engine = "CYCLES"
    set_cycles_device(sc)
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.resolution_percentage = 100
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.exposure = exposure
    sc.render.image_settings.file_format = "PNG"
    sc.render.filepath = str(path)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)
    if ground and "PreviewGround" in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects["PreviewGround"])
    return Path(path)
