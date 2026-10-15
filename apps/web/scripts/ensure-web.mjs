#!/usr/bin/env node
// Copies the committed placeholder into ligandry/web/ when no real build exists, so the Python tests run without Node
// (UX_SPEC 10.9). `ligandry serve` refuses to serve the placeholder (it carries <meta name="ligandry-placeholder">).
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDir = resolve(root, '../../ligandry/web');
const index = resolve(webDir, 'index.html');
const placeholder = resolve(root, 'placeholder/index.html');

mkdirSync(webDir, { recursive: true });
if (existsSync(index) && !readFileSync(index, 'utf8').includes('name="ligandry-placeholder"')) {
  console.log('ensure-web: a built interface is present in ligandry/web; nothing to do');
} else {
  copyFileSync(placeholder, index);
  console.log('ensure-web: no build found, placed the placeholder page in ligandry/web/index.html');
}
