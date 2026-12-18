/**
 * Small DOM helpers, inline SVG icons, number formatting and font loading for the UI (Task 12).
 * Text is sentence case; sizes are CSS px (styles.css). Icons are inline SVG (the bundled font subset has
 * no arrows or stars), drawn with currentColor.
 */
import type { Units } from '../core/contracts';

type Child = Node | string | number | null | undefined | false;
export type Attrs = Record<string, string | number | boolean | null | undefined | ((e: any) => void)>;

/** Create an element: h('div.panel.dark', { onclick }, children). */
export function h<K extends keyof HTMLElementTagNameMap>(sel: K | `${K}.${string}` | `${K}#${string}`, attrs?: Attrs | null, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const [tagId, ...classes] = sel.split('.');
  const [tag, id] = tagId.split('#');
  const el = document.createElement(tag as K);
  if (id) el.id = id;
  if (classes.length) el.className = classes.join(' ');
  if (attrs) setAttrs(el, attrs);
  append(el, children);
  return el;
}

export function setAttrs(el: Element, attrs: Attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.setAttribute('class', `${el.getAttribute('class') ?? ''} ${v}`.trim());
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

export function append(el: Element, children: (Child | Child[])[]) {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

export function clear(el: Element) { while (el.firstChild) el.removeChild(el.firstChild); }

/** A text node you can update without allocations (assign .data only when it changes). */
export function textNode(s = ''): Text { return document.createTextNode(s); }

/* ---------------------------------------------------------------- icons */

const ICONS: Record<string, string> = {
  arrowUp: '<path d="M12 5v14M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 19V5M6 13l6 6 6-6"/>',
  arrowLeft: '<path d="M5 12h14M11 6l-6 6 6 6"/>',
  arrowRight: '<path d="M19 12H5M13 6l6 6-6 6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  flag: '<path d="M6 21V4M6 4h11l-2 4 2 4H6"/>',
  radar: '<path d="M4.5 16.5a8.5 8.5 0 1 1 15 0"/><path d="M12 15l4-6"/><circle cx="12" cy="15" r="1.4" fill="currentColor"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  mountain: '<path d="M3 19l6.5-11 4 6.5 2.5-3.5L21 19z"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 1 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  travel: '<path d="M5 12h12M13 7l5 5-5 5"/><path d="M5 7v10"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.6M12 18.6v2.6M21.2 12h-2.6M5.4 12H2.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8M18.5 18.5l-1.8-1.8M7.3 7.3L5.5 5.5"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M7 14h10"/>',
  map: '<path d="M9 4.5L3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5z"/><path d="M9 4.5v13M15 6.5v13"/>',
  camera: '<path d="M4 8h3l1.6-2.2h6.8L17 8h3v11H4z"/><circle cx="12" cy="13.2" r="3.4"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  resume: '<path d="M8 5.5v13l10.5-6.5z"/>',
  restart: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4 4.5v4h4"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>',
  target: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  chart: '<path d="M4 19h16"/><path d="M7 16V10M12 16V6M17 16v-4"/>',
  harbour: '<circle cx="12" cy="5.5" r="2"/><path d="M12 7.5V20M5 13a7 7 0 0 0 14 0M9 11h6"/>',
};

export function icon(name: keyof typeof ICONS | string, size = 18, cls = ''): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', `tw-icon ${cls}`.trim());
  s.innerHTML = ICONS[name] ?? '';
  return s;
}

/** Five-point star, filled or outlined. */
export function star(filled: boolean, size = 18): SVGSVGElement {
  const s = icon('', size, filled ? 'tw-star on' : 'tw-star');
  s.innerHTML = '<path d="M12 3.2l2.6 5.5 6 .7-4.5 4.1 1.2 5.9L12 16.5l-5.3 2.9 1.2-5.9-4.5-4.1 6-.7z"/>';
  if (filled) s.setAttribute('fill', 'currentColor');
  return s;
}

export function stars(n: number, size = 18): HTMLSpanElement {
  const el = h('span.tw-stars', { 'aria-label': `${n} of 3 stars`, role: 'img' });
  for (let i = 0; i < 3; i++) el.appendChild(star(i < n, size));
  return el;
}

export function medalBadge(medal: string | null, size = 20): HTMLSpanElement {
  const el = h('span.tw-medal', { 'data-medal': medal ?? 'none', title: medal ? `${medal[0].toUpperCase()}${medal.slice(1)} medal` : 'No medal' });
  el.style.width = el.style.height = `${size}px`;
  return el;
}

/** A keyboard key or gamepad button chip. Arrow names render as icons. */
export function keycap(label: string): HTMLElement {
  const k = h('kbd.tw-key');
  const arrows: Record<string, string> = { Up: 'arrowUp', Down: 'arrowDown', Left: 'arrowLeft', Right: 'arrowRight' };
  if (arrows[label]) k.appendChild(icon(arrows[label], 14));
  else k.textContent = label;
  return k;
}

/* ---------------------------------------------------------------- formatting */

/** Precomputed integer strings (no allocation for HUD numbers). */
export const INT_STR: string[] = Array.from({ length: 1000 }, (_, i) => String(i));
export const TWO_DIGITS: string[] = Array.from({ length: 100 }, (_, i) => (i < 10 ? `0${i}` : String(i)));

export const speedFactor = (u: Units) => (u === 'mph' ? 2.2369362920544 : 3.6);
export const speedUnit = (u: Units) => (u === 'mph' ? 'mph' : 'km/h');

/** Speed from km/h in the chosen unit, rounded. */
export function speedFromKmh(kmh: number, u: Units): string {
  return u === 'mph' ? `${Math.round(kmh / 1.609344)} mph` : `${Math.round(kmh)} km/h`;
}

export function distance(m: number, u: Units): string {
  if (!Number.isFinite(m)) return '';
  if (u === 'mph') {
    const mi = m / 1609.344;
    if (mi < 0.1) return `${Math.max(10, Math.round((m * 3.28084) / 10) * 10)} ft`;
    return `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
  }
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${m < 10000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km`;
}

/** Human-readable GPU name from an ANGLE renderer string. */
export function prettyGpu(gpu: string): string {
  let s = gpu || 'Unknown GPU';
  const m = s.match(/ANGLE \((.*)\)$/);
  if (m) {
    const parts = m[1].split(',').map((p) => p.trim());
    s = parts.find((p) => /apple|nvidia|geforce|rtx|gtx|radeon|amd|intel|iris|uhd|arc|mali|adreno|swiftshader|llvmpipe/i.test(p) && !/^(Google|Apple)$/i.test(p)) ?? parts[1] ?? parts[0];
  }
  s = s.replace(/ANGLE Metal Renderer:\s*/i, '').replace(/\s*\(0x[0-9a-f]+\)/gi, '').replace(/Direct3D11.*$/i, '').replace(/\s*vs_\d_\d.*$/i, '');
  s = s.replace(/^(NVIDIA|AMD|Intel)\s+/i, (x) => x).trim();
  return s.length > 48 ? `${s.slice(0, 46)}…` : s;
}

export const LIGHTING_NAMES: Record<string, string> = { golden: 'Golden hour', midday: 'Midday', overcast: 'Overcast' };
export const PRESET_NAMES: Record<string, string> = { ultra: 'Ultra', high: 'High', medium: 'Medium', low: 'Low', auto: 'Auto' };
export const CAMERA_NAMES: Record<string, string> = { chase: 'Chase', far: 'Far chase', hood: 'Hood', cockpit: 'Cockpit', cinematic: 'Cinematic', photo: 'Photo' };

/* ---------------------------------------------------------------- font */

let fontPromise: Promise<void> | null = null;
/** Load the self-hosted Inter font (public/fonts) relative to the page. Never rejects. */
export function loadFont(): Promise<void> {
  if (fontPromise) return fontPromise;
  fontPromise = (async () => {
    try {
      if (typeof FontFace === 'undefined' || !document.fonts) return;
      const url = new URL('fonts/inter-latin.woff2', document.baseURI).href;
      const face = new FontFace('Inter', `url("${url}") format("woff2")`, { weight: '100 900', style: 'normal', display: 'swap' });
      document.fonts.add(face);
      await face.load();
    } catch (e) {
      console.warn('[ui] Inter font unavailable; using the system font', e);
    }
  })();
  return fontPromise;
}

/** True when the browser is Safari (pages are capped at 60 fps there). */
export function isSafari(): boolean {
  const ua = navigator.userAgent;
  return /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg\/|OPR\//.test(ua);
}

/** First connected standard gamepad, or null. Allocates (getGamepads); call only in menus/prompts. */
export function firstGamepad(): Gamepad | null {
  try {
    const pads = navigator.getGamepads?.() ?? [];
    for (const p of pads) if (p && p.connected) return p;
  } catch { /* not allowed */ }
  return null;
}
