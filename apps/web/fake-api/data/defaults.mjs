// GET /api/defaults (API_CONTRACT 4.25): the server's own defaults. `defaults.json` is generated from the real server's document
// (`build_document()` in ligandry/api/defaults.py) and tests/test_defaults.py fails when it drifts from it, so the fake cannot
// promise a default the server does not apply. The thread limit is the machine's, so the fake answers it from the scenario's host.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hostFixture } from './system.mjs';

const base = JSON.parse(readFileSync(fileURLToPath(new URL('./defaults.json', import.meta.url)), 'utf8'));

export function defaultsDoc(sc) {
  const host = hostFixture(sc.host).system;
  const doc = structuredClone(base);
  doc.settings['computer.cpu_thread_limit'].value = Math.max(1, host.cpu_count - 1);
  return doc;
}
