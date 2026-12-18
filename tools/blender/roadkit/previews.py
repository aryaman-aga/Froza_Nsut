"""Preview scenes for the road-furniture kit (Task 6b). Cycles (common.set_cycles_device), small and low-sample.

Instances are placed in GAME space (x east, y up, z south; model front +Z) exactly like the world builder
does it (origin + quaternion), then converted to Blender with C = (x, -z, y): this checks the placement
conventions, not just the meshes.
"""
from __future__ import annotations

import math
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector

import common
from common import PREVIEWS, polyhaven_texture
from geom import MeshBuilder, uv_tile
import materials

OUT = PREVIEWS / "roadkit"
C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
CI = C.transposed()


def g2b(x, y, z):
    return Vector((x, -z, y))


def quat_dir(d) -> Quaternion:
    """Game-space rotation taking model +Z to direction d (yaw about +Y, then pitch), no roll."""
    dx, dy, dz = d
    yaw = math.atan2(dx, dz)
    pitch = -math.asin(max(-1.0, min(1.0, dy / math.sqrt(dx * dx + dy * dy + dz * dz))))
    return Quaternion((0, 1, 0), yaw) @ Quaternion((1, 0, 0), pitch)


def inst(id_: str, p, q: Quaternion, lod: int = 0, scale: float = 1.0):
    """Linked instance of a kit item's LOD mesh at game position p with game rotation q."""
    src = bpy.data.objects.get(f"{id_}.L{lod}")
    if src is None:
        return None
    ob = bpy.data.objects.new(f"inst_{id_}", src.data)
    bpy.context.scene.collection.objects.link(ob)
    Mg = Matrix.Translation(Vector(p)) @ q.to_matrix().to_4x4() @ Matrix.Scale(scale, 4)
    ob.matrix_world = C @ Mg @ CI
    return ob


def hide_kit(info):
    for inf in info.values():
        for o in [inf["root"], *inf["root"].children_recursive]:
            o.hide_render = True
            o.hide_viewport = True


def _mat_from_ph(name, pid, tile_tint=(1, 1, 1), rough=None):
    files = polyhaven_texture(pid, res="1k", maps=("Diffuse", "nor_gl", "arm"), fmt="jpg")
    return materials.pbr(name, {"albedo": files["Diffuse"], "normal": files["nor_gl"], "arm": files["arm"]}, tint=tile_tint)


def grass_mat():
    return _mat_from_ph("PrevGrass", "leafy_grass", tile_tint=(0.42, 0.62, 0.30))


def camera(loc_g, target_g, lens=35.0, name="PrevCam"):
    sc = bpy.context.scene
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.clip_start = 0.05
    cam = bpy.data.objects.new(name, cd)
    sc.collection.objects.link(cam)
    loc, tgt = g2b(*loc_g), g2b(*target_g)
    cam.location = loc
    cam.rotation_euler = (tgt - loc).to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam
    return cam


def sky(elev=16.0, rot=200.0, strength=0.35):
    common.preview_world(sun_elevation_deg=elev, sun_rotation_deg=rot, strength=strength)


# ----------------------------------------------------------------------------------------------
# Road + terrain helpers (an arc in game space with a vertical curve)
# ----------------------------------------------------------------------------------------------

class Arc:
    """Left-hand curve of radius R starting at the origin heading +Z; height y(s) with grade rising."""

    def __init__(self, R=48.0, length=70.0, g1=0.0, g2=0.08, width=6.5):
        self.R, self.L, self.g1, self.g2, self.w = R, length, g1, g2, width

    def y(self, s):
        s = min(max(s, -30.0), self.L + 30.0)
        k = (self.g2 - self.g1) / self.L
        return self.g1 * s + 0.5 * k * s * s

    def point(self, s, u=0.0):
        """Game (x, y, z) at arc length s and lateral u (+ right). Bank 0."""
        th = s / self.R
        cx, cz = self.R * (1 - math.cos(th)), self.R * math.sin(th)
        rx, rz = -math.cos(th), math.sin(th)          # right vector
        return (cx + u * rx, self.y(s), cz + u * rz)

    def heading(self, s):
        return s / self.R

    def su(self, x, z):
        th = math.atan2(z, self.R - x)
        d = math.hypot(x - self.R, z)
        return self.R * th, d - self.R


