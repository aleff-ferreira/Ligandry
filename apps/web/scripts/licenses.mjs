#!/usr/bin/env node
// Generates src/generated/licenses.json from package-lock.json (production dependencies only) for Settings, About
// (UX_SPEC 10.9). `--check` verifies the committed file is current and that every licence is on the allow-list.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
const sketcher = JSON.parse(readFileSync(resolve(root, 'sketcher-release.json'), 'utf8'));
const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'OFL-1.1', 'CC0-1.0', 'Unlicense', 'MPL-2.0', 'BlueOak-1.0.0', 'Python-2.0', 'CC-BY-4.0', '(MIT OR CC0-1.0)', '(MIT AND Zlib)', 'Zlib']);

const entries = [];
for (const [path, info] of Object.entries(lock.packages)) {
  if (!path.startsWith('node_modules/') || info.dev || info.optional) continue;
  const name = path.replace(/^.*node_modules\//, '');
  let license = info.license;
  if (!license) {
    const pkgPath = resolve(root, path, 'package.json');
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'UNKNOWN';
    } else license = 'UNKNOWN';
  }
  entries.push({ name, version: info.version, license });
}
entries.push({ name: sketcher.name, version: sketcher.version, license: sketcher.license });
entries.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
// The shipped fonts (OFL 1.1) and the engines' citations are listed in About too; fonts are added here.
entries.push({ name: 'Inter (font subset)', version: '4.1.1', license: 'OFL-1.1' });
entries.push({ name: 'JetBrains Mono (font subset)', version: '1.0.6', license: 'OFL-1.1' });
entries.push({ name: 'Newsreader (font subset)', version: '5.3.0', license: 'OFL-1.1' });

const out = resolve(root, 'src/generated/licenses.json');
const json = JSON.stringify({ generated_from: 'package-lock.json', packages: entries }, null, 2) + '\n';
const bad = entries.filter((e) => !ALLOWED.has(e.license));
if (bad.length) {
  console.error('licenses: not on the allow-list:', bad.map((b) => `${b.name}@${b.version} (${b.license})`).join(', '));
  process.exit(1);
}
if (check) {
  const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (current !== json) {
    console.error('licenses: src/generated/licenses.json is out of date; run npm run gen:licenses');
    process.exit(1);
  }
  console.log(`licenses: ${entries.length} production packages, all on the allow-list, file current`);
} else {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, json);
  console.log(`licenses: wrote ${entries.length} entries to src/generated/licenses.json`);
}
