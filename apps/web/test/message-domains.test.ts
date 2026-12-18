// The lazy catalogue domains (vite/message-domains.ts, src/shared/messages/domains): which modules mention which domain,
// what the plugin appends, that its list is the loader's list, and that the first paint stays free of them. The sections
// a small part declares instead of a whole domain are checked here too, against the module's own ids.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAZY_DOMAINS as LOADER_LAZY, CATALOGUE_DOMAINS } from '../src/shared/messages';
import { LAZY_DOMAINS, SECTION_ONLY, SECTION_PREFIX, declaredSectionsOf, domainImports, lazyDomainsUsedBy, messageDomains, sectionImports, sectionModule, sectionOfId, wholeDomain } from '../vite/message-domains';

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

describe('the sections a small part declares instead of a whole domain', () => {
  const file = join(root, 'src/shared/notices/Example.tsx');
  const ctx = { error: (message: string): never => { throw new Error(message); }, addWatchFile: () => undefined };
  const plugin = messageDomains(root);
  const transform = plugin.transform as unknown as (this: typeof ctx, code: string, id: string) => { code: string } | null;
  const load = plugin.load as unknown as (this: typeof ctx, id: string) => { code: string } | null;
  const appended = (code: string): string => transform.call(ctx, code, file)?.code.slice(code.length) ?? '';

  it('reads the declaration, by domain, whatever the explanation after it says', () => {
    expect(declaredSectionsOf('// @copy-sections: plan.notice plan.updating   (e.g. its words)\nconst x = 1;')).toEqual({ plan: ['notice', 'updating'] });
    expect(declaredSectionsOf('// @copy-sections: results.molecule, flex.rules\n// @copy-sections: plan.notice')).toEqual({ results: ['molecule'], flex: ['rules'], plan: ['notice'] });
    expect(declaredSectionsOf("copy('plan.notice.count'); // @copy-sections: ui.glossary plan nonsense.x")).toEqual({});
  });

  it('imports one virtual module per section, in catalogue order', () => {
    expect(sectionImports({ plan: ['updating', 'notice'], engines: ['card'] })).toBe(
      `import '${SECTION_PREFIX}engines/card';\nimport '${SECTION_PREFIX}plan/notice';\nimport '${SECTION_PREFIX}plan/updating';`,
    );
    expect(sectionImports({})).toBe('');
  });

  it('replaces the whole domain for the domain it names and keeps the whole domain of the others', () => {
    const code = "// @copy-sections: plan.notice\ncopy('plan.notice.count'); copy('flex.page.title');";
    expect(appended(code)).toBe(`\nimport '../messages/domains/flex';\nimport '${SECTION_PREFIX}plan/notice';\n`);
    expect(appended(code)).not.toContain('domains/plan');
  });

  it('does nothing for a module that says none, and refuses a module that names a domain both ways', () => {
    expect(transform.call(ctx, "// @copy-domains: none\n// @copy-sections: plan.notice\nconst t = 'plan.notice.count';", file)).toBeNull();
    expect(() => transform.call(ctx, '// @copy-domains: plan\n// @copy-sections: plan.notice\n', file)).toThrow(/both name plan/);
  });

  it('builds the module of a section from the catalogue: its words and no others', () => {
    const built = load.call(ctx, `\0${SECTION_PREFIX}plan/notice`)?.code ?? '';
    expect(built).toContain('registerMessages(');
    expect(built).toContain('"plan.notice.count"');
    expect(built).not.toContain('"plan.review.title"');
    const registered = JSON.parse(built.slice(built.indexOf('registerMessages(') + 'registerMessages('.length, built.lastIndexOf(');'))) as Record<string, unknown>;
    expect(Object.keys(registered).length).toBeGreaterThan(0);
    for (const id of Object.keys(registered)) expect(id.startsWith('plan.notice.')).toBe(true);
    expect(load.call(ctx, 'src/main.tsx')).toBeNull();
  });

  it('fails the build for a section that has no words', () => {
    expect(() => sectionModule({ 'plan.notice.count': 'x' }, 'plan', 'nothing', '/loader.ts')).toThrow(/no id that starts with plan\.nothing\./);
  });

  // The declaration replaces the automatic one, so the module must read nothing else of that domain: not another section,
  // not a dynamic id, not the whole domain. Every module that declares sections is held to its own words here.
  describe('every module that declares sections reads only those', () => {
    const catalogue = (domain: string): string[] => Object.keys(JSON.parse(readFileSync(join(root, 'messages', `${domain}.json`), 'utf8')) as Record<string, unknown>);
    const declaring = sources(join(root, 'src'))
      .map((path) => ({ path: path.slice(root.length + 1), code: readFileSync(path, 'utf8') }))
      .filter((m) => Object.keys(declaredSectionsOf(m.code)).length > 0 && !m.path.startsWith('src/shared/messages/'));

    it('checks all section consumers, including plan changes', () => {
      expect(declaring.map((m) => m.path).sort()).toEqual([
        'src/features/cabs/CabsNewPage.tsx',
        'src/features/cabs/CabsStudioPage.tsx',
        'src/features/cabs/CabsStudyPage.tsx',
        'src/features/cabs/InputSection.tsx',
        'src/features/cabs/InstallCard.tsx',
        'src/features/cabs/ResultTabs.tsx',
        'src/features/cabs/ReviewPanel.tsx',
        'src/features/cabs/RunningView.tsx',
        'src/features/cabs/SamplingSection.tsx',
        'src/features/cabs/StudiesList.tsx',
        'src/features/cabs/StudyViewer.tsx',
        'src/features/cabs/model.ts',
        'src/features/hosted/OperatorPage.tsx',
        'src/features/hosted/SubmissionsPage.tsx',
        'src/features/targets/MotionCard.tsx',
        'src/shared/approval/ComputePlacement.tsx',
        'src/shared/approval/SentForApproval.tsx',
        'src/shared/approval/state.ts',
        'src/shared/approval/usePlacement.ts',
        'src/shared/chem/FlexHeadline.tsx',
        'src/shared/chem/PocketDiagram2D.tsx',
        'src/shared/estimate/EstimateCard.tsx',
        'src/shared/estimate/EstimateStrip.tsx',
        'src/shared/notices/NoticeRow.tsx',
        'src/shared/plan/changes.ts',
        'src/shared/study-charts/DockingLandscape.tsx',
      ]);
    });

    for (const { path, code } of declaring) {
      it(`${path}`, () => {
        const declared = declaredSectionsOf(code);
        for (const [domain, sections] of Object.entries(declared)) {
          // each declared section has words in the catalogue
          for (const section of sections ?? []) expect(catalogue(domain).some((id) => id.startsWith(`${domain}.${section}.`)), `${domain}.${section} has no words`).toBe(true);
          // every literal id of the domain is in a declared section
          const read = [...code.matchAll(new RegExp(`['"\`]${domain}\\.([A-Za-z0-9_-]+)(?=[.'"\`])`, 'g'))].map((m) => m[1] as string);
          for (const section of read) expect(sections, `${path} reads ${domain}.${section}, which it does not declare`).toContain(section);
          // and nothing reads the domain by a name that is only known at run time
          expect(code, `${path} reads ${domain} by a computed id`).not.toMatch(new RegExp(`copyCode\\(\\s*['"\`]${domain}['"\`]|['"\`]${domain}\\.\\$\\{`));
          expect(domainsOf(code), `${path} names ${domain} twice`).not.toContain(domain);
        }
      });
    }
  });
});

