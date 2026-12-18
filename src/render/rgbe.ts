/**
 * Pure helpers for the sky data formats (architecture §6) and half-float packing. No three.js scene objects,
 * so everything here is unit-testable in Node.
 *
 *  - env.png: RGBE in RGBA8. value = m · 2^(e − 136) per channel; e = 0 means black.
 *  - bg.jpg: sRGB( L' / (1 + L') ) with L' = L · 2^exposure. Decoding: L' = c / (1 − c) after sRGB decoding,
 *    L = L' / 2^exposure. The runtime keeps L' ("pre-exposed" radiance): see environment.ts.
 * Owner: Task 7.
 */

/** 2^(e − 136) for e = 1..255, 0 for e = 0. */
const RGBE_SCALE = (() => {
  const t = new Float64Array(256);
  for (let e = 1; e < 256; e++) t[e] = Math.pow(2, e - 136);
  return t;
})();

/** One RGBE quadruple → linear value of channel `c` (0..2). */
export function rgbeValue(r: number, g: number, b: number, e: number, c: 0 | 1 | 2): number {
  const m = c === 0 ? r : c === 1 ? g : b;
  return m * RGBE_SCALE[e & 255];
}

/**
 * Decode an RGBE RGBA8 image into linear RGBA Float32 (alpha = 1). `scale` multiplies every value
 * (pass 2^exposure to get pre-exposed radiance).
 */
export function decodeRgbe(src: Uint8Array, scale = 1, out?: Float32Array): Float32Array {
  const n = src.length >> 2;
  const dst = out ?? new Float32Array(n * 4);
  for (let i = 0, o = 0; i < src.length; i += 4, o += 4) {
    const f = RGBE_SCALE[src[i + 3]] * scale;
    dst[o] = src[i] * f;
    dst[o + 1] = src[i + 1] * f;
    dst[o + 2] = src[i + 2] * f;
    dst[o + 3] = 1;
  }
  return dst;
}

/** Linear value → RGBE quadruple (for tests and procedural skies). */
export function encodeRgbe(r: number, g: number, b: number, out: Uint8Array, o = 0): void {
  const v = Math.max(r, g, b);
  if (!(v > 1e-32)) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0; return; }
  const ex = Math.floor(Math.log2(v)) + 1; // frexp: v / 2^ex in [0.5, 1)
  const f = 256 / Math.pow(2, ex);
  out[o] = Math.min(255, Math.floor(r * f));
  out[o + 1] = Math.min(255, Math.floor(g * f));
  out[o + 2] = Math.min(255, Math.floor(b * f));
  out[o + 3] = ex + 128;
}

/* ---------------- sRGB and the background curve ---------------- */

export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const linearToSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);

/** Background curve: radiance L (env units) → 8-bit code value. */
export function encodeSkyByte(L: number, exposure: number): number {
  const lp = Math.max(0, L) * Math.pow(2, exposure);
  const c = lp / (1 + lp);
  return Math.max(0, Math.min(255, Math.round(linearToSrgb(c) * 255)));
}

/** 8-bit code value → pre-exposed radiance L' = L · 2^exposure (what the sky shader outputs). */
export function decodeSkyBytePreExposed(byte: number): number {
  const c = Math.min(srgbToLinear(byte / 255), 0.9999);
  return c / (1 - c);
}

/** 8-bit code value → radiance in env units. */
export function decodeSkyByte(byte: number, exposure: number): number {
  return decodeSkyBytePreExposed(byte) / Math.pow(2, exposure);
}

/* ---------------- float32 → float16 ---------------- */

const BASE = new Uint16Array(512);
const SHIFT = new Uint8Array(512);
(() => {
  for (let i = 0; i < 256; i++) {
    const e = i - 127;
    if (e < -24) {
      BASE[i] = 0x0000; BASE[i | 0x100] = 0x8000; SHIFT[i] = SHIFT[i | 0x100] = 24;
    } else if (e < -14) {
      BASE[i] = 0x0400 >> (-e - 14); BASE[i | 0x100] = (0x0400 >> (-e - 14)) | 0x8000; SHIFT[i] = SHIFT[i | 0x100] = -e - 1;
    } else if (e <= 15) {
      BASE[i] = (e + 15) << 10; BASE[i | 0x100] = ((e + 15) << 10) | 0x8000; SHIFT[i] = SHIFT[i | 0x100] = 13;
    } else if (e < 128) {
      BASE[i] = 0x7c00; BASE[i | 0x100] = 0xfc00; SHIFT[i] = SHIFT[i | 0x100] = 24;
    } else {
      BASE[i] = 0x7c00; BASE[i | 0x100] = 0xfc00; SHIFT[i] = SHIFT[i | 0x100] = 13;
    }
  }
})();
const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);
/** Largest finite half float. */
export const HALF_MAX = 65504;

/** float → IEEE half bits (values are clamped to ±65504 so nothing becomes Inf; NaN → 0). */
export function toHalf(v: number): number {
  if (!(v === v)) v = 0;
  F32[0] = v > HALF_MAX ? HALF_MAX : v < -HALF_MAX ? -HALF_MAX : v;
  const u = U32[0];
  const e = (u >>> 23) & 0x1ff;
  return BASE[e] + ((u & 0x007fffff) >>> SHIFT[e]);
}

/** Bulk float32 → half conversion (clamped, NaN → 0). */
export function floatsToHalf(src: ArrayLike<number>, dst?: Uint16Array): Uint16Array {
  const out = dst ?? new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = toHalf(src[i]);
  return out;
}

/** IEEE half bits → float (tests). */
export function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * Math.pow(2, -24);
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * Math.pow(2, e - 15);
}

/* ---------------- equirect helpers (architecture §6) ---------------- */

/** Direction for an equirect pixel centre (u, v in 0..1, v = 0 top = +90°). */
export function equirectDir(u: number, v: number, out: { x: number; y: number; z: number }) {
  const phi = (u - 0.5) * 2 * Math.PI;
  const theta = (0.5 - v) * Math.PI;
  const ct = Math.cos(theta);
  out.x = Math.cos(phi) * ct;
  out.y = Math.sin(theta);
  out.z = Math.sin(phi) * ct;
  return out;
}

/** Equirect u for a direction (same convention as three's equirectUv). */
export function equirectU(x: number, z: number): number {
  return Math.atan2(z, x) / (2 * Math.PI) + 0.5;
}