def road_mesh(arc: Arc, mat_road, mat_line, s0=-30.0, s1=100.0, step=1.0):
    b = MeshBuilder("PrevRoad")
    half = arc.w / 2 + 0.6
    n = int((s1 - s0) / step)
    rows = []
    for i in range(n + 1):
        s = s0 + i * step
        rows.append([b.v(g2b(*arc.point(s, u))) for u in (-half, half)])
    t = uv_tile(4.0)
    for i in range(n):
        sa, sb = s0 + i * step, s0 + (i + 1) * step
        a, c = rows[i], rows[i + 1]
        b.face([a[0], a[1], c[1], c[0]], [t(0, sa), t(2 * half, sa), t(2 * half, sb), t(0, sb)], mat_road)
    # markings: edge lines (solid) and centre dashes, 2 cm above the surface
    lw = uv_tile(1.0)
    for u0, solid in ((-arc.w / 2 + 0.25, True), (arc.w / 2 - 0.25, True), (0.0, False)):
        for i in range(n):
            sa, sb = s0 + i * step, s0 + (i + 1) * step
            if not solid and (int(sa // 3) % 2 == 1):
                continue
            pa0, pa1 = arc.point(sa, u0 - 0.06), arc.point(sa, u0 + 0.06)
            pb0, pb1 = arc.point(sb, u0 - 0.06), arc.point(sb, u0 + 0.06)
            ids = [b.v(g2b(p[0], p[1] + 0.006, p[2])) for p in (pa0, pa1, pb1, pb0)]
            b.face(ids, [lw(0, 0), lw(1, 0), lw(1, 1), lw(0, 1)], mat_line)
    ob = b.build()
    return ob


def ground_mesh(arc: Arc, mat, size=700.0, res=160, drop_out=0.10, rise_in=0.12):
    b = MeshBuilder("PrevGround")
    ids = []
    cx, cz = arc.point(arc.L * 0.5)[0], arc.point(arc.L * 0.5)[2]
    t = uv_tile(3.0)
    for j in range(res + 1):
        row = []
        for i in range(res + 1):
            x = cx - size / 2 + size * i / res
            z = cz - size / 2 + size * j / res
            s, u = arc.su(x, z)
            y = arc.y(s) - 0.12
            a = abs(u) - (arc.w / 2 + 1.4)
            if a > 0:
                if u > 0:      # embankment dropping away, then a valley floor rising to distant slopes
                    y += -drop_out * min(a, 25.0) + 0.08 * max(a - 70.0, 0.0)
                else:
                    y += rise_in * a
            row.append((b.v(g2b(x, y, z)), (x, z)))
        ids.append(row)
    for j in range(res):
        for i in range(res):
            a, bb, c, d = ids[j][i], ids[j][i + 1], ids[j + 1][i + 1], ids[j + 1][i]
            quad = [a, d, c, bb]   # CCW from above in Blender (z south -> -y)
            b.face([q[0] for q in quad], [t(q[1][0], -q[1][1]) for q in quad], mat)
    return b.build()


def chain(points_fn, s0, s1, seg=4.0, step=0.05):
    """Walk an offset curve and return chord endpoints exactly `seg` metres apart (3D)."""
    pts = [points_fn(s0)]
    s = s0
    while s < s1:
        p0 = Vector(pts[-1])
        ss = s
        while ss < s1 + 5 and (Vector(points_fn(ss)) - p0).length < seg:
            ss += step
        # refine
        lo, hi = ss - step, ss
        for _ in range(30):
            mid = 0.5 * (lo + hi)
            if (Vector(points_fn(mid)) - p0).length < seg:
                lo = mid
            else:
                hi = mid
        s = 0.5 * (lo + hi)
        if s > s1:
            break
        pts.append(points_fn(s))
    return pts


def place_run(id_, pts, lod=0):
    """Chained segments between consecutive points, all oriented along the run (+Z = from a to c), as
    tools/world/placements.py does for both road sides. Returns [(a, c, dir)]."""
    out = []
    for a, c in zip(pts[:-1], pts[1:]):
        a, c = Vector(a), Vector(c)
        d = (c - a).normalized()
        inst(id_, (a + c) / 2, quat_dir(d), lod)
        out.append((a, c, d))
    return out


def place_ends(segs, lod=0):
    """guardrail_end as placements.py places it (origin 0.75 m beyond each end joint, no pitch, pointing
    away from the run), but at the joint's height (the fix proposed in docs/progress/T6b.md)."""
    for (a, c, d), start in ((segs[0], True), (segs[-1], False)):
        h = Vector((d.x, 0.0, d.z)).normalized() * (-1.0 if start else 1.0)
        inst("guardrail_end", (a if start else c) + h * 0.75, quat_dir(h), lod)


def offset_run(arc, u, l0, l1, seg=4.0):
    """Points every `seg` m of horizontal arc length along the offset curve at lateral u (like chain_along)."""
    k = arc.R / (arc.R + u)
    n = int((l1 - l0) // seg)
    return [arc.point((l0 + i * seg) * k, u) for i in range(n + 1)]


# ----------------------------------------------------------------------------------------------
# Scenes
# ----------------------------------------------------------------------------------------------

def scene_guardrail_curve(info, M, samples):
    hide_kit(info)
    sky(elev=14.0, rot=145.0)
    arc = Arc(R=46.0, length=70.0, g1=0.0, g2=0.09)
    road = _mat_from_ph("PrevAsphalt", "asphalt_02")
    line = materials.pbr("PrevLine", None, tint=(0.75, 0.75, 0.72), roughness=0.55)
    grass = grass_mat()
    road_mesh(arc, road, line)
    ground_mesh(arc, grass)
    ub = arc.w / 2 + 0.75
    pts = offset_run(arc, ub, 6.0, 70.0)
    segs = place_run("guardrail_4m", pts)
    place_ends(segs)
    # inner (left) side: delineators every 12.5 m (yaw + pi like placements.py), then a guardrail run
    s = 0.0
    while s < 33:
        p = arc.point(s, -(arc.w / 2 + 0.9))
        inst("delineator", p, Quaternion((0, 1, 0), arc.heading(s) + math.pi))
        s += 12.5
    lsegs = place_run("guardrail_4m", offset_run(arc, -ub, 40.0, 76.0))
    place_ends(lsegs)
    for k, s in ((("sign_curve_left", -8.0),) if "sign_curve_left" in info else ()):
        p = arc.point(s, arc.w / 2 + 1.2)
        inst(k, p, Quaternion((0, 1, 0), arc.heading(s) + math.pi))
    # 1: driver's view into the curve
    cam_p = arc.point(-6.0, 1.7)
    tgt = arc.point(22.0, 2.5)
    camera((cam_p[0], cam_p[1] + 1.15, cam_p[2]), (tgt[0], tgt[1] + 0.4, tgt[2]), lens=30)
    render(OUT / "guardrail_curve.png", samples=samples)
    # 2: close-up of joints from the traffic side, on the steeper part
    a = Vector(pts[10])
    p = arc.point(42.0, 0.6)
    camera((p[0], p[1] + 1.0, p[2]), (a[0], a[1] + 0.45, a[2]), lens=40)
    render(OUT / "guardrail_joints.png", samples=samples)
    # 3: from behind/above (posts, end ramp)
    e = Vector(pts[-1])
    camera((e[0] - 1.0, e[1] + 1.6, e[2] + 3.2), (e[0], e[1] + 0.35, e[2] - 0.6), lens=32)
    render(OUT / "guardrail_end.png", samples=samples)


def scene_signs(info, M, samples, ids=None):
    """Signs side by side, seen from the front at eye height."""
    hide_kit(info)
    sky(elev=24.0, rot=160.0)
    grass = grass_mat()
    ids = ids or [k for k in info if k.startswith(("sign_", "chevron_", "km_", "delin", "snow_"))]
    x = 0.0
    xs = []
    for k in ids:
        w = 2.6 if "direction" in k else (2.0 if "place" in k else 1.2)
        x += w / 2
        inst(k, (x, 0, 0), Quaternion((0, 1, 0), 0.0))
        xs.append(x)
        x += w / 2 + 0.3
    bpy.ops.mesh.primitive_plane_add(size=400, location=(x / 2, 0, -0.02))
    bpy.context.active_object.data.materials.append(grass)
    span = x
    camera((span / 2, 1.6, span * 0.62 + 2), (span / 2, 1.5, 0), lens=40)
    render(OUT / "signs.png", size=(800, 400), samples=samples)


def scene_lineup(info, M, samples):
    """Every built item in a row (game space), 3/4 view from the front."""
    hide_kit(info)
    sky(elev=20.0, rot=150.0)
    grass = grass_mat()
    import kit
    x = 0.0
    for k in info:
        w = kit.REGISTRY[k].width
        x += w / 2
        inst(k, (x, 0, 0), Quaternion((0, 1, 0), 0.0))
        x += w / 2 + 0.4
    bpy.ops.mesh.primitive_plane_add(size=600, location=(x / 2, 0, -0.01))
    bpy.context.active_object.data.materials.append(grass)
    camera((x * 0.5 + 2, 3.5, x * 0.55 + 4), (x / 2, 0.8, 0), lens=30)
    render(OUT / "lineup.png", size=(800, 450), samples=samples)


SCENES = {"guardrail_curve": scene_guardrail_curve, "signs": scene_signs, "lineup": scene_lineup}


def render(name_or_path, info=None, M=None, samples=32, **kw):  # noqa: F811 (dispatcher)
    if isinstance(name_or_path, Path):
        return _render_file(name_or_path, samples=samples, **kw)
    return SCENES[name_or_path](info, M, samples)


def _render_file(path: Path, size=(800, 450), samples=32, exposure=-2.2):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    common.set_cycles_device(sc)
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 6
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.resolution_percentage = 100
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.exposure = exposure
    try:
        sc.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass
    sc.render.image_settings.file_format = "PNG"
    sc.render.filepath = str(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)
    print(f"preview: {path}")
