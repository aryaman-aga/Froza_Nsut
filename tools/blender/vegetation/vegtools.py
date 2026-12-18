"""Shared helpers for the vegetation/rock build (Task 4b).

Everything here runs inside the project venv where Blender is the `bpy` module. Geometry arrives as numpy
arrays (from gltf_np or procedural code) and becomes Blender meshes through foreach_set, which keeps the
multi-million-triangle Poly Haven scans out of Blender entirely: only the reduced game meshes and the small
template clusters used to bake foliage atlases are ever built as Blender objects.

Coordinate frames:
  * "g" arrays are glTF/game model space: +Y up, front +Z, metres.
  * Blender objects use Blender space: Z up. g2b() converts (x, y, z)_g -> (x, -z, y)_b, which the glTF
    exporter turns back exactly.
"""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from PIL import Image, ImageFilter
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import common  # noqa: E402

ROOT = common.ROOT
VCACHE = common.CACHE / "vegetation"            # intermediate textures, raw GLBs (git-ignored)
BLEND_DIR = common.BLEND / "vegetation"
PREV_DIR = common.PREVIEWS / "vegetation"
FRAGMENT = ROOT / "public" / "data" / "manifests" / "vegetation.json"
CATALOG = json.loads((ROOT / "tools" / "assets" / "catalog.json").read_text())["models"]

LOD_DIST = {
    "tree": [45, 160, 400],
    "shrub": [40, 150],
    "rock": [40, 150],
    "groundcover": [30, 60],
}


def log(*a):
    print("[veg]", *a, flush=True)


# ----------------------------------------------------------------------------------------------
# Small geometry helpers (numpy)
# ----------------------------------------------------------------------------------------------

def g2b(P: np.ndarray) -> np.ndarray:
    P = np.asarray(P, dtype=np.float64)
    return np.stack([P[:, 0], -P[:, 2], P[:, 1]], 1)


def b2g(P: np.ndarray) -> np.ndarray:
    P = np.asarray(P, dtype=np.float64)
    return np.stack([P[:, 0], P[:, 2], -P[:, 1]], 1)


def components(I: np.ndarray, nv: int) -> tuple[int, np.ndarray]:
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    e = np.concatenate([I[:, [0, 1]], I[:, [1, 2]]])
    A = coo_matrix((np.ones(len(e), np.uint8), (e[:, 0], e[:, 1])), shape=(nv, nv))
    return connected_components(A, directed=False)


def kmeans(X: np.ndarray, k: int, w: np.ndarray | None = None, iters: int = 10, seed: int = 1) -> np.ndarray:
    """Lloyd's k-means with a KD-tree assignment step. Returns labels (n,)."""
    rng = np.random.default_rng(seed)
    n = len(X)
    k = max(1, min(k, n))
    w = np.ones(n) if w is None else np.asarray(w, float)
    # k-means++-ish init: random weighted sample
    C = X[rng.choice(n, k, replace=False, p=w / w.sum())].copy()
    lab = np.zeros(n, np.int64)
    for _ in range(iters):
        _, lab = cKDTree(C).query(X)
        cnt = np.bincount(lab, weights=w, minlength=k)
        S = np.zeros_like(C)
        for d in range(X.shape[1]):
            S[:, d] = np.bincount(lab, weights=w * X[:, d], minlength=k)
        empty = cnt == 0
        C[~empty] = S[~empty] / cnt[~empty, None]
        if empty.any():  # re-seed empty clusters at random points
            C[empty] = X[rng.choice(n, int(empty.sum()), replace=False)]
    _, lab = cKDTree(C).query(X)
    # compact labels
    u, lab = np.unique(lab, return_inverse=True)
    return lab


