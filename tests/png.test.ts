import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodePng, unpackContainer } from '../src/core/png';

// Cross-check: Python encoder (adaptive filters, 8/16-bit) -> TS decoder must be byte-exact.
describe('png codec', () => {
  it('decodes 8/16-bit data PNGs and containers written by pngio.py exactly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'png-'));
    const py = `
import sys, numpy as np, json
sys.path.insert(0, 'tools/pack')
from pngio import write_png, pack_container
rng = np.random.default_rng(7)
d = sys.argv[1]
h16 = (np.add.outer(np.arange(64), np.arange(80)) * 300 + rng.integers(0, 50, (64, 80))).astype(np.uint16)
write_png(d + '/h16.png', h16, {'kind': 'height'})
rgba = rng.integers(0, 256, (33, 47, 4)).astype(np.uint8)
write_png(d + '/rgba.png', rgba)
payload = rng.integers(0, 256, 99999).astype(np.uint8).tobytes()
pack_container(d + '/c.png', payload, 'blob')
open(d + '/h16.raw', 'wb').write(h16.astype('<u2').tobytes())
open(d + '/rgba.raw', 'wb').write(rgba.tobytes())
open(d + '/c.raw', 'wb').write(payload)
`;
    writeFileSync(join(dir, 'gen.py'), py);
    execFileSync('.venv/bin/python', [join(dir, 'gen.py'), dir]);
    const h = await decodePng(readFileSync(join(dir, 'h16.png')));
    expect(h.bitDepth).toBe(16);
    expect(h.width).toBe(80);
    expect(Array.from(h.data as Uint16Array)).toEqual(Array.from(new Uint16Array(Uint8Array.from(readFileSync(join(dir, 'h16.raw'))).buffer)));
    const r = await decodePng(readFileSync(join(dir, 'rgba.png')));
    expect(r.channels).toBe(4);
    expect(Buffer.from(r.data as Uint8Array).equals(readFileSync(join(dir, 'rgba.raw')))).toBe(true);
    const c = await unpackContainer(readFileSync(join(dir, 'c.png')));
    expect(c.kind).toBe('blob');
    expect(Buffer.from(c.bytes).equals(readFileSync(join(dir, 'c.raw')))).toBe(true);
  });
});
