// "I understand" marks (UX_SPEC 5.7, U5) are kept per molecule and per flag. A molecule's name is the person's own and may hold any character,
// the separator `|` included: the marks of `a|b` must never read as marks of `a` (F178).
import { describe, expect, it } from 'vitest';
import { forLigand, keysForLigand, understoodKey } from './understood';

describe('understood marks', () => {
  it('gives a molecule its own marks, in the form the audit panel keeps them', () => {
    const all = new Set([understoodKey('peptide-15mer', 'HIGH_TORSIONS:'), understoodKey('muscone', 'OVER_LIMIT:autodock-gpu')]);
    expect([...forLigand(all, 'peptide-15mer')]).toEqual(['HIGH_TORSIONS:']);
    expect([...forLigand(all, 'muscone')]).toEqual(['OVER_LIMIT:autodock-gpu']);
    expect(forLigand(all, 'nobody').size).toBe(0);
  });

  it('F178 never reads the marks of `a|b` as marks of `a`', () => {
    const all = new Set([understoodKey('a|b', 'ENGINE_DISAGREES:autodock-gpu'), understoodKey('a', 'HIGH_TORSIONS:')]);
    expect([...forLigand(all, 'a')]).toEqual(['HIGH_TORSIONS:']);
    expect([...forLigand(all, 'a|b')]).toEqual(['ENGINE_DISAGREES:autodock-gpu']);
    expect(keysForLigand(all, 'a')).toEqual(['a|HIGH_TORSIONS:']);
    expect(keysForLigand(all, 'a|b')).toEqual(['a|b|ENGINE_DISAGREES:autodock-gpu']);
  });

  it('F178 reads the marks of a name that ends with the separator, or holds several', () => {
    const all = new Set([understoodKey('x|', 'FROZEN_MOVED:gnina'), understoodKey('x|y|z', 'RIGID_BODY:'), understoodKey('x', 'RIGID_BODY:')]);
    expect([...forLigand(all, 'x|')]).toEqual(['FROZEN_MOVED:gnina']);
    expect([...forLigand(all, 'x|y|z')]).toEqual(['RIGID_BODY:']);
    expect([...forLigand(all, 'x')]).toEqual(['RIGID_BODY:']);
    expect(forLigand(all, 'x|y').size).toBe(0);
  });

  it('ignores a stored entry that is not a mark', () => {
    const all = new Set(['no separator', understoodKey('a', 'HIGH_TORSIONS:')]);
    expect([...forLigand(all, 'a')]).toEqual(['HIGH_TORSIONS:']);
    expect(keysForLigand(all, 'no separator')).toEqual([]);
  });
});
