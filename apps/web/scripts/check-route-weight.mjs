#!/usr/bin/env node
// The weight of a route (UX_SPEC 9.2): what a person downloads to open one page beyond the shell they already have. A sum of every
// route chunk together is not a thing anyone downloads and grows with every feature, so the gate measures the heaviest single page:
// the gzip size of a chunk and of everything it can load (static imports, dynamic imports, the message catalogue of its domains)
// that the first paint did not already carry. It reads the production build (`npm run build`), and fails above the limit of
// `.route-weight.json`. It also prints the sum, for visibility.
//
//   node scripts/check-route-weight.mjs          # the build in LIGANDRY_WEB_OUT, or ligandry/web
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.LIGANDRY_WEB_OUT ? resolve(process.env.LIGANDRY_WEB_OUT) : resolve(here, '../../../ligandry/web');
const config = JSON.parse(readFileSync(resolve(here, '../.route-weight.json'), 'utf8'));
const assets = resolve(out, 'assets');
if (!existsSync(assets)) {
  console.error(`check-route-weight: no build in ${out} (run npm run build first)`);
  process.exit(2);
}

const files = readdirSync(assets).filter((f) => f.endsWith('.js'));
const known = new Set(files);
const code = new Map(files.map((f) => [f, readFileSync(resolve(assets, f), 'utf8')]));
const gzip = new Map(files.map((f) => [f, gzipSync(Buffer.from(code.get(f)), { level: 9 }).length]));

/** The chunks a chunk names: its static imports, its dynamic imports and the preload map's `assets/x.js` strings. */
const edges = (file) => {
  const found = new Set();
  const text = code.get(file);
  for (const m of text.matchAll(/["'`](?:\.\/|assets\/)([A-Za-z0-9_.$-]+\.js)["'`]/g)) if (known.has(m[1]) && m[1] !== file) found.add(m[1]);
  return found;
};
/** The static imports only: what the page that imports a chunk cannot render without. */
const staticImports = (file) => {
  const found = new Set();
  for (const m of code.get(file).matchAll(/(?:^|[;\n])\s*import\s*(?:[^'"()]*?\bfrom\s*)?["']\.\/([^"']+\.js)["']/g)) if (known.has(m[1])) found.add(m[1]);
  return found;
};

// The shell: the scripts and preloads the page names, and everything those import statically.
const html = readFileSync(resolve(out, 'index.html'), 'utf8');
const shell = new Set();
const queue = [...html.matchAll(/(?:src|href)="\/?assets\/([^"]+\.js)"/g)].map((m) => m[1]).filter((f) => known.has(f));
while (queue.length > 0) {
  const f = queue.pop();
  if (shell.has(f)) continue;
  shell.add(f);
  for (const g of staticImports(f)) queue.push(g);
}

const weigh = (entry) => {
  const seen = new Set();
  const walk = [entry];
  while (walk.length > 0) {
    const f = walk.pop();
    if (seen.has(f) || shell.has(f)) continue;
    seen.add(f);
    for (const g of edges(f)) walk.push(g);
  }
  return { entry, chunks: seen.size, kb: [...seen].reduce((n, f) => n + gzip.get(f), 0) / 1024 };
};

const lazy = files.filter((f) => !shell.has(f));
const rows = lazy.map(weigh).sort((a, b) => b.kb - a.kb);
const sum = lazy.reduce((n, f) => n + gzip.get(f), 0) / 1024;
const worst = rows[0];
console.log(`check-route-weight: ${lazy.length} lazy chunks, ${sum.toFixed(1)} KB gzip together (not a budget: nobody loads them all)`);
for (const r of rows.slice(0, 5)) console.log(`  ${r.kb.toFixed(1).padStart(6)} KB gzip  ${r.entry} (${r.chunks} chunks)`);
console.log(`  heaviest page: ${worst.kb.toFixed(1)} KB gzip, limit ${config.limit_kb} KB`);
if (worst.kb > config.limit_kb) {
  console.error(`check-route-weight: ${worst.entry} loads ${worst.kb.toFixed(1)} KB gzip, over the ${config.limit_kb} KB limit of .route-weight.json`);
  process.exit(1);
}
