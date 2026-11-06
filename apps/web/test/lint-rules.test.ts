// Every custom lint rule of UX_SPEC 10.4 has a fixture that fails it, and this test proves the rule fires
// (milestone M0 exit criterion). The fixtures live in test/lint-fixtures, which eslint, tsc and the vitest file
// collection all skip on purpose: the files are deliberately wrong.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import ligandry from '../eslint-rules/index.js';

const web = resolve(__dirname, '..');
const fixtures = resolve(web, 'test/lint-fixtures');

/** The rules of 10.4; each name is also the fixture's file name. */
const RULES = [
  'no-magic-limits',
  'no-alert',
  'no-raw-tofixed',
  'no-direct-eventsource',
  'no-raw-hex',
  'figure-requires-provenance',
  'copy-id-exists',
  'no-rigid-assignment',
  'no-forbidden-strings',
  'no-inner-html',
  'no-deep-imports',
] as const;

function linter(rule: string): ESLint {
  return new ESLint({
    cwd: web,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.tsx'],
        plugins: { ligandry },
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' } },
        rules: { [`ligandry/${rule}`]: 'error' },
      },
    ],
  });
}

describe('custom lint rules (UX_SPEC 10.4): every rule has a failing fixture', () => {
  it('ships one fixture per rule and no fixture without a rule', () => {
    const files = readdirSync(fixtures)
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => f.replace(/\.tsx$/, ''))
      .sort();
    expect(files).toEqual([...RULES].sort());
    expect(Object.keys(ligandry.rules).sort()).toEqual([...RULES].sort());
  });

  for (const rule of RULES) {
    it(`${rule} reports its fixture`, async () => {
      const file = resolve(fixtures, `${rule}.tsx`);
      const [result] = await linter(rule).lintText(readFileSync(file, 'utf8'), { filePath: file });
      const messages = (result?.messages ?? []).filter((m) => m.ruleId === `ligandry/${rule}`);
      expect(messages.length, `expected ${rule} to report ${file}; got ${JSON.stringify(result?.messages ?? [])}`).toBeGreaterThan(0);
      for (const message of messages) expect(message.message).not.toBe('');
    });
  }
});
