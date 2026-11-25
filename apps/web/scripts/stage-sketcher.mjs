// JSME loads its browser-specific files by their published names, relative to its bootstrap script.
import { cpSync, copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const editor = dirname(require.resolve('jsme-editor/package.json'));
const root = fileURLToPath(new URL('../', import.meta.url));
const target = join(root, 'public/vendor/jsme');
mkdirSync(target, { recursive: true });
cpSync(editor, target, { recursive: true, filter: (path) => !path.endsWith('jsme.devmode.js') });
copyFileSync(join(root, 'scripts/JSME-LICENSE.txt'), join(target, 'LICENSE.txt'));
