// The hosted workstation's code is in the hosted build and in no other: a local program has no submissions, no operator's page and no call to the gateway's endpoints in its bundle
// (vite.config.ts replaces src/features/hosted by an empty module there). Two real builds into folders of their own, read for the strings only that code carries.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const folders: string[] = [];

async function bundle(hosted: boolean): Promise<string> {
  const out = mkdtempSync(join(tmpdir(), hosted ? 'ligandry-hosted-' : 'ligandry-local-'));
  folders.push(out);
  const before = { flag: process.env.VITE_LIGANDRY_HOSTED, out: process.env.LIGANDRY_WEB_OUT };
  if (hosted) process.env.VITE_LIGANDRY_HOSTED = '1';
  else delete process.env.VITE_LIGANDRY_HOSTED;
  process.env.LIGANDRY_WEB_OUT = out;
  try {
    await build({ root, configFile: resolve(root, 'vite.config.ts'), mode: 'production', logLevel: 'silent' });
  } finally {
    if (before.flag === undefined) delete process.env.VITE_LIGANDRY_HOSTED;
    else process.env.VITE_LIGANDRY_HOSTED = before.flag;
    if (before.out === undefined) delete process.env.LIGANDRY_WEB_OUT;
    else process.env.LIGANDRY_WEB_OUT = before.out;
  }
  const assets = join(out, 'assets');
  return readdirSync(assets)
    .filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(join(assets, f), 'utf8'))
    .join('\n');
}

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const ONLY_HOSTED = ['/api/hosted/session', '/api/operator/overview', '/api/operator/submissions', '/api/submissions', 'data-review-card', 'data-submissions-page'];

describe('what each build carries of the hosted workstation', () => {
  it('has none of it in a local build', async () => {
    const code = await bundle(false);
    for (const needle of ONLY_HOSTED) expect(code.includes(needle), `${needle} is in a local build`).toBe(false);
  }, 120_000);

  it('has the pages and the gateway client in the hosted build', async () => {
    const code = await bundle(true);
    for (const needle of ONLY_HOSTED) expect(code.includes(needle), `${needle} is missing from the hosted build`).toBe(true);
  }, 120_000);
});
