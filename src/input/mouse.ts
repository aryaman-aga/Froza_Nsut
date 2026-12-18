/**
 * Mouse look (drag on the game canvas) and wheel zoom. Owner: Task 13.
 * Right-drag looks around while driving; left-drag on the canvas does too (photo mode's "mouse look").
 * Only events aimed at the canvas count, so dragging or scrolling in the map screen and menus never
 * moves the camera.
 */
import type { ListenerTarget } from './keyboard';
import { WHEEL_NOTCH_LINES, WHEEL_NOTCH_PX } from './bindings';

interface PointerLike { button?: number; buttons?: number; movementX?: number; movementY?: number; target?: unknown; pointerType?: string; preventDefault?: () => void }
interface WheelLike { deltaY?: number; deltaMode?: number; target?: unknown; preventDefault?: () => void }

function isCanvas(t: unknown): boolean {
  return !!t && typeof t === 'object' && String((t as { tagName?: string }).tagName ?? '').toUpperCase() === 'CANVAS';
}

export class Mouse {
  /** Accumulated drag since the last poll (CSS px; +x right, +y down). */
  dx = 0;
  dy = 0;
  /** Accumulated wheel since the last poll, in notches (+ = toward the user / "scroll down"). */
  wheel = 0;
  /** True if the mouse was used since the last poll (device switching). */
  activity = false;
  private dragMask = 0;

  private readonly onPointerDown = (e: PointerLike) => {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    if (!isCanvas(e.target)) return;
    if (e.button === 0) this.dragMask |= 1;
    else if (e.button === 2) { this.dragMask |= 2; e.preventDefault?.(); }
    this.activity = true;
  };

  private readonly onPointerMove = (e: PointerLike) => {
    if (!this.dragMask) return;
    const b = e.buttons ?? 0;
    if (!(b & this.dragMask)) { this.dragMask = 0; return; } // released outside the window
    this.dx += e.movementX ?? 0;
    this.dy += e.movementY ?? 0;
    this.activity = true;
  };

  private readonly onPointerUp = (e: PointerLike) => {
    const b = e.buttons ?? 0;
    this.dragMask &= b & 3;
  };

  private readonly onCancel = () => { this.dragMask = 0; };

  private readonly onContextMenu = (e: PointerLike) => {
    if (isCanvas(e.target)) e.preventDefault?.();
  };

  private readonly onWheel = (e: WheelLike) => {
    if (!isCanvas(e.target)) return;
    const d = e.deltaY ?? 0;
    const mode = e.deltaMode ?? 0;
    this.wheel += mode === 0 ? d / WHEEL_NOTCH_PX : mode === 1 ? d / WHEEL_NOTCH_LINES : d;
    this.activity = true;
    e.preventDefault?.();
  };

  constructor(private readonly target: ListenerTarget) {
    target.addEventListener('pointerdown', this.onPointerDown);
    target.addEventListener('pointermove', this.onPointerMove);
    target.addEventListener('pointerup', this.onPointerUp);
    target.addEventListener('pointercancel', this.onCancel);
    target.addEventListener('blur', this.onCancel);
    target.addEventListener('contextmenu', this.onContextMenu);
    target.addEventListener('wheel', this.onWheel, { passive: false });
  }

  get dragging(): boolean { return this.dragMask !== 0; }

  endPoll(): void {
    this.dx = 0; this.dy = 0; this.wheel = 0; this.activity = false;
  }

  dispose(): void {
    const t = this.target;
    t.removeEventListener('pointerdown', this.onPointerDown);
    t.removeEventListener('pointermove', this.onPointerMove);
    t.removeEventListener('pointerup', this.onPointerUp);
    t.removeEventListener('pointercancel', this.onCancel);
    t.removeEventListener('blur', this.onCancel);
    t.removeEventListener('contextmenu', this.onContextMenu);
    t.removeEventListener('wheel', this.onWheel);
    this.dragMask = 0;
    this.endPoll();
  }
}
