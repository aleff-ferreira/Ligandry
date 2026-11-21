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
  'ink-1': { dark: [16.86, 16.01, 14.82, 13.34], light: [14.84, 16.66, 15.67, 13.92] },
  'ink-2': { dark: [10.54, 10, 9.26, 8.33], light: [7.61, 8.54, 8.04, 7.14] },
  'ink-3': { dark: [7.05, 6.7, 6.2, 5.58], light: [5.5, 6.17, 5.8, 5.16] },
  'ok-text': { dark: [8.37, 7.94, 7.35, 6.62], light: [6.33, 7.11, 6.69, 5.94] },
  'warn-text': { dark: [10.64, 10.1, 9.35, 8.42], light: [5.81, 6.52, 6.14, 5.45] },
  'serious-text': { dark: [7.4, 7.03, 6.5, 5.85], light: [5.58, 6.27, 5.9, 5.24] },
  'crit-text': { dark: [6.49, 6.17, 5.71, 5.14], light: [5.49, 6.16, 5.8, 5.15] },
  'line-input': { dark: [null, 4.16, 3.85, 3.47], light: [null, 4.38, 4.12, 3.66] },
};
const EXPECTED_MARKS_ON_BG1 = {
  dark: { ok: 5.53, warn: 10.1, serious: 7.03, crit: 3.86 },
  light: { ok: 3.16, warn: 1.73, serious: 2.49, crit: 4.53 },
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
