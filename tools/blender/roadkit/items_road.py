"""Road-edge items: guardrail set, parapet, delineator, snow pole, km stone, chevrons, signs (Task 6b).

Blender coordinates (Z up, game front +Z = Blender -Y, game +X = Blender +X). See kit.py.

Placement conventions (documented in docs/progress/T6b.md):
* guardrail_4m: double-sided W-beam (beams at x = +-0.162) on centred posts, so either road side works
  with runs oriented along +s. Beams span z in [-2.16, 1.84] plus a splice lap to z = +2.16 riding 6 mm
  proud over the next segment; one post at z = -2. Chain segments end to end: origin = midpoint of
  consecutive barrier points 4 m apart, +Z along the chord (yaw + pitch).
* guardrail_end: centred on its origin, z in [-0.75, 0.75], pointing away from the run along +Z: origin
  0.75 m beyond the run's end joint (rotated 180 degrees at the run's start). Beams start with a 12 mm
  proud splice lap at z = -0.91 (0.16 m inside the joint), stay level, then ramp into a concrete anchor.
* parapet_4m: symmetric stone wall, z in [-2, 2] with rounded (revolved) ends of radius = half the
  thickness, so chained segments close the wedge gaps on curves; body reaches 0.8 m below the origin.
* Signs face +Z (toward the traffic that should read them). Delineators follow the world builder: +Z points
  along the near lane's travel direction, so its drivers see the -Z face (rectangular reflector); the
  +Z face carries the two round reflectors seen by the opposite direction.
"""
from __future__ import annotations

import math

from mathutils import Matrix, Vector

import signs as S
from geom import (MeshBuilder, box, cylinder, lathe, polygon_prism, sweep, uv_point, uv_rect, uv_tile)
from kit import box_c, cyl_c, item

A = S.ATLAS
HC = 0.60            # beam centre height
LAP = 0.16           # splice half-length
LAP_OFF = 0.006      # lap rides proud of the next beam
SHEET = 0.004


def sw(name: str) -> tuple[float, float]:
    """Centre pixel of an atlas swatch."""
    x0, y0, x1, y1 = S.SWATCH[name]
    return ((x0 + x1) / 2, (y0 + y1) / 2)


def swatch_uv(name: str):
    return uv_point(A, *sw(name))


def face_uv(face_key: str, z0: float = 0.0, x0: float = 0.0, flip_u: bool = False):
    """UV for plate coordinates: Blender (x, z) minus the plate origin (x0, z0)."""
    f = S.FACES[face_key]
    g = uv_rect(A, f.rect, f.x_range, f.y_range, flip_u=flip_u)
    return lambda x, z: g(x - x0, z - z0)


def galv_post_uv():
    """Galvanised strip in the atlas: u = circumference (0.24 m), v = height (3.6 m from z = -0.5)."""
    x0, y0, x1, y1 = S.SWATCH["galv"]
    g = uv_rect(A, (x0 + 1, y0 + 1, x1 - 1, y1 - 1), (0.0, S.GALV_STRIP_M[0]), (0.0, S.GALV_STRIP_M[1]))
    return lambda u, v: g(u % S.GALV_STRIP_M[0], min(max(v + 0.5, 0.0), S.GALV_STRIP_M[1]))


# ----------------------------------------------------------------------------------------------
# W-beam guardrail
# ----------------------------------------------------------------------------------------------

def w_front(detail: int):
    """Front surface of the W profile (x toward traffic, y relative to the beam centre), bottom -> top."""
    half = [(-0.036, -0.156), (-0.029, -0.149), (-0.004, -0.134), (0.024, -0.114), (0.038, -0.095),
            (0.042, -0.075), (0.036, -0.055), (0.012, -0.037), (-0.016, -0.021), (-0.032, -0.009), (-0.036, 0.0)]
    if detail == 0:
        pts = half + [(x, -y) for (x, y) in reversed(half[:-1])]
    else:
        coarse = [half[0], half[3], half[5], half[7], half[10]]
        pts = coarse + [(x, -y) for (x, y) in reversed(coarse[:-1])]
    return pts


