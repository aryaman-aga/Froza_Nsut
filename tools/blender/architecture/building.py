"""Generic alpine building generator used by every house-like model in the kit.

A building is a rectangular footprint (half extents hx, hy; front = -Y) with storey bands (plaster or
timber, timber bands slightly proud with log-end corners), a stone plinth, openings on each facade
(windows with reveals, sills, shutters and flower boxes; doors; balcony doors; gable windows),
balconies with sawn balustrades and geraniums, a thick gable roof with wide eaves (purlin ends under
the gable overhang, rafter tails under the eaves, snow guard, gutters and downpipes) and chimneys.

`build(mb, lod)` emits LOD0 (full detail) or LOD1 (same massing and materials; windows, shutters and
balustrades become flat textured quads, no beams, gutters or flowers).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from mathutils import Vector

from atlas import R, RM
from geom import MB, Opening, V, reveal, wall

WHITE = (1.0, 0.985, 0.95)
CREAM = (1.0, 0.93, 0.80)
OCHRE = (0.98, 0.83, 0.58)
SALMON = (1.0, 0.82, 0.74)
PALEGREEN = (0.88, 0.93, 0.82)
GREEN_SHUT = (0.09, 0.24, 0.10)
RED_SHUT = (0.42, 0.05, 0.04)
BROWN_SHUT = (0.20, 0.10, 0.045)
GREY_SHUT = (0.28, 0.33, 0.36)
TIMBER_DARK = (0.80, 0.78, 0.76)
TIMBER_MID = (1.0, 1.0, 1.0)

FACADES = ("front", "back", "px", "nx")


def facade_frame(name, hx, hy):
    """(origin at the viewer's left bottom corner, u to the viewer's right, outward normal, width)."""
    if name == "front":
        return V(-hx, -hy, 0), V(1, 0, 0), V(0, -1, 0), 2 * hx
    if name == "back":
        return V(hx, hy, 0), V(-1, 0, 0), V(0, 1, 0), 2 * hx
    if name == "px":
        return V(hx, -hy, 0), V(0, 1, 0), V(1, 0, 0), 2 * hy
    if name == "nx":
        return V(-hx, hy, 0), V(0, -1, 0), V(-1, 0, 0), 2 * hy
    raise ValueError(name)


@dataclass
class Item:
    """An opening on a facade. x = centre offset from the facade centre (viewer's right positive);
    storey index f with `sill` above that storey's floor, or absolute `z` (gable windows)."""
    kind: str = "win"          # win | french | door | small | attic | arch | shop | barn | garage | glassdoor | dark | boat | church | chapel
    x: float = 0.0
    w: float = 1.0
    h: float = 1.3
    f: int = 0
    sill: float = 0.85
    z: float | None = None
    shut: bool = True
    fb: bool = False            # flower box under the window
    canopy: bool = False        # small roof over a door
    region: str | None = None   # override atlas region
    depth: float | None = None


@dataclass
class Balcony:
    facade: str = "front"
    f: int = 1                  # storey whose floor the balcony is level with
    x0: float = -3.0
    x1: float = 3.0
    depth: float = 1.2
    flowers: bool = True
    kind: str = "a"             # balustrade strip: a (sawn hearts) | b (slats)
    sides: bool = True
    z: float | None = None      # absolute floor height override


@dataclass
class Storey:
    h: float
    mat: str = "Plaster"
    off: float = 0.0            # outward offset of the band (timber storeys sit proud)
    rot: float = 0.0            # texture rotation (90 = vertical boards)
    logs: bool = False          # log-end corner joints


@dataclass
class Roof:
    axis: str = "y"             # ridge direction: y = gables front/back, x = gables on the sides
    pitch: float = 24.0
    eave: float = 1.0           # overhang beyond the eave walls
    gable: float = 1.4          # overhang beyond the gable walls
    thick: float = 0.26
    mat: str = "RoofShingle"
    edge_mat: str = "Timber"
    soffit_mat: str = "Timber"
    purlins: bool = True
    rafters: bool = True
    snowguard: bool = True
    gutters: bool = True
    knee: float = 0.0           # eave line below the top of the top storey (knee wall)


@dataclass
class Building:
    hx: float
    hy: float
    storeys: list
    roof: Roof = field(default_factory=Roof)
    plinth: float = 0.45
    plinth_mat: str = "Stone"
    gable_mat: str = "Timber"
    gable_rot: float = 90.0
    gable_off: float = 0.04
    tint: tuple = WHITE
    timber_tint: tuple = TIMBER_MID
    shutter: tuple = GREEN_SHUT
    frame: str = "w"            # w | b  window frame colour
    items: dict = field(default_factory=dict)        # facade -> [Item]
    balconies: list = field(default_factory=list)
    chimneys: list = field(default_factory=list)     # (x, y, size)
    seed: int = 0
    surround: tuple | None = None                    # painted window surrounds (width, colour)
    flowers: str = "ger_r"

    # ------------------------------------------------------------------------------------------
    def z_floor(self, f):
        return sum(s.h for s in self.storeys[:f])

    @property
    def z_top(self):
        return sum(s.h for s in self.storeys)

    @property
    def z_eave(self):
        return self.z_top - self.roof.knee

    def _span(self):
        """(half width across the ridge a, half length along the ridge b)."""
        return (self.hx, self.hy) if self.roof.axis == "y" else (self.hy, self.hx)

    def roof_under(self, s):
        """Height of the roof underside at distance s from the ridge line."""
        a, _ = self._span()
        return self.z_eave + (a - abs(s)) * math.tan(math.radians(self.roof.pitch))

    def is_gable(self, facade):
        return (facade in ("front", "back")) == (self.roof.axis == "y")

    def ztop_fn(self, facade, off=0.0):
        """Wall-top height as a function of wall-local x for a facade (offset bands included)."""
        o, u, n, W = facade_frame(facade, self.hx, self.hy)
        if not self.is_gable(facade):
            return lambda x: self.z_eave
        # gable: the ridge line is the facade centre
        return lambda x: self.roof_under(x - W / 2)

    def ridge_z(self):
        a, _ = self._span()
        return self.z_eave + a * math.tan(math.radians(self.roof.pitch))

    # ------------------------------------------------------------------------------------------
    def build(self, mb: MB, lod: int = 0):
        mb.tint = self.tint
        for fac in FACADES:
            self._facade(mb, fac, lod)
        self._roof(mb, lod)
        for b in self.balconies:
            self._balcony(mb, b, lod)
        for c in self.chimneys:
            self._chimney(mb, *c, lod=lod)

    # ------------------------------------------------------------------------------------------
    def _items(self, fac):
        return self.items.get(fac, [])

    def _opening(self, it: Item, W):
        cx = W / 2 + it.x
        if it.z is not None:
            y0 = it.z
        elif it.kind in ("door", "barn", "garage", "glassdoor", "church", "boat", "chapel"):
            y0 = self.z_floor(it.f) + (0.12 if it.f == 0 else 0.0)
        elif it.kind == "french":
            y0 = self.z_floor(it.f) + 0.02
        else:
            y0 = self.z_floor(it.f) + it.sill
        op = Opening(cx - it.w / 2, cx + it.w / 2, y0, y0 + it.h, "door" if it.kind in ("door", "barn", "garage", "glassdoor", "church", "boat", "chapel", "french") else "window", {"item": it})
        op.data["full"] = (op.x0, op.x1, op.y0, op.y1)
        return op

    def _bands(self):
        """[(z0, z1, mat, off, rot, tint, logs)] bottom-up, plinth first."""
        bands = []
        z = 0.0
        for i, s in enumerate(self.storeys):
            z0, z1 = z, z + s.h
            if i == 0 and self.plinth > 0:
                bands.append((-0.35, self.plinth, self.plinth_mat, 0.045, 0.0, (1, 1, 1), False))
                z0 = self.plinth
            tint = self.tint if s.mat == "Plaster" else (self.timber_tint if s.mat.startswith("Timber") else (1, 1, 1))
            bands.append((z0, z1, s.mat, s.off, s.rot, tint, s.logs))
            z = z1
        return bands

    def _under_poly(self, fac, W, off):
        """Convex region below the roof in band coordinates (x' = x + off)."""
        if not self.is_gable(fac):
            ze = self.z_eave
            return [(-50, -50), (W + 2 * off + 50, -50), (W + 2 * off + 50, ze), (-50, ze)]
        zt = lambda xp: self.roof_under(xp - off - W / 2)  # noqa: E731
        x0, x1 = -0.01, W + 2 * off + 0.01
        return [(x0, -50), (x1, -50), (x1, zt(x1)), ((W + 2 * off) / 2, zt((W + 2 * off) / 2)), (x0, zt(x0))]

    def _facade(self, mb: MB, fac, lod):
        o, u, n, W = facade_frame(fac, self.hx, self.hy)
        items = self._items(fac)
        ops = [self._opening(it, W) for it in items]
        for op in ops:
            # free wall to the left/right of each opening at its height (limits shutter widths)
            gl, gr = op.x0, W - op.x1
            for q in ops:
                if q is op or q.y1 < op.y0 or q.y0 > op.y1:
                    continue
                if q.x1 <= op.x0:
                    gl = min(gl, op.x0 - q.x1)
                elif q.x0 >= op.x1:
                    gr = min(gr, q.x0 - op.x1)
            op.data["gaps"] = (gl * 2 if gl == op.x0 else gl, gr * 2 if gr == W - op.x1 else gr)
        bands = self._bands()
        gable = self.is_gable(fac)
        top = self.z_top
        if gable:
            bands = bands + [(top, self.ridge_z() + 0.01, self.gable_mat, self.gable_off, self.gable_rot,
                              self.timber_tint if self.gable_mat.startswith("Timber") else self.tint, False)]
        for bi, (z0, z1, mat, off, rot, tint, logs) in enumerate(bands):
            ow = W + 2 * off
            oo = o + n * off - u * off
            from geom import clip_poly, poly_area
            poly = clip_poly([(0, z0), (ow, z0), (ow, z1), (0, z1)], self._under_poly(fac, W, off))
            if len(poly) < 3 or abs(poly_area(poly)) < 1e-4:
                continue
            ztop_band = max(p[1] for p in poly)
            band_ops = [Opening(op.x0 + off, op.x1 + off, max(op.y0, z0), min(op.y1, ztop_band), op.kind, op.data) for op in ops
                        if op.y0 < ztop_band - 1e-3 and op.y1 > z0 + 1e-3 and (op.y0 >= z0 - 1e-3 or op.kind == "door")]
            band_ops = [b for b in band_ops if b.y1 - b.y0 > 1e-3]
            if lod > 0:
                band_ops = [b for b in band_ops if b.data["item"].kind in ("barn", "boat", "dark")]
            wall(mb, oo, u, n, poly, mat, band_ops, tint=tint, rot=rot,
                 surround=self.surround if (mat == "Plaster" and lod == 0) else None, streaks=(mat == "Plaster" and lod == 0))
            if off > 0 and bi > 0 and lod == 0:
                # underside ledge where a proud band starts
                p0 = o - u * off + V(0, 0, z0)
                mb.face([p0, p0 + u * (W + 2 * off), p0 + u * (W + 2 * off) + n * off, p0 + n * off], mat, out=(0, 0, -1), tint=tint)
            if off > 0 and bi == 0 and self.plinth > 0:
                # plinth top ledge (skip door spans)
                xs = [0.0]
                for op in sorted(ops, key=lambda q: q.x0):
                    if op.kind == "door" and op.y0 < z1:
                        xs += [op.x0 + off, op.x1 + off]
                xs.append(ow)
                for k in range(0, len(xs) - 1, 2):
                    a, b = xs[k], xs[k + 1]
                    if b - a < 1e-3:
                        continue
                    p0 = oo + u * a + V(0, 0, z1)
                    mb.face([p0, p0 + u * (b - a), p0 + u * (b - a) - n * off, p0 - n * off], mat, out=(0, 0, 1))
            if logs and lod == 0:
                self._logs(mb, fac, z0, min(z1, self.z_eave), off, mat)
            if mat.startswith("Timber") and bi > 0 and lod == 0 and off > 0 and z0 < top - 1e-3:
                p0 = oo - u * 0.06 + V(0, 0, z0)
                self._beam_along(mb, p0, u, n, ow + 0.12, z0, 0.2, 0.06, "Timber", self.timber_tint)
            for op in band_ops:
                self._fill_opening(mb, oo, u, n, op, mat, lod, tint, off)
        if lod > 0:
            for op in ops:
                it = op.data["item"]
                if it.kind in ("barn", "boat", "dark"):
                    continue
                self._flat_opening(mb, o, u, n, op, W)

    def _beam_along(self, mb, p0, u, n, length, z0, h, proud, mat, tint):
        a = p0 + n * 0.0
        b = a + u * length
        # box from wall plane to `proud` outward
        P = [a, b, b + n * proud, a + n * proud]
        top = [q + V(0, 0, h) for q in P]
        mb.face([P[3], P[2], top[2], top[3]], mat, out=n, tint=tint)
        mb.face([P[0], P[1], P[2], P[3]], mat, out=(0, 0, -1), tint=tint)
        mb.face(top, mat, out=(0, 0, 1), tint=tint)
        mb.face([P[0], P[3], top[3], top[0]], mat, out=-u, tint=tint)
        mb.face([P[1], P[2], top[2], top[1]], mat, out=u, tint=tint)

    def _logs(self, mb, fac, z0, z1, off, mat="Timber"):
        """Log-end joints at the corners of a timber storey (only from the front/back facades to
        avoid doubles)."""
        if fac not in ("front", "back"):
            return
        o, u, n, W = facade_frame(fac, self.hx, self.hy)
        course = 0.19
        k = 0
        z = z0 + 0.03
        while z + course <= z1 + 1e-3:
            for end in (0, 1):
                corner = o + u * (W * end) + V(0, 0, z)
                outdir = -u if end == 0 else u
                if k % 2 == 0:
                    # this facade's log sticks out past the corner along the wall direction
                    c = corner + outdir * (off + 0.11) + n * (off * 0.5 - 0.04) + V(0, 0, course / 2 - 0.01)
                    mb.obox(c, u, n, V(0, 0, 1), 0.11, 0.09, course / 2 - 0.012, mat, tint=self.timber_tint, skip=())
                else:
                    # the side wall's log sticks out forward past this facade
                    c = corner + n * (off + 0.11) + outdir * (off * 0.5 - 0.04) + V(0, 0, course / 2 - 0.01)
                    mb.obox(c, n, u, V(0, 0, 1), 0.11, 0.09, course / 2 - 0.012, mat, tint=self.timber_tint, skip=())
            z += course
            k += 1

    # ------------------------------------------------------------------------------------------
    def _region(self, it: Item, W):
        k = it.kind
        var = int(abs(it.x * 7.3 + it.f * 3.1 + (it.z or 0) * 1.7 + self.seed)) % 4
        if it.region:
            return R[it.region]
        if k == "win":
            return R[f"win_{self.frame}{var}"]
        if k == "french":
            return R[f"french_{self.frame}{var % 2}"]
        if k == "door":
            return R[f"door_a{var % 2}"]
        if k == "small":
            return R[f"win_small{var % 2}"]
        if k == "attic":
            return R["win_attic0" if self.frame == "b" else "win_attic1"]
        return R[{"arch": "win_arch", "shop": "win_shop", "barn": "door_barn", "garage": "door_garage",
                  "glassdoor": "door_glass", "dark": "dark", "boat": "boatdoor", "church": "door_church",
                  "chapel": "grille", "louver": "louver", "belfry": "belfry"}[k]]

    def _fill_opening(self, mb: MB, o, u, n, op: Opening, wall_mat, lod, tint, off=0.0):
        it: Item = op.data["item"]
        fx0, fx1, fy0, fy1 = op.data["full"]
        fx0, fx1 = fx0 + off, fx1 + off
        timber = wall_mat.startswith("Timber")
        base_depth = it.depth if it.depth is not None else (0.12 if timber else 0.22)
        if it.kind in ("barn", "garage", "boat"):
            base_depth = 0.08
        if it.kind == "dark":
            base_depth = 0.3
        depth = base_depth + off
        up = V(0, 0, 1)
        is_bottom = abs(op.y0 - fy0) < 1e-3
        is_top = abs(op.y1 - fy1) < 1e-3
        windowish = it.kind not in ("door", "church", "glassdoor", "barn", "garage", "boat", "chapel")
        reveal(mb, o, u, n, op, depth, wall_mat, tint=tint, bottom=windowish and is_bottom, top=is_top)
        if not is_top:
            return
        P = lambda x, y, d=0.0: o + u * x + up * y - n * d  # noqa: E731
        rect = self._region(it, 0)
        mb.face([P(fx0, fy0, depth), P(fx1, fy0, depth), P(fx1, fy1, depth), P(fx0, fy1, depth)],
                "Details", out=n, uv="rect", rect=rect, tint=(1, 1, 1))
        full = Opening(fx0, fx1, fy0, fy1, op.kind, op.data)
        if it.kind in ("door", "church", "glassdoor") and fy0 < 0.5:
            sx0, sx1 = fx0 - 0.15, fx1 + 0.15
            mb.obox(P((sx0 + sx1) / 2, fy0 / 2 - 0.03, -0.2 - off), u, n, up, (sx1 - sx0) / 2, 0.2, fy0 / 2 + 0.03, "Stone", tint=(0.95, 0.95, 0.95))
        if it.canopy:
            self._canopy(mb, o - n * off, u, n, full)
        if it.kind in ("win", "small", "attic") and not timber:
            mb.obox(P((fx0 + fx1) / 2, fy0 - 0.025, -0.02), u, n, up, (fx1 - fx0) / 2 + 0.05, 0.08, 0.03, "Stone", tint=(0.9, 0.9, 0.88))
        if it.kind in ("win", "small") and timber:
            mb.obox(P((fx0 + fx1) / 2, fy0 - 0.03, -0.01), u, n, up, (fx1 - fx0) / 2 + 0.06, 0.06, 0.035, "Timber", tint=self.timber_tint)
        if it.shut and it.kind in ("win", "french", "attic"):
            self._shutters(mb, o, u, n, full, lod, op.data.get("gaps", (9, 9)))
        if it.fb and it.kind == "win":
            self._flowerbox(mb, P((fx0 + fx1) / 2, fy0 - 0.05, 0), u, n, fx1 - fx0 + 0.12)

    def _flat_opening(self, mb: MB, o, u, n, op: Opening, W):
        it: Item = op.data["item"]
        up = V(0, 0, 1)
        P = lambda x, y, d=0.0: o + u * x + up * y + n * d  # noqa: E731
        d = 0.012
        if self.is_gable("front" if n.y < -0.5 else "back" if n.y > 0.5 else "px" if n.x > 0.5 else "nx") and op.y0 >= self.z_top - 1e-3:
            d += self.gable_off
        else:
            # band offset (timber storeys)
            z = 0.0
            for s in self.storeys:
                if z <= op.y0 < z + s.h:
                    d += s.off
                z += s.h
        rect = self._region(it, W)
        mb.face([P(op.x0, op.y0, d), P(op.x1, op.y0, d), P(op.x1, op.y1, d), P(op.x0, op.y1, d)], "Details", out=n, uv="rect", rect=rect, tint=(1, 1, 1))
        if it.shut and it.kind in ("win", "french", "attic"):
            g = op.data.get("gaps", (9, 9))
            for (a, b, flip, gg) in ((op.x0 - (op.x1 - op.x0) / 2, op.x0, False, g[0]), (op.x1, op.x1 + (op.x1 - op.x0) / 2, True, g[1])):
                if gg / 2 - 0.07 < (op.x1 - op.x0) / 2:
                    continue
                mb.face([P(a, op.y0, d), P(b, op.y0, d), P(b, op.y1, d), P(a, op.y1, d)], "Details", out=n, uv="rect",
                        rect=R["shutter_0"], tint=self.shutter, flip_u=flip)

    def _shutters(self, mb: MB, o, u, n, op: Opening, lod, gaps=(9, 9)):
        up = V(0, 0, 1)
        t = 0.035
        reg = R["shutter_0"] if (self.seed % 3) != 2 else R["shutter_1"]
        for side in (0, 1):
            w = min((op.x1 - op.x0) / 2 + 0.03, gaps[side] / 2 - 0.07)
            if w < 0.2:
                continue
            a = op.x0 - w - 0.04 if side == 0 else op.x1 + 0.04
            c = o + u * (a + w / 2) + up * ((op.y0 + op.y1) / 2) + n * (0.03 + t / 2)
            hh = (op.y1 - op.y0) / 2 + 0.02
            # front face uses the atlas, the rest painted wood
            P = lambda x, y, d: c + u * x + up * y + n * d  # noqa: E731
            mb.face([P(-w / 2, -hh, t / 2), P(w / 2, -hh, t / 2), P(w / 2, hh, t / 2), P(-w / 2, hh, t / 2)], "Details", out=n,
                    uv="rect", rect=reg, tint=self.shutter, flip_u=(side == 1))
            for (pts, out) in (
                ([P(-w / 2, -hh, -t / 2), P(-w / 2, hh, -t / 2), P(-w / 2, hh, t / 2), P(-w / 2, -hh, t / 2)], -u),
                ([P(w / 2, -hh, -t / 2), P(w / 2, hh, -t / 2), P(w / 2, hh, t / 2), P(w / 2, -hh, t / 2)], u),
                ([P(-w / 2, hh, -t / 2), P(w / 2, hh, -t / 2), P(w / 2, hh, t / 2), P(-w / 2, hh, t / 2)], up),
                ([P(-w / 2, -hh, -t / 2), P(w / 2, -hh, -t / 2), P(w / 2, -hh, t / 2), P(-w / 2, -hh, t / 2)], -up),
            ):
                mb.face(pts, "Details", out=out, uv="rect", rect=R["paint_white"], tint=self.shutter)

    def _flowerbox(self, mb: MB, c, u, n, length, bw=0.2, bh=0.18):
        up = V(0, 0, 1)
        cc = c + n * (bw / 2 + 0.02) - up * (bh / 2)
        mb.obox(cc, u, n, up, length / 2, bw / 2, bh / 2, "Details", uv="rect", rect=R["flowerbox"], tint=(1, 1, 1))
        self._geraniums(mb, cc + up * (bh / 2), u, n, length, bw)

    def _geraniums(self, mb: MB, top_c, u, n, length, bw):
        """Two alpha cards: a mound above the box and a front card with trailing stems."""
        up = V(0, 0, 1)
        v0, v1 = RM[self.flowers][1], RM[self.flowers][3]
        ulen = length / 1.6
        uo = (hash((round(top_c.x, 1), round(top_c.y, 1))) % 97) / 97.0
        # front card: full strip, top 0.3 above the box, bottom 0.42 below the box top
        a = top_c - u * (length / 2) + n * (bw / 2 + 0.03)
        b = top_c + u * (length / 2) + n * (bw / 2 + 0.03)
        mb.face([a - up * 0.30, b - up * 0.30, b + up * 0.24, a + up * 0.24], "DetailsMask", out=n,
                uvs=[(uo, v0), (uo + ulen, v0), (uo + ulen, v1), (uo, v1)])
        # mound card slanted back over the box
        vm = v0 + (v1 - v0) * 0.42
        a2 = top_c - u * (length / 2) + n * 0.02
        b2 = top_c + u * (length / 2) + n * 0.02
        mb.face([a2, b2, b2 + up * 0.22 - n * 0.1, a2 + up * 0.22 - n * 0.1], "DetailsMask", out=n,
                uvs=[(uo + 0.3, vm), (uo + 0.3 + ulen, vm), (uo + 0.3 + ulen, v1), (uo + 0.3, v1)])

    def _canopy(self, mb: MB, o, u, n, op: Opening):
        up = V(0, 0, 1)
        w = op.x1 - op.x0 + 0.9
        d = 1.0
        z = op.y1 + 0.35
        cx = (op.x0 + op.x1) / 2
        base = o + u * cx + up * z
        # sloped slab from the wall outward
        p0 = base - u * (w / 2) + up * 0.25
        p1 = base + u * (w / 2) + up * 0.25
        p2 = p1 + n * d - up * 0.3
        p3 = p0 + n * d - up * 0.3
        mb.face([p0, p1, p2, p3], self.roof.mat, out=up + n * 0.3)
        t = up * 0.08
        mb.face([p3 - t, p2 - t, p1 - t, p0 - t], "Timber", out=-up, tint=self.timber_tint)
        mb.face([p3, p2, p2 - t, p3 - t], "Timber", out=n, tint=self.timber_tint)
        mb.face([p0, p3, p3 - t, p0 - t], "Timber", out=-u, tint=self.timber_tint)
        mb.face([p1, p2, p2 - t, p1 - t], "Timber", out=u, tint=self.timber_tint)
        for s in (-1, 1):
            a = base + u * (s * (w / 2 - 0.15)) - up * 0.45
            b = a + n * (d - 0.1) + up * 0.4
            mb.beam(a, b, 0.1, 0.1, "Timber", tint=self.timber_tint)

    # ------------------------------------------------------------------------------------------
    def _balcony(self, mb: MB, b: Balcony, lod):
        o, u, n, W = facade_frame(b.facade, self.hx, self.hy)
        up = V(0, 0, 1)
        z = b.z if b.z is not None else self.z_floor(b.f)
        off = 0.0
        zz = 0.0
        for s in self.storeys:
            if zz - 1e-3 <= z < zz + s.h - 1e-3:
                off = s.off
            zz += s.h
        x0, x1 = W / 2 + b.x0, W / 2 + b.x1
        L = x1 - x0
        d = b.depth
        th = 0.16
        base = o + u * x0 + n * off + up * z
        P = lambda x, dd, zz_: base + u * x + n * dd + up * zz_  # noqa: E731
        tt = self.timber_tint
        # slab
        mb.obox(P(L / 2, d / 2, -th / 2), u, n, up, L / 2, d / 2, th / 2, "Timber", tint=tt, skip=("-y",))
        hrail = 1.0
        if lod == 0:
            # consoles
            k = max(2, int(L / 1.3) + 1)
            for i in range(k):
                x = 0.25 + (L - 0.5) * i / (k - 1)
                mb.obox(P(x, (d - 0.05) / 2, -th - 0.13), u, n, up, 0.07, (d - 0.05) / 2, 0.13, "Timber", tint=tt, skip=("-y",))
            # posts, rails
            posts = [0.06, L - 0.06] + [0.06 + (L - 0.12) * i / max(1, int(L / 2.2)) for i in range(1, max(1, int(L / 2.2)))]
            for x in posts:
                mb.obox(P(x, d - 0.06, hrail / 2), u, n, up, 0.06, 0.06, hrail / 2, "Timber", tint=tt)
            mb.obox(P(L / 2, d - 0.06, hrail + 0.035), u, n, up, L / 2 + 0.04, 0.09, 0.035, "Timber", tint=tt)
            mb.obox(P(L / 2, d - 0.06, 0.08), u, n, up, L / 2, 0.05, 0.04, "Timber", tint=tt)
            # balustrade cards
            v0, v1 = RM[f"bal_{b.kind}"][1], RM[f"bal_{b.kind}"][3]
            uo = (self.seed % 7) / 7.0
            mb.face([P(0.06, d - 0.06, 0.12), P(L - 0.06, d - 0.06, 0.12), P(L - 0.06, d - 0.06, hrail), P(0.06, d - 0.06, hrail)],
                    "DetailsMask", out=n, uvs=[(uo, v0), (uo + (L - 0.12) / 1.6, v0), (uo + (L - 0.12) / 1.6, v1), (uo, v1)], tint=tt)
            if b.sides:
                for x, sgn in ((0.06, -1), (L - 0.06, 1)):
                    mb.obox(P(x, (d - 0.06) / 2, hrail + 0.035), n, u, up, (d - 0.06) / 2, 0.045, 0.035, "Timber", tint=tt)
                    mb.face([P(x, 0.0, 0.12), P(x, d - 0.06, 0.12), P(x, d - 0.06, hrail), P(x, 0.0, hrail)], "DetailsMask",
                            out=u * sgn, uvs=[(0, v0), ((d - 0.06) / 1.6, v0), ((d - 0.06) / 1.6, v1), (0, v1)], tint=tt)
            if b.flowers:
                c = P(L / 2, d + 0.0, hrail - 0.02)
                self._flowerbox(mb, c, u, n, L - 0.5, bw=0.2, bh=0.2)
        else:
            # LOD1: solid parapet box, red flower strip
            mb.obox(P(L / 2, d - 0.05, hrail / 2), u, n, up, L / 2, 0.05, hrail / 2, "Timber", tint=tt)
            for x in (0.05, L - 0.05):
                mb.obox(P(x, d / 2, hrail / 2), n, u, up, d / 2 - 0.05, 0.05, hrail / 2, "Timber", tint=tt, skip=("-x",))
            if b.flowers:
                mb.obox(P(L / 2, d + 0.06, hrail - 0.1), u, n, up, L / 2 - 0.25, 0.08, 0.16, "Details", uv="rect", rect=R["paint_white"], tint=(0.22, 0.05, 0.035))

    # ------------------------------------------------------------------------------------------
    def _roof(self, mb: MB, lod):
        rf = self.roof
        a, b = self._span()
        tp = math.tan(math.radians(rf.pitch))
        cp = math.cos(math.radians(rf.pitch))
        tv = rf.thick / cp
        ze = self.z_eave
        S = a + rf.eave
        Y = b + rf.gable

        def T(p):
            p = V(p)
            return p if rf.axis == "y" else V(p.y, -p.x, p.z)

        def zu(s):
            return ze + (a - abs(s)) * tp

        zr_u, zr_t = zu(0), zu(0) + tv
        zeu, zet = zu(S), zu(S) + tv
        tt = self.timber_tint
        for side in (-1, 1):
            sx = side
            # cover
            pts = [T((0, -Y, zr_t)), T((sx * S, -Y, zet)), T((sx * S, Y, zet)), T((0, Y, zr_t))]
            out = T((sx * math.sin(math.radians(rf.pitch)), 0, cp))
            mb.face(pts, rf.mat, out=out)
            # soffit
            pts = [T((0, -Y, zr_u)), T((sx * S, -Y, zeu)), T((sx * S, Y, zeu)), T((0, Y, zr_u))]
            mb.face(pts, rf.soffit_mat, out=T((-sx * 0.3, 0, -1)), tint=tt if rf.soffit_mat.startswith("Timber") else self.tint, rot=90)
            # eave fascia
            pts = [T((sx * S, -Y, zeu)), T((sx * S, Y, zeu)), T((sx * S, Y, zet)), T((sx * S, -Y, zet))]
            mb.face(pts, rf.edge_mat, out=T((sx, 0, 0)), tint=tt)
            # verges
            for sy in (-1, 1):
                pts = [T((0, sy * Y, zr_u)), T((sx * S, sy * Y, zeu)), T((sx * S, sy * Y, zet)), T((0, sy * Y, zr_t))]
                mb.face(pts, rf.edge_mat, out=T((0, sy, 0)), tint=tt)
        # ridge cap
        rw = 0.16
        pts_l = [T((-rw, -Y - 0.02, zr_t - rw * tp + 0.02)), T((0, -Y - 0.02, zr_t + 0.07)), T((0, Y + 0.02, zr_t + 0.07)), T((-rw, Y + 0.02, zr_t - rw * tp + 0.02))]
        pts_r = [T((rw, -Y - 0.02, zr_t - rw * tp + 0.02)), T((0, -Y - 0.02, zr_t + 0.07)), T((0, Y + 0.02, zr_t + 0.07)), T((rw, Y + 0.02, zr_t - rw * tp + 0.02))]
        ridge_mat = "Copper" if rf.mat == "RoofSlate" else rf.mat
        mb.face(pts_l, ridge_mat, out=T((-0.3, 0, 1)))
        mb.face(pts_r, ridge_mat, out=T((0.3, 0, 1)))
        for sy in (-1, 1):
            mb.face([pts_l[0 if sy < 0 else 3], pts_l[1 if sy < 0 else 2], pts_r[0 if sy < 0 else 3]], ridge_mat, out=T((0, sy, 0)))
        if lod > 0:
            return
        # purlins: ridge, mid-slope and wall plates, running along the ridge, ends under the gable overhang
        if rf.purlins:
            for s in (0.0, a * 0.5, -a * 0.5, a - 0.12, -(a - 0.12)):
                h = 0.24
                zt_ = zu(abs(s) + 0.1) - 0.005
                mb.obox(T((s, 0, zt_ - h / 2)), T((1, 0, 0)), T((0, 1, 0)), V(0, 0, 1), 0.1, Y - 0.06, h / 2, "Timber", tint=tt)
        if rf.rafters:
            n = max(2, int(2 * Y / 0.95))
            for i in range(n + 1):
                y = -Y + 0.1 + (2 * Y - 0.2) * i / n
                for side in (-1, 1):
                    s0, s1 = a - 0.1, S - 0.08
                    p0 = (side * s0, y, zu(s0) - 0.075)
                    p1 = (side * s1, y, zu(s1) - 0.075)
                    mb.beam(T(p0), T(p1), 0.09, 0.14, "Timber", up=T((side * math.sin(math.radians(rf.pitch)), 0, cp)), tint=tt)
        if rf.snowguard:
            for side in (-1, 1):
                s = S - 0.55
                zz = zu(s) + tv + 0.07
                mb.cylinder(T((side * s, -Y + 0.15, zz)), 0.065, 2 * Y - 0.3, "TimberWeathered", seg=6, axis=T((0, 1, 0)), smooth=True)
                for y in (-Y + 0.6, 0.0, Y - 0.6):
                    mb.box(*(lambda c: ((c.x - 0.03, c.y - 0.03, c.z - 0.08), (c.x + 0.03, c.y + 0.03, c.z + 0.02)))(T((side * (s + 0.04), y, zz))), "MetalDark")
        if rf.gutters:
            for side in (-1, 1):
                gx = side * (S + 0.08)
                gz = zeu - 0.02
                mb.cylinder(T((gx, -Y + 0.05, gz)), 0.075, 2 * Y - 0.1, "Copper", seg=6, axis=T((0, 1, 0)), smooth=True)
                # downpipe at one end of each side: gutter -> back to the wall -> down to the plinth
                yy = (Y - 0.35) * (1 if side > 0 else -1)
                wall_s = a + 0.09
                if abs(yy) > b:
                    yy = (b - 0.25) * (1 if side > 0 else -1)
                p_top = T((gx, yy, gz - 0.05))
                p_wall = T((side * wall_s, yy, gz - 0.55))
                mb.beam(p_top, p_wall, 0.09, 0.09, "Copper")
                pb = T((side * wall_s, yy, 0.12))
                mb.cylinder(pb, 0.045, (gz - 0.55) - 0.12, "Copper", seg=6, smooth=True)

    def _chimney(self, mb: MB, x, y, size=0.6, lod=0):
        a, _ = self._span()
        s = (abs(x) if self.roof.axis == "y" else abs(y))
        z0 = self.roof_under(s) - 0.3
        z1 = self.ridge_z() + self.roof.thick + 0.9
        mb.box((x - size / 2, y - size / 2, z0), (x + size / 2, y + size / 2, z1), "Plaster", skip=("-z",), tint=self.tint)
        cap = size / 2 + 0.08
        mb.box((x - cap, y - cap, z1), (x + cap, y + cap, z1 + 0.08), "Concrete")
        if lod == 0:
            for dx, dy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                mb.box((x + dx * (size / 2 - 0.08) - 0.05, y + dy * (size / 2 - 0.08) - 0.05, z1 + 0.08), (x + dx * (size / 2 - 0.08) + 0.05, y + dy * (size / 2 - 0.08) + 0.05, z1 + 0.3), "Concrete")
            mb.box((x - cap, y - cap, z1 + 0.3), (x + cap, y + cap, z1 + 0.36), "Concrete")