def pca_frame(P: np.ndarray, up=(0.0, 1.0, 0.0), axis_hint: np.ndarray | None = None, trim=(2, 98)):
    """Card frame of a point cloud: origin, e1 (major in-plane axis), e2, e3 (normal, oriented toward `up`),
    and in-plane extents [amin, amax, bmin, bmax] (percentile-trimmed) plus depth range [cmin, cmax]."""
    c = P.mean(0)
    Q = P - c
    if len(P) < 4:
        e1, e2, e3 = np.eye(3)
    else:
        _, _, Vt = np.linalg.svd(Q[:: max(1, len(Q) // 4000)], full_matrices=False)
        e1, e2, e3 = Vt[0], Vt[1], Vt[2]
    if axis_hint is not None and np.dot(e1, axis_hint) < 0:
        e1 = -e1
    if np.dot(e3, up) < 0:
        e3 = -e3
    e2 = np.cross(e3, e1)
    a, b, cc = Q @ e1, Q @ e2, Q @ e3
    lo, hi = trim
    ext = np.array([np.percentile(a, lo), np.percentile(a, hi), np.percentile(b, lo), np.percentile(b, hi),
                    np.percentile(cc, lo), np.percentile(cc, hi)])
    return c, e1, e2, e3, ext


def fibonacci_dirs(n: int, upper_only=True) -> np.ndarray:
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - (i / n if upper_only else 2 * i / n))
    th = np.pi * (1 + 5 ** 0.5) * i
    d = np.stack([np.cos(th) * np.sin(phi), np.cos(phi), np.sin(th) * np.sin(phi)], 1)
    return d


def density_ao(query: np.ndarray, occluders: np.ndarray, weights: np.ndarray | None = None, cell: float = 0.25,
               sigma: float = 1.0, max_dist: float = 4.0, ndirs: int = 24, floor: float = 0.0) -> np.ndarray:
    """Ambient occlusion of points inside a volumetric crown. Occluder samples (e.g. needle/leaf centres with
    an area weight) are splatted into a voxel density grid; each query point marches ndirs rays (upper
    hemisphere plus a little below the horizon) and returns the mean transmittance exp(-sigma * optical depth).
    sigma is in units of (weight per m^3) -> 1/m: choose so that a dense crown core reaches ~0.2-0.3."""
    w = np.ones(len(occluders)) if weights is None else weights
    lo = occluders.min(0) - cell * 2
    hi = occluders.max(0) + cell * 2
    dims = np.ceil((hi - lo) / cell).astype(int) + 1
    idx = np.floor((occluders - lo) / cell).astype(int)
    grid = np.zeros(dims, np.float32)
    np.add.at(grid, (idx[:, 0], idx[:, 1], idx[:, 2]), w)
    grid /= cell ** 3
    dirs = fibonacci_dirs(ndirs, upper_only=False)
    dirs = dirs[dirs[:, 1] > -0.25]
    cosw = np.clip(dirs[:, 1] * 0.5 + 0.5, 0.15, 1.0)  # sky is brighter above: weight upward rays more
    steps = np.arange(cell * 0.5, max_dist, cell)
    T = np.zeros(len(query))
    for d, cw in zip(dirs, cosw):
        tau = np.zeros(len(query))
        for s in steps:
            p = query + d * s
            ii = np.floor((p - lo) / cell).astype(int)
            ok = np.all((ii >= 0) & (ii < dims), axis=1)
            v = np.zeros(len(query), np.float32)
            v[ok] = grid[ii[ok, 0], ii[ok, 1], ii[ok, 2]]
            tau += v * cell
        T += cw * np.exp(-sigma * tau)
    T /= cosw.sum()
    return floor + (1 - floor) * T


# ----------------------------------------------------------------------------------------------
# Blender mesh construction
# ----------------------------------------------------------------------------------------------

def mesh_object(name: str, Vg: np.ndarray, F: np.ndarray, uv: np.ndarray | None = None, normals: np.ndarray | None = None,
                wind: np.ndarray | None = None, color: np.ndarray | None = None, material=None, parent=None,
                uv_per_loop: bool = False):
    """Build a mesh object from glTF-space vertices Vg (n,3) and faces F (m,3|4). uv: (n,2) per vertex in
    Blender convention (v up) or (m*k,2) per loop. normals: (n,3) glTF-space custom vertex normals.
    wind: (n,3) -> FLOAT_VECTOR point attribute "_WIND". color: (n,3|4) -> point colour "Col" (COLOR_0 when the
    material multiplies base colour by it)."""
    V = g2b(Vg).astype(np.float32)
    F = np.asarray(F, dtype=np.int32)
    n, m, k = len(V), len(F), F.shape[1]
    me = bpy.data.meshes.new(name)
    me.vertices.add(n)
    me.vertices.foreach_set("co", V.ravel())
    me.loops.add(m * k)
    me.loops.foreach_set("vertex_index", F.ravel())
    me.polygons.add(m)
    me.polygons.foreach_set("loop_start", (np.arange(m, dtype=np.int32) * k))
    me.update(calc_edges=True)
    if uv is not None:
        lay = me.uv_layers.new(name="UVMap")
        UVl = uv if uv_per_loop else uv[F.ravel()]
        lay.data.foreach_set("uv", np.asarray(UVl, np.float32).ravel())
    if wind is not None:
        a = me.attributes.new("_WIND", "FLOAT_VECTOR", "POINT")
        a.data.foreach_set("vector", np.asarray(wind, np.float32).ravel())
    if color is not None:
        c = np.asarray(color, np.float32)
        if c.shape[1] == 3:
            c = np.concatenate([c, np.ones((len(c), 1), np.float32)], 1)
        a = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
        a.data.foreach_set("color", c.ravel())
        me.color_attributes.active_color = a
    me.polygons.foreach_set("use_smooth", np.ones(m, bool))
    if normals is not None:
        N = g2b(normals)
        N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
        me.normals_split_custom_set_from_vertices([tuple(x) for x in N.astype(np.float32)])
    me.validate(clean_customdata=False)
    if material is not None:
        me.materials.append(material)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if parent is not None:
        ob.parent = parent
    return ob


def mesh_arrays(ob) -> dict:
    """Read back an object's evaluated mesh (triangulated) into glTF-space numpy arrays."""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(deps)
    me = ev.to_mesh()
    me.calc_loop_triangles()
    nt = len(me.loop_triangles)
    tri_v = np.zeros(nt * 3, np.int32)
    me.loop_triangles.foreach_get("vertices", tri_v)
    co = np.zeros(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", co)
    out = {"V": b2g(co.reshape(-1, 3) @ np.array(ob.matrix_world.to_3x3()).T + np.array(ob.matrix_world.translation)),
           "F": tri_v.reshape(-1, 3)}
    ev.to_mesh_clear()
    return out


def decimate(ob, target_tris: int, planar=False) -> int:
    """Collapse-decimate ob in place to about target_tris triangles. Returns the resulting count."""
    have = common.triangle_count(ob)
    if have <= target_tris:
        return have
    mod = ob.modifiers.new("dec", "DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = max(0.0005, target_tris / have)
    mod.use_collapse_triangulate = True
    common.apply_modifiers(ob)
    return common.triangle_count(ob)


def copy_object(ob, name: str, parent=None):
    c = ob.copy()
    c.data = ob.data.copy()
    c.name = name
    c.data.name = name
    bpy.context.scene.collection.objects.link(c)
    c.parent = parent
    return c


# ----------------------------------------------------------------------------------------------
# Images and materials
# ----------------------------------------------------------------------------------------------

def resized(src: Path, max_px: int, tag: str = "") -> Path:
    """Copy of an image fitted inside max_px (cached as PNG/JPG next to the vegetation cache)."""
    src = Path(src)
    im = Image.open(src)
    if max(im.size) <= max_px:
        return src
    dst = VCACHE / "tex" / f"{src.stem}{tag}_{max_px}{src.suffix}"
    if not dst.exists() or dst.stat().st_mtime < src.stat().st_mtime:
        dst.parent.mkdir(parents=True, exist_ok=True)
        s = max_px / max(im.size)
        im = im.resize((max(1, round(im.size[0] * s)), max(1, round(im.size[1] * s))), Image.LANCZOS)
        if dst.suffix.lower() in (".jpg", ".jpeg"):
            im.convert("RGB").save(dst, quality=95)
        else:
            im.save(dst)
    return dst


def load_image(path: Path | str, non_color=False):
    img = bpy.data.images.load(str(path), check_existing=True)
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    img.alpha_mode = "STRAIGHT"
    return img


def material(name: str, base: Path | None = None, normal: Path | None = None, arm: Path | None = None,
             base_color=(0.5, 0.5, 0.5), roughness: float = 0.8, alpha_mask: bool = False, double_sided: bool = True,
             vertex_color: bool = False, normal_strength: float = 1.0, specular: float = 0.5, rough_tex_scale: float | None = None):
    """glTF-exportable Principled material. base: sRGB image (alpha in A when alpha_mask). arm: AO/rough/metal
    image (G -> roughness). vertex_color multiplies base colour by the point colour attribute "Col" (COLOR_0)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Roughness"].default_value = roughness
    b.inputs["Metallic"].default_value = 0.0
    # Keep glTF core PBR (F0 = 4 %): any other specular level exports KHR_materials_specular, which makes three.js
    # build a heavier MeshPhysicalMaterial for every vegetation instance.
    if "Specular IOR Level" in b.inputs:
        b.inputs["Specular IOR Level"].default_value = 0.5
    color_out = None
    if base is not None:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = load_image(base)
        t.interpolation = "Linear"
        color_out = t.outputs["Color"]
        if alpha_mask:
            lt = nt.nodes.new("ShaderNodeMath"); lt.operation = "LESS_THAN"; lt.inputs[1].default_value = 0.5
            sub = nt.nodes.new("ShaderNodeMath"); sub.operation = "SUBTRACT"; sub.inputs[0].default_value = 1.0
            nt.links.new(t.outputs["Alpha"], lt.inputs[0])
            nt.links.new(lt.outputs[0], sub.inputs[1])
            nt.links.new(sub.outputs[0], b.inputs["Alpha"])
    else:
        b.inputs["Base Color"].default_value = (*base_color, 1.0)
    if vertex_color:
        vc = nt.nodes.new("ShaderNodeVertexColor"); vc.layer_name = "Col"
        if color_out is not None:
            mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            nt.links.new(color_out, mix.inputs[6])
            nt.links.new(vc.outputs["Color"], mix.inputs[7])
            color_out = mix.outputs[2]
        else:
            color_out = vc.outputs["Color"]
    if color_out is not None:
        nt.links.new(color_out, b.inputs["Base Color"])
    if normal is not None:
        tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = load_image(normal, non_color=True)
        nm = nt.nodes.new("ShaderNodeNormalMap"); nm.inputs["Strength"].default_value = normal_strength
        nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    if arm is not None:
        ta = nt.nodes.new("ShaderNodeTexImage"); ta.image = load_image(arm, non_color=True)
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(ta.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], b.inputs["Roughness"])
    mat.use_backface_culling = not double_sided
    return mat


# ----------------------------------------------------------------------------------------------
# Foliage atlas baking: render real high-poly clusters (needles, leaves) top-down into atlas cells
# ----------------------------------------------------------------------------------------------

class Atlas:
    """Packs template cells (fixed-size rows) into a square atlas, renders them with Cycles, and returns
    per-template UV rectangles (Blender UV convention, v up)."""

    def __init__(self, size: int = 2048):
        self.size = size
        self.y = 0            # next free row (pixels from the top)
        self.cells = []       # (template id, x0, y0_top, w, h)
        self.items = []       # dicts: geometry for the render

    def band(self, cell_w: int, cell_h: int, count: int):
        """Reserve a band of cells; returns list of (x0, y0_top, w, h)."""
        per_row = self.size // cell_w
        out = []
        for i in range(count):
            r, c = divmod(i, per_row)
            out.append((c * cell_w, self.y + r * cell_h, cell_w, cell_h))
        rows = -(-count // per_row)
        self.y += rows * cell_h
        assert self.y <= self.size, "atlas overflow"
        return out

    def add(self, cell, P_local: np.ndarray, N_local: np.ndarray, UV_src: np.ndarray, F: np.ndarray, ext, pad_px: int = 4,
            mat_index: np.ndarray | None = None):
        """Place a cluster (card-local coords a, b, c; ext = [amin, amax, bmin, bmax]) into `cell` keeping its
        aspect (uniform scale), centred. Returns the UV rect (u0, v0, u1, v1) the card should use and the
        scale (px per metre)."""
        x0, y0, w, h = cell
        aw, bw = ext[1] - ext[0], ext[3] - ext[2]
        s = min((w - 2 * pad_px) / aw, (h - 2 * pad_px) / bw)
        # drop triangles poking out of the (trimmed) extent so nothing spills into neighbouring cells
        m = (pad_px - 0.5) / s
        inside = ((P_local[:, 0] >= ext[0] - m) & (P_local[:, 0] <= ext[1] + m) &
                  (P_local[:, 1] >= ext[2] - m) & (P_local[:, 1] <= ext[3] + m))
        keep = inside[F].all(1)
        F = F[keep]
        if mat_index is not None:
            mat_index = mat_index[keep]
        cw, ch = aw * s, bw * s
        ox = x0 + (w - cw) / 2
        oy_top = y0 + (h - ch) / 2
        # atlas pixel coords: x right, y down from the top. World for the render: X = x px, Y = size - y px.
        X = ox + (P_local[:, 0] - ext[0]) * s
        Ytop = oy_top + (ext[3] - P_local[:, 1]) * s   # +b goes up in the image
        Z = P_local[:, 2] * s
        self.items.append(dict(V=np.stack([X, self.size - Ytop, Z + 2000.0], 1) / 1000.0, N=N_local, UV=UV_src, F=F,
                               mi=mat_index))
        u0, u1 = ox / self.size, (ox + cw) / self.size
        v0, v1 = 1 - (oy_top + ch) / self.size, 1 - oy_top / self.size
        return (u0, v0, u1, v1), s

    def render(self, out_color: Path, out_normal: Path, src_materials: list[dict], samples: int = 24):
        """src_materials: list of {color: path, alpha: path|None (R channel), alpha_from_color: bool, uv_scale, uv_offset}.
        Writes straight-alpha RGBA color PNG and RGB tangent-space normal PNG (OpenGL, +Y up)."""
        common.reset_scene()
        sc = bpy.context.scene
        V = np.concatenate([it["V"] for it in self.items])
        Fs, off = [], 0
        for it in self.items:
            Fs.append(it["F"] + off)
            off += len(it["V"])
        F = np.concatenate(Fs)
        UV = np.concatenate([it["UV"] for it in self.items])
        N = np.concatenate([it["N"] for it in self.items])
        MI = np.concatenate([it["mi"] if it["mi"] is not None else np.zeros(len(it["F"]), np.int32) for it in self.items])
        # Build the mesh directly in Blender space (V is already Blender XYZ here).
        me = bpy.data.meshes.new("tpl")
        me.vertices.add(len(V)); me.vertices.foreach_set("co", V.astype(np.float32).ravel())
        me.loops.add(F.size); me.loops.foreach_set("vertex_index", F.astype(np.int32).ravel())
        me.polygons.add(len(F)); me.polygons.foreach_set("loop_start", np.arange(len(F), dtype=np.int32) * 3)
        me.update(calc_edges=True)
        lay = me.uv_layers.new(name="UVMap")
        lay.data.foreach_set("uv", UV[F.ravel()].astype(np.float32).ravel())
        me.polygons.foreach_set("use_smooth", np.ones(len(F), bool))
        me.polygons.foreach_set("material_index", MI.astype(np.int32))
        Nn = N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
        me.normals_split_custom_set_from_vertices([tuple(x) for x in Nn.astype(np.float32)])
        ob = bpy.data.objects.new("tpl", me)
        sc.collection.objects.link(ob)

        def make_mats(mode):
            mats = []
            for k, sm in enumerate(src_materials):
                mat = bpy.data.materials.new(f"tpl_{mode}_{k}")
                mat.use_nodes = True
                nt = mat.node_tree
                nt.nodes.clear()
                out = nt.nodes.new("ShaderNodeOutputMaterial")
                uvn = nt.nodes.new("ShaderNodeUVMap")
                tc = nt.nodes.new("ShaderNodeTexImage"); tc.image = load_image(sm["color"]); tc.interpolation = "Closest" if sm.get("closest") else "Linear"
                nt.links.new(uvn.outputs["UV"], tc.inputs["Vector"])
                if sm.get("alpha"):
                    ta = nt.nodes.new("ShaderNodeTexImage"); ta.image = load_image(sm["alpha"], non_color=True)
                    nt.links.new(uvn.outputs["UV"], ta.inputs["Vector"])
                    alpha = ta.outputs["Color"]
                else:
                    alpha = tc.outputs["Alpha"]
                # binary-ish coverage at the source texel scale (the source cards are alpha-clipped)
                gt = nt.nodes.new("ShaderNodeMath"); gt.operation = "GREATER_THAN"; gt.inputs[1].default_value = sm.get("cutoff", 0.5)
                nt.links.new(alpha, gt.inputs[0])
                tr = nt.nodes.new("ShaderNodeBsdfTransparent")
                em = nt.nodes.new("ShaderNodeEmission")
                mix = nt.nodes.new("ShaderNodeMixShader")
                nt.links.new(gt.outputs[0], mix.inputs["Fac"])
                nt.links.new(tr.outputs[0], mix.inputs[1])
                nt.links.new(em.outputs[0], mix.inputs[2])
                nt.links.new(mix.outputs[0], out.inputs["Surface"])
                if mode == "color":
                    if sm.get("tint") is not None:
                        mm = nt.nodes.new("ShaderNodeMix"); mm.data_type = "RGBA"; mm.blend_type = "MULTIPLY"
                        mm.inputs["Factor"].default_value = 1.0
                        nt.links.new(tc.outputs["Color"], mm.inputs[6])
                        mm.inputs[7].default_value = (*sm["tint"], 1.0)
                        nt.links.new(mm.outputs[2], em.inputs["Color"])
                    else:
                        nt.links.new(tc.outputs["Color"], em.inputs["Color"])
                else:
                    geo = nt.nodes.new("ShaderNodeNewGeometry")
                    # n' = backfacing ? -n : n ; color = n'*0.5+0.5 (world = card frame)
                    sgn = nt.nodes.new("ShaderNodeMath"); sgn.operation = "MULTIPLY_ADD"
                    nt.links.new(geo.outputs["Backfacing"], sgn.inputs[0]); sgn.inputs[1].default_value = -2.0; sgn.inputs[2].default_value = 1.0
                    vm = nt.nodes.new("ShaderNodeVectorMath"); vm.operation = "SCALE"
                    nt.links.new(geo.outputs["Normal"], vm.inputs[0]); nt.links.new(sgn.outputs[0], vm.inputs["Scale"])
                    ma = nt.nodes.new("ShaderNodeVectorMath"); ma.operation = "MULTIPLY_ADD"
                    nt.links.new(vm.outputs[0], ma.inputs[0]); ma.inputs[1].default_value = (0.5, 0.5, 0.5); ma.inputs[2].default_value = (0.5, 0.5, 0.5)
                    nt.links.new(ma.outputs[0], em.inputs["Color"])
                mats.append(mat)
            return mats

        cam_data = bpy.data.cameras.new("tplcam")
        cam_data.type = "ORTHO"
        cam_data.ortho_scale = self.size / 1000.0
        cam_data.clip_start = 0.01
        cam_data.clip_end = 100.0
        cam = bpy.data.objects.new("tplcam", cam_data)
        sc.collection.objects.link(cam)
        cam.location = (self.size / 2000.0, self.size / 2000.0, 50.0)
        cam.rotation_euler = (0, 0, 0)
        sc.camera = cam
        sc.render.engine = "CYCLES"
        sc.cycles.device = "CPU"
        sc.cycles.samples = samples
        sc.cycles.use_denoising = False
        sc.cycles.max_bounces = 0
        sc.cycles.transparent_max_bounces = 64
        sc.cycles.filter_width = 1.0
        sc.render.film_transparent = True
        sc.render.resolution_x = sc.render.resolution_y = self.size
        sc.render.resolution_percentage = 100
        sc.render.image_settings.file_format = "PNG"
        sc.render.image_settings.color_mode = "RGBA"
        sc.render.image_settings.color_depth = "8"
        sc.world = bpy.data.worlds.new("black")
        for mode, path, vt in (("color", out_color, "Standard"), ("normal", out_normal, "Raw")):
            ob.data.materials.clear()
            for m in make_mats(mode):
                ob.data.materials.append(m)
            sc.view_settings.view_transform = vt
            sc.view_settings.look = "None"
            sc.view_settings.exposure = 0
            sc.view_settings.gamma = 1
            sc.render.filepath = str(path)
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            bpy.ops.render.render(write_still=True)
        return out_color, out_normal


def finish_atlas(color_png: Path, normal_png: Path, out_albedo: Path, out_normal: Path, bands: list[tuple[int, int, float, float]] = (),
                 color_gain=(1.0, 1.0, 1.0), target_mean=None):
    """Post-process a rendered atlas: optional per-band alpha softening/boost for far LODs
    (bands = [(y0, y1, blur_px, alpha_gain)]), colour bleeding into transparent texels (so mipmaps don't fringe),
    flat normals where transparent. Writes RGBA albedo and RGB normal PNGs."""
    C = np.asarray(Image.open(color_png).convert("RGBA")).astype(np.float32) / 255.0
    Nm = np.asarray(Image.open(normal_png).convert("RGBA")).astype(np.float32) / 255.0
    A = C[..., 3].copy()
    for (y0, y1, blur, gain) in bands:
        if blur <= 0 and gain == 1.0:
            continue
        sub = Image.fromarray((A[y0:y1] * 255).astype(np.uint8))
        if blur > 0:
            sub = sub.filter(ImageFilter.GaussianBlur(blur))
        a = np.asarray(sub).astype(np.float32) / 255.0
        A[y0:y1] = np.clip(np.maximum(A[y0:y1], a * gain), 0, 1)
    rgb = C[..., :3]
    if target_mean is not None:  # calibrate albedo in linear space (texture values are sRGB)
        lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
        m = C[..., 3] > 0.5
        mean = lin[m].mean(0)
        gain = np.array(target_mean, np.float32) / np.maximum(mean, 1e-4)
        lin = np.clip(lin * gain, 0, 1)
        rgb = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
        log(f"atlas albedo mean {mean.round(3)} -> {np.array(target_mean)} (gain {gain.round(2)})")
    rgb = rgb * np.array(color_gain, np.float32)
    # push-pull fill of RGB into transparent areas (weights = original coverage)
    W = (C[..., 3] > 0.02).astype(np.float32)
    rgb = _pushpull(rgb, W)
    n = Nm[..., :3] * 2 - 1
    n = _pushpull(n, W, default=np.array([0, 0, 1], np.float32))
    n[..., 2] = np.maximum(n[..., 2], 0.15)
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
    alb = np.concatenate([np.clip(rgb, 0, 1), A[..., None]], -1)
    Image.fromarray((alb * 255 + 0.5).astype(np.uint8), "RGBA").save(out_albedo)
    Image.fromarray(((n * 0.5 + 0.5) * 255 + 0.5).astype(np.uint8), "RGB").save(out_normal)
    return out_albedo, out_normal


def _pushpull(img: np.ndarray, w: np.ndarray, default=None) -> np.ndarray:
    """Fill texels with w == 0 from a pyramid of weighted averages of their neighbourhood."""
    levels = []
    cur, cw = img * w[..., None], w.copy()
    while min(cw.shape) > 1:
        levels.append((cur, cw))
        h, wd = cw.shape
        h2, w2 = h // 2, wd // 2
        cur = cur[: h2 * 2, : w2 * 2].reshape(h2, 2, w2, 2, -1).sum((1, 3))
        cw = cw[: h2 * 2, : w2 * 2].reshape(h2, 2, w2, 2).sum((1, 3))
    avg = cur / np.maximum(cw[..., None], 1e-6)
    if cw.max() == 0 and default is not None:
        avg[:] = default
    for lc, lw in reversed(levels):
        h, wd = lw.shape
        up = np.repeat(np.repeat(avg, 2, 0), 2, 1)
        up = np.pad(up, ((0, h - up.shape[0]), (0, wd - up.shape[1]), (0, 0)), mode="edge")
        a = lc / np.maximum(lw[..., None], 1e-6)
        m = (lw > 0)[..., None]
        avg = np.where(m, a, up)
    return avg


# ----------------------------------------------------------------------------------------------
# Cards
# ----------------------------------------------------------------------------------------------

def card_geometry(frames: list, uvrects: list, fold: float = 0.0, flip_b: np.ndarray | None = None, bend: float = 0.0,
                  cross: np.ndarray | None = None):
    """Cards for clusters. Per frame (o, e1, e2, e3, ext=[amin, amax, bmin, bmax, cmin, cmax]):
      * default: a quad in the (e1, e2) plane (fold == 0: 4 verts, 2 tris) or a V-folded card (fold > 0: 6 verts,
        4 tris, side edges lifted by fold * half width along e3);
      * cross[i]: two flat quads, (e1, e2) and (e1, e3), for bushy (bottlebrush) clusters.
    bend droops the far end along -e3 by bend * length. Returns V (n,3), F (m,3), UV (n,2) (Blender v-up),
    card index per vertex, a-parameter 0..1 per vertex (0 at the cluster's inner end)."""
    Vs, Fs, UVs, cid, apar = [], [], [], [], []
    off = 0

    def strip(i, o, ea, eb, en, amin, amax, bs, lifts, rect, fb, bend_dir):
        nonlocal off
        u0, v0, u1, v1 = rect
        L = amax - amin
        bmin, bmax = bs[0], bs[-1]
        for a in (amin, amax):
            t = (a - amin) / max(L, 1e-6)
            droop = -bend * L * t * t
            for b, lift in zip(bs, lifts):
                p = o + a * ea + b * eb + lift * en + droop * bend_dir
                Vs.append(p)
                tb = (b - bmin) / max(bmax - bmin, 1e-6)
                if fb:
                    tb = 1 - tb
                UVs.append((u0 + (u1 - u0) * t, v0 + (v1 - v0) * tb))
                cid.append(i)
                apar.append(t)
        nb = len(bs)
        for j in range(nb - 1):
            a0, a1 = off + j, off + j + 1
            b0, b1 = off + nb + j, off + nb + j + 1
            Fs.append((a0, b0, b1))   # normal = ea x eb
            Fs.append((a0, b1, a1))
        off += 2 * nb

    for i, ((o, e1, e2, e3, ext), rect) in enumerate(zip(frames, uvrects)):
        amin, amax, bmin, bmax = ext[:4]
        fb = flip_b is not None and bool(flip_b[i])
        if cross is not None and cross[i]:
            strip(i, o, e1, e2, e3, amin, amax, [bmin, bmax], [0.0, 0.0], rect, fb, e3)
            cmin, cmax = ext[4], ext[5]
            strip(i, o, e1, e3, -e2, amin, amax, [cmin, cmax], [0.0, 0.0], rect, not fb, e3)
        elif fold > 0:
            h = fold * (bmax - bmin) / 2
            strip(i, o, e1, e2, e3, amin, amax, [bmin, (bmin + bmax) / 2, bmax], [h, 0.0, h], rect, fb, e3)
        else:
            strip(i, o, e1, e2, e3, amin, amax, [bmin, bmax], [0.0, 0.0], rect, fb, e3)
    return np.array(Vs), np.array(Fs, np.int64), np.array(UVs), np.array(cid), np.array(apar)


def crossed_cards(frames: list, rects_top: list, rects_side: list, flip_b: np.ndarray | None = None, bend: float = 0.0):
    """Two flat quads per cluster: (e1, e2) with rects_top[i] and (e1, e3) with rects_side[i] (side view template).
    Returns V, F, UV, card index per vertex, a-parameter 0..1 per vertex."""
    Vs, Fs, UVs, cid, apar = [], [], [], [], []
    for i, ((o, e1, e2, e3, ext), rt, rs) in enumerate(zip(frames, rects_top, rects_side)):
        amin, amax, bmin, bmax, cmin, cmax = ext[:6]
        L = max(amax - amin, 1e-6)
        fb = flip_b is not None and bool(flip_b[i])
        for (eb, lo, hi, rect, en) in ((e2, bmin, bmax, rt, e3), (e3, cmin, cmax, rs, -e2)):
            base = len(Vs)
            u0, v0, u1, v1 = rect
            for a in (amin, amax):
                t = (a - amin) / L
                droop = -bend * L * t * t
                for b in (lo, hi):
                    Vs.append(o + a * e1 + b * eb + droop * e3)
                    tb = (b - lo) / max(hi - lo, 1e-6)
                    if fb:
                        tb = 1 - tb
                    UVs.append((u0 + (u1 - u0) * t, v0 + (v1 - v0) * tb))
                    cid.append(i)
                    apar.append(t)
            a0, a1, b0, b1 = base, base + 1, base + 2, base + 3
            Fs.append((a0, b0, b1))
            Fs.append((a0, b1, a1))
    return np.array(Vs), np.array(Fs, np.int64), np.array(UVs), np.array(cid), np.array(apar)


def card_normals_from_faces(V: np.ndarray, F: np.ndarray) -> np.ndarray:
    """Area-weighted vertex normals from faces (cards share no vertices, so this is per card)."""
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    N = np.zeros_like(V)
    for k in range(3):
        np.add.at(N, F[:, k], fn)
    return N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)


def merge_by_distance(ob, dist: float = 1e-4) -> None:
    """Weld duplicate vertices (glTF splits them at UV seams; Blender keeps UVs per loop)."""
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


# ----------------------------------------------------------------------------------------------
# Export, manifest fragment, previews
# ----------------------------------------------------------------------------------------------

def export_and_optimize(model_id: str, lod_roots: list, max_texture: int = 2048, quality: int = 88) -> dict:
    glb = VCACHE / "export" / f"{model_id}.glb"
    common.export_glb(glb, lod_roots)
    out = common.MODELS_OUT / f"{model_id}.glb.png"
    stats = common.optimize(glb, out, max_texture=max_texture, quality=quality)
    log(model_id, "->", out.name, f"{stats['bytes'] / 1048576:.2f} MiB", stats["lods"])
    return stats


def bounds_g(objs: list) -> dict:
    mins, maxs = [], []
    for ob in objs:
        if ob.type != "MESH":
            continue
        d = mesh_arrays(ob)
        if len(d["V"]):
            mins.append(d["V"].min(0)); maxs.append(d["V"].max(0))
    lo = np.min(mins, 0); hi = np.max(maxs, 0)
    return {"min": [round(float(x), 3) for x in lo], "max": [round(float(x), 3) for x in hi]}


def write_entry(model_id: str, entry: dict) -> None:
    """Insert/replace this id in public/data/manifests/vegetation.json (atomic write)."""
    frag = {"models": {}}
    if FRAGMENT.exists():
        try:
            frag = json.loads(FRAGMENT.read_text())
        except Exception:
            pass
    frag.setdefault("models", {})[model_id] = entry
    frag["models"] = dict(sorted(frag["models"].items()))
    FRAGMENT.parent.mkdir(parents=True, exist_ok=True)
    tmp = FRAGMENT.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(frag, indent=1) + "\n")
    tmp.replace(FRAGMENT)


def model_entry(model_id: str, lod_names: list[str], colliders: list, bounds: dict, cast_shadow: bool, wind: float) -> dict:
    cat = CATALOG[model_id]["category"]
    dist = LOD_DIST[cat if cat in LOD_DIST else "rock"]
    return {
        "file": f"models/{model_id}.glb.png",
        "category": cat,
        "lods": [{"node": n, "maxDistance": d} for n, d in zip(lod_names, dist)],
        "colliders": colliders,
        "bounds": bounds,
        "castShadow": cast_shadow,
        "wind": wind,
    }


def golden_world(sun_elev: float = 15.0, sun_rot: float = 200.0, strength: float = 1.0):
    """Physical sky for previews (sun at sun_elev degrees)."""
    common.preview_world(sun_elevation_deg=sun_elev, sun_rotation_deg=sun_rot, strength=strength)


def ground_plane(size: float = 60.0, color=(0.075, 0.07, 0.05)):
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, 0))
    g = bpy.context.active_object
    g.name = "PrevGround"
    m = bpy.data.materials.new("PrevGround")
    m.use_nodes = True
    bs = m.node_tree.nodes["Principled BSDF"]
    bs.inputs["Base Color"].default_value = (*color, 1)
    bs.inputs["Roughness"].default_value = 0.95
    g.data.materials.append(m)
    return g


def render(path: Path, cam_loc, target, size=(800, 600), samples: int = 24, lens: float = 50.0, exposure: float = 0.0):
    """Cycles CPU preview (no extra ground; call ground_plane() yourself)."""
    return common.render_preview(path, cam_loc, target, size=size, samples=samples, lens=lens, ground=False, exposure=exposure)


def run_isolated(args: list[str]) -> int:
    """Run this build for one id in a fresh interpreter (frees Blender/numpy memory between models)."""
    return subprocess.call([sys.executable, *args])
