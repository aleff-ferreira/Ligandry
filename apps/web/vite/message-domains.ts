// Attaches the message catalogue's lazy domains to the modules that use them (UX_SPEC 9.2 budget, 9.4 catalogue).
//
// The first paint must not carry words it cannot show: the shell budget is 260 KB of gzipped JavaScript and the whole
// catalogue is about a quarter of that. `ui` and `errors` stay in the shell (src/shared/messages/index.ts); the other
// domains belong to screens that load later, so each is a module of its own (src/shared/messages/domains/<domain>.ts)
// that registers its words when imported. Nobody imports them by hand: this plugin reads each source module and, when
// it finds an id of a lazy domain, appends the import. Rollup then places each domain in the chunks of the routes that
// use it. A domain that two routes use becomes one shared chunk.
//
// A module "uses" a domain when it contains
//   - a string that starts with the domain and a dot ('plan.review.title', `flex.${code}.text`), or
//   - copyCode('plan', ...), or
//   - the comment `@copy-domains: plan flex`, for a module that reads ids it did not write (the server's).
// `@copy-domains: none` says the opposite: the module's strings only look like ids (event type names such as
// 'install.started'), so nothing is attached. The shell's own modules must stay free of lazy domains; the size
// budget in .size-limit.mjs is what notices when one does not.
//
// A domain is a whole file of the catalogue (plan: 27 KB gzipped), and a page that loads it loads every word of it. A
// small shared part that needs a few words of a big domain says which part with `@copy-sections: plan.notice`: the
// sections are the ids that share their first two words (`plan.notice.count` is in the `notice` section of `plan`), and
// the module then gets a module of just those words (a virtual module, built here from messages/<domain>.json) instead
// of the whole domain. The declaration replaces the automatic one for that domain, so the module must read nothing else
// of it: test/message-domains.test.ts checks every declaring module against its own ids, and the build fails on a
// section with no words.
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

/** The same list as LAZY_DOMAINS in src/shared/messages/index.ts; test/message-domains.test.ts keeps them equal. */
export const LAZY_DOMAINS = ['install', 'engines', 'plan', 'flex', 'results'] as const;
export type LazyDomain = (typeof LAZY_DOMAINS)[number];

const names = LAZY_DOMAINS.join('|');
const ID_LITERAL = new RegExp(`['"\`](${names})\\.`, 'g');
const CODE_CALL = new RegExp(`\\bcopyCode\\(\\s*['"\`](${names})['"\`]`, 'g');
const MARKER = /@copy-domains:[ \t]*([a-z][a-z \t,]*)/g;
const SECTION_MARKER = /@copy-sections:[ \t]*([a-z][A-Za-z0-9_.\- \t,]*)/g;

/**
 * The sections of a domain that only the modules that declare them carry. The whole-domain module (`<domain>.json?whole`, which the domain's own module imports)
 * leaves them out, so a page that reads the domain by its other words does not download them: the CABS-flex, estimate, approval and hosted pages are a quarter of
 * the `results` domain, and the score pages never show any of it. test/message-domains.test.ts checks that every module that reads one of these declares it.
 */
export const SECTION_ONLY: Partial<Record<LazyDomain, readonly string[]>> = {
  results: ['approval', 'cabs', 'estimate', 'motion', 'operator', 'submissions'],
};

/** The section an id belongs to: its first two words after the domain, as `@copy-sections` names it (`results.cabs.title` is in `cabs`). */
export const sectionOfId = (id: string): string => id.split('.')[1] ?? '';

/** The entries of a domain without the sections only declaring modules carry. */
export function wholeDomain(entries: Record<string, unknown>, domain: string): Record<string, unknown> {
  const omitted = new Set<string>((SECTION_ONLY as Record<string, readonly string[] | undefined>)[domain] ?? []);
  return Object.fromEntries(Object.entries(entries).filter(([id]) => !omitted.has(sectionOfId(id))));
}

/** The id the domain's own module imports to get its whole catalogue: `messages/results.json?whole`. */
const WHOLE_DOMAIN = /[\\/]messages[\\/]([a-z]+)\.json\?whole$/;

/** The prefix of the virtual modules that register one section of a domain: `virtual:ligandry-messages/plan/notice`. */
export const SECTION_PREFIX = 'virtual:ligandry-messages/';

/** The sections a module reads, by domain, as it declared them. */
export type DeclaredSections = Partial<Record<LazyDomain, string[]>>;

/** The lazy domains a module's source mentions, in catalogue order. */
export function lazyDomainsUsedBy(code: string): LazyDomain[] {
  const found = new Set<string>();
  for (const match of code.matchAll(ID_LITERAL)) found.add(match[1] as string);
  for (const match of code.matchAll(CODE_CALL)) found.add(match[1] as string);
  for (const match of code.matchAll(MARKER)) for (const word of (match[1] as string).split(/[ \t,]+/)) if (word) found.add(word);
  if (found.has('none')) return [];
  return LAZY_DOMAINS.filter((name) => found.has(name));
}

