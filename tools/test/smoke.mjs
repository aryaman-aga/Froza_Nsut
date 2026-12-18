#!/usr/bin/env node
// Headless browser check (architecture §9). Starts a private Vite dev server (or uses SMOKE_URL), opens the
// game in headless Chromium with software WebGL 2 (SwiftShader: correct but ~50-100x slower than a GPU),
// waits for window.__tarnwald.ready, takes screenshots and prints a JSON summary.
//
//   tools/cpu.sh node tools/test/smoke.mjs [options]
//
// Options:
//   --url <path?query>        default "/?test=1"   (?test skips title/benchmark/audio; also ?preset= ?lighting= ?spawn=x,z,h ?camera= ?scale=)
//   --size <W>x<H>            default 960x540
//   --shot name:x,y,z,tx,ty,tz  camera pose screenshot (repeatable). Without --shot: one "default" shot.
//   --scenario <name>         run window.__tarnwald.scenario(name) after ready
//   --eval "<js expr>"        evaluate in the page after ready (repeatable); results printed
//   --init "<js>"             run in the page before its own scripts (repeatable), e.g. to stand in for a host API
//   --frames <n>              frames to wait before each shot (default 4)
//   --wait <ms>               extra wait before shots (default 0)
//   --timeout <ms>            readiness timeout (default 900000)
//   --out <dir>               default tools/test/out
//   --prefix <text>           screenshot file prefix (default none)
//   --strict                  exit 1 on console errors or fallback failures too
// Env: SMOKE_URL=http://127.0.0.1:4173 to test an existing server (e.g. `npm run preview` of the build).
import { createServer as createNetServer } from 'node:net';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Playwright is pre-installed globally (resolvable by require, not by ESM import).
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = { url: '/?test=1', size: '960x540', shots: [], evals: [], inits: [], scenario: null, frames: 4, wait: 0, timeout: 900000, out: join(ROOT, 'tools', 'test', 'out'), prefix: '', strict: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const v = () => args[++i];
  if (a === '--url') opt.url = v();
  else if (a === '--init') opt.inits.push(v());
  else if (a === '--size') opt.size = v();
  else if (a === '--shot') opt.shots.push(v());
  else if (a === '--eval') opt.evals.push(v());
  else if (a === '--scenario') opt.scenario = v();
  else if (a === '--frames') opt.frames = Number(v());
  else if (a === '--wait') opt.wait = Number(v());
  else if (a === '--timeout') opt.timeout = Number(v());
  else if (a === '--out') opt.out = v();
  else if (a === '--prefix') opt.prefix = v();
  else if (a === '--strict') opt.strict = true;
  else { console.error(`unknown option ${a}`); process.exit(2); }
}
const [W, H] = opt.size.split('x').map(Number);

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

let server = null;
let cacheDir = null;
let base = process.env.SMOKE_URL;
const t0 = Date.now();
if (!base) {
  const { createServer } = await import('vite');
  const port = await freePort();
  cacheDir = join(ROOT, 'node_modules', '.vite-smoke', String(process.pid));
  server = await createServer({
    root: ROOT, configFile: join(ROOT, 'vite.config.ts'), cacheDir, logLevel: 'error', clearScreen: false,
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null },
  });
  await server.listen();
  base = `http://127.0.0.1:${port}`;
}

const summary = { url: base + opt.url, ready: false, error: null, failures: [], stats: null, consoleErrors: [], pageErrors: [], warnings: 0, shots: [], evals: {}, seconds: 0 };
let browser;
let code = 0;
try {
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  // A build loads its libraries from jsDelivr (vite.config.ts). This sandbox cannot reach the CDN, so serve the same
  // files from node_modules, and only when the requested version is the installed one.
  await page.route('https://cdn.jsdelivr.net/npm/**', async (route) => {
    const m = /^https:\/\/cdn\.jsdelivr\.net\/npm\/((?:@[^/]+\/)?[^@/]+)@([^/]+)\/(.+)$/.exec(route.request().url());
    try {
      const dir = join(ROOT, 'node_modules', m[1]);
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (pkg.version !== m[2] || m[3].includes('..')) throw new Error(`not installed: ${m[1]}@${m[2]}`);
      await route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(join(dir, m[3])) });
    } catch (e) {
      summary.consoleErrors.push(`cdn: ${route.request().url()} ${e.message}`);
      await route.fulfill({ status: 404, body: '' });
    }
  });
  for (const js of opt.inits) await page.addInitScript(js);
  page.on('console', (m) => {
    if (m.type() === 'error') summary.consoleErrors.push(m.text().slice(0, 600));
    else if (m.type() === 'warning') summary.warnings++;
  });
  page.on('pageerror', (e) => summary.pageErrors.push(String(e?.stack || e).slice(0, 1200)));
  await page.goto(summary.url, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => { const d = window.__tarnwald; return d && (d.ready || d.error); }, null, { timeout: opt.timeout, polling: 500 });
  const st = await page.evaluate(() => { const d = window.__tarnwald; return { ready: d.ready, error: d.error, failures: [...d.failures] }; });
  Object.assign(summary, st);
  if (opt.scenario) await page.evaluate((n) => window.__tarnwald.scenario(n), opt.scenario);
  mkdirSync(opt.out, { recursive: true });
  const shots = opt.shots.length ? opt.shots : ['default:'];
  for (const s of shots) {
    const [name, pose] = s.split(':');
    if (pose) {
      const p = pose.split(',').map(Number);
      await page.evaluate((q) => window.__tarnwald.setCamera(...q), p);
    }
    await page.evaluate((n) => window.__tarnwald.waitFrames(n), opt.frames);
    if (opt.wait) await page.waitForTimeout(opt.wait);
    const file = join(opt.out, `${opt.prefix}${name}.png`);
    await page.screenshot({ path: file });
    summary.shots.push(file);
  }
  for (const e of opt.evals) {
    try { summary.evals[e] = await page.evaluate(`(async () => (${e}))()`); } catch (err) { summary.evals[e] = `error: ${err.message}`; }
  }
  summary.stats = await page.evaluate(() => window.__tarnwald.stats());
  if (!summary.ready || summary.error || summary.pageErrors.length) code = 1;
  if (opt.strict && (summary.consoleErrors.length || summary.failures.length)) code = 1;
} catch (e) {
  summary.error = summary.error || String(e?.message || e);
  code = 1;
} finally {
  summary.seconds = Math.round((Date.now() - t0) / 1000);
  summary.consoleErrors = summary.consoleErrors.slice(0, 25);
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
}
console.log(JSON.stringify(summary, null, 1));
process.exit(code);
