/**
 * Benchmark dialog (Task 12): explains the 60-second run, starts it through UIDeps.runBenchmark(), shows a
 * progress pill while it runs (main.ts switches to 'benchmark' mode) and the results afterwards.
 */
import type { BenchmarkResult, UIDeps } from '../core/contracts';
import { h, icon, textNode, clear, prettyGpu, PRESET_NAMES } from './dom';

export class BenchmarkUI {
  readonly pill: HTMLDivElement;
  private bar: HTMLElement;
  private left = textNode('60 s left');
  private running = false;
  private started = 0;
  private seconds = 60;

  constructor(private deps: UIDeps, private dialogs: { open(el: HTMLElement, focus?: HTMLElement | null): void; close(): void }, private toast: (t: string, d?: string) => void) {
    this.bar = h('i');
    this.pill = h('div.tw-benchpill.tw-panel', { role: 'status' }, icon('chart', 17), h('span', null, 'Benchmark'), h('div.tw-bar', null, this.bar), h('span.num', null, this.left));
  }

  get isRunning() { return this.running; }

  confirm() {
    const start = h('button.tw-btn.primary', { type: 'button', onclick: () => { this.dialogs.close(); void this.run(); } }, icon('play', 16), 'Start');
    const el = h('div.tw-dialog.tw-panel', { role: 'dialog', 'aria-label': 'Benchmark' },
      h('h3', null, 'Benchmark'),
      h('p', null, 'A fixed 60-second flight over the lake, along the pass road and through the forest. It measures the average frame rate, the 1 % low and the render resolution your machine holds at the current settings.'),
      h('p', null, 'Keep this tab in front and leave the mouse still until it finishes.'),
      h('div.actions', null, h('button.tw-btn', { type: 'button', onclick: () => this.dialogs.close() }, 'Cancel'), start));
    this.dialogs.open(el, start);
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    this.started = performance.now();
    try {
      const r = await this.deps.runBenchmark();
      this.show(r);
    } catch (e) {
      console.warn('[ui] benchmark failed', e);
      this.toast('The benchmark could not run', e instanceof Error ? e.message : '');
    } finally {
      this.running = false;
    }
  }

  update() {
    if (!this.running) return;
    const el = (performance.now() - this.started) / 1000;
    const f = Math.min(1, el / this.seconds);
    this.bar.style.transform = `scaleX(${f.toFixed(3)})`;
    const left = Math.max(0, Math.ceil(this.seconds - el));
    const txt = `${left} s left`;
    if (this.left.data !== txt) this.left.data = txt;
  }

  show(r: BenchmarkResult) {
    const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : '–');
    const res = (k: string, v: string, unit = '', wide = false) =>
      h(`div.tw-result${wide ? '.wide' : ''}`, null, h('div.k', null, k), h('div.v.num', null, v, unit ? h('small', null, unit) : null));
    const text = [
      `Tarnwald benchmark: ${fmt(r.avgFps)} fps average, 1 % low ${fmt(r.low1Fps)} fps`,
      `Resolution held: ${Math.round(r.renderWidth)} × ${Math.round(r.renderHeight)} (${fmt(r.avgScale * 100)} % per axis)`,
      `Preset: ${PRESET_NAMES[r.preset] ?? r.preset} · GPU: ${prettyGpu(r.gpu)} · ${r.frames} frames in ${fmt(r.seconds, 1)} s`,
    ].join('\n');
    const copyBtn = h('button.tw-btn', { type: 'button' }, 'Copy results');
    copyBtn.addEventListener('click', () => {
      navigator.clipboard?.writeText(text).then(() => { copyBtn.textContent = 'Copied'; }, () => { copyBtn.textContent = 'Copy unavailable'; });
    });
    const done = h('button.tw-btn.primary', { type: 'button', onclick: () => this.dialogs.close() }, 'Done');
    const grid = h('div.tw-results', null,
      res('Average', fmt(r.avgFps), 'fps'),
      res('1 % low', fmt(r.low1Fps), 'fps'),
      res('Resolution held', `${Math.round(r.renderWidth)} × ${Math.round(r.renderHeight)}`),
      res('Scale per axis', fmt(r.avgScale * 100), '%'),
      res('Preset and graphics card', `${PRESET_NAMES[r.preset] ?? r.preset} · ${prettyGpu(r.gpu)}`, '', true));
    const el = h('div.tw-dialog.tw-panel', { role: 'dialog', 'aria-label': 'Benchmark results' },
      h('h3', null, 'Benchmark results'),
      h('p', null, `${r.frames} frames in ${fmt(r.seconds, 1)} s.`),
      grid,
      h('div.actions', null, copyBtn, done));
    this.dialogs.open(el, done);
    this.bar.style.transform = 'scaleX(0)';
  }
}
