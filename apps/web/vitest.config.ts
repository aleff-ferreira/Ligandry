// Vitest reads the `test` block of vite.config.ts; this file exists so `vitest` can be pointed at it explicitly
// (and so the config is discoverable, UX_SPEC 10.2).
import viteConfig from './vite.config.ts';

export default viteConfig;
