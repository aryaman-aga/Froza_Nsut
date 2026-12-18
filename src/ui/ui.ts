/**
 * Tarnwald UI (Task 12): one DOM layer over the canvas with the loading screen, title, HUD, pause menu,
 * settings, controls, map, photo-mode bar, toasts, performance overlay and benchmark dialog.
 *
 * - Sizes are CSS px, so the HUD keeps its size at any render resolution or devicePixelRatio; the two canvases
 *   (minimap, map) size their backing stores by devicePixelRatio and stay crisp after a resize or DPR change.
 * - main.ts owns mode changes; the UI follows ctx.mode (root data-mode attribute) and asks for changes through
 *   the contract events (state:resume, map:close, photo:exit) or, for Map and Photo mode from the pause menu,
 *   window.__tarnwald.setMode (TarnwaldDebug contract; proposed: UIDeps.setMode).
 * - Menus are keyboard and gamepad navigable: arrows / d-pad / left stick move focus spatially, Enter / A
 *   activate, Escape / B go back, LB / RB (or [ ]) switch settings tabs. Focus rings show for keyboard and pad.
 * - No per-frame allocations while driving (the HUD and minimap update text nodes and canvases in place).
 */
import type { GameContext, GameSystem, Gameplay, TarnwaldDebug, UI, UIDeps, Units, VehicleState } from '../core/contracts';
import type { GameplayExt } from '../gameplay/gameplay';
import cssText from './styles.css?inline';
import { h, icon, keycap, loadFont } from './dom';
import { LoadingScreen } from './loading';
import { TitleScreen } from './title';
import { Hud } from './hud';
import { Toasts, type ToastKind } from './toasts';
import { PauseMenu, PadReader, controlsSheet, focusables, moveFocus } from './menus';
import { SettingsSheet } from './settingsMenu';
import { PerfOverlay } from './perfOverlay';
import { BenchmarkUI } from './benchmarkDialog';
import { MapScreen } from './mapScreen';
import { buildMapData } from './mapData';

export type TarnwaldUI = UI & GameSystem & { applySettings(ctx: GameContext): void; update(ctx: GameContext): void };

type SheetKind = 'settings' | 'controls';
type Mode = GameContext['mode'];

const PAD_A = 0, PAD_B = 1, PAD_LB = 4, PAD_RB = 5, PAD_START = 9;

