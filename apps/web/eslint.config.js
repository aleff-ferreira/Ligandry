import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import boundaries from 'eslint-plugin-boundaries';
import globals from 'globals';
import ligandry from './eslint-rules/index.js';

// Layering (UX_SPEC 10.4): shared imports nothing from features; entities import only shared/lib; features import
// entities and shared; routes import features; features never import features (10.3 rule 4).
//
// The plugin prints deprecation warnings for this shape, and the shape stays on purpose: moving it to `policies` is not mechanical (PINS.md). The new
// `partialMatch: false` is not the old `mode: 'full'`: it matches folders, so one file can belong to several elements (`src/shared/api/errors.ts` became a
// `root`), and a first attempt made eight of the nine layering fixtures of test/lint-rules.test.ts fail. Port it with those in front of you.
const elements = [
  { type: 'routes', pattern: 'src/routes/**/*', mode: 'full' },
  { type: 'app', pattern: 'src/app/**/*', mode: 'full' },
  { type: 'feature', pattern: 'src/features/screens-new/*', mode: 'folder', capture: ['name'] },
  { type: 'feature', pattern: 'src/features/*', mode: 'folder', capture: ['name'] },
  { type: 'shared-lib', pattern: 'src/shared/lib/**/*', mode: 'full' },
  { type: 'shared', pattern: 'src/shared/*', mode: 'folder', capture: ['name'] },
  { type: 'entities', pattern: 'src/entities/**/*', mode: 'full' },
  { type: 'styles', pattern: 'src/styles/**/*', mode: 'full' },
  { type: 'generated', pattern: 'src/generated/**/*', mode: 'full' },
  { type: 'root', pattern: 'src/*', mode: 'full' },
  { type: 'gallery', pattern: 'gallery/**/*', mode: 'full' },
  { type: 'messages', pattern: 'messages/**/*', mode: 'full' },
];

export default tseslint.config(
  {
    ignores: [
      'public/vendor/**',
      'node_modules/**',
      'dist/**',
      'dist-gallery/**',
      '../../ligandry/web/**',
      'src/routeTree.gen.ts',
      'src/shared/theme/tokens.ts',
      'src/generated/**',
      'test/lint-fixtures/**',
      'playwright-report/**',
      'test-results/**',
      'public/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'gallery/**/*.{ts,tsx}'],
    ...jsxA11y.flatConfigs.recommended,
  },
  {
    files: ['src/**/*.{ts,tsx}', 'gallery/**/*.{ts,tsx}'],
    plugins: { ligandry, boundaries },
    languageOptions: { globals: { ...globals.browser, __GALLERY__: 'readonly', __APP_VERSION__: 'readonly' } },
    settings: {
      // Every import under src is extensionless ('../run'). The plugin classifies an import only when it can resolve it to a file, so
      // without a resolver `boundaries/element-types` stayed silent on the whole tree (F304); test/lint-rules.test.ts keeps it honest.
      'import/resolver': { node: { extensions: ['.ts', '.tsx', '.js', '.mjs', '.json'] } },
      'boundaries/elements': elements,
      'boundaries/include': ['src/**/*', 'gallery/**/*', 'messages/**/*'],
      'boundaries/ignore': ['**/*.test.{ts,tsx}'],
    },
    rules: {
      // A box that scrolls must be reachable by keyboard (WCAG 2.1.1; axe: scrollable-region-focusable), so a named
      // region, a <pre> and an <output> may take tabIndex 0. Nothing else that is not interactive may.
      'jsx-a11y/no-noninteractive-tabindex': ['error', { tags: ['pre', 'output'], roles: ['tabpanel', 'region'], allowExpressionValues: true }],
      'ligandry/no-magic-limits': ['error', { limits: [57, 256, 32] }],
      'ligandry/no-alert': 'error',
      'ligandry/no-raw-tofixed': 'error',
      'ligandry/no-direct-eventsource': 'error',
      'ligandry/no-raw-hex': 'error',
      'ligandry/figure-requires-provenance': 'error',
      'ligandry/copy-id-exists': 'error',
      'ligandry/no-rigid-assignment': 'error',
      'ligandry/no-forbidden-strings': 'error',
      'ligandry/no-inner-html': 'error',
      'ligandry/no-deep-imports': 'error',
      'boundaries/no-unknown-files': 'off',
      'boundaries/no-unknown': 'off',
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          message: '${file.type} may not import ${dependency.type} (UX_SPEC 10.3 rule 4 and 10.4: features never import features; shared never imports features or app).',
          rules: [
            { from: ['routes'], allow: ['feature', 'app', 'shared', 'shared-lib', 'entities', 'root', 'generated'] },
            { from: ['app'], allow: ['app', 'shared', 'shared-lib', 'entities', 'root', 'generated', 'messages'] },
            { from: ['feature'], allow: [['feature', { name: '${from.name}' }], 'shared', 'shared-lib', 'entities', 'generated'] },
            { from: ['shared'], allow: ['shared', 'shared-lib', 'entities', 'generated', 'messages'] },
            { from: ['shared-lib'], allow: ['shared-lib', 'entities', 'messages'] },
            { from: ['entities'], allow: ['entities', 'shared-lib'] },
            { from: ['root'], allow: ['app', 'root', 'shared', 'shared-lib', 'styles'] },
            { from: ['gallery'], allow: ['gallery', 'shared', 'shared-lib', 'entities', 'app', 'styles', 'root'] },
          ],
        },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      'no-restricted-globals': ['error', { name: 'alert', message: 'No modal alerts (1.5).' }],
      'no-console': ['error', { allow: ['warn', 'error', 'info'] }],
      // The page's CSP has no 'unsafe-eval'; zod probes for it on the first schema and the refused probe is logged as an error on every load unless `jitless` is
      // set first. `shared/lib/zod.ts` sets it and is the one place that imports zod.
      'no-restricted-imports': ['error', { paths: [{ name: 'zod', message: "Import `z` from the shared lib: it sets zod's `jitless` before any schema is built (the page's CSP refuses the eval zod would probe for)." }] }],
    },
  },
  { files: ['src/shared/lib/zod.ts'], rules: { 'no-restricted-imports': 'off' } },
  {
    files: ['**/*.{mjs,js}', 'e2e/**/*.ts', 'test/**/*.ts', 'scripts/**', 'fake-api/**', '*.config.ts'],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-console': 'off' },
  },
);
