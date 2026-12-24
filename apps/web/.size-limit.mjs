// Measure the actual entry and its module preloads, including chunks shared with the standalone sketcher.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = process.env.LIGANDRY_WEB_OUT || resolve(import.meta.dirname, '../../ligandry/web');
const shell = readFileSync(resolve(root, 'index.html'), 'utf8');
const assets = [...shell.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
const shellFiles = (extension) => assets.filter((p) => p.endsWith(extension)).map((p) => resolve(root, p));
export default [
  {
    // 7.65 kB on 2026-12-23, 5.53 kB before: the finer surface around the pocket (a region of the grid, a depth field, the depth below the surface for the clear section). The limit was 7 kB.
    name: 'Probe surface worker and graphics layer, on demand',
    path: [resolve(root, 'assets/probe.worker-*.js'), resolve(root, 'assets/probe-layer-*.js')],
    limit: '7.8 KB',
    gzip: true,
  },
  // 17.18 kB on 2026-12-23, 11.62 kB before: the light (key and sky accumulated over 136 pictures, a shadow map from each), the ribbon swept in the vertex stage, the
  // visibility bitmask, the clear section with its depth lines, the contact dots, the engraved stage. Shader text is compacted at build time. The limit was 12 kB.
  { name: 'WebGPU optics and shaders, lazy', path: resolve(root, 'assets/spectrometer-*.js'), limit: '17.4 KB', gzip: true },
  { name: 'Shell JavaScript loaded on first paint', path: shellFiles('.js'), limit: '260 KB', gzip: true },
  { name: 'Shell CSS', path: shellFiles('.css'), limit: '40 KB', gzip: true },
  {
    "name": "the 3D viewer's WebGL layer, loaded only when a viewer opens (UX_SPEC 6.5, 9.2): the controller and the renderer chunk it shares with the Doctor's drawing test (the test's own chunk, benchmark-*, loads only on the Doctor); measured 34.51 kB gzip on 2026-12-23 with the ribbon, the light, the contacts, the software tier and the fixes of the review (31.49 kB on 2026-12-18 with the frame governor, 29.91 kB before it)",
    "path": [
      resolve(root, 'assets/webgl-viewer-*.js'),
      resolve(root, 'assets/renderer-*.js')
    ],
    "limit": "34.7 KB",
    "gzip": true
  },
  {
    "name": "the shared charts chunk (score landscape, scatter, agreement, funnel, sparkline; loaded by Results, Consensus and the live screen): measured 14.9 KB gzip",
    "path": resolve(root, 'assets/charts-*.js'),
    "limit": "25 KB",
    "gzip": true
  },
  {
    "name": "Inter subset (8.5: 95.7 KB)",
    "path": "public/fonts/inter-ligandry.woff2",
    "limit": "96 KB",
    "gzip": false
  },
  {
    "name": "mono subsets (8.5: 32.6 KB and 33.9 KB)",
    "path": [
      "public/fonts/mono-ligandry-regular.woff2",
      "public/fonts/mono-ligandry-bold.woff2"
    ],
    "limit": "67 KB",
    "gzip": false
  },
  {
    "name": "Newsreader display subset (8.5: 36.4 KB)",
    "path": "public/fonts/display-ligandry.woff2",
    "limit": "40 KB",
    "gzip": false
  },
];