/** The domains a module names itself with `@copy-domains` (not the ones its ids imply), `none` included. */
export function domainsNamedBy(code: string): string[] {
  const named = new Set<string>();
  for (const match of code.matchAll(MARKER)) for (const word of (match[1] as string).split(/[ \t,]+/)) if (word) named.add(word);
  return [...named];
}

/** The sections a module declares with `@copy-sections: plan.notice plan.updating`, by domain. */
export function declaredSectionsOf(code: string): DeclaredSections {
  const declared: DeclaredSections = {};
  for (const match of code.matchAll(SECTION_MARKER)) {
    for (const word of (match[1] as string).split(/[ \t,]+/)) {
      const dot = word.indexOf('.');
      const domain = word.slice(0, dot);
      const section = word.slice(dot + 1);
      if (dot > 0 && section && (LAZY_DOMAINS as readonly string[]).includes(domain)) {
        const list = (declared[domain as LazyDomain] ??= []);
        if (!list.includes(section)) list.push(section);
      }
    }
  }
  return declared;
}

/** The registration imports to append to the module at `file`, as source text. */
export function domainImports(file: string, domainsDir: string, used: readonly LazyDomain[]): string {
  return used
    .map((name) => {
      let spec = relative(dirname(file), resolve(domainsDir, name)).split(sep).join('/');
      if (!spec.startsWith('.')) spec = `./${spec}`;
      return `import '${spec}';`;
    })
    .join('\n');
}

/** The imports of the virtual modules of the declared sections, in catalogue order. */
export function sectionImports(declared: DeclaredSections): string {
  return LAZY_DOMAINS.flatMap((domain) => [...(declared[domain] ?? [])].sort().map((section) => `import '${SECTION_PREFIX}${domain}/${section}';`)).join('\n');
}

/** The source of the virtual module of one section: it registers only the entries of the catalogue whose ids start with `domain.section.`. */
export function sectionModule(entries: Record<string, unknown>, domain: string, section: string, loader: string): string {
  const prefix = `${domain}.${section}.`;
  const picked = Object.fromEntries(Object.entries(entries).filter(([id]) => id.startsWith(prefix)));
  if (Object.keys(picked).length === 0) throw new Error(`message-domains: the ${domain} catalogue has no id that starts with ${prefix} (a @copy-sections declaration names it)`);
  return `import { registerMessages } from ${JSON.stringify(loader)};\nregisterMessages(${JSON.stringify(picked)});\n`;
}

export function messageDomains(root: string): Plugin {
  const domainsDir = resolve(root, 'src/shared/messages/domains');
  const loaderDir = resolve(root, 'src/shared/messages') + sep;
  const loader = resolve(loaderDir, 'index.ts').split(sep).join('/');
  const virtualPrefix = `\0${SECTION_PREFIX}`;
  return {
    name: 'ligandry-message-domains',
    enforce: 'pre',
    resolveId(source) {
      return source.startsWith(SECTION_PREFIX) ? `\0${source}` : null;
    },
    load(id) {
      const whole = WHOLE_DOMAIN.exec(id);
      if (whole) {
        const path = resolve(root, 'messages', `${whole[1]}.json`);
        this.addWatchFile(path);
        return { code: `export default ${JSON.stringify(wholeDomain(JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>, whole[1] as string))};\n`, map: null };
      }
      if (!id.startsWith(virtualPrefix)) return null;
      const [domain = '', section = ''] = id.slice(virtualPrefix.length).split('/');
      const path = resolve(root, 'messages', `${domain}.json`);
      this.addWatchFile(path);
      return { code: sectionModule(JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>, domain, section, loader), map: null };
    },
    transform(code, id) {
      const file = id.split('?')[0] ?? id;
      if (!/\.(tsx?|jsx?)$/.test(file) || file.includes(`${sep}node_modules${sep}`)) return null;
      if (!file.startsWith(root + sep) || file.startsWith(loaderDir)) return null;
      for (const outside of ['e2e', 'scripts', 'vite']) if (file.startsWith(resolve(root, outside) + sep)) return null;
      const declared = declaredSectionsOf(code);
      const named = domainsNamedBy(code);
      if (named.includes('none')) return null;
      for (const domain of Object.keys(declared)) {
        if (named.includes(domain)) this.error(`${file}: @copy-sections and @copy-domains both name ${domain}; name the sections or the whole domain`);
      }
      const whole = lazyDomainsUsedBy(code).filter((name) => !declared[name]);
      const sections = sectionImports(declared);
      if (whole.length === 0 && sections === '') return null;
      // Appended, not prepended: the module's own lines keep their numbers. Imports are hoisted, so the domains are
      // registered before the module's body runs.
      return { code: `${code}\n${[domainImports(file, domainsDir, whole), sections].filter(Boolean).join('\n')}\n`, map: null };
    },
  };
}
