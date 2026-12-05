// The one place `zod` is imported from at run time (ESLint says so: no-restricted-imports). The page runs under a Content-Security-Policy without
// 'unsafe-eval'. Zod 4 compiles its object parsers with `new Function` when it can, and finds out whether it can by trying: the refused try is caught and the
// slower parsers are used, but a strict CSP still reports it to the console as an error on every load. `jitless` skips the try, and it has to be set before the
// first schema is built, which an import of this module guarantees for everything that imports `z` from here (a call in the entry file runs too late: the
// production build evaluates the shared chunk first). The documents parsed here are small, so the interpreted parsers cost nothing.
import { z } from 'zod';

z.config({ jitless: true });

export { z };
