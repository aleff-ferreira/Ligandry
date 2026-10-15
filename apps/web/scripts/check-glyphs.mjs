#!/usr/bin/env node
// HT16 / UX_SPEC 8.5: every character in src/** (strings, JSX text, comments included) and messages/*.json must be in
// the cmap of the shipped font subset. The cmap comes from public/fonts/cmap.json, written by build-fonts.py from the
// subset it produced; the sha256 recorded there must match the woff2 on disk, so a stale cmap.json fails too.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cmapPath = resolve(root, 'public/fonts/cmap.json');
const cmap = JSON.parse(readFileSync(cmapPath, 'utf8'));

let failures = 0;
const fail = (m) => { failures++; console.error('FAIL ' + m); };

for (const [name, info] of Object.entries(cmap)) {
  const bytes = readFileSync(resolve(root, 'public/fonts', name));
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== info.sha256) fail(`${name}: sha256 on disk differs from cmap.json (rebuild with npm run fonts)`);
}
const sans = new Set(cmap['inter-ligandry.woff2'].codepoints);
const mono = new Set(cmap['mono-ligandry-regular.woff2'].codepoints);

// Characters that never reach the page: control characters, newline, tab; the sans subset must carry everything else.
const skip = (cp) => cp === 0x0a || cp === 0x0d || cp === 0x09;

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === 'routeTree.gen.ts') continue;
      yield* walk(p);
    } else if (['.ts', '.tsx', '.css', '.json', '.html'].includes(extname(p))) yield p;
  }
}
const files = [...walk(resolve(root, 'src')), ...walk(resolve(root, 'messages')), ...walk(resolve(root, 'gallery'))];
const seen = new Map();
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (skip(cp)) continue;
    if (!sans.has(cp)) {
      const key = `U+${cp.toString(16).toUpperCase().padStart(4, '0')} (${ch})`;
      if (!seen.has(key)) seen.set(key, file.replace(root + '/', ''));
    }
  }
}
for (const [key, file] of seen) fail(`${key} is not in the Inter subset; first seen in ${file}`);

// Characters the catalogue prints in mono (seeds, hashes, commands) are ASCII plus the mono set; report the mono gap for information.
const monoGap = [...sans].filter((cp) => !mono.has(cp)).length;
if (failures) {
  console.error(`check-glyphs: ${failures} failure(s) over ${files.length} files`);
  process.exit(1);
}
console.log(`check-glyphs: ${files.length} files, every character is in the Inter subset (${sans.size} code points; mono carries ${mono.size}, ${monoGap} sans-only)`);
