/**
 * Pause menu, controls help and menu navigation (Task 12).
 * Navigation: arrow keys / d-pad / left stick move focus spatially between visible controls of the topmost
 * open surface; Enter / A activate; Escape / B go back. Gamepads are polled only while a menu is open.
 */
import type { GameContext, Gameplay } from '../core/contracts';
import type { GameplayExt } from '../gameplay/gameplay';
import { h, icon, keycap, clear, firstGamepad } from './dom';

/* ---------------------------------------------------------------- spatial navigation */

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

function visible(el: HTMLElement): boolean {
  if (el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none';
}

export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(visible);
}

/** Move focus to the nearest control in a direction (dx, dy ∈ {-1, 0, 1}). */
export function moveFocus(root: HTMLElement, dx: number, dy: number): boolean {
  const list = focusables(root);
  if (!list.length) return false;
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || !root.contains(cur) || !visible(cur)) { list[0].focus(); return true; }
  const a = cur.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best: HTMLElement | null = null, bestScore = Infinity;
  for (const el of list) {
    if (el === cur) continue;
    const b = el.getBoundingClientRect();
    const bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const ddx = bx - ax, ddy = by - ay;
    let along: number, across: number;
    if (dy !== 0) {
      if (dy > 0 ? b.top < a.bottom - 4 && by <= ay + 4 : b.bottom > a.top + 4 && by >= ay - 4) continue;
      along = Math.abs(ddy); across = Math.abs(ddx);
    } else {
      if (dx > 0 ? bx <= ax + 4 : bx >= ax - 4) continue;
      if (Math.abs(ddy) > Math.max(a.height, b.height)) continue; // stay on the row
      along = Math.abs(ddx); across = Math.abs(ddy);
    }
    const score = along + across * 2.2;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) { best.focus(); best.scrollIntoView?.({ block: 'nearest' }); return true; }
  return false;
}

/** Edge-triggered gamepad reader with auto-repeat for directions. */
export class PadReader {
  private prev = new Uint8Array(20);
  private repeatAt = 0;
  private lastDir = 0;
  /** Returns pressed edges this poll: bit per standard button; plus a repeating direction. */
  poll(now: number, stickNav = true): { pressed: (i: number) => boolean; dir: { x: number; y: number }; axes: readonly number[]; buttons: readonly GamepadButton[] } | null {
    const pad = firstGamepad();
    if (!pad) return null;
    const btn = pad.buttons;
    const cur = new Uint8Array(20);
    for (let i = 0; i < Math.min(20, btn.length); i++) cur[i] = btn[i].pressed ? 1 : 0;
    const prev = this.prev;
    this.prev = cur;
    const ax = pad.axes[0] ?? 0, ay = pad.axes[1] ?? 0;
    let x = (cur[15] ? 1 : 0) - (cur[14] ? 1 : 0), y = (cur[13] ? 1 : 0) - (cur[12] ? 1 : 0);
    if (!x && !y && stickNav) {
      if (Math.abs(ax) > 0.55 && Math.abs(ax) > Math.abs(ay)) x = Math.sign(ax);
      else if (Math.abs(ay) > 0.55) y = Math.sign(ay);
    }
    const code = (x + 2) * 5 + (y + 2);
    let dir = { x: 0, y: 0 };
    if (x || y) {
      if (code !== this.lastDir) { dir = { x, y }; this.repeatAt = now + 0.42; }
      else if (now >= this.repeatAt) { dir = { x, y }; this.repeatAt = now + 0.13; }
    }
    this.lastDir = x || y ? code : 0;
    return { pressed: (i) => cur[i] === 1 && prev[i] === 0, dir, axes: pad.axes, buttons: pad.buttons };
  }
}

/* ---------------------------------------------------------------- pause menu */

export interface PauseActions {
  resume(): void;
  map(): void;
  photo(): void;
  settings(): void;
  controls(): void;
  fullscreen(): void;
  restartRoute(): void;
  cancelRoute(): void;
}

export class PauseMenu {
  readonly el: HTMLDivElement;
  private list: HTMLDivElement;
  private foot: HTMLDivElement;
  private sub: HTMLDivElement;

  constructor(private actions: PauseActions) {
    this.list = h('div.tw-menu', { role: 'menu' });
    this.foot = h('div.tw-pause-foot');
    this.sub = h('div.sub');
    this.el = h('div.tw-pause.tw-layer', { role: 'dialog', 'aria-label': 'Paused' },
      h('div.tw-pause-side', null, h('h2', null, 'Paused'), this.sub, this.list, this.foot));
  }

