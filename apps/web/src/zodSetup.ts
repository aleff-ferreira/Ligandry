// Imported first by main.tsx: it has to run before any schema is built.
import { z } from 'zod';

// The page runs under a Content-Security-Policy without 'unsafe-eval'. Zod 4 compiles its object parsers with `new Function` when it can, and finds out
// whether it can by trying. The refused try is caught and the slower parsers are used, but a strict CSP still reports it to the console as an error on
// every load. `jitless` skips the try and says what happens anyway: the documents parsed here are small, so the interpreted parsers cost nothing.
z.config({ jitless: true });
