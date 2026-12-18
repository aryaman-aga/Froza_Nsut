/** Short notifications, top right (Task 12). At most 4 visible; each fades after a few seconds. */
import { h, icon } from './dom';

export type ToastKind = 'info' | 'success' | 'warning' | 'viewpoint' | 'trap';
const ICON: Record<ToastKind, string> = { info: 'check', success: 'check', warning: 'close', viewpoint: 'mountain', trap: 'radar' };

export class Toasts {
  readonly el = h('div.tw-toasts.tw-layer', { role: 'log', 'aria-live': 'polite' });
  private items: { el: HTMLElement; t: number }[] = [];

  show(title: string, detail = '', kind: ToastKind = 'info', seconds = 3.8) {
    // Same text already showing: refresh it instead of stacking duplicates.
    const dup = this.items.find((i) => i.el.dataset.key === `${title}|${detail}`);
    if (dup) { dup.t = seconds; return; }
    const el = h('div.tw-toast.tw-panel', { 'data-kind': kind, 'data-key': `${title}|${detail}` },
      h('div.dot', null, icon(ICON[kind], 17)),
      h('div.tx', null, h('div.t1', null, title), detail ? h('div.t2', null, detail) : null));
    this.el.appendChild(el);
    this.items.push({ el, t: seconds });
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));
    while (this.items.length > 4) this.remove(0);
  }

  private remove(i: number) {
    const it = this.items[i];
    this.items.splice(i, 1);
    it.el.classList.remove('show');
    setTimeout(() => it.el.remove(), 320);
  }

  update(dt: number) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      this.items[i].t -= dt;
      if (this.items[i].t <= 0) this.remove(i);
    }
  }
}