/** The sections that only declaring modules carry (SECTION_ONLY): the whole-domain module leaves them out, so every module that reads one has to say so. */
describe('the sections only declaring modules carry', () => {
  const catalogue = (domain: string): Record<string, unknown> => JSON.parse(readFileSync(join(root, 'messages', `${domain}.json`), 'utf8')) as Record<string, unknown>;
  const list = Object.entries(SECTION_ONLY).flatMap(([domain, sections]) => (sections ?? []).map((section) => ({ domain, section })));

  it('names sections that have words, and puts their id in the section it names', () => {
    expect(sectionOfId('results.cabs.title.x')).toBe('cabs');
    for (const { domain, section } of list) expect(Object.keys(catalogue(domain)).some((id) => id.startsWith(`${domain}.${section}.`)), `${domain}.${section} has no words`).toBe(true);
  });

  it('leaves exactly those sections out of the whole domain and keeps every other word', () => {
    const all = catalogue('results');
    const whole = wholeDomain(all, 'results');
    const omitted = new Set(SECTION_ONLY.results);
    for (const id of Object.keys(all)) expect(id in whole, id).toBe(!omitted.has(sectionOfId(id)));
    expect(Object.keys(whole).length).toBeGreaterThan(500);
    expect(wholeDomain({ 'plan.notice.count': 'x' }, 'plan')).toEqual({ 'plan.notice.count': 'x' });
  });

  it('serves the whole domain without them through `?whole`, and the others as they are', () => {
    const plugin = messageDomains(root);
    const load = plugin.load as unknown as (this: { addWatchFile: () => void }, id: string) => { code: string } | null;
    const built = load.call({ addWatchFile: () => undefined }, `${root}/messages/results.json?whole`)?.code ?? '';
    expect(built.startsWith('export default {')).toBe(true);
    expect(built).toContain('"results.chart.');
    expect(built).not.toContain('"results.cabs.');
    expect(built).not.toContain('"results.operator.');
    expect(load.call({ addWatchFile: () => undefined }, `${root}/messages/results.json`)).toBeNull();
  });

  it('is declared by every module that reads a word of one, so no page meets a missing sentence in production', () => {
    for (const path of sources(join(root, 'src')).filter((p) => !p.includes(`${join(root, 'src/shared/messages')}`))) {
      const code = readFileSync(path, 'utf8');
      const declared = declaredSectionsOf(code);
      for (const { domain, section } of list) {
        if (!new RegExp(`['"\`]${domain}\\.${section}\\.`).test(code)) continue;
        expect(declared[domain as keyof typeof declared] ?? [], `${path.slice(root.length + 1)} reads ${domain}.${section} and does not declare it (// @copy-sections: ${domain}.${section})`).toContain(section);
      }
    }
  });
});

/** The domains a module names with `@copy-domains`. */
function domainsOf(code: string): string[] {
  return [...code.matchAll(/@copy-domains:[ \t]*([a-z][a-z \t,]*)/g)].flatMap((m) => (m[1] as string).split(/[ \t,]+/)).filter(Boolean);
}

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
  it('no module of the shell side mentions a lazy domain, or a section of one', () => {
    const offenders = shell
      .flatMap((dir) => sources(join(root, dir)))
      .map((file) => {
        const code = readFileSync(file, 'utf8');
        return { file: file.slice(root.length + 1), used: [...new Set([...lazyDomainsUsedBy(code), ...Object.keys(declaredSectionsOf(code))])] };
      })
      .filter((m) => m.used.length > 0)
      .map((m) => `${m.file}: ${m.used.join(', ')}`);
    expect(offenders, `these shell modules pull a lazy catalogue domain into the first paint:\n  ${offenders.join('\n  ')}`).toEqual([]);
  });
});
