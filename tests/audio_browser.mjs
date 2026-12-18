#!/usr/bin/env node
// Headless browser check for Task 13 (audio + input), not part of `vitest run`.
//
//   tools/cpu.sh node tests/audio_browser.mjs [--url "/?test=1&preset=low&scale=0.5"] [--size 480x270]
//
// 1. Loads the game in headless Chromium (software WebGL), waits for window.__tarnwald.ready.
// 2. Clicks the page with a real (trusted) mouse click whose handler calls __tarnwald.audio.resume(),
//    as the Drive button does, and checks the AudioContext is running and the engine worklet loaded.
// 3. Holds W (keyboard throttle) for a few seconds and samples rpm, input throttle and the master output
//    level (peak must stay below full scale), then releases and samples again.
// Prints a JSON summary; exit 1 if the context isn't running or the output clips.
import { createServer as createNetServer } from 'node:net';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = { url: '/?test=1&preset=low&scale=0.5', size: '480x270', timeout: 600000 };
for (let i = 0; i < args.length; i++) {
  const a = args[i], v = () => args[++i];
  if (a === '--url') opt.url = v(); else if (a === '--size') opt.size = v();
  else if (a === '--timeout') opt.timeout = Number(v()); else { console.error(`unknown option ${a}`); process.exit(2); }
}
const [W, H] = opt.size.split('x').map(Number);

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

const summary = { url: null, ready: false, failures: [], consoleErrors: [], pageErrors: [], before: null, after: null, revving: [], released: [], ok: false, seconds: 0 };
const t0 = Date.now();
let server = null, cacheDir = null, browser = null;
let base = process.env.SMOKE_URL;
try {
  if (!base) {
    const { createServer } = await import('vite');
    const port = await freePort();
    cacheDir = join(ROOT, 'node_modules', '.vite-audio', String(process.pid));
    server = await createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), cacheDir, logLevel: 'error', clearScreen: false, server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null } });
    await server.listen();
    base = `http://127.0.0.1:${port}`;
  }
  summary.url = base + opt.url;
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') summary.consoleErrors.push(m.text().slice(0, 400)); });
  page.on('pageerror', (e) => summary.pageErrors.push(String(e?.stack || e).slice(0, 800)));
  await page.goto(summary.url, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => { const d = window.__tarnwald; return d && (d.ready || d.error); }, null, { timeout: opt.timeout, polling: 500 });
  Object.assign(summary, await page.evaluate(() => ({ ready: window.__tarnwald.ready, failures: [...window.__tarnwald.failures] })));
  summary.before = await page.evaluate(() => window.__tarnwald.audioStats ? window.__tarnwald.audioStats() : 'no audioStats hook');
  // A trusted click whose handler calls resume(), like the Drive button.
  await page.evaluate(() => {
    window.__audioResume = 'pending';
    document.addEventListener('click', () => {
      window.__tarnwald.audio.resume().then(() => { window.__audioResume = 'resolved'; }, (e) => { window.__audioResume = 'rejected: ' + e; });
    }, { once: true, capture: true });
  });
  await page.mouse.click(Math.round(W / 2), Math.round(H / 2));
  await page.waitForFunction(() => window.__audioResume !== 'pending', null, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(500);
  summary.after = await page.evaluate(() => ({ resume: window.__audioResume, ...window.__tarnwald.audioStats() }));
  // Rev: hold W, sample every 300 ms.
  const sample = () => page.evaluate(() => {
    const d = window.__tarnwald, v = d.ctx.vehicle, s = d.audioStats();
    return { rpm: Math.round(v.rpm), kmh: Math.round(v.speed * 3.6), gear: v.gear, throttle: +v.throttle.toFixed(2), peak: +s.peak.toFixed(3), rms: +s.rms.toFixed(4), state: s.state };
  });
  await page.keyboard.down('KeyW');
  for (let i = 0; i < 12; i++) { await page.waitForTimeout(300); summary.revving.push(await sample()); }
  await page.keyboard.up('KeyW');
  for (let i = 0; i < 6; i++) { await page.waitForTimeout(300); summary.released.push(await sample()); }
  const all = [...summary.revving, ...summary.released];
  const maxPeak = Math.max(...all.map((s) => s.peak));
  const anySound = all.some((s) => s.rms > 1e-4);
  summary.ok = summary.after && summary.after.state === 'running' && summary.after.resume === 'resolved' && maxPeak < 1 && anySound;
  summary.maxPeak = maxPeak;
} catch (e) {
  summary.error = String(e?.message || e);
} finally {
  summary.seconds = Math.round((Date.now() - t0) / 1000);
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
}
console.log(JSON.stringify(summary, null, 1));
process.exit(summary.ok ? 0 : 1);
