#!/usr/bin/env node
// Validate built assets against tools/assets/catalog.json and the merged manifest.
//
//   node tools/assets/check_assets.mjs [--only id1,id2] [--by T4b] [--quiet]
//
// For every model in public/data/manifest.json (run merge_manifest.mjs first):
//   errors   - file missing, > 30 MiB, container or GLB unreadable, `node` or LOD nodes not found,
//              id not in the catalog, category differs from the catalog
//   warnings - triangle budget exceeded, extents more than 2x off the catalog size, origin not on the ground
// For texture sets, textures and skies: file exists, decodes, dimensions.
// Also lists catalog ids that have no model yet (with --by: only that producer's ids).
// Exit code 1 if there are errors.
import { readFileSync, existsSync, statSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = join(ROOT, 'public', 'data');

/** Triangle budgets per category: [LOD0, LOD1, LOD2+]. */
export const BUDGETS = {
  tree: [45000, 9000, 2500],
  shrub: [9000, 2500, 800],
  groundcover: [2500, 600, 200],
  rock: [20000, 3000, 800],
  building: [40000, 8000, 1500],
  prop: [6000, 1500, 400],
  bridge: [40000, 8000, 2000],
  car: [220000, 40000, 12000],
  boat: [20000, 4000, 1000],
};

/** Decode a container PNG (8-bit grey, any filter, non-interlaced) back to its payload. */
export function unpackContainerNode(buf) {
  const sig = '89504e470d0a1a0a';
  if (buf.subarray(0, 8).toString('hex') !== sig) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0, depth = 0, ctype = 0;
  const idat = [];
  const text = {};
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('latin1');
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'tEXt') { const z = data.indexOf(0); text[data.subarray(0, z).toString('latin1')] = data.subarray(z + 1).toString('latin1'); }
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (text.container !== '1') throw new Error('PNG is not a container (tEXt container=1 missing)');
  if (depth !== 8 || ctype !== 0) throw new Error(`container must be 8-bit grey (got depth ${depth}, colour type ${ctype})`);
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (width + 1)];
    const src = raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1));
    const dst = out.subarray(y * width, (y + 1) * width);
    const prev = y > 0 ? out.subarray((y - 1) * width, y * width) : null;
    for (let x = 0; x < width; x++) {
      const a = x > 0 ? dst[x - 1] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x > 0 ? prev[x - 1] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      dst[x] = v & 255;
    }
  }
  const n = Number(text.length);
  if (!(n >= 0 && n <= out.length)) throw new Error(`bad container length ${text.length}`);
  return { payload: out.subarray(0, n), text };
}

function triangles(node) {
  let n = 0;
  const m = node.getMesh();
  if (m) for (const p of m.listPrimitives()) if (p.getMode() === 4) n += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
  for (const c of node.listChildren()) n += triangles(c);
  return n;
}

function findNode(nodes, name) {
  return nodes.find((n) => n.getName() === name) ?? null;
}

