#!/usr/bin/env node
// Plans the artifact publish of a build (architecture §2): checks every file against the host's rules and splits
// the files into publish calls of at most 256 files and 60 MiB (the host allows 64 MiB a call, 32 MiB a file;
// this project keeps files at 30 MiB or less). Writes the plan as JSON and prints a summary.
//
//   node tools/publish/prepare.mjs [--dist dist] [--out <plan.json>] [--since <state.json>]
//
// --since: compare with the state written after the last publish (tools/publish/state.json) and plan only the
// files that changed, plus the paths to remove. After a successful publish, run with --commit-state to record
// the published files' hashes.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ALLOWED = new Set(['html', 'png', 'webp', 'jpg', 'jpeg', 'json', 'js', 'mjs', 'css', 'wasm', 'txt', 'csv', 'svg', 'woff2', 'mp3', 'wav', 'ogg', 'webm', 'mp4', 'xml', 'md']);
const MAX_FILE = 30 * 1024 * 1024;
const MAX_CALL_BYTES = 60 * 1024 * 1024;
const MAX_CALL_FILES = 256;

const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const dist = resolve(ROOT, arg('--dist', 'dist'));
const out = resolve(arg('--out', join(ROOT, 'tools', 'publish', 'plan.json')));
const statePath = join(ROOT, 'tools', 'publish', 'state.json');
const since = arg('--since', null);

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.')) return [];
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`symbolic link not allowed: ${p}`);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const problems = [];
const files = walk(dist).map((path) => {
  const as = relative(dist, path).split('\\').join('/');
  const bytes = statSync(path).size;
  const ext = extname(as).slice(1).toLowerCase();
  if (!ALLOWED.has(ext)) problems.push(`${as}: .${ext} is not served by the host`);
  if (bytes > MAX_FILE) problems.push(`${as}: ${(bytes / 1048576).toFixed(1)} MiB is over the 30 MiB limit`);
  if (bytes === 0) problems.push(`${as}: empty file`);
  const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
  return { as, path, bytes, sha256 };
});
if (!files.some((f) => f.as === 'index.html')) problems.push('index.html missing');

if (args.includes('--commit-state')) {
  writeFileSync(statePath, JSON.stringify(Object.fromEntries(files.map((f) => [f.as, f.sha256])), null, 1) + '\n');
  console.log(`recorded ${files.length} published files in ${relative(ROOT, statePath)}`);
  process.exit(0);
}

let send = files;
let remove = [];
if (since) {
  const prev = JSON.parse(readFileSync(resolve(since), 'utf8'));
  send = files.filter((f) => prev[f.as] !== f.sha256);
  const now = new Set(files.map((f) => f.as));
  remove = Object.keys(prev).filter((as) => !now.has(as));
}

// index.html and the app code first, so the first call already makes a page that boots (with placeholders for data
// that has not arrived yet), then data in path order.
const rank = (f) => (f.as === 'index.html' ? 0 : f.as.startsWith('app/') ? 1 : 2);
send.sort((a, b) => rank(a) - rank(b) || a.as.localeCompare(b.as));
const batches = [];
for (const f of send) {
  let b = batches[batches.length - 1];
  if (!b || b.files.length >= MAX_CALL_FILES || b.bytes + f.bytes > MAX_CALL_BYTES) batches.push((b = { files: [], bytes: 0 }));
  b.files.push({ as: f.as, path: f.path });
  b.bytes += f.bytes;
}

const plan = { dist, totalFiles: files.length, totalBytes: files.reduce((s, f) => s + f.bytes, 0), sendFiles: send.length, remove, batches, problems };
writeFileSync(out, JSON.stringify(plan, null, 1) + '\n');
const mib = (n) => (n / 1048576).toFixed(1) + ' MiB';
console.log(`${files.length} files, ${mib(plan.totalBytes)} in ${relative(ROOT, dist) || '.'}; sending ${send.length} in ${batches.length} call(s): ${batches.map((b) => `${b.files.length} files/${mib(b.bytes)}`).join(', ')}${remove.length ? `; removing ${remove.length}` : ''}`);
const big = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 8);
console.log('largest: ' + big.map((f) => `${f.as} ${mib(f.bytes)}`).join(', '));
if (problems.length) { console.log('PROBLEMS:\n  ' + problems.join('\n  ')); process.exit(1); }
console.log(`plan written to ${out}`);
