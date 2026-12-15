import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import { messageDomains } from './vite/message-domains';

/** The production CSP of UX_SPEC 9.3. Injected only into the built page; the dev server needs inline styles for HMR. */
export const CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; style-src-attr 'unsafe-inline'; " +
  "worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";

/** File-based routing through @tanstack/router-plugin; when the plugin cannot load, scripts/gen-routes.mjs writes the
 *  code-based tree from the same route files, so the app still builds. */
function routerPlugin(): Plugin | Plugin[] {
  try {
    return tanstackRouter({
      target: 'react',
      routesDirectory: './src/routes',
      generatedRouteTree: './src/routeTree.gen.ts',
      autoCodeSplitting: true,
      quoteStyle: 'single',
      semicolons: true,
      disableLogging: true,
    });
  } catch (error) {
    console.warn('[ligandry] router plugin unavailable, using the code-based route tree from scripts/gen-routes.mjs', error);
    return [];
  }
}

/** /__gallery is served in dev and in the `gallery` build mode only; production never bundles it (2.3). */
function galleryPlugin(mode: string): Plugin {
  const enabled = mode !== 'production';
  return {
    name: 'ligandry-gallery',
    configureServer(server) {
      if (!enabled) return;
      server.middlewares.use((req, _res, next) => {
        if (req.url === '/__gallery' || req.url?.startsWith('/__gallery/') || req.url?.startsWith('/__gallery?')) {
          req.url = '/gallery/index.html';
        }
        next();
      });
    },
  };
}

function cspPlugin(): Plugin {
  return {
    name: 'ligandry-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n    <meta http-equiv="Content-Security-Policy" content="${CSP}">`);
    },
  };
}

// Keep the source legible and line-addressable in development. Shader comments
// and indentation otherwise ship in the JS bundle as literal strings.
function compactShaders(): Plugin {
  return {
    name: 'compact-viewer-shaders', apply: 'build', enforce: 'pre',
    load(id) {
      const path = id.split('?')[0]!;
      const wgsl = path.endsWith('.wgsl') && id.endsWith('?raw');
      if (!wgsl && !path.endsWith('/viewer/gl/shaders.ts')) return;
      const text = readFileSync(path, 'utf8').replace(/[ \t]*\/\/[^\n]*/g, '').replace(/^\s+/gm, '');
      if (wgsl) {
        const code = text.replace(/\s+/g, ' ').replace(/ *([{}(),:;]) */g, '$1');
        return 'export default ' + JSON.stringify(code);
      }
      // Preserve the #version directive and template substitution boundaries.
      return text.replace(/ *([,;()]) */g, '$1');
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const apiTarget = process.env.API_TARGET ?? 'http://127.0.0.1:8000';
  const gallery = mode !== 'production';
  const here = import.meta.dirname;
  const pkg = JSON.parse(readFileSync(resolve(here, 'package.json'), 'utf8')) as { version: string };
  const proxy = {
    '/api': { target: apiTarget, changeOrigin: false },
    '/openapi.json': { target: apiTarget, changeOrigin: false },
    '/docs': { target: apiTarget, changeOrigin: false },
  };
  return {
    plugins: [compactShaders(), messageDomains(here), routerPlugin(), react(), tailwindcss(), galleryPlugin(mode), cspPlugin()],
    define: {
      __GALLERY__: JSON.stringify(gallery),
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    build: {
      // LIGANDRY_WEB_OUT lets a parallel job build into a private folder; the default is the folder the Python package serves.
      outDir: process.env.LIGANDRY_WEB_OUT ? resolve(process.env.LIGANDRY_WEB_OUT) : resolve(here, '../../ligandry/web'),
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
      assetsInlineLimit: 0,
      rollupOptions: {
        input: {
          main: resolve(here, 'index.html'),
          sketcher: resolve(here, 'sketcher/index.html'),
          ...(gallery ? { gallery: resolve(here, 'gallery/index.html') } : {}),
        },
      },
      chunkSizeWarningLimit: 1200,
    },
    server: { host: '127.0.0.1', port: 5173, proxy },
    preview: { host: '127.0.0.1', port: 4173, proxy },
    test: {
      environment: 'jsdom',
      globals: false,
      setupFiles: ['./test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}', 'gallery/**/*.test.{ts,tsx}'],
      exclude: ['e2e/**', 'node_modules/**', 'test/lint-fixtures/**'],
      css: false,
      restoreMocks: true,
    },
  };
  void command;
});
