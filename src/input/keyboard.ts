/**
 * Keyboard state: held keys plus edge presses since the last poll. Owner: Task 13.
 * Listens on the window; releases everything on blur and when the page is hidden (no stuck throttle).
 */
import { PREVENT_DEFAULT_CODES } from './bindings';

/** The part of an EventTarget we use (window/document, or a test stand-in). */
export interface ListenerTarget {
  addEventListener(type: string, fn: (e: any) => void, opts?: AddEventListenerOptions | boolean): void;
  removeEventListener(type: string, fn: (e: any) => void, opts?: EventListenerOptions | boolean): void;
}

interface KeyEventLike { code: string; repeat?: boolean; target?: unknown; preventDefault?: () => void }

interface ElementLike { tagName?: string; type?: string; isContentEditable?: boolean }

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'password', 'number', 'url', 'tel', 'range', 'date', 'time', 'color']);

/** Typing into a form field (or moving a slider with the arrows) must not drive the car. */
export function isEditableTarget(t: unknown): boolean {
  if (!t || typeof t !== 'object') return false;
  const el = t as ElementLike;
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has(String(el.type || 'text').toLowerCase());
  return false;
}

/** Buttons and links keep their own Space/Enter/arrow behaviour (menus are keyboard navigable). */
function isInteractiveTarget(t: unknown): boolean {
  if (!t || typeof t !== 'object') return false;
  const tag = typeof (t as ElementLike).tagName === 'string' ? (t as ElementLike).tagName!.toUpperCase() : '';
  return tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

export class Keyboard {
  /** Codes currently held. */
  readonly down = new Set<string>();
  /** Codes pressed since the last endPoll() (edge-triggered actions). */
  readonly pressed = new Set<string>();
  /** True if any key went down since the last endPoll() (device switching). */
  activity = false;

  private readonly onDown = (e: KeyEventLike) => {
    const code = e.code;
    if (!code) return;
    if (code !== 'Escape' && isEditableTarget(e.target)) return;
    if (!e.repeat && !this.down.has(code)) this.pressed.add(code);
    this.down.add(code);
    this.activity = true;
    if (PREVENT_DEFAULT_CODES.has(code) && !isInteractiveTarget(e.target)) e.preventDefault?.();
  };

  private readonly onUp = (e: KeyEventLike) => {
    if (e.code) this.down.delete(e.code);
  };

  private readonly onBlur = () => this.releaseAll();

  private readonly onVisibility = () => {
    if (this.doc && (this.doc as { hidden?: boolean }).hidden) this.releaseAll();
  };

  constructor(private readonly target: ListenerTarget, private readonly doc: ListenerTarget | null) {
    target.addEventListener('keydown', this.onDown);
    target.addEventListener('keyup', this.onUp);
    target.addEventListener('blur', this.onBlur);
    doc?.addEventListener('visibilitychange', this.onVisibility);
  }

  isDown(codes: readonly string[]): boolean {
    for (let i = 0; i < codes.length; i++) if (this.down.has(codes[i])) return true;
    return false;
  }

  wasPressed(codes: readonly string[]): boolean {
    for (let i = 0; i < codes.length; i++) if (this.pressed.has(codes[i])) return true;
    return false;
  }

  /** Forget every held key (blur, hidden page). Pending edges are dropped too: nothing fires late. */
  releaseAll(): void {
    this.down.clear();
    this.pressed.clear();
    this.released = true;
  }

  /** Set by releaseAll(); the owner zeroes its ramped axes and clears this. */
  released = false;

  endPoll(): void {
    this.pressed.clear();
    this.activity = false;
  }

  dispose(): void {
    this.target.removeEventListener('keydown', this.onDown);
    this.target.removeEventListener('keyup', this.onUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.doc?.removeEventListener('visibilitychange', this.onVisibility);
    this.releaseAll();
  }
}