def w_profile(detail: int):
    """Closed W-beam section (sheet thickness 4 mm), counter-clockwise seen looking along +Y (x right)."""
    front = w_front(detail)
    back = []
    n = len(front)
    for i, (x, y) in enumerate(front):
        a = front[max(i - 1, 0)]
        b = front[min(i + 1, n - 1)]
        tx, ty = b[0] - a[0], b[1] - a[1]
        L = math.hypot(tx, ty)
        nx, ny = ty / L, -tx / L          # normal pointing toward +x side (front) for a bottom->top path
        back.append((x - nx * SHEET, y - ny * SHEET))
    # CCW looking along the path: front (right side) bottom->top, then back top->bottom
    return front + list(reversed(back))


def frames_along_y(points):
    """Fixed frames (side = +X, tangent = +Y, up = +Z) at the given 3D points."""
    out = []
    for p in points:
        M = Matrix.Identity(4)
        M.col[3][:3] = Vector(p)
        out.append(M)
    return out


def beam_uv():
    t = uv_tile(1.0)
    return lambda u, v: t(v, u)        # texture x along the beam, y across it (streaks run vertically)


BEAM_X = 0.162       # beam centre planes at x = +-BEAM_X (double-sided barrier, posts centred)


def mirror_profile(prof):
    """Mirror a closed CCW profile about x = 0 (stays CCW)."""
    return [(-x, y) for (x, y) in reversed(prof)]


def guardrail(M, lod: int) -> MeshBuilder:
    """Double-sided W-beam on centred I-posts: reads as a normal roadside guardrail from either side, so it
    is correct whichever way a run is oriented (the world builder orients both road sides along +s)."""
    b = MeshBuilder(f"guardrail_4m.L{lod}")
    galv = M["galv"]
    base = w_profile(lod)
    for side in (1, -1):
        prof = [(BEAM_X + x, y) for (x, y) in base]
        if side < 0:
            prof = mirror_profile(prof)
        if lod == 0:
            # game z = -2.16 .. +2.16  <=>  Blender y = +2.16 .. -2.16; splice lap (6 mm proud) at game z 1.84..2.16
            o = side * LAP_OFF
            pts = [(o, -2.0 - LAP, HC), (o, -2.0 + LAP, HC), (0.0, -2.0 + LAP + 0.05, HC), (0.0, 2.0 + LAP, HC)]
        else:
            pts = [(0.0, -2.0, HC), (0.0, 2.0, HC)]
        sweep(b, prof, pts, galv, beam_uv(), closed=True, frames=frames_along_y(pts), caps=True, smooth=True)
    gr_post(b, galv, 2.0, HC, lod)
    if lod == 0:
        def bolt(x, y, z, s):
            cylinder(b, (x if s > 0 else x - 0.008, y, z), 0.008, 0.013, galv, segs=6, axis="X", uv=uv_tile(0.2))
        for s in (1, -1):
            # splice bolts on the lap (the post bolt is added by gr_post)
            for yy in (-2.0 - 0.09, -2.0 + 0.09):
                for zz in (HC - 0.075, HC + 0.075):
                    bolt(s * (BEAM_X + 0.042 + LAP_OFF), yy, zz, s)
    return b


def gr_post(b: MeshBuilder, galv, py: float, hc: float, lod: int):
    """I-section post centred between the two beams at Blender y = py, with spacer blocks both sides."""
    zb, zt = -0.9, hc + 0.12
    h = zt - zb
    if lod == 0:
        for s in (1, -1):
            box(b, (s * 0.047, py, (zb + zt) / 2), (0.006, 0.055, h), galv)                    # flanges
            box(b, (s * 0.087, py, hc), (0.080, 0.050, 0.30), galv)                           # spacer
            box(b, (s * (BEAM_X - 0.040), py, hc), (0.006, 0.070, 0.30), galv)               # spacer plate
            bx = s * (BEAM_X - 0.036)
            cylinder(b, (bx if s > 0 else bx - 0.008, py, hc), 0.008, 0.013, galv, segs=6, axis="X",
                     uv=uv_tile(0.2))                                                         # post bolt
        box(b, (0.0, py, (zb + zt) / 2), (0.090, 0.005, h), galv)                            # web
    else:
        box(b, (0.0, py, (zb + zt) / 2), (0.10, 0.055, h), galv)
        box(b, (0.0, py, hc), (2 * BEAM_X - 0.08, 0.05, 0.30), galv)


