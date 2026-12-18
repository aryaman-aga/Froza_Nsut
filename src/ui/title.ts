/**
 * Title screen over the live flyover (Task 12): wordmark, Drive, Settings, Controls, the detected setup and
 * the Safari 60 fps note.
 */
import type { GameContext } from '../core/contracts';
import { h, icon, isSafari, LIGHTING_NAMES, PRESET_NAMES, textNode } from './dom';

export class TitleScreen {
  readonly el: HTMLDivElement;
  readonly driveBtn: HTMLButtonElement;
  private info = textNode('');
  private onDrive: (() => void) | null = null;

  constructor(actions: { settings: () => void; controls: () => void }) {
    this.driveBtn = h('button.tw-btn.primary', { type: 'button', onclick: () => this.onDrive?.() }, h('span', null, 'Drive'), icon('arrowRight', 20));
    const safari = isSafari();
    this.el = h('div.tw-title.tw-layer', null,
      h('div.tw-title-inner', null,
        h('div.tw-wordmark', null, 'Tarnwald'),
        h('div.tw-tagline', null, 'An alpine valley to drive, from the lakeshore to the pass.'),
        h('nav.tw-title-menu', { 'aria-label': 'Main menu' },
          this.driveBtn,
          h('button.tw-btn', { type: 'button', onclick: actions.settings }, icon('gear', 18), 'Settings'),
          h('button.tw-btn', { type: 'button', onclick: actions.controls }, icon('keyboard', 18), 'Controls'))),
      h('div.tw-title-foot', null,
        h('div.num', null, this.info),
        safari ? h('div.note', null, h('b', null, 'Safari limits pages to 60 fps.'), ' For 120 Hz on a ProMotion display, play in Chrome or Edge.') : null));
  }

  setDrive(fn: () => void) { this.onDrive = fn; }

  refresh(ctx: GameContext) {
    const c = ctx.caps;
    const lighting = LIGHTING_NAMES[ctx.settings.value.lighting] ?? '';
    const preset = PRESET_NAMES[ctx.quality?.id ?? 'medium'];
    const res = c ? `${c.nativeWidth} × ${c.nativeHeight}` : '';
    const hz = c?.refreshHz ? ` at ${Math.round(c.refreshHz)} Hz` : '';
    this.info.data = `${lighting} · ${preset} preset · ${res}${hz}`;
  }
}
