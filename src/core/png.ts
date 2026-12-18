/**
 * Exact PNG decoding for game data.
 *
 * The hosting page only serves a fixed list of file types (png, webp, jpg, json, js, wasm, ...),
 * so every binary blob the game needs (heightmaps, masks, GLB models, typed arrays) ships inside a
 * PNG. Browsers' own image decoders may colour-manage or premultiply pixels, so data PNGs are
 * decoded here, byte-exactly: chunk parsing, zlib inflate via DecompressionStream, PNG unfiltering.
 *
 * Supported: bit depth 8 or 16; colour types 0 (grey), 2 (RGB), 4 (grey+alpha), 6 (RGBA);
 * no interlacing. That is exactly what tools/pack/pngio.py and tools/pack/pngpack.mjs write.
 *
 * Containers: a "container PNG" is an 8-bit greyscale image whose rows, concatenated, hold an
 * arbitrary payload. tEXt chunks carry `container=1`, `length=<payload bytes>` and `kind=<what>`.
 */

export interface PngImage {
  width: number;
  height: number;
  bitDepth: 8 | 16;
  /** Samples per pixel: 1 grey, 2 grey+alpha, 3 RGB, 4 RGBA. */
  channels: 1 | 2 | 3 | 4;
  /** Row-major samples, `channels` per pixel. Uint16Array when bitDepth is 16. */
  data: Uint8Array | Uint16Array;
  /** tEXt chunks (latin1 key/value). */
  text: Record<string, string>;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS_BY_COLOR_TYPE: Record<number, 1 | 2 | 3 | 4 | undefined> = { 0: 1, 2: 3, 4: 2, 6: 4 };

export async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readU32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function latin1(b: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** Parse chunks and return header, text and the concatenated (still compressed) IDAT stream. */
export function parsePngChunks(bytes: Uint8Array) {
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== SIGNATURE[i]) throw new Error('png: bad signature');
  }
  let o = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  let idatLength = 0;
  const text: Record<string, string> = {};
  while (o + 8 <= bytes.length) {
    const len = readU32(bytes, o);
    const type = latin1(bytes, o + 4, o + 8);
    const start = o + 8;
    const end = start + len;
    if (end > bytes.length) throw new Error('png: truncated chunk ' + type);
    if (type === 'IHDR') {
      width = readU32(bytes, start);
      height = readU32(bytes, start + 4);
      bitDepth = bytes[start + 8];
      colorType = bytes[start + 9];
      interlace = bytes[start + 12];
    } else if (type === 'IDAT') {
      idat.push(bytes.subarray(start, end));
      idatLength += len;
    } else if (type === 'tEXt') {
      let z = start;
      while (z < end && bytes[z] !== 0) z++;
      text[latin1(bytes, start, z)] = latin1(bytes, z + 1, end);
    } else if (type === 'IEND') {
      break;
    }
    o = end + 4; // skip CRC (not verified: data integrity is the transport's job)
  }
  const compressed = new Uint8Array(idatLength);
  let p = 0;
  for (const c of idat) {
    compressed.set(c, p);
    p += c.length;
  }
  return { width, height, bitDepth, colorType, interlace, text, compressed };
}

/** Reverse PNG row filters in place-free fashion; returns raw scanlines without filter bytes. */
export function unfilter(inflated: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[src++];
    const row = y * stride;
    const prior = row - stride;
    switch (filter) {
      case 0:
        out.set(inflated.subarray(src, src + stride), row);
        break;
      case 1: // Sub
        for (let x = 0; x < stride; x++) {
          const left = x >= bpp ? out[row + x - bpp] : 0;
          out[row + x] = (inflated[src + x] + left) & 255;
        }
        break;
      case 2: // Up
        for (let x = 0; x < stride; x++) {
          const up = y > 0 ? out[prior + x] : 0;
          out[row + x] = (inflated[src + x] + up) & 255;
        }
        break;
      case 3: // Average
        for (let x = 0; x < stride; x++) {
          const left = x >= bpp ? out[row + x - bpp] : 0;
          const up = y > 0 ? out[prior + x] : 0;
          out[row + x] = (inflated[src + x] + ((left + up) >> 1)) & 255;
        }
        break;
      case 4: // Paeth
        for (let x = 0; x < stride; x++) {
          const a = x >= bpp ? out[row + x - bpp] : 0;
          const b = y > 0 ? out[prior + x] : 0;
          const c = x >= bpp && y > 0 ? out[prior + x - bpp] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          out[row + x] = (inflated[src + x] + pred) & 255;
        }
        break;
      default:
        throw new Error('png: bad filter type ' + filter + ' on row ' + y);
    }
    src += stride;
  }
  return out;
}

export async function decodePng(buffer: ArrayBuffer | Uint8Array): Promise<PngImage> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const h = parsePngChunks(bytes);
  const channels = CHANNELS_BY_COLOR_TYPE[h.colorType];
  if (!channels) throw new Error('png: unsupported colour type ' + h.colorType);
  if (h.bitDepth !== 8 && h.bitDepth !== 16) throw new Error('png: unsupported bit depth ' + h.bitDepth);
  if (h.interlace !== 0) throw new Error('png: interlaced images are not supported');
  const bpp = channels * (h.bitDepth / 8);
  const inflated = await inflateZlib(h.compressed);
  const expected = (h.width * bpp + 1) * h.height;
  if (inflated.length < expected) throw new Error(`png: inflated ${inflated.length} < expected ${expected}`);
  const raw = unfilter(inflated, h.width, h.height, bpp);
  let data: Uint8Array | Uint16Array = raw;
  if (h.bitDepth === 16) {
    const n = raw.length >> 1;
    const u16 = new Uint16Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 2) u16[i] = (raw[j] << 8) | raw[j + 1];
    data = u16;
  }
  return { width: h.width, height: h.height, bitDepth: h.bitDepth as 8 | 16, channels, data, text: h.text };
}

/** Payload of a container PNG (see module doc). */
export async function unpackContainer(buffer: ArrayBuffer | Uint8Array): Promise<{ bytes: Uint8Array; kind: string; text: Record<string, string> }> {
  const img = await decodePng(buffer);
  if (img.text.container !== '1') throw new Error('png: not a container (missing container=1)');
  const length = Number(img.text.length);
  if (!Number.isFinite(length) || length < 0 || length > img.data.length) throw new Error('png: bad container length');
  const bytes = (img.data as Uint8Array).subarray(0, length);
  return { bytes, kind: img.text.kind ?? '', text: img.text };
}

/** Copy of a payload as a standalone ArrayBuffer (for APIs that need one, e.g. GLTFLoader.parse). */
export function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength
    ? (u8.buffer as ArrayBuffer)
    : (u8.slice().buffer as ArrayBuffer);
}
