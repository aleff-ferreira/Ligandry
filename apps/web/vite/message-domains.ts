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
// budget in .size-limit.json is what notices when one does not.
import { dirname, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

/** The same list as LAZY_DOMAINS in src/shared/messages/index.ts; test/message-domains.test.ts keeps them equal. */
export const LAZY_DOMAINS = ['install', 'engines', 'plan', 'flex', 'results'] as const;
type LazyDomain = (typeof LAZY_DOMAINS)[number];

const names = LAZY_DOMAINS.join('|');
const ID_LITERAL = new RegExp(`['"\`](${names})\\.`, 'g');
const CODE_CALL = new RegExp(`\\bcopyCode\\(\\s*['"\`](${names})['"\`]`, 'g');
const MARKER = /@copy-domains:[ \t]*([a-z][a-z \t,]*)/g;

/** The lazy domains a module's source mentions, in catalogue order. */
export function lazyDomainsUsedBy(code: string): LazyDomain[] {
  const found = new Set<string>();
  for (const match of code.matchAll(ID_LITERAL)) found.add(match[1] as string);
  for (const match of code.matchAll(CODE_CALL)) found.add(match[1] as string);
  for (const match of code.matchAll(MARKER)) for (const word of (match[1] as string).split(/[ \t,]+/)) if (word) found.add(word);
  if (found.has('none')) return [];
  return LAZY_DOMAINS.filter((name) => found.has(name));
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

export function messageDomains(root: string): Plugin {
  const domainsDir = resolve(root, 'src/shared/messages/domains');
  const loaderDir = resolve(root, 'src/shared/messages') + sep;
  return {
    name: 'ligandry-message-domains',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0] ?? id;
      if (!/\.(tsx?|jsx?)$/.test(file) || file.includes(`${sep}node_modules${sep}`)) return null;
      if (!file.startsWith(root + sep) || file.startsWith(loaderDir)) return null;
      for (const outside of ['e2e', 'scripts', 'vite']) if (file.startsWith(resolve(root, outside) + sep)) return null;
      const used = lazyDomainsUsedBy(code);
      if (used.length === 0) return null;
      // Appended, not prepended: the module's own lines keep their numbers. Imports are hoisted, so the domains are
      // registered before the module's body runs.
      return { code: `${code}\n${domainImports(file, domainsDir, used)}\n`, map: null };
    },
  };
}
