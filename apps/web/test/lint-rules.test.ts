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

// ---- the layering rules (UX_SPEC 10.3 rule 4 and 10.4) ------------------------------------------------------------------------
// These cases lint a file that does not exist, at a path inside a layer, with the REAL eslint.config.js (no `overrideConfig`): that is the
// configuration `npm run lint` runs. The module each fixture imports is a real one, because the plugin classifies an import only when it can
// resolve it to a file. Every import in `src` is extensionless, so until the config named an `import/resolver` the rule stayed silent on the
// whole tree (F304); a fixture that stops being reported here means the rules went dead again.
const LAYERING_RULE = /^boundaries\//;
let realLinter: ESLint | undefined;
function realConfig(): ESLint {
  realLinter ??= new ESLint({ cwd: web });
  return realLinter;
}

async function layering(file: string, source: string) {
  const filePath = resolve(web, file);
  const [result] = await realConfig().lintText(source, { filePath });
  return (result?.messages ?? []).filter((m) => LAYERING_RULE.test(m.ruleId ?? ''));
}

/** Each case is a file in one layer that imports a module of another; `says` is what the report must name. */
const CROSSINGS = [
  { name: 'a feature importing another feature', file: 'src/features/home/zz_layering_fixture.ts', source: "import * as other from '../run';\nexport const crossing = other;\n", says: /feature may not import feature/ },
  { name: 'a feature importing the app layer', file: 'src/features/home/zz_layering_fixture.ts', source: "import * as app from '../../app';\nexport const crossing = app;\n", says: /feature may not import app/ },
  { name: 'shared code importing a feature', file: 'src/shared/ui/zz_layering_fixture.ts', source: "import * as feature from '../../features/run';\nexport const crossing = feature;\n", says: /shared may not import feature/ },
  { name: 'shared code importing the app layer', file: 'src/shared/ui/zz_layering_fixture.ts', source: "import * as app from '../../app';\nexport const crossing = app;\n", says: /shared may not import app/ },
  { name: 'shared/lib importing another shared folder', file: 'src/shared/lib/zz_layering_fixture.ts', source: "import * as shared from '../ui';\nexport const crossing = shared;\n", says: /shared-lib may not import shared/ },
  { name: 'an entity importing shared code', file: 'src/entities/plan/zz_layering_fixture.ts', source: "import * as shared from '../../shared/ui';\nexport const crossing = shared;\n", says: /entities may not import shared/ },
] as const;

/** The imports the layers do allow: the table must not simply report everything now that it can resolve. */
const ALLOWED = [
  { name: 'a feature importing shared code, an entity and its own folder', file: 'src/features/home/zz_layering_fixture.ts', source: "import * as ui from '../../shared/ui';\nimport * as unit from '../../entities/units';\nimport * as own from './index';\nexport const fine = [ui, unit, own];\n" },
  { name: 'shared code importing shared code, shared/lib and an entity', file: 'src/shared/ui/zz_layering_fixture.ts', source: "import * as messages from '../messages';\nimport * as lib from '../lib';\nimport * as unit from '../../entities/units';\nexport const fine = [messages, lib, unit];\n" },
  { name: 'a route importing a feature', file: 'src/routes/zz_layering_fixture.ts', source: "import * as home from '../features/home';\nexport const fine = home;\n" },
] as const;

describe('layering rules (UX_SPEC 10.3 rule 4, 10.4): the real eslint.config.js reports an import that crosses a layer', () => {
  for (const crossing of CROSSINGS) {
    it(`reports ${crossing.name}`, { timeout: 60_000 }, async () => {
      const found = await layering(crossing.file, crossing.source);
      expect(found.length, `expected a layering report for ${crossing.name}; got none`).toBeGreaterThan(0);
      expect(found.map((m) => m.message).join('\n')).toMatch(crossing.says);
    });
  }

  for (const allowed of ALLOWED) {
    it(`accepts ${allowed.name}`, { timeout: 60_000 }, async () => {
      expect(await layering(allowed.file, allowed.source)).toEqual([]);
    });
  }
});
