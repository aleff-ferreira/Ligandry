# Lint fixtures

One file per custom ESLint rule of `eslint-rules/index.js` (UX_SPEC 10.4). Each fixture MUST fail its rule;
`test/lint-rules.test.ts` feeds every fixture to the rule it names and asserts a report. This directory is excluded from
`eslint`, `tsc` and `vitest` collection on purpose: the files are deliberately wrong.

`forbidden.json` holds the strings the catalogue test and HT02 assert the absence of, so that neither test contains them.

The layering rules (`boundaries/element-types`: features never import features, shared never imports features or the app, entities
import only entities and `shared/lib`) have no file here: a fixture can only be classified by its path, so `test/lint-rules.test.ts`
lints files that do not exist, at paths inside each layer, with the real `eslint.config.js` (not an override), and asserts the report.
