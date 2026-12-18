import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

// Third-party libraries load from jsDelivr at their exact installed versions, through an import map
// that the build puts in index.html. The published game then holds only this project's own code and
// data, and the libraries come from a CDN the artifact host allows. `npm run dev` and the tests still
// resolve them from node_modules. Add a library here when the game starts importing a new package.
const CDN = 'https://cdn.jsdelivr.net/npm/';
const version = (pkg: string): string =>
  JSON.parse(readFileSync(new URL(`./node_modules/${pkg}/package.json`, import.meta.url), 'utf8')).version;

export function cdnImports(): Record<string, string> {
  const three = `${CDN}three@${version('three')}/`;
  return {
    three: `${three}build/three.module.js`,
    'three/examples/jsm/': `${three}examples/jsm/`,
    'three/addons/': `${three}examples/jsm/`,
    postprocessing: `${CDN}postprocessing@${version('postprocessing')}/build/index.js`,
    n8ao: `${CDN}n8ao@${version('n8ao')}/dist/N8AO.js`,
  };
}

function cdnLibraries(): Plugin {
  const imports = cdnImports();
  const keys = Object.keys(imports);
  const isLibrary = (id: string) => keys.some((k) => (k.endsWith('/') ? id.startsWith(k) : id === k));
  const preload = [imports.three, imports.three.replace('three.module.js', 'three.core.js'), imports.postprocessing, imports.n8ao];
  return {
    name: 'tarnwald-cdn-libraries',
    apply: 'build',
    config: () => ({ build: { rollupOptions: { external: isLibrary } } }),
    transformIndexHtml: () => [
      { tag: 'script', attrs: { type: 'importmap' }, children: JSON.stringify({ imports }, null, 2), injectTo: 'head-prepend' },
      ...preload.map((href) => ({ tag: 'link', attrs: { rel: 'modulepreload', href, crossorigin: '' }, injectTo: 'head' as const })),
    ],
  };
}

// The game is published as static files: relative base, readable (unminified) output,
// JS under app/, game data under data/ (copied verbatim from public/data).
export default defineConfig({
  base: './',
  publicDir: 'public',
  // TARNWALD_LOCAL_LIBS=1 bundles the libraries instead (for checking a build offline; never published).
  plugins: process.env.TARNWALD_LOCAL_LIBS ? [] : [cdnLibraries()],
  build: {
    outDir: 'dist',
    assetsDir: 'app',
    target: 'es2022',
    minify: false,
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4000,
    modulePreload: { polyfill: false },
  },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 5173, strictPort: false },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    testTimeout: 120000,
  },
} as any);
