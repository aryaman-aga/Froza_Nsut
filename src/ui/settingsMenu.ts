/**
 * Settings sheet (Task 12): Graphics, Driving, Camera, Audio and Car tabs. Every control writes through
 * ctx.settings.set() (main.ts reacts to 'settings:changed'); sliders apply at most every 200 ms while dragged.
 */
import type { GameContext, PresetId, Settings, UIDeps } from '../core/contracts';
import { MANUAL_MIN_SCALE } from '../core/config';
import { h, icon, clear, isSafari, prettyGpu, LIGHTING_NAMES, PRESET_NAMES } from './dom';

type Tab = 'graphics' | 'driving' | 'camera' | 'audio' | 'car';
const TABS: [Tab, string][] = [['graphics', 'Graphics'], ['driving', 'Driving'], ['camera', 'Camera'], ['audio', 'Audio'], ['car', 'Car']];

export class SettingsSheet {
  readonly el: HTMLDivElement;
  private body: HTMLDivElement;
  private tabBtns = new Map<Tab, HTMLButtonElement>();
  private tab: Tab = 'graphics';
  private pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private ctx: GameContext, private deps: UIDeps, private actions: { close: () => void; benchmark: () => void; fullscreen: () => void }) {
    const tabs = h('div.tw-tabs', { role: 'tablist' });
    for (const [id, label] of TABS) {
      const b = h('button.tw-tab', { type: 'button', role: 'tab', 'aria-selected': 'false', onclick: () => this.show(id) }, label);
      this.tabBtns.set(id, b);
      tabs.appendChild(b);
    }
    this.body = h('div.tw-sheet-body', { role: 'tabpanel' });
    this.el = h('div.tw-sheet.tw-panel', { role: 'dialog', 'aria-label': 'Settings' },
      h('div.tw-sheet-head', null, h('h3', null, 'Settings'),
        h('button.tw-btn.ghost.small', { type: 'button', onclick: () => this.actions.close(), 'aria-label': 'Close settings' }, icon('close', 18))),
      tabs, this.body);
  }

  get current() { return this.tab; }

  /** Switch tab by offset (gamepad bumpers). */
  cycle(d: number) {
    const i = TABS.findIndex(([t]) => t === this.tab);
    this.show(TABS[(i + d + TABS.length) % TABS.length][0]);
    this.tabBtns.get(this.tab)?.focus();
  }

  show(tab: Tab = this.tab) {
    this.tab = tab;
    for (const [id, b] of this.tabBtns) b.setAttribute('aria-selected', String(id === tab));
    this.render();
  }

  /** Re-render the current tab (after settings change elsewhere). Keeps focus on the same control if possible. */
  refresh() {
    const active = document.activeElement as HTMLElement | null;
    const key = active && this.body.contains(active) ? active.dataset.key : undefined;
    this.render();
    if (key) (this.body.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement | null)?.focus();
  }

  private set<K extends keyof Settings>(k: K, v: Settings[K]) { this.ctx.settings.set(k, v); }

  /** Throttled setter for sliders. */
  private setSoon<K extends keyof Settings>(k: K, make: () => Settings[K], final: boolean) {
    const id = String(k);
    const t = this.pending.get(id);
    if (final) { if (t) clearTimeout(t); this.pending.delete(id); this.set(k, make()); return; }
    if (t) return;
    this.pending.set(id, setTimeout(() => { this.pending.delete(id); this.set(k, make()); }, 200));
  }

  private row(label: string, sub: string | null, ...ctl: (Node | null)[]) {
    return h('div.tw-row', null,
      h('div.lbl', null, h('div.l1', null, label), sub ? h('div.l2', null, sub) : null),
      h('div.ctl', null, ...ctl));
  }

  private seg<T>(key: string, options: [T, string][], value: T, onPick: (v: T) => void, label: string) {
    const g = h('div.tw-seg', { role: 'radiogroup', 'aria-label': label });
    options.forEach(([v, text], i) => {
      g.appendChild(h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(v === value), 'data-key': `${key}:${i}`,
        onclick: () => { onPick(v); this.refresh(); },
      }, text));
    });
    return g;
  }

  private toggle(key: string, on: boolean, onFlip: (v: boolean) => void, label: string) {
    return h('button.tw-switch', { type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': label, 'data-key': key, onclick: () => { onFlip(!on); this.refresh(); } });
  }

  private slider(key: string, min: number, max: number, step: number, value: number, fmt: (v: number) => string, apply: (v: number, final: boolean) => void, label: string, disabled = false) {
    const val = h('span.val.num', null, fmt(value));
    const input = h('input.tw-range', { type: 'range', min, max, step, value, 'aria-label': label, 'data-key': key, disabled });
    const paint = () => input.style.setProperty('--tw-fillpct', `${((Number(input.value) - min) / (max - min)) * 100}%`);
    paint();
    input.addEventListener('input', () => { val.textContent = fmt(Number(input.value)); paint(); apply(Number(input.value), false); });
    input.addEventListener('change', () => apply(Number(input.value), true));
    return [input, val] as const;
  }

  private render() {
    const v = this.ctx.settings.value;
    clear(this.body);
    const b = this.body;
    switch (this.tab) {
      case 'graphics': {
        const q = this.ctx.quality?.id ?? 'medium';
        b.append(
          this.row('Quality preset', v.quality === 'auto' ? `Auto picked ${PRESET_NAMES[q]} for this machine` : 'Shadows, vegetation, distances, reflections and textures',
            this.seg<PresetId | 'auto'>('quality', [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']], v.quality, (x) => this.set('quality', x), 'Quality preset')),
        );
        const fixed = typeof v.resolution === 'number';
        const [range, val] = this.slider('resolution-scale', MANUAL_MIN_SCALE * 100, 100, 5, fixed ? Math.round((v.resolution as number) * 100) : 100,
          (x) => `${Math.round(x)} %`, (x, final) => this.setSoon('resolution', () => x / 100, final), 'Fixed render scale', !fixed);
        b.append(
          this.row('Render resolution', fixed ? 'Fixed share of the display\'s native pixels per axis' : 'Auto lowers the resolution a little when needed to hold the frame rate',
            this.seg<'auto' | 'fixed'>('resmode', [['auto', 'Auto'], ['fixed', 'Fixed']], fixed ? 'fixed' : 'auto',
              (m) => this.set('resolution', m === 'auto' ? 'auto' : 0.85), 'Render resolution mode')),
          this.row('Fixed scale', null, range, val),
        );
        const hz = Math.round(this.ctx.caps?.refreshHz || 60);
        b.append(
          this.row('Target frame rate', `Display: ${hz} Hz`,
            this.seg<Settings['targetFps']>('fps', [['auto', 'Display'], [60, '60'], [120, '120'], [144, '144']], v.targetFps, (x) => this.set('targetFps', x), 'Target frame rate')),
          this.row('Lighting', 'Each preset uses a real sky photo for light and shadows',
            this.seg('lighting', [['golden', LIGHTING_NAMES.golden], ['midday', LIGHTING_NAMES.midday], ['overcast', LIGHTING_NAMES.overcast]] as [Settings['lighting'], string][], v.lighting, (x) => this.set('lighting', x), 'Lighting')),
          this.row('Performance overlay', 'Frame rate, frame time, resolution and draw calls (F3)',
            this.toggle('perf', v.showPerf, (x) => this.set('showPerf', x), 'Performance overlay')),
          this.row('Full screen', null, this.toggle('fullscreen', !!document.fullscreenElement, () => this.actions.fullscreen(), 'Full screen')),
          this.row('Benchmark', 'A 60-second flight and drive that reports frame rate and the resolution held',
            h('button.tw-btn.small', { type: 'button', 'data-key': 'bench', onclick: () => this.actions.benchmark() }, icon('chart', 16), 'Run benchmark')),
        );
        const c = this.ctx.caps;
        if (c) {
          const score = c.benchmarkScore !== undefined ? ` · Score ${c.benchmarkScore.toFixed(2)}` : '';
          b.append(h('div.tw-info', null,
            h('div', null, h('b', null, prettyGpu(c.gpu)), score),
            h('div.num', null, `Display ${c.nativeWidth} × ${c.nativeHeight} at ${Math.round(c.refreshHz || 60)} Hz · Pixel ratio ${Number(c.dpr || 1).toFixed(2).replace(/\.?0+$/, '')}`),
            isSafari() ? h('div', null, 'Safari limits pages to 60 fps. For higher frame rates, play in Chrome or Edge.') : null));
        }
        break;
      }
      case 'driving': {
        const a = v.assists;
        const assist = (k: keyof Settings['assists'], label: string, sub: string) =>
          this.row(label, sub, this.toggle(`assist-${k}`, a[k], (x) => this.set('assists', { ...this.ctx.settings.value.assists, [k]: x }), label));
        b.append(
          this.row('Transmission', v.transmission === 'manual' ? 'Shift with Q and E, or the bumpers' : 'Shifts for you',
            this.seg('trans', [['auto', 'Automatic'], ['manual', 'Manual']] as [Settings['transmission'], string][], v.transmission, (x) => this.set('transmission', x), 'Transmission')),
          this.row('Speed units', null,
            this.seg('units', [['kmh', 'km/h'], ['mph', 'mph']] as [Settings['units'], string][], v.units, (x) => this.set('units', x), 'Speed units')),
          h('div.tw-group-title', null, 'Assists'),
          assist('abs', 'Anti-lock brakes', 'Keeps the wheels turning under hard braking'),
          assist('tcs', 'Traction control', 'Limits wheelspin when accelerating'),
          assist('esc', 'Stability control', 'Brakes single wheels to stop slides'),
          assist('steering', 'Steering assist', 'Speed-sensitive steering and countersteer help'),
        );
        break;
      }
      case 'camera': {
        const [fov, fovVal] = this.slider('fov', 50, 80, 1, v.fov, (x) => `${Math.round(x)}°`, (x, final) => this.setSoon('fov', () => x, final), 'Field of view');
        b.append(
          this.row('Default view', 'C cycles the views while driving',
            this.seg('camera', [['chase', 'Chase'], ['far', 'Far chase'], ['hood', 'Hood'], ['cockpit', 'Cockpit']] as [Settings['camera'], string][], v.camera, (x) => this.set('camera', x), 'Default view')),
          this.row('Field of view', 'Chase cameras widen a little more with speed', fov, fovVal),
          this.row('Invert look up and down', null, this.toggle('invert', v.invertLookY, (x) => this.set('invertLookY', x), 'Invert look up and down')),
        );
        break;
      }
      case 'audio': {
        const vol = (k: keyof Settings['volume'], label: string) => {
          const [r, val] = this.slider(`vol-${k}`, 0, 100, 1, Math.round(v.volume[k] * 100), (x) => `${Math.round(x)} %`,
            (x, final) => this.setSoon('volume', () => ({ ...this.ctx.settings.value.volume, [k]: x / 100 }), final), label);
          return this.row(label, null, r, val);
        };
        b.append(vol('master', 'Master'), vol('engine', 'Engine'), vol('effects', 'Tyres, wind and impacts'), vol('ambience', 'Ambience'), vol('ui', 'Interface'));
        break;
      }
      case 'car': {
        const paints = this.deps.paints();
        const grid = h('div.tw-swatches', { role: 'radiogroup', 'aria-label': 'Paint' });
        for (const p of paints) {
          const chip = h('span.chip');
          chip.style.background = `radial-gradient(circle at 35% 30%, rgba(255,255,255,0.55), transparent 48%), ${p.color}`;
          grid.appendChild(h('button.tw-swatch', {
            type: 'button', role: 'radio', 'aria-checked': String(v.paint === p.id), 'data-key': `paint-${p.id}`,
            onclick: () => { this.set('paint', p.id); this.refresh(); },
          }, chip, p.name));
        }
        b.append(h('div.tw-group-title', null, 'Ravelle GT paint'), paints.length ? grid : h('div.tw-info', null, 'Paints appear once the car has loaded.'));
        break;
      }
    }
  }
}
