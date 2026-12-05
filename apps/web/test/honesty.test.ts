// The static half of the honesty suite (UX_SPEC 13.2). HT02 scans the source for the patterns that may appear in one
// module only; HT16 checks the catalogue against the font and against the ids the code asks for. Both are the Unit
// layer of 13.1, so they run in milliseconds on every commit. The browser halves are HT13 and HT14 in e2e/specs.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import forbidden from './lint-fixtures/forbidden.json';

const web = resolve(__dirname, '..');
const src = resolve(web, 'src');
const messagesDir = resolve(web, 'messages');
const galleryDir = resolve(web, 'gallery');

function walk(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === 'node_modules' || entry === 'generated') continue;
      out.push(...walk(path, exts));
    } else if (exts.includes(extname(path))) out.push(path);
  }
  return out;
}

const code = [...walk(src, ['.ts', '.tsx']), ...walk(galleryDir, ['.ts', '.tsx'])].filter((f) => !f.endsWith('routeTree.gen.ts'));
const read = (file: string) => readFileSync(file, 'utf8');
const rel = (file: string) => relative(web, file);

describe('HT02: the patterns that live in one module only', () => {
  it('has no converter flag anywhere in the source (U4)', () => {
    for (const file of code) {
      const text = read(file);
      for (const flag of forbidden.converter_flags) {
        // The flags are assembled from parts in the two places that must name them (the lint rule and its fixture).
        expect(text.includes(flag), `${rel(file)} contains a converter flag`).toBe(false);
      }
    }
  });

  it('never names the previous interface (MD19, 1.3)', () => {
    for (const file of code) {
      expect(read(file).includes(forbidden.previous_interface), `${rel(file)} names the previous interface`).toBe(false);
    }
  });

  it("assigns mode 'rigid' nowhere outside the acknowledgement (U3)", () => {
    for (const file of code) {
      if (file.endsWith('RigidAcknowledgement.tsx')) continue;
      const text = read(file);
      expect(/mode\s*[:=]\s*['"]rigid['"]/.test(text), `${rel(file)} chooses the rigid mode`).toBe(false);
    }
  });

  it('formats numbers only in shared/lib/format.ts (8.11)', () => {
    for (const file of code) {
      if (file.endsWith('shared/lib/format.ts')) continue;
      if (file.endsWith('shared/messages/index.ts')) continue; // Intl.PluralRules for the plural forms of 9.4
      const text = read(file);
      expect(/\.toFixed\(/.test(text), `${rel(file)} calls toFixed`).toBe(false);
      expect(/new Intl\.NumberFormat/.test(text), `${rel(file)} builds its own Intl.NumberFormat`).toBe(false);
    }
  });

  it('constructs EventSource only in shared/api/sse.ts (10.6)', () => {
    for (const file of code) {
      if (file.endsWith('shared/api/sse.ts')) continue;
      expect(/new EventSource\(/.test(read(file)), `${rel(file)} opens its own stream`).toBe(false);
    }
  });

  it('has no alert, confirm or prompt (1.5)', () => {
    for (const file of code) {
      const text = read(file).replace(/no-alert/g, '');
      expect(/(?<![.\w])(alert|confirm|prompt)\s*\(/.test(text), `${rel(file)} opens a modal alert`).toBe(false);
    }
  });

  it('writes raw colours only in the generated token file (8.14)', () => {
    for (const file of code) {
      if (file.endsWith('shared/theme/tokens.ts')) continue;
      const text = read(file);
      const hex = text.match(/#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/);
      expect(hex, `${rel(file)} writes the raw colour ${hex?.[0]}`).toBeNull();
    }
  });

  it("defaults no screen or molecule to a fixture's id (N088)", () => {
    // A page that took 'run-finished' when its route named no screen asked the server for a screen nobody chose (and the fake API has it): the id comes from the route.
    for (const file of code) {
      if (/\.test\.tsx?$/.test(file) || file.includes('/fixtures')) continue;
      expect(/\b(?:id|ligand)\s*=\s*['"](?:run-finished|benznidazole)['"]/.test(read(file)), `${rel(file)} defaults an id to a fixture's`).toBe(false);
    }
  });

  it('holds no engine limit as a literal in a comparison (L2)', () => {
    // 57 free bonds and 256 atoms are measured facts about one build: the page reads them from the engine description.
    const limits = [57, 256];
    for (const file of code) {
      const text = read(file);
      for (const limit of limits) {
        const pattern = new RegExp(`[<>]=?\\s*${limit}\\b|\\b${limit}\\s*[<>]=?`);
        expect(pattern.test(text), `${rel(file)} compares against ${limit}`).toBe(false);
      }
    }
  });
});

describe('HT16: the catalogue, the ids the code asks for, and the font', () => {
  const catalogue: Record<string, unknown> = {};
  const domains = readdirSync(messagesDir).filter((f) => f.endsWith('.json'));
  for (const file of domains) Object.assign(catalogue, JSON.parse(read(resolve(messagesDir, file))) as Record<string, unknown>);

  it('is the generated copy of the one source, split by domain (9.4)', () => {
    expect(domains.sort()).toEqual(['engines.json', 'errors.json', 'flex.json', 'install.json', 'plan.json', 'results.json', 'ui.json']);
    const source = resolve(web, '../../ligandry/messages');
    for (const file of domains) {
      expect(read(resolve(messagesDir, file)), `${file} differs from ligandry/messages/${file}; run npm run gen:messages`).toBe(read(resolve(source, file)));
    }
  });

  it('gives every id the shape domain.id.field', () => {
    for (const id of Object.keys(catalogue)) {
      expect(id.split('.').length, id).toBeGreaterThanOrEqual(3);
      expect(['ui', 'errors', 'install', 'engines', 'plan', 'flex', 'results']).toContain(id.split('.')[0]);
    }
  });

  it('has an entry for every literal copy id the source asks for', () => {
    const missing: string[] = [];
    for (const file of code) {
      for (const match of read(file).matchAll(/\bcopy\(\s*'([^']+)'/g)) {
        const id = match[1]!;
        if (!Object.prototype.hasOwnProperty.call(catalogue, id)) missing.push(`${rel(file)}: ${id}`);
      }
    }
    expect(missing, `copy ids with no catalogue entry:\n  ${missing.join('\n  ')}`).toEqual([]);
  });

  it('keeps every character of the source and the catalogue inside the shipped font (8.5)', () => {
    const cmap = JSON.parse(read(resolve(web, 'public/fonts/cmap.json'))) as Record<string, { codepoints: number[] }>;
    const sans = new Set(cmap['inter-ligandry.woff2']!.codepoints);
    const files = [...code, ...readdirSync(messagesDir).map((f) => resolve(messagesDir, f))];
    const missing = new Map<string, string>();
    for (const file of files) {
      for (const ch of read(file)) {
        const cp = ch.codePointAt(0)!;
        if (cp === 0x0a || cp === 0x0d || cp === 0x09) continue;
        if (!sans.has(cp)) missing.set(`U+${cp.toString(16).toUpperCase().padStart(4, '0')} ${ch}`, rel(file));
      }
    }
    expect([...missing.entries()].map(([ch, file]) => `${ch} in ${file}`), 'characters outside the font subset').toEqual([]);
  });

  it('prints no exclamation mark, no forbidden phrase and no emoji (1.3)', () => {
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    // An entry is a string, a plural object, or (in the engine cards) an object of such objects: flatten to strings.
    const strings = (value: unknown): string[] =>
      typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
    for (const [id, entry] of Object.entries(catalogue)) {
      for (const text of strings(entry)) {
        expect(text, id).not.toMatch(/!/);
        expect(text, id).not.toMatch(emoji);
        for (const phrase of forbidden.copy) expect(text, id).not.toContain(phrase);
      }
    }
  });
});
