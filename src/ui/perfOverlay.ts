/**
 * Performance overlay (Task 12; F3 or Settings): fps, frame time, 1 % low, render vs native resolution,
 * preset, draw calls, triangles and the GPU. Refreshed 4 times per second.
 */
import type { RenderStats } from '../core/contracts';
import { h, textNode, prettyGpu, PRESET_NAMES } from './dom';

export class PerfOverlay {
  readonly el: HTMLDivElement;
  private t = 0;
  private fps = textNode('–');
  private fpsEl: HTMLDivElement;
  private ms = textNode('–');
  private low = textNode('–');
  private res = textNode('–');
  private native = textNode('–');
  private scale = textNode('–');
  private preset = textNode('–');
  private calls = textNode('–');
  private tris = textNode('–');
  private gpu = textNode('');
  private shown = false;

  constructor() {
    const row = (k: string, v: Text, cls = '') => [h('div.k', null, k), h(`div.v.num${cls}`, null, v)];
    this.fpsEl = h('div.v.num.big', null, this.fps);
    this.el = h('div.tw-perf.tw-panel', { role: 'status', 'aria-label': 'Performance' },
      h('div.k', null, 'Frame rate'), this.fpsEl,
      ...row('Frame time', this.ms), ...row('1 % low', this.low),
      ...row('Render', this.res), ...row('Native', this.native), ...row('Scale', this.scale),
      ...row('Preset', this.preset), ...row('Draw calls', this.calls), ...row('Triangles', this.tris),
      h('div.gpu', null, this.gpu));
    this.el.hidden = true;
  }

  set visible(v: boolean) { this.shown = v; this.el.hidden = !v; this.t = 1; }
  get visible() { return this.shown; }

  update(dt: number, getStats: () => RenderStats) {
    if (!this.shown) return;
    this.t += dt;
    if (this.t < 0.25) return;
    this.t = 0;
    let s: RenderStats;
    try { s = getStats(); } catch { return; }
    const fps = s.fps > 0 ? s.fps : s.frameMs > 0 ? 1000 / s.frameMs : 0;
    this.fps.data = `${Math.round(fps)} fps`;
    this.fpsEl.className = `v num big${fps < 50 ? ' bad' : fps < 85 ? ' warn' : ''}`;
    this.ms.data = `${s.frameMs.toFixed(1)} ms`;
    this.low.data = s.low1Ms > 0 ? `${s.low1Ms.toFixed(1)} ms · ${Math.round(1000 / s.low1Ms)} fps` : '–';
    this.res.data = `${s.renderWidth} × ${s.renderHeight}`;
    this.native.data = `${s.nativeWidth} × ${s.nativeHeight}`;
    const pix = s.nativeWidth > 0 ? (s.renderWidth * s.renderHeight) / (s.nativeWidth * s.nativeHeight) : 1;
    this.scale.data = `${Math.round(s.scale * 100)} % · ${Math.round(pix * 100)} % of pixels`;
    this.preset.data = PRESET_NAMES[s.preset] ?? String(s.preset);
    this.calls.data = String(s.drawCalls);
    this.tris.data = s.triangles >= 1e6 ? `${(s.triangles / 1e6).toFixed(2)} M` : `${Math.round(s.triangles / 1000)} k`;
    const g = prettyGpu(s.gpu);
    if (this.gpu.data !== g) this.gpu.data = g;
  }
}
