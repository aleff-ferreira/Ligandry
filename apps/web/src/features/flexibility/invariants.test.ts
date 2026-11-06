// The interface rules of UX_SPEC 5.12 that are properties of everything W7 owns rather than of one component (U1, U3, U4, U12,
// U14), checked on the source itself and with the project's own lint rules, so an edit that breaks one fails here and not in
// review. The strings these rules forbid are read from the fixtures folder or assembled from parts: this file must itself pass
// the static scan of HT02.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { beforeAll, describe, expect, it } from 'vitest';
import ligandry from '../../../eslint-rules/index.js';

const web = resolve(__dirname, '../../..');
const OWNED_DIRS = ['src/features/flexibility', 'src/shared/chem', 'e2e/specs/flex'];
const OWNED_FILES = ['gallery/entries/chem.tsx'];
const CATALOGUES = [resolve(web, '../../ligandry/messages/flex.json'), resolve(web, 'messages/flex.json')];
const forbidden = JSON.parse(readFileSync(resolve(web, 'test/lint-fixtures/forbidden.json'), 'utf8')) as { copy: string[]; converter_flags: string[]; previous_interface: string };

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (['.ts', '.tsx'].includes(extname(path))) out.push(path);
  }
  return out;
}

const files = [...OWNED_DIRS.flatMap((d) => walk(resolve(web, d))), ...OWNED_FILES.map((f) => resolve(web, f))].sort();
const isTest = (f: string) => /\.(test|spec)\.tsx?$/.test(f);
const source = files.filter((f) => !isTest(f));
const text = (f: string) => readFileSync(f, 'utf8');
const rel = (f: string) => relative(web, f);
const RIGID = ['r', 'igid'].join('');
const LIMIT = String(50 + 7);

