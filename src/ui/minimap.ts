/**
 * Rotating minimap (Task 12): the shaded-relief map turned so the car points up, crisp vector roads, the GPS
 * line, the active route and next checkpoint, the ghost of the best run, challenge icons and a north marker.
 * Canvas backing store = CSS size × devicePixelRatio (stays crisp on Retina and 4K, re-checked on resize).
 * Redrawn at most ~30 times per second; no allocations per draw.
 */
import type { GameContext, Gameplay, Units, VehicleState } from '../core/contracts';
import type { GameplayExt } from '../gameplay/gameplay';
import type { RouteDef } from '../gameplay/challenges';
import { ROAD_STYLE, drawCarArrow, drawPoi, type MapData } from './mapData';
import { h, textNode, distance } from './dom';

const SIZE = 216;

export class Minimap {
  readonly el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D | null;
  private dpr = 1;
  private font = '700 13px Inter, system-ui, sans-serif';
  private data: MapData | null = null;
  private last = -1;
  private radiusM = 320;
  private ghost = { x: 0, z: 0 };
  private wpText: Text;
  private wpEl: HTMLDivElement;
  private wpShown = false;
  private wpLastM = -1;
  private routeCache: { id: string; route: RouteDef | null } = { id: '', route: null };
  // per-draw transform state (fields, so helpers need no closures)
  private R = 0; private cx = 0; private cz = 0; private cos = 1; private sin = 0; private scale = 1;

  constructor() {
    this.canvas = h('canvas');
    this.g = this.canvas.getContext('2d', { alpha: true });
    this.wpText = textNode('');
    this.wpEl = h('div.wpdist.num', null, this.wpText);
    this.wpEl.hidden = true;
    this.el = h('div.tw-minimap', { 'aria-hidden': 'true' }, this.canvas, h('div.ring'), this.wpEl);
    this.resize();
  }

  setData(d: MapData) { this.data = d; this.last = -1; }

  resize() {
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    this.dpr = dpr;
    const px = Math.round(SIZE * dpr);
    if (this.canvas.width !== px) { this.canvas.width = px; this.canvas.height = px; }
    this.font = `700 ${Math.round(13 * dpr)}px Inter, system-ui, sans-serif`;
    this.last = -1;
  }

  private sx(x: number, z: number) { return this.R + ((x - this.cx) * this.cos - (z - this.cz) * this.sin) * this.scale; }
  private sy(x: number, z: number) { return this.R + ((x - this.cx) * this.sin + (z - this.cz) * this.cos) * this.scale; }
  private inside(px: number, py: number, m: number) { const R = this.R; return (px - R) * (px - R) + (py - R) * (py - R) < (R - m) * (R - m); }

