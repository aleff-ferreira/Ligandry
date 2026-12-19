// Measure the actual entry and its module preloads, including chunks shared with the standalone sketcher.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = process.env.LIGANDRY_WEB_OUT || resolve(import.meta.dirname, '../../ligandry/web');
const shell = readFileSync(resolve(root, 'index.html'), 'utf8');
const assets = [...shell.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
const shellFiles = (extension) => assets.filter((p) => p.endsWith(extension)).map((p) => resolve(root, p));
export default [
  {
    name: 'Probe surface worker and graphics layer, on demand',
    path: [resolve(root, 'assets/probe.worker-*.js'), resolve(root, 'assets/probe-layer-*.js')],
    limit: '7 KB',
    gzip: true,
  },
  { name: 'WebGPU optics and shaders, lazy', path: resolve(root, 'assets/spectrometer-*.js'), limit: '12 KB', gzip: true },
  { name: 'Shell JavaScript loaded on first paint', path: shellFiles('.js'), limit: '260 KB', gzip: true },
  { name: 'Shell CSS', path: shellFiles('.css'), limit: '40 KB', gzip: true },
  {
    "name": "the 3D viewer's WebGL layer, loaded only when a viewer opens (UX_SPEC 6.5, 9.2): the controller and the renderer chunk it shares with the Doctor's drawing test (the test's own chunk, benchmark-*, loads only on the Doctor); measured 31.49 KB gzip on 2026-12-18 with the frame governor, 29.91 KB before it",
    "path": [
      resolve(root, 'assets/webgl-viewer-*.js'),
      resolve(root, 'assets/renderer-*.js')
    ],
    "limit": "31.5 KB",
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
