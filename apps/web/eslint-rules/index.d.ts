// Types for the custom rules of UX_SPEC 10.4, so test/lint-rules.test.ts can load the plugin under `strict`.
// The rules themselves stay plain JavaScript: ESLint loads them without a build step.
import type { Rule } from 'eslint';

declare const plugin: {
  meta: { name: string; version: string };
  rules: Record<string, Rule.RuleModule>;
};
export default plugin;