item("guardrail_4m", colliders=[box_c(0.42, 0.80, 4.0)], width=1.5)(guardrail)


def guardrail_end(M, lod: int) -> MeshBuilder:
    """Ramped terminal, centred on its origin (z in [-0.75, 0.75]) and pointing away from the run along +Z:
    the world builder puts the origin 0.75 m beyond a run's end joint (rotated 180 degrees at the start).
    The beams start with a splice lap at z = -0.91 (0.16 m inside the joint, 12 mm proud so it rides over
    the run's beam at either end), stay level past a post, then ramp into a concrete anchor that reaches
    0.5 m below the origin (the end piece is placed without pitch, so it may float a little on grades).
    Symmetric, like guardrail_4m."""
    b = MeshBuilder(f"guardrail_end.L{lod}")
    galv = M["galv"]
    base = w_profile(lod)
    n = 10 if lod == 0 else 4
    # Blender y = -game z: from the joint side (y = +0.91 at LOD0: a splice lap 12 mm proud, which rides
    # over the first segment's beam at a run start and over the last segment's 6 mm lap at a run end)
    # to y = -0.66 (free end)
    ramp = []
    for i in range(1, n + 1):
        t = i / n
        y = 0.25 - 0.91 * t
        hgt = HC - (HC - 0.10) * (0.5 - 0.5 * math.cos(math.pi * t))
        ramp.append((0.0, y, hgt))
    for side in (1, -1):
        if lod == 0:
            o = side * 2 * LAP_OFF
            pts = [(o, 0.75 + LAP, HC), (o, 0.75 - LAP, HC), (0.0, 0.75 - LAP - 0.05, HC), (0.0, 0.25, HC)] + ramp
        else:
            pts = [(0.0, 0.75, HC), (0.0, 0.25, HC)] + ramp
        prof = [(BEAM_X + x, y) for (x, y) in base]
        if side < 0:
            prof = mirror_profile(prof)
        # path runs toward -Y here: mirror the profile so the sweep's side axis (-X) keeps faces outward
        prof = mirror_profile(prof)
        sweep(b, prof, pts, galv, beam_uv(), closed=True, caps=True, smooth=True)
        if lod == 0:
            for yy in (0.75 - 0.09, 0.75 + 0.09):
                for zz in (HC - 0.075, HC + 0.075):
                    x = side * (BEAM_X + 0.042 + 2 * LAP_OFF)
                    cylinder(b, (x if side > 0 else x - 0.008, yy, zz), 0.008, 0.013, galv, segs=6, axis="X",
                             uv=uv_tile(0.2))
    gr_post(b, galv, 0.30, HC, lod)
    box(b, (0.0, -0.62, -0.20), (2 * BEAM_X + 0.14, 0.30, 0.55), M["concrete"], uv=uv_tile(1.0),
        bevel=0.02 if lod == 0 else 0)
    return b


item("guardrail_end", colliders=[box_c(0.42, 0.72, 1.36, z=0.06)], width=1.5)(guardrail_end)


# ----------------------------------------------------------------------------------------------
# Stone parapet (mortared rubble wall with concrete coping)
# ----------------------------------------------------------------------------------------------

BODY = [(-0.250, -0.80), (0.250, -0.80), (0.215, 0.60), (-0.215, 0.60)]
COPING = [(-0.240, 0.585), (0.240, 0.585), (0.245, 0.60), (0.245, 0.668), (0.222, 0.700), (-0.222, 0.700),
          (-0.245, 0.668), (-0.245, 0.60)]


def _half(profile):
    """x >= 0 half of a symmetric closed profile as (r, z) bottom -> top for lathe."""
    pts = sorted({(round(x, 4), round(y, 4)) for (x, y) in profile if x >= 0}, key=lambda p: (p[1], -p[0]))
    return pts


