// The limits line of an engine card. A limit nobody knows is not zero: Boltz-2 has no free-bond limit (it generates the molecule), and its card said
// "Limits: 0 free bonds and 128 atoms".
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { EngineDoc } from '../../shared/api';
import { TooltipProvider } from '../../shared/ui';
import { limitsLine } from './limits';

const doc = (limits: Partial<NonNullable<EngineDoc['limits']>> | null) =>
  ({ id: 'boltz2', name: 'Boltz-2', limits: limits === null ? null : { max_torsions: null, max_atoms: null, source: 'engine_docs', evidence: 'documented', checked_at: '2026-12-05T12:00:00.000Z', ...limits } }) as unknown as EngineDoc;

function text(engine: EngineDoc): string {
  const line = limitsLine(engine);
  const { container } = render(
    <TooltipProvider>
      <p>{line}</p>
    </TooltipProvider>,
  );
  return (container.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('the limits line', () => {
  it('gives both numbers when both are known', () => {
    expect(text(doc({ max_torsions: 41, max_atoms: 200 }))).toMatch(/^Limits: 41.*free bonds.* and 200.*atoms.*, checked /);
  });

  it('does not print 0 free bonds for an engine with no free-bond limit (Boltz-2): it says none is known', () => {
    const line = text(doc({ max_torsions: null, max_atoms: 128 }));
    expect(line).toMatch(/^Limits: 128.*atoms.*; no free-bond limit is known, checked /);
    expect(line).not.toMatch(/(^|\D)0\D*free bonds/);
  });

  it('says no atom limit is known when only the free-bond limit is', () => {
    expect(text(doc({ max_torsions: 40, max_atoms: null }))).toMatch(/^Limits: 40.*free bonds.*; no atom limit is known, checked /);
  });

  it('says nothing was probed when neither is known, or there are no limits at all', () => {
    expect(text(doc({ max_torsions: null, max_atoms: null }))).toBe('Limits: not probed yet');
    expect(text(doc(null))).toBe('Limits: not probed yet');
  });
});
