// PNG container writer for Node (pairs with src/core/png.ts and tools/pack/pngio.py).
// Wraps arbitrary bytes (e.g. an optimised GLB) in an 8-bit grey PNG that the hosting page will serve.
//
//   import { packContainer, writePng } from './pngpack.mjs'
//   CLI: node tools/pack/pngpack.mjs <in-file> <out.png> <kind> [key=value ...]
import { deflateSync, crc32 } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

/** Write an 8-bit image (channels 1..4) with filter None. pixels: Uint8Array of w*h*c. */
export function encodePng8(pixels, width, height, channels, text = {}) {
  const colorType = { 1: 0, 2: 4, 3: 2, 4: 6 }[channels];
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(pixels.buffer, pixels.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [SIG, chunk('IHDR', ihdr)];
  for (const [k, v] of Object.entries(text)) parts.push(chunk('tEXt', Buffer.from(`${k}\0${v}`, 'latin1')));
  const z = deflateSync(raw, { level: 9 });
  for (let i = 0; i < z.length; i += 1 << 20) parts.push(chunk('IDAT', z.subarray(i, i + (1 << 20))));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/** Wrap bytes in a container PNG. Returns the PNG as a Buffer. */
export function packContainer(payload, kind, extra = {}, width = 4096) {
  const n = payload.length;
  const w = Math.max(1, Math.min(width, n));
  const h = Math.max(1, Math.ceil(n / w));
  const px = new Uint8Array(w * h);
  px.set(payload);
  return encodePng8(px, w, h, 1, { container: '1', length: String(n), kind, ...extra });
}

export function writeContainer(outPath, payload, kind, extra = {}) {
  mkdirSync(dirname(outPath), { recursive: true });
  const png = packContainer(payload, kind, extra);
  writeFileSync(outPath, png);
  return png.length;
}

// True when this file is the script node was started with (also from paths with spaces or symlinks).
function isMain(url) {
  try { return url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain(import.meta.url)) {
  const [, , inFile, outFile, kind = 'bin', ...kv] = process.argv;
  if (!inFile || !outFile) {
    console.error('usage: node tools/pack/pngpack.mjs <in-file> <out.png> <kind> [key=value ...]');
    process.exit(2);
  }
  const extra = Object.fromEntries(kv.map((s) => s.split('=')));
  const n = writeContainer(outFile, readFileSync(inFile), kind, extra);
  console.log(`${outFile}: ${n} bytes (payload ${readFileSync(inFile).length})`);
}
