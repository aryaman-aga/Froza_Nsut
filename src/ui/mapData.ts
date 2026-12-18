/**
 * Shared map data for the minimap and the map screen (Task 12): the shaded-relief image (world map.webp, or a
 * hillshade generated from the heightmap when the image is missing), simplified road polylines in chunks
 * with bounding boxes (drawn as crisp vectors at any zoom), region labels and POI drawing helpers.
 */
import type { GameContext, RoadKind } from '../core/contracts';
import { MARKER_COLORS } from '../gameplay/markers';

export interface RoadChunk { kind: RoadKind; width: number; major: boolean; pts: Float32Array; minX: number; minZ: number; maxX: number; maxZ: number }
export interface MapLabel { name: string; x: number; z: number; kind: 'region' | 'lake' }
export interface MapData {
  image: CanvasImageSource | null;
  /** Image size (px); the image covers [min, min + size] in x and z (row 0 = north). */
  imageSize: number;
  min: number;
  size: number;
  generated: boolean;
  chunks: RoadChunk[];
  labels: MapLabel[];
  boundary: number;
}

export const ROAD_STYLE: Record<RoadKind, { fill: string; casing: string; dash: number[] | null }> = {
  asphalt: { fill: '#f6f2e8', casing: 'rgba(20,22,26,0.75)', dash: null },
  asphalt_old: { fill: '#ece3cf', casing: 'rgba(20,22,26,0.7)', dash: null },
  cobble: { fill: '#f0cfa5', casing: 'rgba(20,22,26,0.7)', dash: null },
  gravel: { fill: '#e2bf86', casing: 'rgba(20,22,26,0.65)', dash: [7, 4] },
  dirt: { fill: '#c9a273', casing: 'rgba(20,22,26,0.6)', dash: [4, 4] },
};

/** Douglas–Peucker on an xz polyline (flat pairs). */
function simplify(xz: number[], tol: number): number[] {
  const n = xz.length >> 1;
  if (n <= 2) return xz.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = xz[a * 2], az = xz[a * 2 + 1], bx = xz[b * 2], bz = xz[b * 2 + 1];
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1e-9;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((xz[i * 2] - ax) * dz - (xz[i * 2 + 1] - az) * dx) / l;
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol && bi > 0) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(xz[i * 2], xz[i * 2 + 1]);
  return out;
}

export function buildRoadChunks(ctx: Pick<GameContext, 'world'>): RoadChunk[] {
  const chunks: RoadChunk[] = [];
  const roads = ctx.world.roads?.roads ?? [];
  for (const r of roads) {
    const n = r.samples.length >> 2;
    if (n < 2) continue;
    const xz: number[] = [];
    for (let i = 0; i < n; i++) xz.push(r.samples[i * 4], r.samples[i * 4 + 2]);
    const s = simplify(xz, 0.6);
    const m = s.length >> 1;
    const per = 40;
    for (let start = 0; start < m - 1; start += per - 1) {
      const end = Math.min(m, start + per);
      const pts = new Float32Array(s.slice(start * 2, end * 2));
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]);
        minZ = Math.min(minZ, pts[i + 1]); maxZ = Math.max(maxZ, pts[i + 1]);
      }
      chunks.push({ kind: r.kind, width: r.width, major: r.kind === 'asphalt' && r.width >= 6.4, pts, minX, minZ, maxX, maxZ });
    }
  }
  // Minor roads first so major roads draw over them at junctions.
  chunks.sort((a, b) => Number(a.major) - Number(b.major) || a.width - b.width);
  return chunks;
}

