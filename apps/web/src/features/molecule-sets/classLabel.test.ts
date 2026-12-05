// The list and the page of a molecule set showed the stored word of its class (`small_molecule`).
import { describe, expect, it } from 'vitest';
import { moleculeClassLabel } from './classLabel';

describe('moleculeClassLabel', () => {
  it('names the three classes of a molecule set in words', () => {
    expect(moleculeClassLabel('small_molecule')).toBe('Small molecules');
    expect(moleculeClassLabel('peptide')).toBe('Peptides');
    expect(moleculeClassLabel('pre_prepared')).toBe('Prepared files (PDBQT)');
  });

  it('shows a class the server adds later as it came, never hides it', () => {
    expect(moleculeClassLabel('macrocycle')).toBe('macrocycle');
  });
});
