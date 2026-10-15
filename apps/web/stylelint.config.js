// Raw colours live only in the generated tokens.css (UX_SPEC 8.14). Everything else uses the custom properties.
export default {
  ignoreFiles: ['src/styles/tokens.css', 'node_modules/**', '../../ligandry/web/**'],
  rules: {
    'color-no-hex': true,
    'color-named': ['never', { ignore: ['inside-function'] }],
    'function-disallowed-list': ['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color'],
    'declaration-property-value-disallowed-list': {
      '/^animation/': ['/infinite/'],
    },
  },
  overrides: [
    {
      // Indeterminate indicators and live-state markers are the only things allowed to loop (8.8); they are defined in base.css.
      files: ['src/styles/base.css'],
      rules: { 'declaration-property-value-disallowed-list': null },
    },
  ],
};
