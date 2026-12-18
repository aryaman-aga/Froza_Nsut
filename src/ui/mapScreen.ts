/**
 * Map screen (Task 12): shaded relief with vector roads, place names, challenge icons, the car, the GPS route
 * and the waypoint. Drag or WASD / left stick to pan, wheel or + / − / triggers to zoom, click (or Enter / A
 * at the reticle) to set a waypoint, right-click to clear it. The side panel lists routes (best time,
 * medal, Start), speed traps (record, stars), viewpoints and fast-travel points.
 * The canvas backing store follows CSS size × devicePixelRatio, so it is crisp on any display.
 */
import type { GameContext, Gameplay, Units } from '../core/contracts';
import type { FastTravelPoint, GameplayExt } from '../gameplay/gameplay';
import type { RouteDef } from '../gameplay/challenges';
import { formatTime } from '../gameplay/challenges';
import { ROAD_STYLE, POI_COLOR, drawCarArrow, drawPoi, type MapData, type PoiKind } from './mapData';
import { h, icon, clear, keycap, medalBadge, stars, distance, speedFromKmh } from './dom';

interface Poi { kind: PoiKind; id: string; name: string; x: number; z: number; dim: boolean }
type Selection = { kind: 'route' | 'trap' | 'viewpoint' | 'travel'; id: string } | { kind: 'waypoint' } | null;

const SIDE_W = 380;

export class MapScreen {
  readonly el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D | null;
  private side: HTMLDivElement;
  private list: HTMLDivElement;
  private detail: HTMLDivElement;
  private reticle: SVGSVGElement;
  private data: MapData | null = null;
  private ctx: GameContext | null = null;
  private gp: Gameplay | null = null;
  private units: Units = 'kmh';
  private dpr = 1;
  private W = 1; private H = 1;
  private cx = 0; private cz = 0; private zoom = 0.2;
  private dirty = true;
  private lastDraw = 0;
  private pois: Poi[] = [];
  private sel: Selection = null;
  private drag: { id: number; x: number; y: number; cx: number; cz: number; moved: boolean } | null = null;
  private keys = new Set<string>();
  private reticleOn = false;
  isOpen = false;

  constructor(private emitWaypoint: (p: { x: number; z: number } | null) => void, private toast: (t: string, d?: string) => void) {
    this.canvas = h('canvas.tw-mapcanvas', { 'aria-label': 'Map of the Tarnwald valley' });
    this.g = this.canvas.getContext('2d');
    this.list = h('div.scroll', { role: 'list' });
    this.detail = h('div.tw-detail');
    this.detail.hidden = true;
    this.side = h('div.tw-map-side.tw-panel', null, this.list, this.detail);
    this.reticle = icon('target', 30) as SVGSVGElement;
    const ret = h('div.tw-reticle', null, this.reticle);
    const zoomBtn = (lbl: string, f: number, aria: string) => h('button.tw-btn', { type: 'button', 'aria-label': aria, onclick: () => this.zoomBy(f) }, lbl);
    const tools = h('div.tw-map-tools', null,
      zoomBtn('+', 1.5, 'Zoom in'), zoomBtn('−', 1 / 1.5, 'Zoom out'),
      h('button.tw-btn', { type: 'button', 'aria-label': 'Centre on the car', onclick: () => this.centerOnCar(true) }, icon('target', 20)));
    const legend = h('div.legend', null,
      ...([['route', 'Routes'], ['trap', 'Speed traps'], ['viewpoint', 'Viewpoints']] as [PoiKind, string][]).map(([k, t]) => {
        const i = h('i'); i.style.background = POI_COLOR[k];
        return h('span', null, i, t);
      }));
    const foot = h('div.tw-map-foot.tw-panel', null,
      h('span.item', null, keycap('Click'), 'Set waypoint'),
      h('span.item', null, keycap('Right click'), 'Clear'),
      h('span.item', null, keycap('Drag'), 'Pan'),
      h('span.item', null, keycap('Wheel'), 'Zoom'),
      h('span.item', null, keycap('M'), 'Close'));
    this.el = h('div.tw-map.tw-layer', { role: 'dialog', 'aria-label': 'Map' },
      this.canvas, ret,
      h('div.tw-map-head.tw-panel', null, h('h2', null, 'Map'), legend),
      foot, tools, this.side);
    (ret as HTMLDivElement).dataset.role = 'reticle';
    this.bind();
  }

