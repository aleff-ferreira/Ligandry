import { describe, expect, it } from 'vitest';
import { evaluate } from './expression';

// The tiny expression language of x-ligandry.visible_if (UX_SPEC 10.7): `heuristics == false`, `flexdist_ligand != null`.

describe('evaluate', () => {
  it('compares a field with a literal', () => {
    expect(evaluate('heuristics == false', { heuristics: false })).toBe(true);
    expect(evaluate('heuristics == false', { heuristics: true })).toBe(false);
    expect(evaluate("mode != 'hts'", { mode: 'screening' })).toBe(true);
    expect(evaluate("mode != 'hts'", { mode: 'hts' })).toBe(false);
    expect(evaluate('nrun >= 20', { nrun: 20 })).toBe(true);
    expect(evaluate('nrun < 20', { nrun: 20 })).toBe(false);
  });

  it('treats a missing field as null, so "needs a reference" reads naturally', () => {
    expect(evaluate('flexdist_ligand != null', {})).toBe(false);
    expect(evaluate('flexdist_ligand != null', { flexdist_ligand: 'file-1' })).toBe(true);
    expect(evaluate('flexdist_ligand == null', { flexdist_ligand: null })).toBe(true);
  });

  it('reads a bare field name as "is set" and supports not, and, or and parentheses', () => {
    expect(evaluate('receptor_flex', { receptor_flex: true })).toBe(true);
    expect(evaluate('receptor_flex', { receptor_flex: false })).toBe(false);
    expect(evaluate('!receptor_flex', { receptor_flex: false })).toBe(true);
    expect(evaluate('a == 1 && b == 2', { a: 1, b: 2 })).toBe(true);
    expect(evaluate('a == 1 && b == 2', { a: 1, b: 3 })).toBe(false);
    expect(evaluate('a == 1 || b == 2', { a: 0, b: 2 })).toBe(true);
    expect(evaluate('(a == 1 || b == 2) && c', { a: 1, b: 0, c: true })).toBe(true);
  });

  it('shows the field when the expression cannot be read, and when there is none (it never hides a control by mistake)', () => {
    expect(evaluate('this is ((not valid', {})).toBe(true);
    expect(evaluate('', {})).toBe(true);
    expect(evaluate(null, {})).toBe(true);
    expect(evaluate(undefined, {}, false)).toBe(false);
  });
});