function injectStyles() {
  if (document.getElementById('tw-styles')) return;
  const st = document.createElement('style');
  st.id = 'tw-styles';
  st.textContent = cssText;
  document.head.appendChild(st);
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function debugObj(): TarnwaldDebug | null {
  return (window as unknown as { __tarnwald?: TarnwaldDebug }).__tarnwald ?? null;
}

export async function createUI(ctx: GameContext, deps: UIDeps): Promise<TarnwaldUI> {
  injectStyles();
  // The font is small (73 KB) and local; wait briefly so the first screen draws in Inter, never block on it.
  await Promise.race([loadFont().catch(() => undefined), wait(600)]);

  const host = document.getElementById('ui') ?? document.body;
  const root = h('div.tw', { 'data-mode': ctx.mode });
  host.appendChild(root);

  const gp = (): Gameplay | null => { try { return deps.gameplay(); } catch { return null; } };
  const ext = (): GameplayExt | null => {
    const g = gp();
    return g && (g as GameplayExt).ext === 'tarnwald-gameplay-1' ? (g as GameplayExt) : null;
  };
  const units = (): Units => ctx.settings.value.units;

  /* ---------------------------------------------------------------- building blocks */

  const toasts = new Toasts();
  const toast = (title: string, detail = '', kind: ToastKind = 'info', seconds?: number) => toasts.show(title, detail, kind, seconds);
  const loading = new LoadingScreen();
  const hud = new Hud();
  const perf = new PerfOverlay();
  perf.visible = !!ctx.settings.value.showPerf;

  // Dialogs (one at a time, above everything).
  let dialogWrap: HTMLDivElement | null = null;
  let dialogReturn: HTMLElement | null = null;
  const dialogs = {
    open(el: HTMLElement, focus?: HTMLElement | null) {
      dialogs.close(false);
      dialogReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const wrap = h('div.tw-dialog-wrap', { onclick: (e: MouseEvent) => { if (e.target === wrap) dialogs.close(); } }, el);
      dialogWrap = wrap;
      root.appendChild(wrap);
      (focus ?? focusables(el)[0])?.focus();
    },
    close(restore = true) {
      if (!dialogWrap) return;
      dialogWrap.remove();
      dialogWrap = null;
      if (restore && dialogReturn && root.contains(dialogReturn)) dialogReturn.focus();
      dialogReturn = null;
    },
  };

  const bench = new BenchmarkUI(deps, dialogs, (t, d) => toast(t, d ?? '', 'warning'));

  // Sheets: settings and controls (over the title or the pause menu).
  let sheet: SheetKind | null = null;
  let sheetEl: HTMLElement | null = null;
  let sheetReturn: HTMLElement | null = null;
  const settingsSheet = new SettingsSheet(ctx, deps, { close: () => closeSheet(), benchmark: () => bench.confirm(), fullscreen: () => toggleFullscreen() });

  function openSheet(kind: SheetKind) {
    closeSheet(false);
    sheetReturn = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
    if (kind === 'settings') { settingsSheet.show(); sheetEl = settingsSheet.el; }
    else sheetEl = controlsSheet(() => closeSheet());
    sheet = kind;
    root.appendChild(sheetEl);
    root.classList.add('tw-sheet-open');
    const first = sheetEl.querySelector<HTMLElement>(kind === 'settings' ? '.tw-tab[aria-selected="true"]' : 'button');
    first?.focus();
  }

  function closeSheet(restore = true) {
    if (!sheetEl) return;
    sheetEl.remove();
    sheetEl = null;
    sheet = null;
    root.classList.remove('tw-sheet-open');
    if (restore && sheetReturn && root.contains(sheetReturn)) sheetReturn.focus();
    else if (restore) focusDefault();
    sheetReturn = null;
  }

  const title = new TitleScreen({ settings: () => openSheet('settings'), controls: () => openSheet('controls') });

  const requestMode = (m: Mode) => {
    const d = debugObj();
    if (d && typeof d.setMode === 'function') d.setMode(m);
  };

  const pause = new PauseMenu({
    resume: () => ctx.events.emit('state:resume', {}),
    map: () => requestMode('map'),
    photo: () => requestMode('photo'),
    settings: () => openSheet('settings'),
    controls: () => openSheet('controls'),
    fullscreen: () => toggleFullscreen(),
    restartRoute: () => {
      const g = ext();
      const id = g?.active?.id;
      if (!g || !id) return;
      ctx.events.emit('state:resume', {});
      g.startRoute(id);
    },
    cancelRoute: () => {
      const g = ext();
      if (!g?.active) return;
      g.cancelRoute('Challenge cancelled');
      pause.build(ctx, gp());
      pause.focusFirst();
    },
  });

  const map = new MapScreen(
    (p) => { ctx.events.emit('waypoint:set', p); map.refresh(); },
    (t, d) => toast(t, d ?? ''),
  );

  // Photo-mode hint bar: shown on entering, fades after a few seconds so the frame stays clean.
  const photoBar = h('div.bar.tw-panel', null,
    h('span.ttl', null, icon('camera', 18), 'Photo mode'),
    h('span.item', null, keycap('W'), keycap('A'), keycap('S'), keycap('D'), 'Move'),
    h('span.item', null, keycap('Q'), keycap('E'), 'Down and up'),
    h('span.item', null, keycap('Drag'), 'Look'),
    h('span.item', null, keycap('Wheel'), 'Zoom'),
    h('span.item', null, keycap('P'), 'Exit'));
  const photoBarPad = h('div.bar.tw-panel', null,
    h('span.ttl', null, icon('camera', 18), 'Photo mode'),
    h('span.item', null, keycap('L'), 'Move'),
    h('span.item', null, keycap('R'), 'Look'),
    h('span.item', null, keycap('RT'), keycap('LT'), 'Up and down'),
    h('span.item', null, keycap('D-pad'), 'Zoom'),
    h('span.item', null, keycap('R3'), 'Exit'));
  photoBarPad.hidden = true;
  const photo = h('div.tw-photo.tw-layer', { role: 'status' }, photoBar, photoBarPad);
  let photoTimer = 0;

  root.append(loading.el, title.el, hud.el, photo, map.el, pause.el, toasts.el, perf.el, bench.pill);

  /* ---------------------------------------------------------------- modes and focus */

  let mode: Mode | '' = '';
  let usingPad = false;
  let storageWarned = false;

  function focusDefault() {
    const m = ctx.mode;
    if (m === 'paused') pause.focusFirst();
    else if (m === 'title') title.driveBtn.focus();
  }

  function releaseFocus() {
    const a = document.activeElement;
    if (a instanceof HTMLElement && root.contains(a)) a.blur();
    try { ctx.canvas.focus({ preventScroll: true }); } catch { /* not focusable */ }
  }

  function syncMode() {
    const m = ctx.mode;
    if (m === mode) return;
    const prev = mode;
    mode = m;
    root.dataset.mode = m;
    if (m !== 'loading') loading.hide();
    if (m === 'drive' || m === 'map' || m === 'photo' || m === 'garage') {
      closeSheet(false);
      dialogs.close(false);
      if (prev === 'paused' || prev === 'title') releaseFocus();
    }
    if (m === 'title') { title.refresh(ctx); title.driveBtn.focus(); }
    if (m === 'drive' && !storageWarned) {
      const g = ext();
      if (g && !g.persistent) {
        storageWarned = true;
        toast('Progress can\'t be saved', 'This browser blocks storage, so best times last until the tab closes.', 'warning', 7);
      } else if (g) storageWarned = true;
    }
  }

  /** The surface that owns keyboard / gamepad focus right now, or null (driving, photo, plain map). */
  function scope(): HTMLElement | null {
    if (dialogWrap) return dialogWrap;
    if (sheetEl) return sheetEl;
    if (ctx.mode === 'paused') return pause.el;
    if (ctx.mode === 'title') return title.el;
    if (ctx.mode === 'map' && map.sideEl.contains(document.activeElement)) return map.sideEl;
    return null;
  }

  /** Escape / B: close the topmost surface. Returns true if something closed. */
  function back(fromPad: boolean): boolean {
    if (dialogWrap) { dialogs.close(); return true; }
    if (sheetEl) { closeSheet(); return true; }
    if (!fromPad) return false; // Escape on the pause menu / map / photo is main.ts's (pause toggles)
    if (ctx.mode === 'paused') { ctx.events.emit('state:resume', {}); return true; }
    if (ctx.mode === 'map') { ctx.events.emit('map:close', {}); return true; }
    if (ctx.mode === 'photo') { ctx.events.emit('photo:exit', {}); return true; }
    return false;
  }

  function stepRange(el: HTMLInputElement, dir: number) {
    const step = Number(el.step) || 1;
    const v = Math.min(Number(el.max), Math.max(Number(el.min), Number(el.value) + dir * step));
    if (v === Number(el.value)) return;
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function toggleFullscreen() {
    const d = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    try {
      if (document.fullscreenElement || d.webkitFullscreenElement) {
        if (document.exitFullscreen) document.exitFullscreen().catch(() => undefined);
        else d.webkitExitFullscreen?.();
      } else if (el.requestFullscreen) {
        el.requestFullscreen().catch(() => toast('Full screen is not available here'));
      } else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      else toast('Full screen is not available here');
    } catch { toast('Full screen is not available here'); }
  }

  function setPadHints(on: boolean) {
    if (on === usingPad) return;
    usingPad = on;
    hud.setGamepad(on);
    photoBar.hidden = on;
    photoBarPad.hidden = !on;
  }

  /* ---------------------------------------------------------------- keyboard */

  const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };

  const onKeyDown = (e: KeyboardEvent) => {
    const k = e.code;
    if (k === 'Tab' || k.startsWith('Arrow')) root.classList.add('tw-kbnav');
    if (usingPad && !e.repeat) setPadHints(false);
    if (k === 'Escape') { if (back(false)) stop(e); return; }

    if (ctx.mode === 'map' && !dialogWrap && !sheetEl) {
      if (map.key(e, true)) { stop(e); return; }
    }
    const sc = scope();
    if (sc) {
      const a = document.activeElement;
      if (k.startsWith('Arrow')) {
        if (a instanceof HTMLInputElement && a.type === 'range' && (k === 'ArrowLeft' || k === 'ArrowRight')) { e.stopImmediatePropagation(); return; }
        const dx = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0, dy = k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0;
        if (!(a instanceof HTMLElement) || !sc.contains(a)) focusables(sc)[0]?.focus();
        else moveFocus(sc, dx, dy);
        stop(e);
        return;
      }
      if (sheet === 'settings' && (k === 'BracketLeft' || k === 'BracketRight')) { settingsSheet.cycle(k === 'BracketRight' ? 1 : -1); stop(e); return; }
      if (k === 'Enter' || k === 'NumpadEnter' || k === 'Space') {
        // Native button activation; keep the key away from the game (Space is the handbrake).
        if (a instanceof HTMLElement && sc.contains(a)) { e.stopImmediatePropagation(); return; }
        if (k !== 'Space') { focusables(sc)[0]?.click(); stop(e); }
        return;
      }
      // While a sheet or dialog is open, other keys don't reach the game (M would open the map behind it).
      if ((dialogWrap || sheetEl) && k !== 'F3') e.stopImmediatePropagation();
      return;
    }
    if (ctx.mode === 'drive' && (k === 'Enter' || k === 'NumpadEnter') && !e.repeat) {
      const g = ext();
      if (g?.prompt && !g.active) { g.startRoute(g.prompt.id); stop(e); }
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (ctx.mode === 'map' && map.key(e, false)) e.stopImmediatePropagation();
  };
  const onPointer = () => { root.classList.remove('tw-kbnav'); };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('pointerdown', onPointer, true);

  /* ---------------------------------------------------------------- gamepad (polled only when a menu or prompt needs it) */

  const padReader = new PadReader();
  let padSeen = false;
  const onPadConnect = () => { padSeen = true; setPadHints(true); };
  const onPadDisconnect = () => { padSeen = !!navigator.getGamepads?.().some((p) => p); if (!padSeen) setPadHints(false); };
  window.addEventListener('gamepadconnected', onPadConnect);
  window.addEventListener('gamepaddisconnected', onPadDisconnect);

  function pollPad(dt: number) {
    if (!padSeen) return;
    const m = ctx.mode;
    const g = ext();
    const sc = scope();
    const promptActive = m === 'drive' && !!g?.prompt && !g.active;
    if (!sc && m !== 'map' && m !== 'title' && !promptActive && m !== 'photo') return;
    const pad = padReader.poll(performance.now() / 1000, m !== 'map');
    if (!pad) return;
    let any = false;
    for (let i = 0; i < pad.buttons.length && !any; i++) if (pad.buttons[i].pressed) any = true;
    if (any || Math.abs(pad.axes[0] ?? 0) > 0.5 || Math.abs(pad.axes[1] ?? 0) > 0.5) setPadHints(true);

    if (promptActive && !sc) {
      if (pad.pressed(PAD_A) && g?.prompt) g.startRoute(g.prompt.id);
      return;
    }
    if (m === 'photo' && !sc) { if (pad.pressed(PAD_B)) back(true); return; }
    if (m === 'map' && !sc) {
      map.pad(pad.axes, pad.buttons, pad.pressed(PAD_A), dt);
      if (pad.pressed(PAD_B)) back(true);
      // d-pad into the side list
      if (pad.dir.x || pad.dir.y) { root.classList.add('tw-kbnav'); focusables(map.sideEl)[0]?.focus(); }
      return;
    }
    if (!sc) return;
    if (pad.dir.x || pad.dir.y) {
      root.classList.add('tw-kbnav');
      const a = document.activeElement;
      if (a instanceof HTMLInputElement && a.type === 'range' && pad.dir.x) stepRange(a, pad.dir.x);
      else if (!(a instanceof HTMLElement) || !sc.contains(a)) focusables(sc)[0]?.focus();
      else if (!moveFocus(sc, pad.dir.x, pad.dir.y) && m === 'map' && pad.dir.x > 0) releaseFocus();
    }
    if (pad.pressed(PAD_A)) {
      const a = document.activeElement;
      if (a instanceof HTMLElement && sc.contains(a) && !(a instanceof HTMLInputElement && a.type === 'range')) a.click();
    }
    if (pad.pressed(PAD_B)) {
      if (m === 'map' && sc === map.sideEl) releaseFocus();
      else back(true);
    }
    if (sheet === 'settings' && (pad.pressed(PAD_LB) || pad.pressed(PAD_RB))) settingsSheet.cycle(pad.pressed(PAD_RB) ? 1 : -1);
    if (m === 'title' && !sheetEl && !dialogWrap && pad.pressed(PAD_START)) title.driveBtn.click();
  }

  /* ---------------------------------------------------------------- events */

  const offs: (() => void)[] = [];
  const on = <K extends Parameters<typeof ctx.events.on>[0]>(type: K, fn: Parameters<typeof ctx.events.on<K>>[1]) => { offs.push(ctx.events.on(type, fn)); };

  on('toast', (e) => toast(e.text, '', e.kind ?? 'info'));
  on('region:enter', (e) => { if (ctx.mode === 'drive') hud.showRegion(e.name); });
  on('challenge:finish', (e) => {
    const lf = ext()?.lastFinish;
    const previous = lf && lf.id === e.id ? lf.previous : null;
    hud.showFinish(e.name, e.time, e.medal, e.best ?? e.time, previous, e.isBest);
  });
  on('challenge:fail', (e) => { if (e.reason !== 'Restarted') toast(e.reason || 'Challenge failed', '', 'warning'); });
  on('speedtrap', (e) => hud.showSpeedTrap(e.name, e.kmh, e.stars, e.best, e.isBest));
  on('viewpoint:discover', (e) => toast('Viewpoint discovered', `${e.name} · now a fast-travel point`, 'viewpoint', 5));
  on('camera:mode', (e) => { if (ctx.mode === 'drive' && e.mode !== 'photo') hud.showCamera(e.mode); });
  on('settings:changed', ({ key }) => {
    if (key === 'units') { hud.setUnits(units()); map.refresh(); }
    if (key === 'showPerf') perf.visible = !!ctx.settings.value.showPerf;
    if (key === 'lighting' || key === 'quality') title.refresh(ctx);
    if (sheet === 'settings') {
      const a = document.activeElement;
      // Don't rebuild under a slider that is being dragged or stepped (it shows its own value).
      if (!(a instanceof HTMLInputElement && a.type === 'range' && settingsSheet.el.contains(a))) settingsSheet.refresh();
    }
  });
  on('quality:changed', () => { title.refresh(ctx); if (sheet === 'settings') settingsSheet.refresh(); });
  on('lighting:changed', () => title.refresh(ctx));

  const onFullscreen = () => {
    if (ctx.mode === 'paused') { const f = document.activeElement; pause.build(ctx, gp()); if (f instanceof HTMLElement && root.contains(f)) pause.focusFirst(); }
    if (sheet === 'settings') settingsSheet.refresh();
  };
  document.addEventListener('fullscreenchange', onFullscreen);

  /* ---------------------------------------------------------------- size and DPR */

  let dprQuery: MediaQueryList | null = null;
  // Every UI size is in CSS px, laid out for ~1600×900. On bigger windows (a 4K screen at 1× scale) scale the
  // whole UI up so it keeps its proportions; never below 1, so small windows keep the 13 px minimum.
  const fitUi = () => {
    const s = Math.min(2.4, Math.max(1, Math.min(window.innerWidth / 1600, window.innerHeight / 900)));
    root.style.zoom = s === 1 ? '' : s.toFixed(3);
  };
  const onResize = () => {
    fitUi();
    hud.minimap.resize();
    if (map.isOpen) { map.resize(); map.draw(); }
    title.refresh(ctx);
  };
  const watchDpr = () => {
    dprQuery?.removeEventListener('change', onDpr);
    dprQuery = typeof matchMedia === 'function' ? matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`) : null;
    dprQuery?.addEventListener('change', onDpr);
  };
  function onDpr() { onResize(); watchDpr(); }
  window.addEventListener('resize', onResize);
  fitUi();
  watchDpr();

  /* ---------------------------------------------------------------- debug hooks (screenshots, smoke checks) */

  /** Smallest computed font size (CSS px) of visible UI text, with the elements under 13 px. */
  function minFontSize() {
    let min = Infinity, count = 0;
    const small: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      const el = n.parentElement;
      if (!el || el.closest('[hidden]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      let op = 1;
      for (let p: HTMLElement | null = el; p && p !== root.parentElement; p = p.parentElement) op *= Number(getComputedStyle(p).opacity);
      if (op < 0.05) continue;
      const fs = parseFloat(cs.fontSize);
      count++;
      if (fs < min) min = fs;
      if (fs < 13 && small.length < 12) small.push(`${el.className || el.tagName}: ${fs}px "${n.nodeValue.trim().slice(0, 24)}"`);
    }
    return { min: Number.isFinite(min) ? min : null, count, small, viewport: `${innerWidth}x${innerHeight}`, dpr: devicePixelRatio };
  }

  const uiDebug = {
    minFontSize,
    loading(p = 0.42, step = 'Loading the valley', loaded = 61.4e6, total = 148.9e6) {
      ctx.mode = 'loading';
      syncMode();
      loading.el.classList.remove('gone');
      loading.set(p, step, { loaded, total });
    },
    title() {
      ctx.mode = 'title';
      api.showTitle(() => { api.hideTitle(); debugObj()?.setMode('drive'); });
    },
    settings(tab?: 'graphics' | 'driving' | 'camera' | 'audio' | 'car') { openSheet('settings'); if (tab) settingsSheet.show(tab); },
    controls() { openSheet('controls'); },
    closeSheets() { closeSheet(false); dialogs.close(false); },
    toast(text: string, detail = '', kind: ToastKind = 'info') { toast(text, detail, kind); },
    region(name: string) { hud.showRegion(name); },
    benchmarkResult() {
      const w = ctx.caps?.nativeWidth || 2560, hh = ctx.caps?.nativeHeight || 1440;
      bench.show({ seconds: 60, frames: 5244, avgFps: 87.4, low1Fps: 71.2, avgScale: 0.92, renderWidth: Math.round(w * 0.92), renderHeight: Math.round(hh * 0.92), preset: ctx.quality?.id ?? 'high', gpu: ctx.caps?.gpu ?? '' });
    },
    padHints(on: boolean) { setPadHints(on); },
    mapView(x: number, z: number, zoom: number) { (map as unknown as { cx: number; cz: number; zoom: number; dirty: boolean }).cx = x; (map as unknown as { cz: number }).cz = z; (map as unknown as { zoom: number }).zoom = zoom; (map as unknown as { dirty: boolean }).dirty = true; },
  };
  const dbg = debugObj();
  if (dbg) {
    dbg.uiDebug = uiDebug;
    const sc = dbg.scenarios;
    sc['ui-pause'] = () => { dbg.setMode('paused'); };
    sc['ui-settings'] = () => { dbg.setMode('paused'); openSheet('settings'); };
    sc['ui-controls'] = () => { dbg.setMode('paused'); openSheet('controls'); };
    sc['ui-map'] = () => { dbg.setMode('map'); };
    sc['ui-photo'] = () => { dbg.setMode('photo'); };
    sc['ui-perf'] = () => { ctx.settings.set('showPerf', true); };
    sc['ui-title'] = () => { uiDebug.title(); };
    sc['ui-loading'] = () => { uiDebug.loading(); };
    sc['ui-route'] = async () => {
      const g = ext();
      const r = g?.routes()[0];
      if (!g || !r) return;
      g.startRoute(r.id);
      const ap = sc['drive-route'];
      if (ap) await ap(ctx);
    };
  }

  /* ---------------------------------------------------------------- the UI object */

  let lastNow = performance.now();

  const api: TarnwaldUI = {
    name: 'ui',

    async worldReady(c: GameContext) {
      const data = await buildMapData(c);
      hud.minimap.setData(data);
      map.setData(data);
      const g = ext();
      if (g?.carSpec?.redline) hud.setRedline(g.carSpec.redline);
      hud.setUnits(units());
      title.refresh(c);
    },

    setLoading(progress, step, bytes) {
      loading.set(progress, step, bytes);
    },

    showError(message, retry) {
      loading.el.classList.remove('gone');
      root.dataset.mode = 'loading';
      mode = 'loading';
      loading.error(message, retry);
    },

    showTitle(onDrive) {
      title.setDrive(onDrive);
      syncMode();
      title.refresh(ctx);
      title.driveBtn.focus();
    },

    hideTitle() {
      loading.hide();
      title.setDrive(() => undefined);
      releaseFocus();
    },

    updateHud(c: GameContext, state: VehicleState) {
      syncMode();
      if (c.mode === 'drive') hud.update(c, state, gp(), units());
    },

    openPause() {
      syncMode();
      pause.build(ctx, gp());
      pause.focusFirst();
    },

    closePause() {
      closeSheet(false);
      dialogs.close(false);
      releaseFocus();
      syncMode();
    },

    openMap() {
      syncMode();
      map.open(ctx, gp(), units());
    },

    closeMap() {
      map.close();
      releaseFocus();
      syncMode();
    },

    setPhotoMode(onOff: boolean) {
      syncMode();
      if (onOff) {
        photoTimer = 6;
        photoBar.classList.remove('dim');
        photoBarPad.classList.remove('dim');
      }
    },

    get isMenuOpen() {
      const m = ctx.mode;
      return !!sheetEl || !!dialogWrap || m === 'paused' || m === 'map' || m === 'title';
    },

    applySettings(c: GameContext) {
      hud.setUnits(c.settings.value.units);
      perf.visible = !!c.settings.value.showPerf;
      title.refresh(c);
    },

    update(c: GameContext) {
      syncMode();
      const now = performance.now();
      const dt = Math.min(0.25, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;
      toasts.update(dt);
      perf.update(dt, deps.getStats);
      bench.update();
      if (map.isOpen) map.update(dt);
      if (photoTimer > 0) {
        photoTimer -= dt;
        if (photoTimer <= 0) { photoBar.classList.add('dim'); photoBarPad.classList.add('dim'); }
      }
      if (!padSeen && typeof navigator.getGamepads === 'function' && (c.time.frame & 31) === 0) {
        // Some browsers only report pads after a button press, without a connected event.
        const pads = navigator.getGamepads();
        for (let i = 0; i < pads.length; i++) if (pads[i]) { padSeen = true; break; }
      }
      pollPad(dt);
    },

    dispose() {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('gamepadconnected', onPadConnect);
      window.removeEventListener('gamepaddisconnected', onPadDisconnect);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFullscreen);
      dprQuery?.removeEventListener('change', onDpr);
      for (const off of offs) off();
      root.remove();
    },
  };

  syncMode();
  return api;
}
