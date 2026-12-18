/**
 * UI sounds: soft synthesised clicks and chimes for menus and game events. Owner: Task 13.
 * Hooks are passive: document-level listeners for buttons, sliders and toggles in the UI (no edits to the
 * UI module), plus game events on ctx.events (toasts, checkpoints, finishes, speed traps, discoveries).
 */
import type { EventBus } from '../core/contracts';
import { oneShot } from './noise';

export type UiSoundName = 'tick' | 'click' | 'toast' | 'warning' | 'checkpoint' | 'ahead' | 'finish' | 'fail'
  | 'speedtrap' | 'discover' | 'start' | 'open' | 'close';

/** A decaying sine partial. */
const part = (t: number, f: number, decay: number, a = 1) => a * Math.sin(2 * Math.PI * f * t) * Math.exp(-t / decay);
/** A small bell: fundamental plus soft inharmonic partials, with a 3 ms attack. */
const bell = (t: number, f: number, d: number) => (1 - Math.exp(-t / 0.003)) * (part(t, f, d) + part(t, f * 2.76, d * 0.45, 0.22) + part(t, f * 5.4, d * 0.2, 0.08));

function makeSounds(ac: BaseAudioContext): Record<UiSoundName, AudioBuffer> {
  const notes = (seq: [number, number, number][], seconds: number) => (t: number) => {
    let v = 0;
    for (const [at, f, d] of seq) if (t >= at) v += bell(t - at, f, d);
    return v;
  };
  return {
    tick: oneShot(ac, 0.03, (t, _i, r) => part(t, 2600, 0.0025) + r.next() * Math.exp(-t / 0.0007) * 0.3, 1, 0.35),
    click: oneShot(ac, 0.07, (t, _i, r) => part(t, 1250, 0.012) + part(t, 2500, 0.006, 0.3) + r.next() * Math.exp(-t / 0.001) * 0.4, 2, 0.5),
    toast: oneShot(ac, 0.8, notes([[0, 1318.5, 0.25], [0.09, 1975.5, 0.32]], 0.8), 3, 0.35),
    warning: oneShot(ac, 0.8, notes([[0, 880, 0.25], [0.12, 698.5, 0.3]], 0.8), 4, 0.4),
    checkpoint: oneShot(ac, 0.9, notes([[0, 1568, 0.3], [0.07, 2093, 0.35]], 0.9), 5, 0.45),
    ahead: oneShot(ac, 0.9, notes([[0, 1760, 0.3], [0.07, 2349.3, 0.35]], 0.9), 6, 0.45),
    finish: oneShot(ac, 1.8, notes([[0, 1046.5, 0.3], [0.1, 1318.5, 0.3], [0.2, 1568, 0.3], [0.3, 2093, 0.7]], 1.8), 7, 0.5),
    fail: oneShot(ac, 0.9, notes([[0, 784, 0.25], [0.16, 587.3, 0.4]], 0.9), 8, 0.4),
    speedtrap: oneShot(ac, 0.45, (t, _i, r) => {
      const shutter = r.next() * (Math.exp(-t / 0.002) + (t > 0.045 ? Math.exp(-(t - 0.045) / 0.003) : 0));
      const beep = t > 0.09 ? part(t - 0.09, 1760, 0.12) * (1 - Math.exp(-(t - 0.09) / 0.004)) : 0;
      return shutter * 0.8 + beep * 0.6;
    }, 9, 0.45),
    discover: oneShot(ac, 2.2, (t) => {
      const sw = 1 - Math.exp(-t / 0.25);
      return sw * (part(t, 1046.5, 0.9) + part(t, 1318.5, 0.85, 0.8) + part(t, 1568, 0.8, 0.7) + part(t, 2093, 0.6, 0.25));
    }, 10, 0.4),
    start: oneShot(ac, 0.5, (t) => part(t, 1318.5, 0.12) * (1 - Math.exp(-t / 0.003)) + part(t, 2637, 0.05, 0.2), 11, 0.45),
    open: oneShot(ac, 0.2, (t) => Math.sin(2 * Math.PI * (220 + 260 * (t / 0.2)) * t) * Math.exp(-t / 0.05) * (1 - Math.exp(-t / 0.004)), 12, 0.3),
    close: oneShot(ac, 0.2, (t) => Math.sin(2 * Math.PI * (480 - 260 * (t / 0.2)) * t) * Math.exp(-t / 0.05) * (1 - Math.exp(-t / 0.004)), 13, 0.3),
  };
}

