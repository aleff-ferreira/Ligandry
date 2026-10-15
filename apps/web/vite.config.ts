import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';

/** The production CSP of UX_SPEC 9.3. Injected only into the built page; the dev server needs inline styles for HMR. */
export const CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; style-src-attr 'unsafe-inline'; " +
  "worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'";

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

export default defineConfig(({ mode, command }) => {
  const apiTarget = process.env.API_TARGET ?? 'http://127.0.0.1:8000';
  const gallery = mode !== 'production';
  const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
  const proxy = {
    '/api': { target: apiTarget, changeOrigin: false },
    '/openapi.json': { target: apiTarget, changeOrigin: false },
    '/docs': { target: apiTarget, changeOrigin: false },
  };
  return {
    plugins: [routerPlugin(), react(), tailwindcss(), galleryPlugin(mode), cspPlugin()],
    define: {
      __GALLERY__: JSON.stringify(gallery),
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    build: {
      outDir: resolve(__dirname, '../../ligandry/web'),
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
      assetsInlineLimit: 0,
      rollupOptions: {
        input: gallery
          ? { main: resolve(__dirname, 'index.html'), gallery: resolve(__dirname, 'gallery/index.html') }
          : resolve(__dirname, 'index.html'),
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
