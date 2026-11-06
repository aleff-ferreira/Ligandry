#!/usr/bin/env node
// The message catalogue has one copy (UX_SPEC 9.4): ligandry/messages/*.json, read by the server (GET /api/messages),
// the CLI, the exporter and the Python contract tests. This script copies it into apps/web/messages/, which the bundle
// (src/shared/messages/index.ts), the copy-id-exists lint rule and check-glyphs read. It runs as part of `npm run gen`,
// so before every build and typecheck; `--check` only reports a stale copy and exits 1 (CI, `npm run check`).
// Never edit apps/web/messages/*.json by hand: edit ligandry/messages/*.json and run `npm run gen:messages`.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = resolve(root, '../../ligandry/messages');
const targetDir = resolve(root, 'messages');
const check = process.argv.includes('--check');
const DOMAINS = ['install', 'engines', 'plan', 'flex', 'results', 'errors', 'ui']; // ligandry/messages/__init__.py DOMAINS

const files = readdirSync(sourceDir).filter((name) => name.endsWith('.json')).sort();
const missing = DOMAINS.filter((domain) => !files.includes(`${domain}.json`));
if (missing.length) {
  console.error(`gen-messages: ${sourceDir} lacks ${missing.join(', ')}`);
  process.exit(1);
}
mkdirSync(targetDir, { recursive: true });

const stale = [];
for (const name of files) {
  const domain = name.slice(0, -'.json'.length);
  const source = readFileSync(resolve(sourceDir, name), 'utf8');
  const bad = Object.keys(JSON.parse(source)).filter((id) => !id.startsWith(`${domain}.`) || id.split('.').length < 3);
  if (bad.length) {
    console.error(`gen-messages: ${name}: ids must be ${domain}.<id>.<field> (UX_SPEC 9.4): ${bad.slice(0, 3).join(', ')}`);
    process.exit(1);
  }
  const target = resolve(targetDir, name);
  if (existsSync(target) && readFileSync(target, 'utf8') === source) continue;
  stale.push(name);
  if (!check) copyFileSync(resolve(sourceDir, name), target);
}
const extra = readdirSync(targetDir).filter((name) => name.endsWith('.json') && !files.includes(name));
if (extra.length) {
  console.error(`gen-messages: apps/web/messages has files with no source in ligandry/messages: ${extra.join(', ')}`);
  process.exit(1);
}
if (check) {
  if (stale.length) {
    console.error(`gen-messages: apps/web/messages is stale (${stale.join(', ')}); run npm run gen:messages`);
    process.exit(1);
  }
  console.log(`gen-messages: apps/web/messages is current (${files.length} files)`);
} else {
  console.log(`gen-messages: ${stale.length ? `copied ${stale.join(', ')}` : 'nothing to copy'} (${files.length} files in ${targetDir})`);
}