function centroid(poly: [number, number][]): [number, number] {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const f = poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    a += f; cx += (poly[j][0] + poly[i][0]) * f; cz += (poly[j][1] + poly[i][1]) * f;
  }
  if (Math.abs(a) < 1e-6) {
    let sx = 0, sz = 0;
    for (const p of poly) { sx += p[0]; sz += p[1]; }
    return [sx / Math.max(1, poly.length), sz / Math.max(1, poly.length)];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

export function buildLabels(ctx: Pick<GameContext, 'world'>): MapLabel[] {
  const out: MapLabel[] = [];
  const meta = ctx.world.meta;
  for (const r of meta.regions ?? []) {
    if (!r.polygon?.length) continue;
    const isLake = /lake|see\b/i.test(r.name) || (meta.lakes ?? []).some((l) => l.name === r.name);
    const [x, z] = centroid(r.polygon);
    out.push({ name: r.name, x, z, kind: isLake ? 'lake' : 'region' });
  }
  for (const l of meta.lakes ?? []) {
    if (out.some((o) => o.name === l.name)) continue;
    const [x0, z0, x1, z1] = l.bounds;
    out.push({ name: l.name, x: (x0 + x1) / 2, z: (z0 + z1) / 2, kind: 'lake' });
  }
  return out;
}

/** Hillshade + hypsometric tint from the core heightmap (used when map.webp is missing). */
export function generateReliefImage(ctx: Pick<GameContext, 'world'>, size = 1024): HTMLCanvasElement | null {
  const w = ctx.world;
  const res = w.meta.core.res;
  if (!w.heights || res < 64 || w.heights.length < res * res) return null;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(size, size);
  const H = w.heights;
  const step = res / size;
  const texel = w.meta.core.size / res;
  const water = w.meta.waterLevel ?? 0;
  const mres = w.meta.maps?.res ?? 0;
  const masks = w.masks && mres && w.masks.length >= mres * mres * 4 ? w.masks : null;
  const hAt = (i: number, j: number) => {
    i = i < 0 ? 0 : i >= res ? res - 1 : i;
    j = j < 0 ? 0 : j >= res ? res - 1 : j;
    return H[j * res + i];
  };
  // light from the north-west, 40° up
  const lx = -0.5, ly = 0.65, lz = -0.57;
  const ll = Math.hypot(lx, ly, lz);
  const stops: [number, number, number, number][] = [
    [0, 92, 112, 74], [250, 108, 124, 80], [600, 128, 130, 92], [1000, 132, 124, 104], [1400, 150, 146, 140], [1700, 226, 228, 232], [2400, 248, 248, 250],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = Math.floor((x + 0.5) * step), j = Math.floor((y + 0.5) * step);
      const h = hAt(i, j);
      const d = Math.max(1, Math.round(step));
      const dx = (hAt(i + d, j) - hAt(i - d, j)) / (2 * d * texel);
      const dz = (hAt(i, j + d) - hAt(i, j - d)) / (2 * d * texel);
      const nx = -dx, ny = 1, nz = -dz;
      const nl = Math.hypot(nx, ny, nz);
      let shade = (nx * lx + ny * ly + nz * lz) / (nl * ll);
      shade = 0.38 + 0.75 * Math.max(0, shade);
      let r: number, gg: number, b: number;
      if (h < water - 0.2) {
        const depth = Math.min(1, (water - h) / 40);
        r = 52 - 20 * depth; gg = 92 - 26 * depth; b = 108 - 18 * depth;
        shade = 1;
      } else {
        let k = 0;
        while (k < stops.length - 2 && h > stops[k + 1][0]) k++;
        const a = stops[k], c = stops[k + 1];
        const t = Math.max(0, Math.min(1, (h - a[0]) / (c[0] - a[0])));
        r = a[1] + (c[1] - a[1]) * t; gg = a[2] + (c[2] - a[2]) * t; b = a[3] + (c[3] - a[3]) * t;
        if (masks) {
          const mi = Math.min(mres - 1, Math.floor((x + 0.5) / size * mres)), mj = Math.min(mres - 1, Math.floor((y + 0.5) / size * mres));
          const f = masks[(mj * mres + mi) * 4] / 255;
          r = r * (1 - 0.45 * f) + 46 * 0.45 * f; gg = gg * (1 - 0.45 * f) + 70 * 0.45 * f; b = b * (1 - 0.45 * f) + 48 * 0.45 * f;
        }
      }
      const o = (y * size + x) * 4;
      img.data[o] = Math.min(255, r * shade);
      img.data[o + 1] = Math.min(255, gg * shade);
      img.data[o + 2] = Math.min(255, b * shade);
      img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}

export async function buildMapData(ctx: GameContext): Promise<MapData> {
  const meta = ctx.world.meta;
  const data: MapData = {
    image: null, imageSize: 1, min: meta.core?.min ?? -4096, size: meta.core?.size ?? 8192, generated: false,
    chunks: buildRoadChunks(ctx), labels: buildLabels(ctx), boundary: meta.boundary ?? 3950,
  };
  if (meta.mapImage && ctx.assets) {
    try {
      const bmp = await ctx.assets.bitmap(`world/${meta.mapImage}`, 2048);
      data.image = bmp;
      data.imageSize = bmp.width;
    } catch (e) {
      console.warn('[ui] map image unavailable; drawing a relief from the heightmap', e);
    }
  }
  if (!data.image) {
    const cv = generateReliefImage(ctx);
    if (cv) { data.image = cv; data.imageSize = cv.width; data.generated = true; }
  }
  return data;
}

/* ---------------------------------------------------------------- POI glyphs (canvas) */

export type PoiKind = 'route' | 'trap' | 'viewpoint' | 'travel' | 'harbor' | 'waypoint';
export const POI_COLOR: Record<PoiKind, string> = {
  route: MARKER_COLORS.route.css, trap: MARKER_COLORS.trap.css, viewpoint: MARKER_COLORS.viewpoint.css,
  travel: '#e9edf5', harbor: '#e9edf5', waypoint: '#ffffff',
};

/** Draw a POI disc with a glyph at (x, y) in canvas px. r = radius in px. */
export function drawPoi(g: CanvasRenderingContext2D, kind: PoiKind, x: number, y: number, r: number, dim = false, selected = false) {
  g.save();
  g.translate(x, y);
  g.globalAlpha = dim ? 0.5 : 1;
  if (selected) {
    g.beginPath(); g.arc(0, 0, r + 5, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255,255,255,0.25)'; g.fill();
  }
  g.beginPath(); g.arc(0, 0, r + 1.5, 0, Math.PI * 2);
  g.fillStyle = 'rgba(12,14,17,0.85)'; g.fill();
  g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2);
  g.fillStyle = POI_COLOR[kind]; g.fill();
  const s = r / 9;
  g.strokeStyle = '#121417'; g.fillStyle = '#121417'; g.lineWidth = 1.7 * s; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath();
  switch (kind) {
    case 'route': // flag
      g.moveTo(-3 * s, 5 * s); g.lineTo(-3 * s, -5 * s); g.stroke();
      g.beginPath(); g.moveTo(-3 * s, -5 * s); g.lineTo(4.5 * s, -2.8 * s); g.lineTo(-3 * s, -0.6 * s); g.closePath(); g.fill();
      break;
    case 'trap': // gauge
      g.arc(0, 2 * s, 5 * s, Math.PI * 1.05, Math.PI * 1.95); g.stroke();
      g.beginPath(); g.moveTo(0, 2 * s); g.lineTo(3 * s, -2.5 * s); g.stroke();
      break;
    case 'viewpoint': // mountain
      g.moveTo(-5.5 * s, 4 * s); g.lineTo(-1.5 * s, -3.5 * s); g.lineTo(1 * s, 0.5 * s); g.lineTo(2.5 * s, -1.5 * s); g.lineTo(5.5 * s, 4 * s); g.closePath(); g.fill();
      break;
    case 'travel': case 'harbor': // double chevron
      g.moveTo(-4 * s, -4 * s); g.lineTo(0, 0); g.lineTo(-4 * s, 4 * s);
      g.moveTo(0.5 * s, -4 * s); g.lineTo(4.5 * s, 0); g.lineTo(0.5 * s, 4 * s); g.stroke();
      break;
    case 'waypoint':
      g.arc(0, 0, 3 * s, 0, Math.PI * 2); g.fill();
      break;
  }
  g.restore();
}

/** Car arrow centred at (x, y) pointing along canvas angle `a` (0 = up). */
export function drawCarArrow(g: CanvasRenderingContext2D, x: number, y: number, a: number, size: number) {
  g.save();
  g.translate(x, y);
  g.rotate(a);
  g.beginPath();
  g.moveTo(0, -size);
  g.lineTo(size * 0.72, size * 0.78);
  g.lineTo(0, size * 0.42);
  g.lineTo(-size * 0.72, size * 0.78);
  g.closePath();
  g.shadowColor = 'rgba(0,0,0,0.55)';
  g.shadowBlur = size * 0.6;
  g.fillStyle = '#ffffff';
  g.fill();
  g.shadowBlur = 0;
  g.lineWidth = Math.max(1.5, size * 0.14);
  g.strokeStyle = '#ff9f2e';
  g.stroke();
  g.restore();
}
