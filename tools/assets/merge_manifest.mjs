#!/usr/bin/env node
// Merge per-producer manifest fragments into public/data/manifest.json and record file sizes.
//
//   node tools/assets/merge_manifest.mjs [--strict]
//
// Each builder writes its own fragment public/data/manifests/<producer>.json holding any of
// { models, terrainLayers, roadSurfaces, textures, sky } (shapes in src/core/contracts.ts, Manifest).
// Fragments are merged in file-name order; the same key from two fragments is an error.
// `files` gets { bytes } for every referenced file plus the world files, for the loading progress bar.
// Missing referenced files are reported (and fail the run with --strict).
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, renameSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = join(ROOT, 'public', 'data');
const FRAG_DIR = join(DATA, 'manifests');
const SECTIONS = ['models', 'terrainLayers', 'roadSurfaces', 'textures', 'sky'];

export function mergeManifest({ strict = false, quiet = false } = {}) {
  const out = { version: 1, models: {}, terrainLayers: {}, roadSurfaces: {}, textures: {}, sky: {}, files: {} };
  const owner = {};
  const errors = [];
  const fragments = existsSync(FRAG_DIR) ? readdirSync(FRAG_DIR).filter((f) => f.endsWith('.json')).sort() : [];
  for (const f of fragments) {
    let frag;
    try {
      frag = JSON.parse(readFileSync(join(FRAG_DIR, f), 'utf8'));
    } catch (e) {
      errors.push(`${f}: not valid JSON (${e.message})`);
      continue;
    }
    for (const sec of SECTIONS) {
      for (const [k, v] of Object.entries(frag[sec] ?? {})) {
        const key = `${sec}.${k}`;
        if (owner[key]) errors.push(`${key} is defined by both ${owner[key]} and ${f}`);
        owner[key] = f;
        out[sec][k] = v;
      }
    }
  }

  // Catalog sizes for every id (built or not): the runtime draws placeholder boxes for unbuilt ids.
  const catalogPath = join(ROOT, 'tools', 'assets', 'catalog.json');
  out.catalog = {};
  if (existsSync(catalogPath)) {
    for (const [id, c] of Object.entries(JSON.parse(readFileSync(catalogPath, 'utf8')).models)) {
      out.catalog[id] = { size: c.size, category: c.category };
    }
  }

  const refs = new Set();
  for (const m of Object.values(out.models)) {
    refs.add(m.file);
    if (m.impostor) { refs.add(m.impostor.albedo); refs.add(m.impostor.normal); }
  }
  for (const set of [...Object.values(out.terrainLayers), ...Object.values(out.roadSurfaces)]) {
    for (const k of ['albedo', 'normal', 'arm']) if (set[k]) refs.add(set[k]);
  }
  for (const p of Object.values(out.textures)) refs.add(p);
  for (const s of Object.values(out.sky)) { refs.add(s.background); refs.add(s.radiance); }

  // World files (written by tools/world).
  const worldJson = join(DATA, 'world', 'world.json');
  if (existsSync(worldJson)) {
    refs.add('world/world.json');
    const w = JSON.parse(readFileSync(worldJson, 'utf8'));
    for (const p of [w.core?.file, w.far?.file, w.maps?.splat0, w.maps?.splat1, w.maps?.masks, w.roads, w.placements, w.challenges, w.mapImage]) {
      if (p) refs.add(`world/${p}`);
    }
    for (const p of w.extraFiles ?? []) refs.add(`world/${p}`);
  }

  const missing = [];
  for (const p of [...refs].filter(Boolean).sort()) {
    const abs = join(DATA, p);
    if (existsSync(abs)) out.files[p] = { bytes: statSync(abs).size };
    else missing.push(p);
  }
  if (missing.length) {
    const msg = `missing files referenced by the manifest: ${missing.join(', ')}`;
    if (strict) errors.push(msg); else if (!quiet) console.warn(`warning: ${msg}`);
  }
  if (errors.length) {
    for (const e of errors) console.error(`error: ${e}`);
    throw new Error(`manifest merge failed (${errors.length} error(s))`);
  }
  // Atomic replace: several builders may run this at once, and the dev server may be reading it.
  const tmp = join(DATA, `.manifest.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(out, null, 1) + '\n');
  renameSync(tmp, join(DATA, 'manifest.json'));
  const total = Object.values(out.files).reduce((a, b) => a + b.bytes, 0);
  if (!quiet) {
    console.log(`manifest.json: ${Object.keys(out.models).length} models, ${Object.keys(out.terrainLayers).length} terrain layers, ` +
      `${Object.keys(out.roadSurfaces).length} road surfaces, ${Object.keys(out.textures).length} textures, ` +
      `${Object.keys(out.sky).length} skies, ${Object.keys(out.files).length} files, ${(total / 1048576).toFixed(1)} MiB`);
  }
  return out;
}

// True when this file is the script node was started with (also from paths with spaces or symlinks).
function isMain(url) {
  try { return url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isMain(import.meta.url)) {
  try {
    mergeManifest({ strict: process.argv.includes('--strict') });
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