describe('W7 invariants: what the folders hold', () => {
  it('owns the files it is supposed to (a scan that finds nothing proves nothing)', () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files.some((f) => f.endsWith('src/shared/chem/RigidAcknowledgement.tsx'))).toBe(true);
    expect(files.some((f) => f.endsWith('src/features/flexibility/FlexibilityPage.tsx'))).toBe(true);
    expect(files.some((f) => f.endsWith('e2e/specs/flex/new-flex.spec.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('gallery/entries/chem.tsx'))).toBe(true);
  });

  it('U3 chooses the rigid mode in one file only: RigidAcknowledgement', () => {
    const choosing = files.filter((f) => new RegExp(`mode\\s*[:=]\\s*['"]${RIGID}['"]`).test(text(f))).map(rel);
    expect(choosing).toEqual(['src/shared/chem/RigidAcknowledgement.tsx']);
  });

  it('U4 has no converter flag, no forbidden phrase and no previous interface name in code, tests or copy', () => {
    const found: string[] = [];
    for (const f of [...files, ...CATALOGUES]) {
      const body = text(f);
      for (const needle of [...forbidden.converter_flags, ...forbidden.copy, forbidden.previous_interface]) if (body.includes(needle)) found.push(`${rel(f)} contains "${needle}"`);
    }
    expect(found).toEqual([]);
  });

  it('U1 and U12 hold no engine limit as a literal in a comparison, anywhere W7 owns', () => {
    const found: string[] = [];
    for (const f of files) {
      for (const limit of [57, 256]) {
        if (new RegExp(`[<>]=?\\s*${limit}\\b|\\b${limit}\\s*[<>]=?`).test(text(f))) found.push(`${rel(f)} compares against ${limit}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('U14 never writes the protein\'s flexibility: no code names a receptor-flexibility field or patches the target', () => {
    // The interface code only: the mock server of the specs describes a Plan, which is the server's to write.
    const found = source.filter((f) => f.includes('/src/') && /\breceptor_flex\b|\btarget\b[^\n;]{0,80}\bflexibility\b|\bflexible_side_chains\b/i.test(text(f))).map(rel);
    expect(found).toEqual([]);
  });

  it('keeps the voice of the catalogue: no exclamation mark, no emoji, in any sentence W7 wrote', () => {
    const doc = JSON.parse(text(CATALOGUES[0] as string)) as Record<string, unknown>;
    const sentences: [string, string][] = [];
    const take = (id: string, value: unknown) => {
      if (typeof value === 'string') sentences.push([id, value]);
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) take(`${id}.${k}`, v);
    };
    for (const [id, value] of Object.entries(doc)) take(id, value);
    expect(sentences.length).toBeGreaterThan(500);
    expect(sentences.filter(([, s]) => s.includes('!')).map(([id]) => id)).toEqual([]);
    expect(sentences.filter(([, s]) => /\p{Extended_Pictographic}/u.test(s)).map(([id]) => id)).toEqual([]);
  });
});

describe('W7 invariants: the project\'s own lint rules', () => {
  const RULES = ['no-magic-limits', 'no-alert', 'no-raw-tofixed', 'no-direct-eventsource', 'no-raw-hex', 'figure-requires-provenance', 'copy-id-exists', 'no-rigid-assignment', 'no-forbidden-strings', 'no-inner-html', 'no-deep-imports'] as const;
  const linter = new ESLint({
    cwd: web,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.ts', '**/*.tsx'],
        plugins: { ligandry },
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' } },
        rules: Object.fromEntries(RULES.map((r) => [`ligandry/${r}`, r === 'no-magic-limits' ? ['error', { limits: [57, 256, 32] }] : 'error'])),
      },
    ],
  });
  let results: ESLint.LintResult[] = [];

  beforeAll(async () => {
    // The pages and components are linted with every rule of 10.4; the specs are not part of the product source (eslint.config.js).
    results = await linter.lintFiles(files.filter((f) => !f.includes('/e2e/')));
  }, 120_000);

  const reports = (rule: string) => results.flatMap((r) => r.messages.filter((m) => m.ruleId === `ligandry/${rule}`).map((m) => `${rel(r.filePath)}:${m.line} ${m.message}`));

  it('parses every file', () => {
    expect(results.length).toBeGreaterThan(40);
    expect(results.flatMap((r) => r.messages.filter((m) => m.fatal).map((m) => `${rel(r.filePath)}: ${m.message}`))).toEqual([]);
  });

  for (const rule of RULES) {
    it(`${rule} reports nothing in W7's source`, () => {
      expect(reports(rule)).toEqual([]);
    });
  }

  const probe = async (code: string, path: string, rule: string) => {
    const [result] = await linter.lintText(code, { filePath: resolve(web, path) });
    return (result?.messages ?? []).filter((m) => m.ruleId === `ligandry/${rule}`);
  };

  it('U3 no-rigid-assignment still fires from inside W7\'s folders, and the one permitted module is the acknowledgement', async () => {
    const code = `export const options = { mode: '${RIGID}', freeze: [] };`;
    expect((await probe(code, 'src/features/flexibility/Probe.tsx', 'no-rigid-assignment')).length).toBeGreaterThan(0);
    expect((await probe(code, 'src/shared/chem/Probe.tsx', 'no-rigid-assignment')).length).toBeGreaterThan(0);
    expect(await probe(code, 'src/shared/chem/RigidAcknowledgement.tsx', 'no-rigid-assignment')).toEqual([]);
  });

  it('U1 and U12 no-magic-limits still fires on a limit written into a comparison or a constant', async () => {
    const code = `export const over = (freeBonds: number) => freeBonds > ${LIMIT};\nexport const maxTorsions = ${LIMIT};`;
    expect((await probe(code, 'src/features/flexibility/Probe.tsx', 'no-magic-limits')).length).toBeGreaterThanOrEqual(2);
  });

  it('U4 no-forbidden-strings still fires on a converter flag, in a string or in a comment', async () => {
    const flag = forbidden.converter_flags[0] as string;
    expect((await probe(`export const a = '${flag}';`, 'src/features/flexibility/Probe.tsx', 'no-forbidden-strings')).length).toBeGreaterThan(0);
    expect((await probe(`// run it with ${flag}\nexport const b = 1;`, 'src/features/flexibility/Probe.tsx', 'no-forbidden-strings')).length).toBeGreaterThan(0);
  });
});
