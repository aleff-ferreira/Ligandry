// Every Playwright spec belongs to a config that CI runs (F311). The installer matrix (`e2e/install`: 48 host states and five journeys, UX_SPEC 13.4)
// has a config of its own, because the main one's `testDir` is `e2e/specs`; no script and no workflow step ran it, so its expectations could rot
// unseen, and two of them had. This reads the workflows, expands the `npm run` scripts they call down to the `playwright test` commands, takes
// the `testDir` of the config each one uses, and fails for a spec that lies under none of them.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = resolve(__dirname, '..');
const workflows = resolve(web, '../../.github/workflows');
const scripts = (JSON.parse(readFileSync(resolve(web, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;

/** The shell text of every `run:` step of a workflow: a one-line command, or the lines of a block scalar. A comment is not a command. */
function runSteps(text: string): string[] {
  const lines = text.split('\n');
  const steps: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const found = /^(\s*)(-\s+)?run:\s*(.*)$/.exec(lines[i]!);
    if (!found) continue;
    const keyColumn = found[1]!.length + (found[2] ? found[2].length : 0);
    const rest = found[3]!.replace(/\s+#.*$/, '').trim();
    if (/^[|>][+-]?$/.test(rest)) {
      const block: string[] = [];
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === '' || /^\s*/.exec(lines[i + 1]!)![0].length > keyColumn)) {
        i += 1;
        block.push(lines[i]!.trim());
      }
      steps.push(block.join('\n'));
    } else {
      steps.push(rest);
    }
  }
  return steps;
}

/** Every elementary command `command` runs, an `npm run <script>` replaced by the commands of that script (and so on down). */
function expand(command: string, table: Record<string, string> = scripts, seen: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const part of command.split(/&&|\|\||;|\n/)) {
    const piece = part.trim();
    const run = /^npm run ([\w:.-]+)/.exec(piece);
    if (run) {
      const name = run[1]!;
      if (!seen.has(name) && table[name] !== undefined) out.push(...expand(table[name]!, table, new Set([...seen, name])));
    } else if (piece) {
      out.push(piece);
    }
  }
  return out;
}

/** The config (relative to apps/web) each `playwright test` command uses: the one after `-c` or `--config`, else the default. */
function playwrightConfigs(commands: string[]): string[] {
  return commands
    .filter((command) => /\bplaywright test\b/.test(command))
    .map((command) => /(?:^|\s)(?:-c|--config)(?:\s+|=)(\S+)/.exec(command)?.[1] ?? 'playwright.config.ts');
}

function testDirOf(config: string): string {
  const file = resolve(web, config);
  const text = readFileSync(file, 'utf8');
  const literal = /testDir:\s*['"]([^'"]+)['"]/.exec(text);
  if (literal) return resolve(dirname(file), literal[1]!);
  if (/testDir:\s*import\.meta\.dirname/.test(text)) return dirname(file);
  throw new Error(`cannot read the testDir of ${config}: teach test/e2e-coverage.test.ts the syntax it uses`);
}

function specsUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = resolve(dir, name);
    if (name === 'node_modules') return [];
    return statSync(path).isDirectory() ? specsUnder(path) : /\.(spec|test)\.[cm]?[jt]sx?$/.test(name) ? [path] : [];
  });
}

describe('the helpers that read the workflows', () => {
  it('finds a one-line run, a block run and a run behind a dash, and not a comment', () => {
    const text = [
      'jobs:',
      '  a:',
      '    steps:',
      '      # - run: npm run commented',
      '      - run: npm run one   # a trailing comment',
      '      - name: block',
      '        run: |',
      '          first line',
      '',
      '          second line',
      '      - run: |',
      '          from a dash',
      '      - uses: actions/checkout@v4',
    ].join('\n');
    expect(runSteps(text)).toEqual(['npm run one', 'first line\n\nsecond line', 'from a dash']);
  });

  it('expands npm scripts down to the playwright commands, once each', () => {
    const table = { all: 'npm run a && npm run b', a: 'playwright test --project=mock', b: 'playwright test -c e2e/x/playwright.config.ts && npm run all', c: 'vitest run' };
    expect(expand('npm run all', table)).toEqual(['playwright test --project=mock', 'playwright test -c e2e/x/playwright.config.ts']);
    expect(expand('npm ci', table)).toEqual(['npm ci']);
  });

  it('reads the config of a playwright command', () => {
    expect(playwrightConfigs(['playwright test --project=mock', 'playwright test -c e2e/install/playwright.config.ts --project=mock', 'playwright test --config=e2e/y.ts', 'vitest run'])).toEqual([
      'playwright.config.ts',
      'e2e/install/playwright.config.ts',
      'e2e/y.ts',
    ]);
  });
});

describe('every Playwright spec belongs to a config that a workflow runs (F311)', () => {
  const commands = readdirSync(workflows)
    .filter((name) => /\.ya?ml$/.test(name))
    .flatMap((name) => runSteps(readFileSync(resolve(workflows, name), 'utf8')))
    .flatMap((step) => expand(step));
  const dirs = [...new Set(playwrightConfigs(commands).filter((config) => existsSync(resolve(web, config))).map(testDirOf))];
  const specs = specsUnder(resolve(web, 'e2e'));

  it('runs the installer matrix as well as the main suite', () => {
    const run = dirs.map((dir) => relative(web, dir).split(sep).join('/'));
    expect(run).toContain('e2e/specs');
    expect(run).toContain('e2e/install');
  });

  it('leaves no spec outside what is run', () => {
    expect(specs.length).toBeGreaterThan(50);
    const orphans = specs.filter((spec) => !dirs.some((dir) => spec.startsWith(dir + sep))).map((spec) => relative(web, spec));
    expect(orphans, `these specs are run by no workflow step: ${orphans.join(', ')}`).toEqual([]);
  });
});
