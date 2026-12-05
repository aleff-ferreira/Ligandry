// Every `var(--name)` in the sources must name a custom property that exists (F240). An undefined one is not an error anywhere: the declaration it sits
// in is invalid at computed-value time, so the property falls back to its initial value (a transparent background, a black stroke) and the screen
// looks as if the data were missing. That is how the failed segment of the run page's funnel bar (`var(--danger)`, no such token) drew as empty track.
// Properties come from the stylesheets (the generated tokens, the Tailwind theme, base.css) or are set from script on an element (listed below).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../..');

/** Custom properties that script sets on an element (inline style or setProperty) and that a rule then reads without a fallback. */
const SET_FROM_SCRIPT = new Set(['ledger-cols']);

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== 'node_modules') yield* sources(path);
    } else if (['.ts', '.tsx', '.css'].includes(extname(path)) && !/\.test\.tsx?$/.test(entry) && entry !== 'routeTree.gen.ts') {
      yield path;
    }
  }
}

const files = [...sources(SRC)].map((path) => ({ path, text: readFileSync(path, 'utf8') }));

/** `--name:` in a stylesheet, `'--name':` as a style key, `setProperty('--name'`. */
const DECLARED = /(?:--([a-zA-Z][a-zA-Z0-9-]*)['"`]?\s*:|setProperty\(\s*['"`]--([a-zA-Z][a-zA-Z0-9-]*))/g;
/** `var(--name)` with no fallback: with a fallback (`var(--x, red)`) a missing property is a choice, not a bug. */
const USED = /var\(\s*--([a-zA-Z][a-zA-Z0-9-]*)\s*\)/g;

function names(pattern: RegExp, only?: (path: string) => boolean): Map<string, string> {
  const found = new Map<string, string>();
  for (const { path, text } of files) {
    if (only && !only(path)) continue;
    for (const m of text.matchAll(pattern)) {
      const name = (m[1] ?? m[2]) as string;
      if (!found.has(name)) found.set(name, path.slice(SRC.length));
    }
  }
  return found;
}

describe('custom properties', () => {
  const declared = names(DECLARED);
  const used = names(USED);

  it('finds the tokens it is meant to check against (a scan that matched nothing would pass everything)', () => {
    for (const name of ['bg-1', 'line-2', 'ink-3', 'crit', 'eng-ad', 'color-crit']) expect(declared.has(name), name).toBe(true);
    expect(used.size).toBeGreaterThan(10);
  });

  it('are all defined where a var() without a fallback reads them', () => {
    const missing = [...used].filter(([name]) => !declared.has(name) && !SET_FROM_SCRIPT.has(name)).map(([name, where]) => `--${name} (read in ${where})`);
    expect(missing).toEqual([]);
  });

  it('are not the names this code once misspelled: --danger (the token is --crit) and --surface-1 (--bg-1)', () => {
    expect(declared.has('danger')).toBe(false);
    expect(used.has('danger')).toBe(false);
    expect(used.has('surface-1')).toBe(false);
  });
});