  setData(d: MapData) { this.data = d; this.dirty = true; }

  /** The side panel (list and detail card): the keyboard / gamepad focus scope while the map is open. */
  get sideEl(): HTMLElement { return this.side; }

  /* ------------------------------------------------------------ open/close */

  open(ctx: GameContext, gp: Gameplay | null, units: Units) {
    this.ctx = ctx; this.gp = gp; this.units = units;
    this.isOpen = true;
    this.resize();
    if (this.zoom <= 0.0001 || !this.opened) {
      this.zoom = Math.max(this.minZoom(), Math.min(this.W, this.H) / 3200);
      this.opened = true;
    }
    this.centerOnCar(false);
    this.buildPois();
    this.buildList();
    this.showDetail();
    this.dirty = true;
    this.draw();
  }
  private opened = false;

  close() {
    this.isOpen = false;
    this.keys.clear();
    this.drag = null;
  }

  private ext(): GameplayExt | null {
    const gp = this.gp;
    return gp && (gp as GameplayExt).ext === 'tarnwald-gameplay-1' ? (gp as GameplayExt) : null;
  }

  /* ------------------------------------------------------------ view */

  resize() {
    const r = this.el.getBoundingClientRect();
    const W = Math.max(1, Math.round(r.width || window.innerWidth)), H = Math.max(1, Math.round(r.height || window.innerHeight));
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    this.W = W; this.H = H; this.dpr = dpr;
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) { this.canvas.width = pw; this.canvas.height = ph; }
    this.dirty = true;
  }

  private viewCx() { return (this.W - (this.W > 900 ? SIDE_W : 0)) / 2; }
  private minZoom() { const d = this.data; return Math.min(this.W - SIDE_W, this.H) / ((d?.boundary ?? 4000) * 2 * 1.08); }
  private maxZoom() { return 2.5; }
  private toSx(x: number) { return (x - this.cx) * this.zoom + this.viewCx(); }
  private toSy(z: number) { return (z - this.cz) * this.zoom + this.H / 2; }
  private toWx(sx: number) { return (sx - this.viewCx()) / this.zoom + this.cx; }
  private toWz(sy: number) { return (sy - this.H / 2) / this.zoom + this.cz; }

  private clampView() {
    const b = (this.data?.boundary ?? 4000) + 300;
    this.cx = Math.max(-b, Math.min(b, this.cx));
    this.cz = Math.max(-b, Math.min(b, this.cz));
    this.zoom = Math.max(this.minZoom(), Math.min(this.maxZoom(), this.zoom));
  }

  zoomBy(f: number, sx = this.viewCx(), sy = this.H / 2) {
    const wx = this.toWx(sx), wz = this.toWz(sy);
    this.zoom *= f;
    this.clampView();
    this.cx = wx - (sx - this.viewCx()) / this.zoom;
    this.cz = wz - (sy - this.H / 2) / this.zoom;
    this.clampView();
    this.dirty = true;
  }

  centerOnCar(animate: boolean) {
    const p = this.ctx?.vehicle?.position;
    if (!p) return;
    this.cx = p.x; this.cz = p.z;
    if (animate) this.zoom = Math.max(this.zoom, Math.min(this.W, this.H) / 2400);
    this.clampView();
    this.dirty = true;
  }

  private focusOn(x: number, z: number) {
    this.cx = x; this.cz = z;
    this.zoom = Math.max(this.zoom, Math.min(this.W, this.H) / 2600);
    this.clampView();
    this.dirty = true;
  }

  /* ------------------------------------------------------------ data */

  private buildPois() {
    const ch = this.ctx?.world.challenges;
    const ext = this.ext();
    const found = this.gp?.progress?.viewpoints ?? {};
    const out: Poi[] = [];
    if (ch) {
      for (const r of ch.routes ?? []) out.push({ kind: 'route', id: r.id, name: r.name, x: r.start.x, z: r.start.z, dim: false });
      for (const t of ch.speedTraps ?? []) out.push({ kind: 'trap', id: t.id, name: t.name, x: t.x, z: t.z, dim: false });
      for (const v of ch.viewpoints ?? []) out.push({ kind: 'viewpoint', id: v.id, name: v.name, x: v.x, z: v.z, dim: !found[v.id] });
    }
    for (const f of this.travelPoints()) {
      if (f.kind === 'viewpoint' && (ch?.viewpoints ?? []).some((v) => v.id === f.id)) continue; // already drawn as a viewpoint
      out.push({ kind: f.id === 'harbor' || /harbo/i.test(f.id) ? 'harbor' : 'travel', id: f.id, name: f.name, x: f.x, z: f.z, dim: !f.unlocked });
    }
    void ext;
    this.pois = out;
  }

  private travelPoints(): FastTravelPoint[] {
    const ext = this.ext();
    if (ext) return ext.fastTravelPoints();
    const ft = this.ctx?.world.challenges?.fastTravel ?? [];
    return ft.map((f) => ({ id: f.id, name: f.name, x: f.x, z: f.z, heading: f.heading ?? 0, unlocked: !!f.alwaysUnlocked, kind: 'travel' as const }));
  }

  private item(kind: PoiKind, id: string, name: string, sub: string, right: (Node | string)[], locked: boolean, sel: Selection) {
    const ic = h('span.ic');
    ic.style.background = POI_COLOR[kind];
    const glyph: Record<PoiKind, string> = { route: 'flag', trap: 'radar', viewpoint: 'mountain', travel: 'travel', harbor: 'harbour', waypoint: 'pin' };
    ic.appendChild(icon(glyph[kind], 17));
    const b = h(`button.tw-item${locked ? '.locked' : ''}`, {
      type: 'button', role: 'listitem', 'data-id': `${kind}:${id}`,
      onclick: () => { this.select(sel); },
    }, ic, h('span.nm', null, h('span.a', null, name), sub ? h('span.b', null, sub) : null), h('span.rt', null, ...right));
    return b;
  }

  private buildList() {
    clear(this.list);
    const ch = this.ctx?.world.challenges;
    const ext = this.ext();
    const prog = this.gp?.progress;
    const routes: RouteDef[] = ext ? ext.routes() : (ch?.routes ?? []);
    const u = this.units;
    if (routes.length) {
      const medals = routes.filter((r) => prog?.routes[r.id]?.medal).length;
      this.list.appendChild(h('h4', null, h('span', null, 'Routes'), h('span.num', null, `${medals} of ${routes.length} medals`)));
      for (const r of routes) {
        const p = prog?.routes[r.id];
        this.list.appendChild(this.item('route', r.id, r.name, distance(r.lengthM, u),
          p?.best ? [h('span.num', null, formatTime(p.best)), medalBadge(p.medal, 16)] : [medalBadge(null, 16)], false, { kind: 'route', id: r.id }));
      }
    }
    const traps = ch?.speedTraps ?? [];
    if (traps.length) {
      this.list.appendChild(h('h4', null, h('span', null, 'Speed traps'), h('span.num', null, `${traps.reduce((a, t) => a + (prog?.speedTraps[t.id]?.stars ?? 0), 0)} of ${traps.length * 3} stars`)));
      for (const t of traps) {
        const p = prog?.speedTraps[t.id];
        this.list.appendChild(this.item('trap', t.id, t.name, p?.best ? speedFromKmh(p.best, u) : 'No record yet', [stars(p?.stars ?? 0, 15)], false, { kind: 'trap', id: t.id }));
      }
    }
    const vps = ch?.viewpoints ?? [];
    if (vps.length) {
      const found = vps.filter((v) => prog?.viewpoints[v.id]).length;
      this.list.appendChild(h('h4', null, h('span', null, 'Viewpoints'), h('span.num', null, `${found} of ${vps.length} found`)));
      for (const v of vps) {
        const ok = !!prog?.viewpoints[v.id];
        this.list.appendChild(this.item('viewpoint', v.id, v.name, ok ? 'Discovered' : 'Not discovered yet', ok ? [icon('check', 16)] : [], !ok, { kind: 'viewpoint', id: v.id }));
      }
    }
    const tp = this.travelPoints().filter((f) => f.kind !== 'viewpoint' || !vps.some((v) => v.id === f.id));
    if (tp.length) {
      this.list.appendChild(h('h4', null, h('span', null, 'Fast travel')));
      for (const f of tp) {
        this.list.appendChild(this.item(/harbo/i.test(f.id) ? 'harbor' : 'travel', f.id, f.name, f.unlocked ? 'Available' : 'Discover the viewpoint nearby', [], !f.unlocked, { kind: 'travel', id: f.id }));
      }
    }
    if (!routes.length && !traps.length && !vps.length && !tp.length) {
      this.list.appendChild(h('div.tw-info', null, 'Challenges appear here once the valley data has loaded.'));
    }
  }

  private select(s: Selection) {
    this.sel = s;
    for (const b of this.list.querySelectorAll<HTMLElement>('.tw-item')) {
      b.setAttribute('aria-selected', String(!!s && s.kind !== 'waypoint' && b.dataset.id === `${s.kind === 'travel' ? (/harbo/i.test(s.id) ? 'harbor' : 'travel') : s.kind}:${s.id}`));
    }
    const p = this.selPos();
    if (p) this.focusOn(p.x, p.z);
    this.showDetail();
    this.dirty = true;
  }

  private selPos(): { x: number; z: number } | null {
    const s = this.sel;
    if (!s) return null;
    if (s.kind === 'waypoint') return this.ext()?.waypoint ?? null;
    if (s.kind === 'travel') { const f = this.travelPoints().find((q) => q.id === s.id); return f ? { x: f.x, z: f.z } : null; }
    const poi = this.pois.find((q) => q.kind === s.kind && q.id === s.id);
    return poi ? { x: poi.x, z: poi.z } : null;
  }

  private showDetail() {
    const d = this.detail;
    clear(d);
    const s = this.sel;
    const ext = this.ext();
    const ch = this.ctx?.world.challenges;
    const prog = this.gp?.progress;
    const u = this.units;
    if (!s) { d.hidden = true; return; }
    d.hidden = false;
    const wpBtn = (x: number, z: number) => h('button.tw-btn.small', { type: 'button', onclick: () => { this.emitWaypoint({ x, z }); this.toast('Waypoint set', this.wpText(x, z)); this.dirty = true; } }, icon('pin', 16), 'Set waypoint');
    if (s.kind === 'route') {
      const r = (ext ? ext.routes() : ch?.routes ?? []).find((q) => q.id === s.id);
      if (!r) return;
      const p = prog?.routes[r.id];
      d.append(
        h('div.dt', null, r.name),
        h('div.dm', null, h('span', null, `${distance(r.lengthM, u)} · ${r.checkpoints.length} checkpoints`), p?.best ? h('span.num', null, `Best ${formatTime(p.best)}`) : h('span', null, 'Not driven yet')),
        h('div.medals.num', null,
          h('span', null, medalBadge('gold', 14), formatTime(r.medals.gold, 1)),
          h('span', null, medalBadge('silver', 14), formatTime(r.medals.silver, 1)),
          h('span', null, medalBadge('bronze', 14), formatTime(r.medals.bronze, 1))),
        h('div.acts', null,
          ext ? h('button.tw-btn.accent.small', { type: 'button', onclick: () => ext.startRoute(r.id) }, icon('play', 15), 'Start') : null,
          wpBtn(r.start.x, r.start.z)),
      );
    } else if (s.kind === 'trap') {
      const t = (ch?.speedTraps ?? []).find((q) => q.id === s.id);
      if (!t) return;
      const p = prog?.speedTraps[t.id];
      d.append(
        h('div.dt', null, t.name),
        h('div.dm', null, h('span', null, 'Speed trap'), h('span.num', null, p?.best ? `Record ${speedFromKmh(p.best, u)}` : 'No record yet')),
        h('div.medals.num', null, ...t.stars.map((k, i) => h('span', null, stars(i + 1, 13), speedFromKmh(k, u)))),
        h('div.acts', null, wpBtn(t.x, t.z)),
      );
    } else if (s.kind === 'viewpoint') {
      const v = (ch?.viewpoints ?? []).find((q) => q.id === s.id);
      if (!v) return;
      const ok = !!prog?.viewpoints[v.id];
      const tp = this.travelPoints().find((f) => f.id === v.id || (f.kind === 'viewpoint' && Math.hypot(f.x - v.x, f.z - v.z) < 300));
      d.append(
        h('div.dt', null, v.name),
        h('div.dm', null, h('span', null, ok ? 'Viewpoint · discovered' : 'Viewpoint · stop here below 40 km/h to discover it')),
        h('div.acts', null,
          ok && tp ? h('button.tw-btn.accent.small', { type: 'button', onclick: () => this.travel(tp) }, icon('travel', 16), 'Fast travel') : null,
          wpBtn(v.x, v.z)),
      );
    } else if (s.kind === 'travel') {
      const f = this.travelPoints().find((q) => q.id === s.id);
      if (!f) return;
      d.append(
        h('div.dt', null, f.name),
        h('div.dm', null, h('span', null, f.unlocked ? 'Fast travel point' : 'Locked · discover the viewpoint nearby')),
        h('div.acts', null,
          f.unlocked ? h('button.tw-btn.accent.small', { type: 'button', onclick: () => this.travel(f) }, icon('travel', 16), 'Fast travel') : null,
          wpBtn(f.x, f.z)),
      );
    } else if (s.kind === 'waypoint') {
      const w = ext?.waypoint;
      if (!w) { d.hidden = true; return; }
      d.append(
        h('div.dt', null, 'Waypoint'),
        h('div.dm', null, h('span.num', null, `${distance(ext!.gpsRemaining || 0, u)} by road`)),
        h('div.acts', null, h('button.tw-btn.small', { type: 'button', onclick: () => { this.emitWaypoint(null); this.sel = null; this.showDetail(); this.dirty = true; } }, icon('close', 16), 'Clear waypoint')),
      );
    }
  }

  private wpText(x: number, z: number) {
    const p = this.ctx?.vehicle.position;
    return p ? `${distance(Math.hypot(x - p.x, z - p.z), this.units)} away` : '';
  }

  private travel(f: FastTravelPoint) {
    const ext = this.ext();
    if (ext) ext.fastTravel(f.id);
    else if (f.unlocked) this.ctx?.events.emit('fasttravel', { id: f.id, x: f.x, z: f.z, heading: f.heading });
  }

  /* ------------------------------------------------------------ input */

  private bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, cx: this.cx, cz: this.cz, moved: false };
      this.setReticle(false);
    });
    c.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) > 4) { d.moved = true; c.classList.add('drag'); }
      if (d.moved) { this.cx = d.cx - dx / this.zoom; this.cz = d.cz - dy / this.zoom; this.clampView(); this.dirty = true; }
    });
    const up = (e: PointerEvent) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      this.drag = null;
      c.classList.remove('drag');
      if (!d.moved) this.click(e.clientX - this.el.getBoundingClientRect().left, e.clientY - this.el.getBoundingClientRect().top);
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', () => { this.drag = null; c.classList.remove('drag'); });
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.ext()?.waypoint) { this.emitWaypoint(null); this.toast('Waypoint cleared'); if (this.sel?.kind === 'waypoint') { this.sel = null; this.showDetail(); } this.dirty = true; }
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = this.el.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      this.zoomBy(Math.exp(-dy * 0.0016), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
  }

  private hitPoi(sx: number, sy: number): Poi | null {
    let best: Poi | null = null, bd = 16;
    for (const p of this.pois) {
      const d = Math.hypot(this.toSx(p.x) - sx, this.toSy(p.z) - sy);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  private click(sx: number, sy: number) {
    const p = this.hitPoi(sx, sy);
    if (p) {
      const kind = p.kind === 'harbor' ? 'travel' : p.kind === 'waypoint' ? 'travel' : p.kind;
      this.select({ kind: kind as 'route' | 'trap' | 'viewpoint' | 'travel', id: p.id });
      return;
    }
    const x = this.toWx(sx), z = this.toWz(sy);
    const b = this.data?.boundary ?? 4000;
    if (Math.abs(x) > b || Math.abs(z) > b) { this.toast('That is outside the valley'); return; }
    this.emitWaypoint({ x, z });
    this.sel = { kind: 'waypoint' };
    this.select(this.sel);
    this.toast('Waypoint set', this.wpText(x, z));
  }

  /** Keyboard while open: returns true if the key was used (the caller stops it reaching the game). */
  key(e: KeyboardEvent, down: boolean): boolean {
    const k = e.code;
    const inSide = this.side.contains(document.activeElement);
    const pan = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (pan.includes(k) && !(inSide && k.startsWith('Arrow'))) {
      if (down) { this.keys.add(k); this.setReticle(true); } else this.keys.delete(k);
      return true;
    }
    if (!down) return false;
    if (k === 'Equal' || k === 'NumpadAdd' || k === 'KeyE') { this.zoomBy(1.4); return true; }
    if (k === 'Minus' || k === 'NumpadSubtract' || k === 'KeyQ') { this.zoomBy(1 / 1.4); return true; }
    if ((k === 'Enter' || k === 'Space') && !inSide && this.reticleOn) { this.click(this.viewCx(), this.H / 2); return true; }
    return false;
  }

  /** Gamepad while open: left stick pans, triggers zoom, A sets a waypoint at the reticle (if no list item has focus). */
  pad(axes: readonly number[], buttons: readonly GamepadButton[], aPressed: boolean, dt: number): boolean {
    const ax = Math.abs(axes[0] ?? 0) > 0.15 ? axes[0] : 0, ay = Math.abs(axes[1] ?? 0) > 0.15 ? axes[1] : 0;
    const inSide = this.side.contains(document.activeElement);
    let used = false;
    if ((ax || ay) && !inSide) {
      const sp = 700 / this.zoom * dt;
      this.cx += ax * Math.abs(ax) * sp; this.cz += ay * Math.abs(ay) * sp;
      this.clampView(); this.dirty = true; this.setReticle(true); used = true;
    }
    const lt = buttons[6]?.value ?? 0, rt = buttons[7]?.value ?? 0;
    if (lt > 0.1 || rt > 0.1) { this.zoomBy(Math.exp((rt - lt) * 2.2 * dt)); used = true; }
    if (aPressed && this.reticleOn && !inSide) { this.click(this.viewCx(), this.H / 2); used = true; }
    return used;
  }

  private setReticle(on: boolean) {
    if (on === this.reticleOn) return;
    this.reticleOn = on;
    this.el.querySelector('.tw-reticle')?.classList.toggle('show', on);
  }

  /** Per frame while open. */
  update(dt: number) {
    if (!this.isOpen) return;
    if (this.keys.size) {
      let x = 0, y = 0;
      for (const k of this.keys) {
        if (k === 'KeyA' || k === 'ArrowLeft') x -= 1;
        if (k === 'KeyD' || k === 'ArrowRight') x += 1;
        if (k === 'KeyW' || k === 'ArrowUp') y -= 1;
        if (k === 'KeyS' || k === 'ArrowDown') y += 1;
      }
      const sp = 650 / this.zoom * dt;
      this.cx += x * sp; this.cz += y * sp;
      this.clampView();
      this.dirty = true;
    }
    const now = performance.now();
    if (this.dirty || now - this.lastDraw > 150) this.draw();
  }

  /** Refresh lists and icons after progress changes (e.g. a waypoint was set). */
  refresh() { if (!this.isOpen) return; this.buildPois(); this.buildList(); this.showDetail(); this.dirty = true; }

  /* ------------------------------------------------------------ drawing */

  draw() {
    const g = this.g;
    if (!g || !this.ctx) return;
    this.lastDraw = performance.now();
    this.dirty = false;
    const dpr = this.dpr, W = this.W, H = this.H;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0c0f12';
    g.fillRect(0, 0, W, H);
    const d = this.data;
    const z = this.zoom;
    if (d?.image) {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(d.image, this.toSx(d.min), this.toSy(d.min), d.size * z, d.size * z);
    }
    // Outside the drivable square: darker.
    if (d) {
      const b = d.boundary;
      const x0 = this.toSx(-b), x1 = this.toSx(b), y0 = this.toSy(-b), y1 = this.toSy(b);
      g.fillStyle = 'rgba(6,8,10,0.45)';
      g.beginPath();
      g.rect(0, 0, W, H);
      g.rect(x0, y0, x1 - x0, y1 - y0);
      g.fill('evenodd');
      g.strokeStyle = 'rgba(255,255,255,0.18)';
      g.lineWidth = 1;
      g.setLineDash([6, 6]);
      g.strokeRect(x0, y0, x1 - x0, y1 - y0);
      g.setLineDash([]);
    }
    // Roads.
    if (d) {
      const vx0 = this.toWx(0), vx1 = this.toWx(W), vz0 = this.toWz(0), vz1 = this.toWz(H);
      g.lineCap = 'round'; g.lineJoin = 'round';
      for (let pass = 0; pass < 2; pass++) {
        for (const c of d.chunks) {
          if (c.maxX < vx0 || c.minX > vx1 || c.maxZ < vz0 || c.minZ > vz1) continue;
          const st = ROAD_STYLE[c.kind] ?? ROAD_STYLE.asphalt;
          const w = Math.max(c.major ? 2.4 : 1.6, Math.min(12, c.width * z * 1.1));
          g.lineWidth = pass === 0 ? w + 2.2 : w;
          g.strokeStyle = pass === 0 ? st.casing : st.fill;
          g.setLineDash(pass === 1 && st.dash && z > 0.12 ? st.dash : []);
          g.beginPath();
          g.moveTo(this.toSx(c.pts[0]), this.toSy(c.pts[1]));
          for (let i = 2; i < c.pts.length; i += 2) g.lineTo(this.toSx(c.pts[i]), this.toSy(c.pts[i + 1]));
          g.stroke();
        }
      }
      g.setLineDash([]);
    }
    const ext = this.ext();
    // Selected or active route path.
    const routeId = this.sel?.kind === 'route' ? this.sel.id : ext?.active?.id;
    if (routeId) {
      const r = (ext ? ext.routes() : this.ctx.world.challenges?.routes ?? []).find((q) => q.id === routeId);
      if (r && r.path.length > 1) {
        for (let pass = 0; pass < 2; pass++) {
          g.lineWidth = pass === 0 ? 7 : 4;
          g.strokeStyle = pass === 0 ? 'rgba(40,22,4,0.7)' : '#ffb347';
          g.beginPath();
          g.moveTo(this.toSx(r.path[0][0]), this.toSy(r.path[0][2]));
          for (let i = 1; i < r.path.length; i++) g.lineTo(this.toSx(r.path[i][0]), this.toSy(r.path[i][2]));
          g.stroke();
        }
        const end = r.path[r.path.length - 1];
        g.beginPath(); g.arc(this.toSx(end[0]), this.toSy(end[2]), 6, 0, Math.PI * 2);
        g.fillStyle = '#fff1cc'; g.fill(); g.lineWidth = 2; g.strokeStyle = 'rgba(12,14,17,0.9)'; g.stroke();
      }
    }
    // GPS route.
    const gps = this.gp?.gpsRoute ?? null;
    if (gps && gps.length >= 4) {
      const start = ext ? Math.max(0, ext.gpsIndex) : 0;
      for (let pass = 0; pass < 2; pass++) {
        g.lineWidth = pass === 0 ? 8 : 4.5;
        g.strokeStyle = pass === 0 ? 'rgba(8,24,40,0.8)' : '#4fb6ff';
        g.beginPath();
        g.moveTo(this.toSx(gps[start * 2]), this.toSy(gps[start * 2 + 1]));
        for (let i = (start + 1) * 2; i < gps.length; i += 2) g.lineTo(this.toSx(gps[i]), this.toSy(gps[i + 1]));
        g.stroke();
      }
    }
    // Labels.
    if (d) {
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const l of d.labels) {
        const sx = this.toSx(l.x), sy = this.toSy(l.z);
        if (sx < -200 || sx > W + 200 || sy < -50 || sy > H + 50) continue;
        const lake = l.kind === 'lake';
        g.font = lake ? 'italic 500 16px Inter, system-ui, sans-serif' : '650 17px Inter, system-ui, sans-serif';
        g.lineWidth = 4;
        g.strokeStyle = lake ? 'rgba(10,30,44,0.75)' : 'rgba(10,12,14,0.8)';
        g.strokeText(l.name, sx, sy);
        g.fillStyle = lake ? '#bfe6ff' : '#f7f4ec';
        g.fillText(l.name, sx, sy);
      }
    }
    // POIs.
    const s = this.sel;
    for (const p of this.pois) {
      const sx = this.toSx(p.x), sy = this.toSy(p.z);
      if (sx < -20 || sx > W + 20 || sy < -20 || sy > H + 20) continue;
      const selected = !!s && s.kind !== 'waypoint' && s.id === p.id && (s.kind === p.kind || (s.kind === 'travel' && (p.kind === 'travel' || p.kind === 'harbor')));
      drawPoi(g, p.kind, sx, sy, 10, p.dim, selected);
    }
    const wp = ext?.waypoint;
    if (wp) {
      const sx = this.toSx(wp.x), sy = this.toSy(wp.z);
      g.save();
      g.translate(sx, sy - 14);
      g.beginPath();
      g.moveTo(0, 14);
      g.bezierCurveTo(-3, 8, -10, 4, -10, -3);
      g.arc(0, -3, 10, Math.PI, 0);
      g.bezierCurveTo(10, 4, 3, 8, 0, 14);
      g.fillStyle = '#ffffff'; g.shadowColor = 'rgba(0,0,0,0.5)'; g.shadowBlur = 6; g.fill(); g.shadowBlur = 0;
      g.beginPath(); g.arc(0, -3, 4, 0, Math.PI * 2); g.fillStyle = '#2b8fe0'; g.fill();
      g.restore();
    }
    // Car.
    const st = this.ctx.vehicle;
    if (st) {
      const q = st.quaternion;
      const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
      const psi = Math.atan2(fx, fz);
      drawCarArrow(g, this.toSx(st.position.x), this.toSy(st.position.z), Math.PI - psi, 11);
    }
    // Scale bar.
    const target = 110 / z;
    const steps = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
    let len = steps[0];
    for (const v of steps) if (v <= target) len = v;
    const px = len * z;
    const bx = 26, by = H - 86;
    g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(bx, by - 5); g.lineTo(bx, by); g.lineTo(bx + px, by); g.lineTo(bx + px, by - 5); g.stroke();
    g.font = '600 13px Inter, system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'bottom';
    g.lineWidth = 3; g.strokeStyle = 'rgba(10,12,14,0.8)';
    const lbl = this.units === 'mph' ? distance(len, 'mph') : len >= 1000 ? `${len / 1000} km` : `${len} m`;
    g.strokeText(lbl, bx + 2, by - 8); g.fillStyle = '#f4f2ee'; g.fillText(lbl, bx + 2, by - 8);
  }
}
