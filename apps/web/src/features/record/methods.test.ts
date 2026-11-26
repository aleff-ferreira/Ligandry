import { describe, expect, it } from 'vitest';
import { bibtexOf, methodsNeedsChoice } from './methods';

describe('methodsNeedsChoice', () => {
  it('is true while the paragraph still holds the plan-time alternative for how the molecules were built', () => {
    expect(
      methodsNeedsChoice(
        'Molecules were prepared with Meeko 0.8.0 and RDKit 2026.09.1 (your 3D file, or ETKDGv3 seed 42 + MMFF94; flexibility: Meeko defaults).',
      ),
    ).toBe(true);
  });

  it('is false once one way is stated, for either way', () => {
    expect(methodsNeedsChoice('Molecules were prepared with Meeko and RDKit (ETKDGv3 seed 42 + MMFF94 for every molecule).')).toBe(false);
    expect(methodsNeedsChoice('Molecules were prepared with Meeko and RDKit (one 3D conformer per molecule).')).toBe(false);
    expect(methodsNeedsChoice('')).toBe(false);
  });
});

describe('bibtexOf', () => {
  it('joins the entries in order with a blank line between them and drops the empty ones', () => {
    const entries = [
      { engine: 'AutoDock-GPU', text: 'a', bibtex: '@article{a, title={A}}' },
      { engine: 'Meeko', text: 'b', bibtex: '   ' },
      { engine: 'RDKit', text: 'c', bibtex: '@misc{c, title={C}}\n' },
    ];
    expect(bibtexOf(entries)).toBe('@article{a, title={A}}\n\n@misc{c, title={C}}');
    expect(bibtexOf([])).toBe('');
  });
});
