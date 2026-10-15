#!/usr/bin/env node
// Asserts the measured contrast table of UX_SPEC 8.2 against tokens/tokens.json (WCAG relative luminance).
// Exit 1 on any regression. Expected values are the spec's, rounded to two decimals; tolerance 0.02.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrast } from './color-math.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tokens = JSON.parse(readFileSync(resolve(root, 'tokens/tokens.json'), 'utf8'));
const SURFACES = ['bg-canvas', 'bg-1', 'bg-2', 'bg-3'];

// The table of 8.2: token -> { dark: [canvas, bg-1, bg-2, bg-3], light: [...] }
const EXPECTED = {
  'ink-1': { dark: [16.21, 15.32, 14.26, 12.82], light: [16.04, 17.35, 16.6, 15.18] },
  'ink-2': { dark: [9.94, 9.4, 8.74, 7.86], light: [7.46, 8.07, 7.73, 7.06] },
  'ink-3': { dark: [6.52, 6.16, 5.73, 5.16], light: [5.47, 5.92, 5.67, 5.18] },
  'ok-text': { dark: [8.23, 7.78, 7.23, 6.51], light: [6.73, 7.28, 6.97, 6.37] },
  'warn-text': { dark: [10.46, 9.89, 9.2, 8.28], light: [6.18, 6.68, 6.4, 5.85] },
  'serious-text': { dark: [7.28, 6.88, 6.4, 5.76], light: [5.35, 5.78, 5.53, 5.06] },
  'crit-text': { dark: [6.38, 6.04, 5.62, 5.05], light: [5.84, 6.32, 6.04, 5.53] },
  'line-input': { dark: [null, 3.79, 3.53, 3.17], light: [null, 3.64, 3.48, 3.18] },
};
const EXPECTED_MARKS_ON_BG1 = {
  dark: { ok: 5.41, warn: 9.89, serious: 6.88, crit: 3.78 },
  light: { ok: 3.24, warn: 1.77, serious: 2.55, crit: 4.64 },
};
const TOLERANCE = 0.02;

let failures = 0;
const fail = (msg) => { failures++; console.error('FAIL ' + msg); };
const fmt = (n) => n.toFixed(2);

for (const theme of ['dark', 'light']) {
  const c = tokens.color[theme];
  for (const [token, byTheme] of Object.entries(EXPECTED)) {
    byTheme[theme].forEach((expected, i) => {
      if (expected === null) return;
      const surface = SURFACES[i];
      const got = contrast(c[token], c[surface]);
      if (Math.abs(got - expected) > TOLERANCE) fail(`${theme} ${token} on ${surface}: ${fmt(got)} (spec ${fmt(expected)})`);
    });
  }
  for (const [mark, expected] of Object.entries(EXPECTED_MARKS_ON_BG1[theme])) {
    const got = contrast(c[mark], c['bg-1']);
    if (Math.abs(got - expected) > TOLERANCE) fail(`${theme} mark ${mark} on bg-1: ${fmt(got)} (spec ${fmt(expected)})`);
  }
  // The rules that follow from the table (8.2 rules 1 to 3, 9.1): text at least 5.0:1 on every surface,
  // control borders at least 3.17:1, focus at least 12.8:1, engine marks 3:1 on bg-1 and bg-2.
  for (const token of ['ink-1', 'ink-2', 'ink-3', 'ok-text', 'warn-text', 'serious-text', 'crit-text']) {
    for (const surface of SURFACES) {
      const got = contrast(c[token], c[surface]);
      if (got < 5.0) fail(`${theme} text ${token} on ${surface} is ${fmt(got)}, below 5.0:1`);
    }
  }
  for (const surface of SURFACES.slice(1)) {
    const got = contrast(c['line-input'], c[surface]);
    if (got < 3.17) fail(`${theme} line-input on ${surface} is ${fmt(got)}, below 3.17:1`);
  }
  for (const surface of SURFACES) {
    const got = contrast(c.focus, c[surface]);
    if (got < 12.8) fail(`${theme} focus on ${surface} is ${fmt(got)}, below 12.8:1`);
  }
  for (const eng of ['eng-ad', 'eng-gn', 'eng-vg', 'eng-b2', 'eng-db']) {
    for (const surface of ['bg-1', 'bg-2']) {
      const got = contrast(c[eng], c[surface]);
      if (got < 3.0) fail(`${theme} ${eng} on ${surface} is ${fmt(got)}, below 3:1`);
    }
  }
  if (theme === 'dark') {
    for (const mark of ['ok', 'warn', 'serious', 'crit']) {
      for (const surface of ['bg-1', 'bg-2']) {
        const got = contrast(c[mark], c[surface]);
        if (got < 3.0) fail(`dark mark ${mark} on ${surface} is ${fmt(got)}, below 3:1`);
      }
    }
  }
}

if (failures) {
  console.error(`check-contrast: ${failures} failure(s)`);
  process.exit(1);
}
console.log('check-contrast: every ratio of UX_SPEC 8.2 holds (tolerance 0.02); text >= 5.0, borders >= 3.17, focus >= 12.8, engine marks >= 3.0 on bg-1 and bg-2');