function findDescendant(node, name) {
  for (const c of node.listChildren()) {
    if (c.getName() === name) return c;
    const d = findDescendant(c, name);
    if (d) return d;
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--only') ? new Set(args[args.indexOf('--only') + 1].split(',')) : null;
  const by = args.includes('--by') ? args[args.indexOf('--by') + 1] : null;
  const quiet = args.includes('--quiet');
  const catalog = JSON.parse(readFileSync(join(ROOT, 'tools', 'assets', 'catalog.json'), 'utf8')).models;
  const manifestPath = join(DATA, 'manifest.json');
  if (!existsSync(manifestPath)) { console.error('no public/data/manifest.json: run node tools/assets/merge_manifest.mjs'); process.exit(1); }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  io.setLogger(new Logger(Logger.Verbosity.ERROR));
  const errors = [], warnings = [], rows = [];
  const docs = new Map();

  for (const [id, m] of Object.entries(manifest.models ?? {})) {
    if (only && !only.has(id)) continue;
    const cat = catalog[id];
    if (by && cat?.by !== by) continue;
    const err = (s) => errors.push(`${id}: ${s}`);
    const warn = (s) => warnings.push(`${id}: ${s}`);
    if (!cat) err('not in tools/assets/catalog.json');
    else if (cat.category !== m.category) err(`category ${m.category} but catalog says ${cat.category}`);
    const abs = join(DATA, m.file);
    if (!existsSync(abs)) { err(`file ${m.file} missing`); continue; }
    const size = statSync(abs).size;
    if (size > 30 * 1048576) err(`file ${m.file} is ${(size / 1048576).toFixed(1)} MiB (> 30 MiB)`);
    let doc = docs.get(m.file);
    if (!doc) {
      try {
        const { payload } = unpackContainerNode(readFileSync(abs));
        doc = await io.readBinary(new Uint8Array(payload));
        docs.set(m.file, doc);
      } catch (e) { err(`cannot read ${m.file}: ${e.message}`); continue; }
    }
    const root = doc.getRoot();
    const scene = root.getDefaultScene() ?? root.listScenes()[0];
    let modelRoot = null;
    if (m.node) {
      modelRoot = findNode(scene.listChildren(), m.node) ?? findNode(root.listNodes(), m.node);
      if (!modelRoot) { err(`node "${m.node}" not found in ${m.file}`); continue; }
    }
    const tops = modelRoot ? [modelRoot] : scene.listChildren();
    // LODs
    const lodTris = [];
    for (const [i, l] of (m.lods ?? []).entries()) {
      const n = modelRoot ? findDescendant(modelRoot, l.node) : (findNode(scene.listChildren(), l.node) ?? findNode(root.listNodes(), l.node));
      if (!n) { err(`LOD node "${l.node}" not found`); continue; }
      const t = triangles(n);
      lodTris.push(t);
      const budget = BUDGETS[m.category]?.[Math.min(i, 2)];
      if (budget && t > budget) warn(`${l.node} has ${t} triangles (budget ${budget})`);
    }
    const total = tops.reduce((a, n) => a + triangles(n), 0);
    if (!m.lods?.length) {
      const budget = BUDGETS[m.category]?.[0];
      if (budget && total > budget) warn(`${total} triangles (budget ${budget})`);
    }
    // Extents (translation-invariant) vs catalog size [w, h, d].
    let ext = null;
    try {
      const lod0 = m.lods?.length ? (modelRoot ? findDescendant(modelRoot, m.lods[0].node) : findNode(root.listNodes(), m.lods[0].node)) : null;
      const target = lod0 ?? modelRoot;
      const b = target ? getBounds(target) : getBounds(scene);
      ext = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]].map((v) => Math.round(v * 100) / 100);
      if (cat?.size) {
        for (let k = 0; k < 3; k++) {
          const want = cat.size[k], got = ext[k];
          if (want > 0.2 && (got > want * 2.2 || got < want / 2.2)) warn(`extent ${'xyz'[k]} = ${got} m, catalog size ${want} m`);
        }
      }
      const baseY = (modelRoot ? modelRoot.getWorldTranslation()[1] : 0);
      const minY = b.min[1] - baseY;
      if (m.category !== 'bridge' && m.category !== 'boat' && (minY > 0.3 || minY < -1.5)) warn(`lowest point is ${minY.toFixed(2)} m from the origin (origin should be on the ground)`);
    } catch (e) { warn(`bounds failed: ${e.message}`); }
    if (m.impostor) for (const p of [m.impostor.albedo, m.impostor.normal]) if (!existsSync(join(DATA, p))) err(`impostor ${p} missing`);
    rows.push({ id, file: m.file.replace('models/', ''), node: m.node ?? '', kb: Math.round(size / 1024), tris: total, lods: lodTris.join('/'), ext: ext ? ext.join('×') : '' });
  }

  // Textures, terrain layers, road surfaces, skies.
  const texRefs = [];
  for (const [k, s] of Object.entries(manifest.terrainLayers ?? {})) for (const f of ['albedo', 'normal', 'arm']) texRefs.push([`terrainLayers.${k}.${f}`, s[f]]);
  for (const [k, s] of Object.entries(manifest.roadSurfaces ?? {})) for (const f of ['albedo', 'normal', 'arm']) texRefs.push([`roadSurfaces.${k}.${f}`, s[f]]);
  for (const [k, p] of Object.entries(manifest.textures ?? {})) texRefs.push([`textures.${k}`, p]);
  for (const [k, s] of Object.entries(manifest.sky ?? {})) { texRefs.push([`sky.${k}.background`, s.background]); texRefs.push([`sky.${k}.radiance`, s.radiance]); }
  const texRows = [];
  if (!only && !by) {
    for (const [key, p] of texRefs) {
      if (!p) { errors.push(`${key}: no path`); continue; }
      const abs = join(DATA, p);
      if (!existsSync(abs)) { errors.push(`${key}: ${p} missing`); continue; }
      try {
        const meta = await sharp(abs, { limitInputPixels: false }).metadata();
        texRows.push(`${key}: ${p} ${meta.width}×${meta.height} ${meta.format} ${Math.round(statSync(abs).size / 1024)} KiB`);
        if (Math.max(meta.width, meta.height) > 8192) warnings.push(`${key}: ${meta.width}×${meta.height} is larger than 8192`);
      } catch (e) { errors.push(`${key}: ${p} does not decode (${e.message})`); }
    }
  }

  const missing = Object.entries(catalog).filter(([id, c]) => (!by || c.by === by) && (!only || only.has(id)) && !manifest.models?.[id]).map(([id]) => id);
  if (!quiet) {
    console.table(rows);
    for (const r of texRows) console.log(r);
  }
  if (missing.length) console.log(`not built yet (${missing.length}): ${missing.join(', ')}`);
  for (const w of warnings) console.log(`warning: ${w}`);
  for (const e of errors) console.log(`error: ${e}`);
  console.log(`${rows.length} models checked, ${texRows.length} textures, ${warnings.length} warnings, ${errors.length} errors`);
  process.exit(errors.length ? 1 : 0);
}

// True when this file is the script node was started with (also from paths with spaces or symlinks).
function isMain(url) {
  try { return url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain(import.meta.url)) main();