def parapet(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"parapet_4m.L{lod}")
    stone, conc = M["stone"], M["concrete"]
    st = uv_tile(4.0)
    wall_uv = lambda u, v: st(v, u)               # texture x along the wall
    segs = 8 if lod == 0 else 3
    pts = [(0.0, -2.0, 0.0), (0.0, 2.0, 0.0)]
    fr = frames_along_y(pts)
    sweep(b, BODY, pts, stone, wall_uv, closed=True, frames=fr, smooth=False)
    ct = uv_tile(1.5)
    sweep(b, COPING, pts, conc, lambda u, v: ct(v, u), closed=True, frames=fr, smooth=False)
    # revolved ends (cover the wedge gaps where chained segments meet at an angle)
    body_half = [(0.250, -0.80), (0.215, 0.60), (0.0, 0.60)]
    cop_half = [(0.240, 0.585), (0.245, 0.60), (0.245, 0.668), (0.222, 0.70), (0.0, 0.70)]
    for yc, a0 in ((2.0, 0.0), (-2.0, math.pi)):
        lathe(b, body_half, stone, uv_tile(4.0), segs=segs, center=(0, yc, 0), angle0=a0, arc=math.pi, smooth=True)
        lathe(b, cop_half, conc, uv_tile(1.5), segs=segs, center=(0, yc, 0), angle0=a0, arc=math.pi, smooth=True)
    return b


item("parapet_4m", colliders=[box_c(0.50, 0.70, 4.0)], width=1.5)(parapet)


# ----------------------------------------------------------------------------------------------
# Delineator (white post, black band, reflectors) and snow pole
# ----------------------------------------------------------------------------------------------

def delineator(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"delineator.L{lod}")
    sg = M["signs"]
    bev = 0.012 if lod == 0 else 0.0
    w, d = 0.10, 0.12
    box(b, (0, 0, (-0.35 + 0.72) / 2), (w, d, 0.72 + 0.35), sg, uv=swatch_uv("plastic"), bevel=bev)
    box(b, (0, 0, 0.845), (w, d, 0.25), sg, uv=swatch_uv("band"), bevel=bev)
    box(b, (0, 0, 0.985), (w, d, 0.03), sg, uv=swatch_uv("plastic"), bevel=bev * 0.5)
    if lod == 0:
        # Drivers in the near lane see the game -Z face (Blender +Y): rectangular reflector there;
        # the opposite direction sees two round reflectors on the +Z face.
        box(b, (0, d / 2 + 0.0015, 0.845), (0.04, 0.004, 0.17), sg, uv=swatch_uv("reflector"))
        for z in (0.80, 0.89):
            cylinder(b, (0, -d / 2 - 0.003, z), 0.004, 0.019, sg, segs=10, axis="Y", uv=swatch_uv("reflector_round"))
    else:
        box(b, (0, d / 2 + 0.001, 0.845), (0.04, 0.002, 0.17), sg, uv=swatch_uv("reflector"))
    return b


item("delineator", colliders=[cyl_c(0.06, 1.0)], shadow=False, width=0.6)(delineator)


def snow_pole(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"snow_pole.L{lod}")
    sg = M["signs"]
    r = 0.022
    segs = 8 if lod == 0 else 4
    x0, y0, x1, y1 = S.SWATCH["snowpole"]
    g = uv_rect(A, (x0 + 2, y0 + 1, x1 - 2, y1 - 1), (0, 2 * math.pi * r), (0, S.SNOWPOLE_LEN))
    cylinder(b, (0, 0, 0), S.SNOWPOLE_LEN, r, sg, segs=segs, uv=g, caps="top", rings=1)
    cylinder(b, (0, 0, -0.4), 0.4, r, sg, segs=segs, uv=swatch_uv("red"), caps="none")
    return b


item("snow_pole", colliders=[cyl_c(0.06, 2.5)], shadow=False, width=0.6)(snow_pole)


# ----------------------------------------------------------------------------------------------
# Kilometre stone (white-painted concrete, red arched cap, "km" inscription on both faces)
# ----------------------------------------------------------------------------------------------

