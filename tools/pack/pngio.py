"""PNG writing/reading for game data (pairs with src/core/png.ts).

The hosting page serves only a fixed list of file types, so every binary blob ships inside a PNG:

* data images  - heightmaps (16-bit grey), masks and weight maps (8-bit RGBA), etc.
* containers   - arbitrary bytes (GLB models, typed arrays) in an 8-bit grey PNG whose rows,
                 concatenated, hold the payload. tEXt: container=1, length=<n>, kind=<what>.

Encoding is vectorised with NumPy; filters are chosen per row (minimum sum of absolute values),
like libpng's heuristic, which compresses smooth heightmaps far better than no filtering.

Usage:
    from pngio import write_png, read_png, pack_container, unpack_container
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

import numpy as np

_SIG = b"\x89PNG\r\n\x1a\n"
_COLOR_TYPE = {1: 0, 2: 4, 3: 2, 4: 6}
_CHANNELS = {0: 1, 4: 2, 2: 3, 6: 4}


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def _filter_rows(raw: np.ndarray, bpp: int, mode: str) -> bytes:
    """raw: (H, stride) uint8. Returns filtered scanlines with leading filter-type bytes."""
    h, stride = raw.shape
    if mode == "none":
        out = np.zeros((h, stride + 1), dtype=np.uint8)
        out[:, 1:] = raw
        return out.tobytes()
    r = raw.astype(np.int16)
    left = np.zeros_like(r)
    left[:, bpp:] = r[:, :-bpp]
    up = np.zeros_like(r)
    up[1:, :] = r[:-1, :]
    upleft = np.zeros_like(r)
    upleft[1:, bpp:] = r[:-1, :-bpp]
    # Paeth predictor (computed from original samples, which is what the encoder uses)
    p = left + up - upleft
    pa, pb, pc = np.abs(p - left), np.abs(p - up), np.abs(p - upleft)
    paeth = np.where((pa <= pb) & (pa <= pc), left, np.where(pb <= pc, up, upleft))
    cands = [
        r,  # 0 None
        (r - left),  # 1 Sub
        (r - up),  # 2 Up
        (r - ((left + up) >> 1)),  # 3 Average
        (r - paeth),  # 4 Paeth
    ]
    cands = [(c & 0xFF).astype(np.uint8) for c in cands]
    if mode == "paeth":
        choice = np.full(h, 4, dtype=np.uint8)
    else:  # adaptive: minimum sum of absolute (signed) values per row
        scores = np.stack([np.abs(c.astype(np.int8).astype(np.int32)).sum(axis=1) for c in cands], axis=1)
        choice = scores.argmin(axis=1).astype(np.uint8)
    stacked = np.stack(cands, axis=0)  # (5, H, stride)
    filtered = stacked[choice, np.arange(h), :]
    out = np.empty((h, stride + 1), dtype=np.uint8)
    out[:, 0] = choice
    out[:, 1:] = filtered
    return out.tobytes()


def write_png(path: str | Path, array: np.ndarray, text: dict[str, str] | None = None,
              level: int = 9, filter_mode: str = "adaptive") -> int:
    """Write (H, W) or (H, W, C) uint8/uint16 array as PNG. Returns bytes written."""
    a = np.asarray(array)
    if a.ndim == 2:
        a = a[:, :, None]
    h, w, c = a.shape
    if c not in _COLOR_TYPE:
        raise ValueError(f"unsupported channel count {c}")
    if a.dtype == np.uint8:
        depth = 8
        raw = np.ascontiguousarray(a).reshape(h, w * c)
    elif a.dtype == np.uint16:
        depth = 16
        raw = np.ascontiguousarray(a.astype(">u2")).view(np.uint8).reshape(h, w * c * 2)
    else:
        raise ValueError(f"unsupported dtype {a.dtype}")
    bpp = c * depth // 8
    data = zlib.compress(_filter_rows(raw, bpp, filter_mode), level)
    out = bytearray(_SIG)
    out += _chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, depth, _COLOR_TYPE[c], 0, 0, 0))
    for k, v in (text or {}).items():
        out += _chunk(b"tEXt", k.encode("latin-1") + b"\x00" + str(v).encode("latin-1"))
    # split IDAT into 1 MiB chunks
    for i in range(0, len(data), 1 << 20):
        out += _chunk(b"IDAT", data[i:i + (1 << 20)])
    out += _chunk(b"IEND", b"")
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_bytes(bytes(out))
    return len(out)


def read_png(path: str | Path) -> tuple[np.ndarray, dict[str, str]]:
    """Read PNGs written by write_png (and other non-interlaced, non-palette PNGs)."""
    b = Path(path).read_bytes()
    if b[:8] != _SIG:
        raise ValueError("not a PNG")
    o = 8
    idat = bytearray()
    text: dict[str, str] = {}
    w = h = depth = ctype = 0
    while o < len(b):
        n = struct.unpack(">I", b[o:o + 4])[0]
        kind = b[o + 4:o + 8]
        d = b[o + 8:o + 8 + n]
        if kind == b"IHDR":
            w, h, depth, ctype, _, _, inter = struct.unpack(">IIBBBBB", d)
            if inter:
                raise ValueError("interlaced not supported")
        elif kind == b"IDAT":
            idat += d
        elif kind == b"tEXt":
            k, v = d.split(b"\x00", 1)
            text[k.decode("latin-1")] = v.decode("latin-1")
        elif kind == b"IEND":
            break
        o += 12 + n
    c = _CHANNELS[ctype]
    bpp = c * depth // 8
    stride = w * bpp
    raw = np.frombuffer(zlib.decompress(bytes(idat)), dtype=np.uint8).reshape(h, stride + 1)
    out = np.zeros((h, stride), dtype=np.int32)
    for y in range(h):
        f = raw[y, 0]
        line = raw[y, 1:].astype(np.int32)
        prior = out[y - 1] if y else np.zeros(stride, dtype=np.int32)
        if f == 0:
            out[y] = line
        elif f == 2:
            out[y] = (line + prior) & 255
        else:  # 1, 3, 4 depend on left neighbour: per-pixel-column loop over bpp lanes
            cur = np.zeros(stride, dtype=np.int32)
            for x in range(stride):
                a = cur[x - bpp] if x >= bpp else 0
                bb = prior[x]
                cc = prior[x - bpp] if x >= bpp else 0
                if f == 1:
                    pred = a
                elif f == 3:
                    pred = (a + bb) >> 1
                else:
                    p = a + bb - cc
                    pa, pb, pc = abs(p - a), abs(p - bb), abs(p - cc)
                    pred = a if (pa <= pb and pa <= pc) else (bb if pb <= pc else cc)
                cur[x] = (line[x] + pred) & 255
            out[y] = cur
    u8 = out.astype(np.uint8)
    if depth == 16:
        arr = u8.view(">u2").astype(np.uint16).reshape(h, w, c)
    else:
        arr = u8.reshape(h, w, c)
    return (arr[:, :, 0] if c == 1 else arr), text


def pack_container(path: str | Path, payload: bytes, kind: str, extra: dict[str, str] | None = None,
                   width: int = 4096) -> int:
    """Wrap arbitrary bytes in an 8-bit grey PNG (see module doc). Returns bytes written."""
    n = len(payload)
    w = max(1, min(width, n))
    h = max(1, -(-n // w))
    buf = np.zeros(w * h, dtype=np.uint8)
    buf[:n] = np.frombuffer(payload, dtype=np.uint8)
    text = {"container": "1", "length": str(n), "kind": kind}
    text.update(extra or {})
    return write_png(path, buf.reshape(h, w), text=text, filter_mode="none")


def unpack_container(path: str | Path) -> tuple[bytes, dict[str, str]]:
    arr, text = read_png(path)
    if text.get("container") != "1":
        raise ValueError("not a container PNG")
    return arr.reshape(-1).tobytes()[: int(text["length"])], text


if __name__ == "__main__":  # self-test
    import os
    import tempfile

    rng = np.random.default_rng(1)
    d = tempfile.mkdtemp()
    for dtype, c in [(np.uint8, 1), (np.uint8, 4), (np.uint16, 1), (np.uint8, 3), (np.uint16, 2)]:
        hi = 255 if dtype == np.uint8 else 65535
        a = rng.integers(0, hi + 1, size=(37, 53, c) if c > 1 else (37, 53), dtype=np.int64).astype(dtype)
        p = os.path.join(d, "t.png")
        write_png(p, a, {"k": "v"})
        b, t = read_png(p)
        assert b.dtype == a.dtype and np.array_equal(b, a) and t["k"] == "v", (dtype, c)
    payload = os.urandom(10001)
    p = os.path.join(d, "c.png")
    pack_container(p, payload, "test")
    q, t = unpack_container(p)
    assert q == payload and t["kind"] == "test"
    print("pngio self-test ok")
