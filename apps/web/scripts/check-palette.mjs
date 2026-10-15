#!/usr/bin/env node
// Re-implements the data-visualisation palette validator's thresholds (UX_SPEC 8.3, 8.14) over the five engine hues:
// OKLCH lightness band, chroma floor, all-pairs colour-blind separation (Machado protan and deutan, OKLab dE x100 >= 8),
// all-pairs normal-vision floor (>= 15), and 3:1 contrast against bg-1 and bg-2 in both themes. Fails on a regression.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrast, deltaE, oklch } from './color-math.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tokens = JSON.parse(readFileSync(resolve(root, 'tokens/tokens.json'), 'utf8'));

const BAND = { light: [0.43, 0.77], dark: [0.48, 0.67] };
const CHROMA_FLOOR = 0.1;
const CVD_TARGET = 8.0;
const NORMAL_FLOOR = 15.0;
const CONTRAST_MIN = 3.0;

const ids = Object.keys(tokens.engines);
let failures = 0;
const fail = (m) => { failures++; console.error('FAIL ' + m); };

for (const theme of ['dark', 'light']) {
  const palette = ids.map((id) => tokens.engines[id][theme]);
  const [lo, hi] = BAND[theme];
  for (const hex of palette) {
    const [L, C] = oklch(hex);
    if (L < lo || L > hi) fail(`${theme} ${hex}: lightness ${L.toFixed(3)} outside ${lo}-${hi}`);
    if (C < CHROMA_FLOOR) fail(`${theme} ${hex}: chroma ${C.toFixed(3)} below ${CHROMA_FLOOR}`);
  }
  const pairs = [];
  for (let i = 0; i < palette.length; i++) for (let j = i + 1; j < palette.length; j++) pairs.push([i, j]);
  let worstCvd = Infinity, worstCvdPair = '';
  let worstTri = Infinity;
  for (const [i, j] of pairs) {
    for (const kind of ['protan', 'deutan']) {
      const d = deltaE(palette[i], palette[j], kind);
      if (d < worstCvd) { worstCvd = d; worstCvdPair = `${palette[j]} vs ${palette[i]} (${kind})`; }
    }
    worstTri = Math.min(worstTri, deltaE(palette[i], palette[j], 'tritan'));
  }
  let worstNormal = Infinity, worstNormalPair = '';
  for (const [i, j] of pairs) {
    const d = deltaE(palette[i], palette[j]);
    if (d < worstNormal) { worstNormal = d; worstNormalPair = `${palette[j]} vs ${palette[i]}`; }
  }
  if (worstCvd < CVD_TARGET) fail(`${theme}: worst colour-blind pair ${worstCvdPair} dE ${worstCvd.toFixed(1)} below ${CVD_TARGET}`);
  if (worstNormal < NORMAL_FLOOR) fail(`${theme}: worst normal-vision pair ${worstNormalPair} dE ${worstNormal.toFixed(1)} below ${NORMAL_FLOOR}`);
  const surfaces = theme === 'dark' ? ['bg-1', 'bg-2'] : ['bg-1', 'bg-2', 'bg-3'];
  for (const s of surfaces) {
    for (const hex of palette) {
      const r = contrast(hex, tokens.color[theme][s]);
      if (r < CONTRAST_MIN) fail(`${theme} ${hex} on ${s}: ${r.toFixed(2)} below ${CONTRAST_MIN}:1`);
    }
  }
  // dark bg-3 is a documented warn (8.3): engine marks never sit directly on bg-3; the chip carries its own bg-2.
  const onBg3 = palette.map((hex) => [hex, contrast(hex, tokens.color.dark['bg-3']).toFixed(2)]);
  console.log(
    `${theme}: all-pairs colour-blind worst ${worstCvd.toFixed(1)} (${worstCvdPair}; tritan ${worstTri.toFixed(1)}), ` +
      `normal-vision worst ${worstNormal.toFixed(1)} (${worstNormalPair}), lightness and chroma in band, >= 3:1 on ${surfaces.join(', ')}` +
      (theme === 'dark' ? `; on bg-3 (warn only): ${onBg3.map(([h, r]) => `${h} ${r}`).join(', ')}` : ''),
  );
}
if (failures) {
  console.error(`check-palette: ${failures} failure(s)`);
  process.exit(1);
}
console.log('check-palette: the five engine hues pass all-pairs in both themes');