def km_stone(M, lod: int) -> MeshBuilder:
    b = MeshBuilder(f"km_stone.L{lod}")
    sg = M["signs"]
    W, D = 0.33, 0.22
    paint = swatch_uv("stonepaint")
    box(b, (0, 0, -0.12), (W + 0.04, D + 0.04, 0.36), sg, uv=paint, bevel=0.01 if lod == 0 else 0)
    zb, zt = 0.06, 0.50
    f = S.FACES["km"]
    front = uv_rect(A, f.rect, (0, W), (0, zt - zb))
    back = uv_rect(A, f.rect, (0, W), (0, zt - zb))
    box(b, (0, 0, (zb + zt) / 2), (W, D, zt - zb), sg, uv={"-y": front, "+y": back, "+x": paint, "-x": paint,
                                                         "+z": paint, "-z": paint})
    # arched cap (half cylinder along the depth), red
    segs = 10 if lod == 0 else 4
    arch = [(W / 2 * math.cos(math.pi * i / segs), W / 2 * math.sin(math.pi * i / segs)) for i in range(segs + 1)]
    # profile CCW looking along +Y: start right (x>0) going up over the top to the left
    pts = [(0, -D / 2, zt), (0, D / 2, zt)]
    sweep(b, arch, pts, sg, swatch_uv("red"), closed=True, frames=frames_along_y(pts), caps=True, smooth=True)
    return b


item("km_stone", colliders=[box_c(0.35, 0.67, 0.25)], width=0.8)(km_stone)


# ----------------------------------------------------------------------------------------------
# Posts, plates and sign assemblies
# ----------------------------------------------------------------------------------------------

POST_R = 0.038


def post(b: MeshBuilder, M, x: float, top: float, lod: int, y: float = 0.0, r: float = POST_R):
    sg = M["signs"]
    segs = 10 if lod == 0 else 5
    cylinder(b, (x, y, -0.5), top + 0.5, r, sg, segs=segs, uv=galv_post_uv(), caps="none")
    # black plastic cap
    cylinder(b, (x, y, top), 0.02 if lod == 0 else 0.01, r + 0.002, sg, segs=segs, uv=swatch_uv("black"), caps="top")


def clamp(b: MeshBuilder, M, x: float, z: float, y_front: float, y: float = 0.0):
    """U-bolt clamp + mounting rail behind a plate (LOD0 only)."""
    sg = M["signs"]
    cylinder(b, (x, y, z - 0.02), 0.04, POST_R + 0.006, sg, segs=10, uv=galv_post_uv(), caps="none")
    box(b, (x, (y_front + y) / 2 + 0.01, z), (0.05, abs(y - y_front) - 0.01, 0.035), sg, uv=galv_post_uv())


def plate(b: MeshBuilder, M, poly, z0: float, face_key: str, y_front: float, thick: float = 0.012,
          flip_u: bool = False, x0: float = 0.0):
    """Sign plate: polygon in plate coords (x right, y up) placed at height z0, front face at Blender y_front."""
    sg = M["signs"]
    P = [(x + x0, y + z0) for (x, y) in poly]
    xs = [p[0] for p in P]
    zs = [p[1] for p in P]
    m = max(abs(min(xs)), abs(max(xs))) + 0.02      # back faces get u = -x: keep the range symmetric
    back = uv_rect(A, S.SWATCH["back"], (-m, m), (min(zs) - 0.02, max(zs) + 0.02))
    polygon_prism(b, P, y_front, y_front + thick, sg, face_uv(face_key, z0=z0, x0=x0, flip_u=flip_u), back,
                  swatch_uv("back"))


def rail_back(b: MeshBuilder, M, x_left: float, x_right: float, z: float, y_back: float):
    """Horizontal mounting rail on the back of a plate."""
    box(b, ((x_left + x_right) / 2, y_back + 0.012, z), (x_right - x_left, 0.024, 0.04), M["signs"], uv=galv_post_uv())


PLATE_Y = -(POST_R + 0.03)       # plate front face: in front of the post (game +Z = Blender -Y)


def warning_sign(key: str):
    def build(M, lod: int) -> MeshBuilder:
        b = MeshBuilder(f"sign_{key}.L{lod}")
        z0 = 2.4 - S.TRI_SIDE * math.sqrt(3) / 2
        tri = S.round_corners(S.triangle_poly(), S.TRI_R, 6 if lod == 0 else 2)
        plate(b, M, tri, z0, f"tri_{key}", PLATE_Y)
        post(b, M, 0.0, z0 + 0.62, lod)
        if lod == 0:
            for z in (z0 + 0.12, z0 + 0.48):
                clamp(b, M, 0.0, z, PLATE_Y + 0.012)
                w = 0.62 if z < z0 + 0.3 else 0.30
                rail_back(b, M, -w / 2, w / 2, z, PLATE_Y + 0.012)
        return b
    return build


