// Headless Chromium for the browser checks (tools/test/smoke.mjs, tests/audio_browser.mjs).
//
// WebGL 2 runs on:
//   * Linux (the cloud build container has no GPU): software rendering, ANGLE on SwiftShader, in Playwright's
//     default headless shell. Correct but ~50-100x slower than a GPU: judge the look there, never the frame rate.
//   * macOS: the real GPU, ANGLE on Metal (Chrome's default on macOS), in Chromium's new headless mode
//     (channel "chromium": the full browser that `npx playwright install chromium` also installs).
// TARNWALD_GL=software forces the software path on any platform (e.g. to compare with Linux screenshots).
//
//   node tools/test/chromium.mjs          launch it once and print the WebGL 2 renderer (tools/setup/setup.sh)
//   node tools/test/chromium.mjs --json   the same as JSON: { mode, launch, renderer, ok, error }
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Playwright is a devDependency (npm ci installs it). createRequire also finds a global install through
// NODE_PATH, which ESM imports ignore.
export const { chromium } = createRequire(import.meta.url)('playwright');

const SOFTWARE_GL = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'];
const METAL_GL = ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-webgl'];
const D3D11_GL = ['--use-gl=angle', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-webgl'];

/** 'gpu' on macOS and Windows, 'software' elsewhere or with TARNWALD_GL=software. */
export function glMode() {
  if (process.env.TARNWALD_GL === 'software') return 'software';
  return process.platform === 'darwin' || process.platform === 'win32' ? 'gpu' : 'software';
}

/** Options for chromium.launch() in the given mode. */
export function launchOptions(mode = glMode()) {
  if (mode !== 'gpu') return { args: SOFTWARE_GL };
  return { channel: 'chromium', args: process.platform === 'win32' ? D3D11_GL : METAL_GL };
}

/** Launch headless Chromium for this platform. */
export function launchChromium() {
  return chromium.launch(launchOptions());
}

/** The WebGL 2 renderer string of a page, or null without WebGL 2. */
export function webgl2Renderer(page) {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  });
}

const isMain = (() => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
})();

if (isMain) {
  const mode = glMode();
  const out = { mode, launch: launchOptions(mode), renderer: null, ok: false, error: null };
  let browser;
  try {
    browser = await launchChromium();
    out.renderer = await webgl2Renderer(await browser.newPage());
    const software = /swiftshader/i.test(out.renderer ?? '');
    if (!out.renderer) out.error = 'no WebGL 2 context';
    else if (mode === 'gpu' && software) out.error = 'expected the GPU, got software rendering (TARNWALD_GL=software runs the checks meanwhile)';
    else out.ok = true;
  } catch (e) {
    out.error = String(e?.message || e).split('\n')[0];
  } finally {
    await browser?.close().catch(() => {});
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(out));
  else if (out.renderer) console.log(`WebGL 2 on ${out.renderer} (${mode} mode)${out.error ? `: ${out.error}` : ''}`);
  else console.log(`${mode} mode: ${out.error}`);
  process.exit(out.ok ? 0 : 1);
}
