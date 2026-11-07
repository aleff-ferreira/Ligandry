// The lazy catalogue domains (vite/message-domains.ts, src/shared/messages/domains): which modules mention which domain,
// what the plugin appends, that its list is the loader's list, and that the first paint stays free of them.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAZY_DOMAINS as LOADER_LAZY, CATALOGUE_DOMAINS } from '../src/shared/messages';
import { LAZY_DOMAINS, domainImports, lazyDomainsUsedBy } from '../vite/message-domains';

const root = resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe('which lazy domains a module mentions', () => {
  it('finds an id literal, a template, and a copyCode call, in catalogue order', () => {
    expect(lazyDomainsUsedBy("copy('plan.review.title')")).toEqual(['plan']);
    expect(lazyDomainsUsedBy('copy(`flex.${code}.text`) + copy("engines.adg.card.what")')).toEqual(['engines', 'flex']);
    expect(lazyDomainsUsedBy("copyCode('install', code, 'title') && copyCode(\"results\", id, 'x')")).toEqual(['install', 'results']);
  });

  it('ignores the core domains, plain words and file names', () => {
    expect(lazyDomainsUsedBy("copy('ui.state.loading') + copyCode('errors', code, 'title')")).toEqual([]);
    expect(lazyDomainsUsedBy("const note = 'the plan is ready'; import x from './results.json'; // flex.rules")).toEqual([]);
  });

  it('takes the domains a module declares for ids it did not write, and honours none', () => {
    expect(lazyDomainsUsedBy('// @copy-domains: engines install flex   (the description names its sentences)\nconst x = 1;')).toEqual(['install', 'engines', 'flex']);
    expect(lazyDomainsUsedBy("// @copy-domains: none   (event type names)\nconst t = 'install.started'; const u = 'plan.audit.ligand';")).toEqual([]);
  });
});

describe('what the plugin appends', () => {
  const domainsDir = join(root, 'src/shared/messages/domains');
  it('is a relative import of the domain module, whatever the depth', () => {
    expect(domainImports(join(root, 'src/features/screens-new/review/ReviewPage.tsx'), domainsDir, ['plan', 'engines'])).toBe(
      "import '../../../shared/messages/domains/plan';\nimport '../../../shared/messages/domains/engines';",
    );
    expect(domainImports(join(root, 'src/shared/chem/reasons.ts'), domainsDir, ['flex'])).toBe("import '../messages/domains/flex';");
  });
});

describe('the lists agree', () => {
  it('the plugin, the loader and the catalogue files name the same lazy domains', () => {
    expect([...LAZY_DOMAINS]).toEqual([...LOADER_LAZY]);
    const files = readdirSync(resolve(root, 'messages')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();
    expect(files).toEqual([...CATALOGUE_DOMAINS].sort());
    for (const name of LAZY_DOMAINS) expect(statSync(join(root, 'src/shared/messages/domains', `${name}.ts`)).isFile()).toBe(true);
  });
});

describe('the first paint carries only ui and errors (UX_SPEC 9.2: the shell budget is 260 KB gzipped)', () => {
  // These folders are imported by the entry point, so a lazy domain mentioned here would travel with the shell and take
  // its words (up to 16 KB gzipped each) out of the routes that need them. Put the few words a shared part needs in `ui`.
  const shell = ['src/app', 'src/shared/ui', 'src/shared/shell', 'src/shared/api', 'src/shared/lib', 'src/shared/theme', 'src/entities'];
  it('no module of the shell side mentions a lazy domain', () => {
    const offenders = shell
      .flatMap((dir) => sources(join(root, dir)))
      .map((file) => ({ file: file.slice(root.length + 1), used: lazyDomainsUsedBy(readFileSync(file, 'utf8')) }))
      .filter((m) => m.used.length > 0)
      .map((m) => `${m.file}: ${m.used.join(', ')}`);
    expect(offenders, `these shell modules pull a lazy catalogue domain into the first paint:\n  ${offenders.join('\n  ')}`).toEqual([]);
  });
});