for _k in ("curve_left", "curve_right", "hairpins", "steep", "cattle"):
    item(f"sign_{_k}", lod1=400.0, colliders=[cyl_c(0.06, 2.4)], width=1.2)(warning_sign(_k))


def chevron(direction: str):
    def build(M, lod: int) -> MeshBuilder:
        b = MeshBuilder(f"chevron_{direction}.L{lod}")
        W, H = S.CHEV_W, S.CHEV_H
        z0 = 1.6 - H
        poly = S.round_corners([(-W / 2, 0), (W / 2, 0), (W / 2, H), (-W / 2, H)], 0.015, 2 if lod == 0 else 1)
        plate(b, M, poly, z0, "chevron", PLATE_Y, flip_u=(direction == "right"))
        post(b, M, 0.0, 1.5, lod)
        if lod == 0:
            for z in (z0 + 0.1, z0 + H - 0.1):
                clamp(b, M, 0.0, z, PLATE_Y + 0.012)
                rail_back(b, M, -0.3, 0.3, z, PLATE_Y + 0.012)
        return b
    return build


for _d in ("left", "right"):
    item(f"chevron_{_d}", lod1=400.0, colliders=[cyl_c(0.06, 1.6)], width=1.2)(chevron(_d))


def place_sign(key: str):
    def build(M, lod: int) -> MeshBuilder:
        b = MeshBuilder(f"sign_place_{key}.L{lod}")
        W, H = S.PLACE_W, S.PLACE_H
        z0 = 2.35 - H
        poly = S.round_corners([(-W / 2, 0), (W / 2, 0), (W / 2, H), (-W / 2, H)], S.PLACE_R, 4 if lod == 0 else 1)
        plate(b, M, poly, z0, f"place_{key}", PLATE_Y, thick=0.014)
        for x in (-0.5, 0.5):
            post(b, M, x, z0 + H - 0.06, lod)
            if lod == 0:
                for z in (z0 + 0.12, z0 + H - 0.12):
                    clamp(b, M, x, z, PLATE_Y + 0.014)
        if lod == 0:
            for z in (z0 + 0.12, z0 + H - 0.12):
                rail_back(b, M, -0.66, 0.66, z, PLATE_Y + 0.014)
        return b
    return build


for _k in S.PLACES:
    item(f"sign_place_{_k}", lod1=400.0, colliders=[cyl_c(0.06, 2.3, x=-0.5), cyl_c(0.06, 2.3, x=0.5)], width=2.2)(place_sign(_k))


def direction_sign(key: str):
    up, lo = S.DIRECTIONS[key]

    def build(M, lod: int) -> MeshBuilder:
        b = MeshBuilder(f"sign_direction_{key}.L{lod}")
        H = S.DIR_H
        rows = [(up, -1, 2.60 - H, -0.10), (lo, 1, 2.10 - H, 0.10)]
        for name, d, z0, xo in rows:
            poly = S.round_corners(S.arrow_poly(d), 0.02, 3 if lod == 0 else 1)
            plate(b, M, poly, z0, f"dir_{name.lower()}_{'l' if d < 0 else 'r'}", PLATE_Y, thick=0.014, x0=xo)
        for x in (-0.55, 0.55):
            post(b, M, x, 2.55, lod)
            if lod == 0:
                for name, d, z0, xo in rows:
                    clamp(b, M, x, z0 + H / 2, PLATE_Y + 0.014)
        if lod == 0:
            for name, d, z0, xo in rows:
                rail_back(b, M, -0.70, 0.70, z0 + H / 2, PLATE_Y + 0.014)
        return b
    return build


for _k in S.DIRECTIONS:
    item(f"sign_direction_{_k}", lod1=400.0, colliders=[cyl_c(0.06, 2.6, x=-0.55), cyl_c(0.06, 2.6, x=0.55)],
         width=2.8)(direction_sign(_k))