  private activeRoute(gp: GameplayExt, id: string): RouteDef | null {
    if (this.routeCache.id === id) return this.routeCache.route;
    const list = gp.routes();
    let found: RouteDef | null = null;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) { found = list[i]; break; }
    this.routeCache.id = id;
    this.routeCache.route = found;
    return found;
  }

  /** Draw if due (≤ 30 Hz). */
  update(ctx: GameContext, state: VehicleState, gpAny: Gameplay | null, units: Units) {
    const now = ctx.time.now;
    if (this.last >= 0 && now - this.last < 1 / 30 && now >= this.last) return;
    this.last = now;
    const wdpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    if (wdpr !== this.dpr) this.resize();
    const g = this.g;
    if (!g) return;
    const gp = gpAny && (gpAny as GameplayExt).ext === 'tarnwald-gameplay-1' ? (gpAny as GameplayExt) : null;
    const W = this.canvas.width, R = W / 2, dpr = this.dpr;
    const p = state.position;
    const q = state.quaternion;
    // Forward = q·(0,0,1); heading ψ = atan2(fx, fz). Rotating the map by ψ + π puts the car's heading up.
    const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    const theta = Math.atan2(fx, fz) + Math.PI;
    const cos = Math.cos(theta), sin = Math.sin(theta);
    const target = 300 + Math.min(1, Math.max(0, (state.speed - 12) / 45)) * 320; // zoom out with speed
    this.radiusM += (target - this.radiusM) * Math.min(1, ctx.time.dt * 1.5);
    const scale = (R - 2) / this.radiusM; // canvas px per metre
    const cx = p.x, cz = p.z;
    this.R = R; this.cx = cx; this.cz = cz; this.cos = cos; this.sin = sin; this.scale = scale;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, W);
    g.save();
    g.beginPath();
    g.arc(R, R, R - 1, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#1a1f22';
    g.fillRect(0, 0, W, W);

    const d = this.data;
    if (d?.image) {
      g.setTransform(cos * scale, sin * scale, -sin * scale, cos * scale, R, R);
      g.translate(-cx, -cz);
      g.imageSmoothingEnabled = true;
      g.drawImage(d.image, d.min, d.min, d.size, d.size);
      g.setTransform(1, 0, 0, 1, 0, 0);
    }
    g.fillStyle = 'rgba(10,12,15,0.3)';
    g.fillRect(0, 0, W, W);

    if (d) {
      g.setTransform(cos * scale, sin * scale, -sin * scale, cos * scale, R, R);
      g.translate(-cx, -cz);
      g.lineCap = 'round';
      g.lineJoin = 'round';
      const rr = this.radiusM * 1.05;
      const chunks = d.chunks;
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < chunks.length; k++) {
          const c = chunks[k];
          if (c.maxX < cx - rr || c.minX > cx + rr || c.maxZ < cz - rr || c.minZ > cz + rr) continue;
          const st = ROAD_STYLE[c.kind] ?? ROAD_STYLE.asphalt;
          const wpx = (c.major ? 4.2 : c.kind === 'gravel' || c.kind === 'dirt' ? 2.6 : 3.2) * dpr;
          g.lineWidth = (pass === 0 ? wpx + 2.4 * dpr : wpx) / scale;
          g.strokeStyle = pass === 0 ? st.casing : st.fill;
          const pts = c.pts;
          g.beginPath();
          g.moveTo(pts[0], pts[1]);
          for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
          g.stroke();
        }
      }
      const act = gp?.active ?? null;
      if (gp && act) {
        const route = this.activeRoute(gp, act.id);
        const path = route?.path;
        if (path && path.length > 1) {
          g.lineWidth = 4 * dpr / scale;
          g.strokeStyle = 'rgba(255,179,71,0.9)';
          g.beginPath();
          g.moveTo(path[0][0], path[0][2]);
          for (let i = 1; i < path.length; i++) g.lineTo(path[i][0], path[i][2]);
          g.stroke();
        }
      }
      const gps = gpAny?.gpsRoute ?? null;
      if (gps && gps.length >= 4) {
        const start = gp ? Math.max(0, gp.gpsIndex) : 0;
        for (let pass = 0; pass < 2; pass++) {
          g.lineWidth = (pass === 0 ? 7.5 : 4.5) * dpr / scale;
          g.strokeStyle = pass === 0 ? 'rgba(8,24,40,0.8)' : '#4fb6ff';
          g.beginPath();
          g.moveTo(cx, cz);
          for (let i = (start + 1) * 2; i < gps.length; i += 2) g.lineTo(gps[i], gps[i + 1]);
          g.stroke();
        }
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
    }

    // Icons in screen space (upright).
    const ch = ctx.world.challenges;
    const r9 = 8 * dpr;
    const act = gp?.active ?? null;
    if (ch) {
      if (!act && ch.routes) {
        for (let i = 0; i < ch.routes.length; i++) {
          const s = ch.routes[i].start;
          const px = this.sx(s.x, s.z), py = this.sy(s.x, s.z);
          if (this.inside(px, py, r9)) drawPoi(g, 'route', px, py, r9);
        }
      }
      if (ch.speedTraps) {
        for (let i = 0; i < ch.speedTraps.length; i++) {
          const t = ch.speedTraps[i];
          const px = this.sx(t.x, t.z), py = this.sy(t.x, t.z);
          if (this.inside(px, py, r9)) drawPoi(g, 'trap', px, py, r9, !!act);
        }
      }
      const found = gpAny?.progress?.viewpoints;
      if (ch.viewpoints) {
        for (let i = 0; i < ch.viewpoints.length; i++) {
          const v = ch.viewpoints[i];
          const px = this.sx(v.x, v.z), py = this.sy(v.x, v.z);
          if (this.inside(px, py, r9)) drawPoi(g, 'viewpoint', px, py, r9 * 0.9, !!found?.[v.id]);
        }
      }
    }
    if (act?.next) {
      let px = this.sx(act.next.x, act.next.z), py = this.sy(act.next.x, act.next.z);
      const dd = Math.hypot(px - R, py - R), lim = R - 12 * dpr;
      if (dd > lim) { px = R + (px - R) * (lim / dd); py = R + (py - R) * (lim / dd); }
      g.beginPath();
      g.arc(px, py, 6.5 * dpr, 0, Math.PI * 2);
      g.fillStyle = act.checkpoint >= act.total - 1 ? '#fff1cc' : '#ffb347';
      g.fill();
      g.lineWidth = 2 * dpr;
      g.strokeStyle = 'rgba(12,14,17,0.9)';
      g.stroke();
    }
    if (gp && gp.ghostPosition(this.ghost)) {
      const px = this.sx(this.ghost.x, this.ghost.z), py = this.sy(this.ghost.x, this.ghost.z);
      if (this.inside(px, py, 6 * dpr)) {
        g.beginPath();
        g.arc(px, py, 6 * dpr, 0, Math.PI * 2);
        g.fillStyle = 'rgba(255,255,255,0.4)';
        g.fill();
        g.lineWidth = 1.5 * dpr;
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.stroke();
      }
    }
    const wp = gp?.waypoint ?? null;
    if (wp) {
      let px = this.sx(wp.x, wp.z), py = this.sy(wp.x, wp.z);
      const dd = Math.hypot(px - R, py - R), lim = R - 13 * dpr;
      if (dd > lim) { px = R + (px - R) * (lim / dd); py = R + (py - R) * (lim / dd); }
      drawPoi(g, 'waypoint', px, py, 7.5 * dpr);
    }

    // North marker on the rim: world north = (0, -1) in (x, z).
    const nx = R + sin * (R - 13 * dpr);
    const ny = R - cos * (R - 13 * dpr);
    g.beginPath();
    g.arc(nx, ny, 10 * dpr, 0, Math.PI * 2);
    g.fillStyle = 'rgba(14,16,19,0.88)';
    g.fill();
    g.fillStyle = '#ffffff';
    g.font = this.font;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('N', nx, ny + 0.5 * dpr);

    drawCarArrow(g, R, R, 0, 10 * dpr);
    g.restore();

    // Waypoint distance pill (text changes only when the rounded distance does).
    const show = !!wp && !!gp;
    if (show !== this.wpShown) { this.wpEl.hidden = !show; this.wpShown = show; this.wpLastM = -1; }
    if (show && gp) {
      const m = gp.gpsRemaining;
      const step = m < 1000 ? 10 : 100;
      const r = Math.round(m / step) * step;
      if (r !== this.wpLastM) { this.wpText.data = distance(m, units); this.wpLastM = r; }
    }
  }
}
