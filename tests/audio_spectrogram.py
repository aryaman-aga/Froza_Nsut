"""Spectrogram + level strip PNGs for the WAV renders (tests/audio.render.test.ts).

    .venv/bin/python tests/audio_spectrogram.py tools/test/out/audio/*.wav

Writes <name>.png next to each WAV: log-frequency spectrogram (30 Hz .. 12 kHz, dB, 70 dB range) above a
peak/RMS level strip (red line = 0 dBFS clip). numpy + scipy + pillow only.
"""
import sys
import numpy as np
from scipy.io import wavfile
from scipy.signal import stft
from PIL import Image, ImageDraw

W, H, STRIP = 900, 360, 90


def colormap(v):
    """v in 0..1 -> RGB (dark blue -> purple -> orange -> yellow-white)."""
    stops = np.array([[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]], float)
    x = np.clip(v, 0, 1) * (len(stops) - 1)
    i = np.minimum(np.floor(x).astype(int), len(stops) - 2)
    f = (x - i)[..., None]
    return (stops[i] * (1 - f) + stops[i + 1] * f).astype(np.uint8)


def render(path):
    sr, data = wavfile.read(path)
    x = data.astype(np.float32) / 32768.0
    mono = x.mean(axis=1) if x.ndim == 2 else x
    f, t, z = stft(mono, fs=sr, nperseg=4096, noverlap=4096 - 512)
    mag = 20 * np.log10(np.abs(z) + 1e-9)
    top = mag.max()
    # resample to a log-frequency grid
    fmin, fmax = 30.0, 12000.0
    ys = np.geomspace(fmax, fmin, H)
    rows = np.interp(ys, f, np.arange(len(f)))
    ri = np.clip(np.round(rows).astype(int), 0, len(f) - 1)
    cols = np.clip(np.round(np.linspace(0, len(t) - 1, W)).astype(int), 0, len(t) - 1)
    img = mag[ri][:, cols]
    v = (img - (top - 70)) / 70
    rgb = colormap(v)
    canvas = Image.new('RGB', (W, H + STRIP), (12, 12, 16))
    canvas.paste(Image.fromarray(rgb), (0, 0))
    d = ImageDraw.Draw(canvas)
    for hz in (50, 100, 200, 500, 1000, 2000, 5000, 10000):
        y = int(np.interp(np.log(hz), np.log(ys[::-1]), np.arange(H)[::-1]))
        d.line([(0, y), (8, y)], fill=(200, 200, 200))
        d.text((10, y - 6), f'{hz if hz < 1000 else str(hz // 1000) + "k"}', fill=(200, 200, 200))
    # level strip: per-column peak and RMS in dBFS (-48..0)
    n = len(mono)
    edges = np.linspace(0, n, W + 1).astype(int)
    for c in range(W):
        seg = mono[edges[c]:max(edges[c] + 1, edges[c + 1])]
        pk = 20 * np.log10(np.abs(seg).max() + 1e-9)
        rms = 20 * np.log10(np.sqrt((seg ** 2).mean()) + 1e-9)
        for val, col in ((pk, (120, 160, 220)), (rms, (240, 240, 240))):
            h = int(np.clip((val + 48) / 48, 0, 1) * (STRIP - 4))
            d.line([(c, H + STRIP - 2), (c, H + STRIP - 2 - h)], fill=col)
    d.line([(0, H + 2), (W, H + 2)], fill=(220, 40, 40))
    seconds = n / sr
    for s in range(int(seconds) + 1):
        xpix = int(s / seconds * (W - 1))
        d.line([(xpix, H - 6), (xpix, H)], fill=(200, 200, 200))
    out = path.rsplit('.', 1)[0] + '.png'
    canvas.save(out)
    print(out, f'peak {20 * np.log10(np.abs(mono).max() + 1e-9):.1f} dBFS')


if __name__ == '__main__':
    for p in sys.argv[1:]:
        render(p)