const INTERACTIVE = 'button, [role="button"], a[href], select, input[type="checkbox"], input[type="radio"], input[type="range"], summary, [data-sound]';

export class UiSounds {
  private readonly buffers: Record<UiSoundName, AudioBuffer>;
  private readonly offs: (() => void)[] = [];
  private lastAt = 0;
  private lastHover: Element | null = null;
  private keyboardNav = false;

  constructor(private readonly ac: BaseAudioContext, private readonly out: AudioNode, events: EventBus | null, doc: Document | null) {
    this.buffers = makeSounds(ac);
    if (events) {
      const on = <K extends Parameters<EventBus['on']>[0]>(k: K, fn: Parameters<EventBus['on']>[1]) => this.offs.push(events.on(k, fn as never));
      on('toast', (e) => this.play((e as { kind?: string }).kind === 'warning' ? 'warning' : 'toast'));
      on('challenge:start', () => this.play('start'));
      on('challenge:checkpoint', (e) => this.play(((e as { delta?: number }).delta ?? 0) < 0 ? 'ahead' : 'checkpoint'));
      on('challenge:finish', (e) => this.play((e as { medal: string | null }).medal ? 'finish' : 'checkpoint'));
      on('challenge:fail', () => this.play('fail'));
      on('speedtrap', () => this.play('speedtrap'));
      on('viewpoint:discover', () => this.play('discover'));
      on('state:pause', () => this.play('open'));
      on('state:resume', () => this.play('close'));
      on('map:open', () => this.play('open'));
      on('map:close', () => this.play('close'));
    }
    if (doc) {
      const target = (e: Event) => {
        const t = e.target as Element | null;
        return t && typeof t.closest === 'function' ? t.closest(INTERACTIVE) : null;
      };
      const over = (e: Event) => {
        const el = target(e);
        if (el && el !== this.lastHover) { this.lastHover = el; this.play('tick', 0.6); }
        else if (!el) this.lastHover = null;
      };
      const click = (e: Event) => { if (target(e)) this.play('click'); };
      const key = () => { this.keyboardNav = true; };
      const pointer = () => { this.keyboardNav = false; };
      const focus = (e: Event) => { if (this.keyboardNav && target(e)) this.play('tick', 0.7); };
      const input = (e: Event) => {
        const el = e.target as HTMLInputElement | null;
        if (el && el.type === 'range') this.play('tick', 0.8, 70);
      };
      const listen = (type: string, fn: (e: Event) => void) => {
        doc.addEventListener(type, fn, true);
        this.offs.push(() => doc.removeEventListener(type, fn, true));
      };
      listen('pointerover', over);
      listen('click', click);
      listen('keydown', key);
      listen('pointerdown', pointer);
      listen('focusin', focus);
      listen('input', input);
    }
  }

  /** Play a UI sound (min spacing in ms between UI sounds keeps double triggers from stacking). */
  play(name: UiSoundName, gain = 1, minSpacingMs = 35): void {
    const now = this.ac.currentTime;
    if ((now - this.lastAt) * 1000 < minSpacingMs) return;
    this.lastAt = now;
    const s = this.ac.createBufferSource();
    s.buffer = this.buffers[name];
    const g = this.ac.createGain();
    g.gain.value = gain;
    s.connect(g); g.connect(this.out);
    s.onended = () => { s.disconnect(); g.disconnect(); };
    s.start();
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
  }
}
