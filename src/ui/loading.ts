/**
 * Loading screen (Task 12): wordmark over faint topographic contour lines (drawn once, procedurally),
 * a progress bar, the current step and "x MB of y MB". Also shows boot errors with a retry button.
 */
import { h, textNode, clear } from './dom';

function fmtMB(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
}

/** Smooth value noise for the contour backdrop. */
function noise2(x: number, y: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const hsh = (i: number, j: number) => {
    let n = (i * 374761393 + j * 668265263) | 0;
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hsh(xi, yi), b = hsh(xi + 1, yi), c = hsh(xi, yi + 1), d = hsh(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function drawTopo(cv: HTMLCanvasElement) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(window.innerWidth * dpr / 2)), H = Math.max(1, Math.round(window.innerHeight * dpr / 2));
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  if (!g) return;
  const field = new Float32Array(W * H);
  const s = 3.2 / Math.max(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fx = x * s, fy = y * s;
    let v = noise2(fx * 1.2 + 3.1, fy * 1.2 + 7.7) * 0.6 + noise2(fx * 2.7, fy * 2.7) * 0.28 + noise2(fx * 6, fy * 6) * 0.12;
    v += 0.35 * Math.exp(-((x / W - 0.72) ** 2 + (y / H - 0.42) ** 2) * 9); // a massif on the right
    field[y * W + x] = v;
  }
  const img = g.createImageData(W, H);
  const levels = 22;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    const a = Math.floor(field[i] * levels);
    if (a !== Math.floor(field[i + 1] * levels) || a !== Math.floor(field[i + W] * levels)) {
      const o = i * 4;
      const major = a % 5 === 0;
      img.data[o] = 200; img.data[o + 1] = 190; img.data[o + 2] = 170;
      img.data[o + 3] = major ? 46 : 22;
    }
  }
  g.putImageData(img, 0, 0);
  // Vignette.
  const grd = g.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.15, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
  grd.addColorStop(0, 'rgba(11,13,16,0)');
  grd.addColorStop(1, 'rgba(11,13,16,0.9)');
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
}

export class LoadingScreen {
  readonly el: HTMLDivElement;
  private bar: HTMLElement;
  private stepText = textNode('Starting');
  private bytesText = textNode('');
  private err: HTMLDivElement;
  private topo: HTMLCanvasElement;
  private shown = 0;

  constructor() {
    this.topo = h('canvas.tw-topo', { 'aria-hidden': 'true' });
    this.bar = h('i');
    this.err = h('div.tw-load-error', { role: 'alert' });
    this.err.hidden = true;
    this.el = h('div.tw-loading.tw-layer', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0, 'aria-label': 'Loading Tarnwald' },
      this.topo,
      h('div.tw-load-inner', null,
        h('div.tw-wordmark', null, 'Tarnwald'),
        h('div.tw-bar', null, this.bar),
        h('div.tw-load-meta', null, h('span.step', null, this.stepText), h('span.bytes.num', null, this.bytesText)),
        this.err));
    try { drawTopo(this.topo); } catch { /* decorative */ }
  }

  set(progress: number, step: string, bytes?: { loaded: number; total: number }) {
    const p = Math.max(this.shown, Math.min(1, Math.max(0, progress)));
    this.shown = p;
    this.bar.style.transform = `scaleX(${p.toFixed(4)})`;
    this.el.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    if (step && this.stepText.data !== step) this.stepText.data = step;
    if (bytes && bytes.total > 0) this.bytesText.data = `${fmtMB(bytes.loaded)} MB of ${fmtMB(Math.max(bytes.total, bytes.loaded))} MB`;
  }

  error(message: string, retry?: () => void) {
    this.el.classList.remove('gone');
    clear(this.err);
    this.err.hidden = false;
    this.err.appendChild(h('div', null, message));
    if (retry) {
      const b = h('button.tw-btn.primary', { type: 'button', onclick: () => retry() }, 'Try again');
      this.err.appendChild(b);
      setTimeout(() => b.focus(), 0);
    }
  }

  hide() { this.el.classList.add('gone'); }
}