  /** Rebuild the items for the current state (challenge running or not). */
  build(ctx: GameContext, gp: Gameplay | null) {
    const a = this.actions;
    const ext = gp && (gp as GameplayExt).ext === 'tarnwald-gameplay-1' ? (gp as GameplayExt) : null;
    const run = ext?.active ?? null;
    clear(this.list);
    const item = (ic: string, label: string, fn: () => void, primary = false) =>
      h(`button.tw-btn${primary ? '.primary' : ''}`, { type: 'button', role: 'menuitem', onclick: fn }, icon(ic, 19), label);
    this.list.append(
      item('resume', 'Resume', a.resume, true),
      ...(run ? [item('restart', 'Restart route', a.restartRoute), item('stop', 'Leave route', a.cancelRoute)] : []),
      item('map', 'Map', a.map),
      item('camera', 'Photo mode', a.photo),
      h('div.sep'),
      item('gear', 'Settings', a.settings),
      item('keyboard', 'Controls', a.controls),
      item('expand', document.fullscreenElement ? 'Exit full screen' : 'Full screen', a.fullscreen),
    );
    this.sub.textContent = run ? run.name : (ctx.world?.regionAt?.(ctx.vehicle.position.x, ctx.vehicle.position.z)?.name ?? 'Tarnwald valley');
    clear(this.foot);
    const p = ext?.progress;
    if (p && ext) {
      const routes = ext.routes();
      const medals = routes.filter((r) => p.routes[r.id]?.medal).length;
      const vps = ctx.world.challenges?.viewpoints ?? [];
      const found = vps.filter((v) => p.viewpoints[v.id]).length;
      if (routes.length || vps.length) this.foot.appendChild(h('div', null, `Medals ${medals} of ${routes.length} · Viewpoints ${found} of ${vps.length}`));
      this.foot.appendChild(h('div', null, ext.persistent ? 'Progress is saved in this browser.' : 'This browser blocks storage: progress lasts until you close the tab.'));
    }
  }

  focusFirst() { (this.list.querySelector('button') as HTMLButtonElement | null)?.focus(); }
}

/* ---------------------------------------------------------------- controls sheet */

export function controlsSheet(onClose: () => void): HTMLDivElement {
  const rows: [string, string[], string[]][] = [
    ['Throttle', ['W'], ['RT']],
    ['Brake and reverse', ['S'], ['LT']],
    ['Steer', ['A', 'D'], ['Left stick']],
    ['Handbrake', ['Space'], ['A']],
    ['Shift down and up (manual)', ['Q', 'E'], ['LB', 'RB']],
    ['Reset to the road', ['R'], ['X']],
    ['Change camera', ['C'], ['Y']],
    ['Look back', ['B'], ['B']],
    ['Look around', ['Right drag'], ['Right stick']],
    ['Map', ['M'], ['View']],
    ['Pause', ['Esc'], ['Menu']],
    ['Photo mode', ['P'], ['R3']],
    ['Performance overlay', ['F3'], []],
  ];
  const photo: [string, string[]][] = [
    ['Move', ['W', 'A', 'S', 'D']], ['Down and up', ['Q', 'E']], ['Look', ['Mouse']], ['Zoom', ['Wheel']],
  ];
  const grid = h('div.tw-controls-grid', null,
    h('div.h', null, 'Action'), h('div.h', null, 'Keyboard'), h('div.h', null, 'Gamepad'),
    ...rows.flatMap(([a, k, g]) => [
      h('div.a', null, a),
      h('div.k', null, ...(k.length ? k.map(keycap) : [h('span', null, '')])),
      h('div.k', null, ...(g.length ? g.map(keycap) : [h('span', null, '')])),
    ]),
  );
  const photoGrid = h('div.tw-controls-grid', null,
    h('div.h', null, 'Photo mode'), h('div.h', null, 'Keyboard'), h('div.h', null, ''),
    ...photo.flatMap(([a, k]) => [h('div.a', null, a), h('div.k', null, ...k.map(keycap)), h('div.k')]),
  );
  const closeBtn = h('button.tw-btn.ghost.small', { type: 'button', onclick: onClose, 'aria-label': 'Close' }, icon('close', 18));
  return h('div.tw-sheet.tw-panel', { role: 'dialog', 'aria-label': 'Controls' },
    h('div.tw-sheet-head', null, h('h3', null, 'Controls'), closeBtn),
    h('div.tw-sheet-body', null, grid, photoGrid,
      h('div.tw-info', null, 'Mouse: hold the right button and drag to look around. Gamepads use the standard layout; the last device you touch drives the prompts.')));
}
