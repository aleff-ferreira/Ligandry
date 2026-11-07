// Unit tests for NEW.TARGET model and report (UX_SPEC 4.1: AC-NEW.TARGET-01..05, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReceptorDoc } from '../../../shared/api';
import { unexplainedDisabledControls } from '../../../shared/plan';
import { TooltipProvider } from '../../../shared/ui';
import { TargetReport } from './TargetReport';
import { normalizeReceptor } from './model';

const COFACTOR_DOC = {
  id: 'tgt-cofactor',
  name: 'cofactor_fixture.pdb',
  filename: 'cofactor_fixture.pdb',
  format: 'pdb',
  sha256: 'c0fac70r00000000000000000000000000000000000000000000000000000000',
  atoms: 3184,
  heavy_atoms: 3184,
  hydrogens: 0,
  hydrogens_state: 'absent',
  models: 1,
  model_chosen: 1,
  chains: [{ id: 'A', residues: 212, keep: true, kind: 'protein', gaps: [{ after: 210, before: 219, missing: 8 }] }],
  altlocs: [],
  waters: { count: 112, choice: 'remove' },
  hetero: [
    { key: 'GOL', resname: 'GOL', count: 3, atoms: 18, category: 'additive', role_label: 'glycerol', default: 'remove', choice: 'remove', per_engine: [] },
    { key: 'FAD', resname: 'FAD', count: 2, atoms: 106, category: 'cofactor', role_label: 'flavin adenine dinucleotide', default: null, choice: null, per_engine: [] },
    { key: 'NDP', resname: 'NDP', count: 2, atoms: 96, category: 'cofactor', role_label: 'NADPH', default: null, choice: null, per_engine: [] },
  ],
  nonstandard_residues: [],
  disulfides: [{ a: 'A:52', b: 'A:57' }],
  ph: 7.4,
  ph_used: true,
  histidines: [],
  prepared: null,
} as unknown as ReceptorDoc;

describe('NEW.TARGET TargetReport', () => {
  it('AC-NEW.TARGET-01..03 & AC-NEW-04: defaults waters and additives to Remove, keeps FAD/NDP unanswered with no default, shows protein-rigid line, and leaves zero unexplained disabled controls', () => {
    const normalized = normalizeReceptor(COFACTOR_DOC);
    expect(normalized.waterChoice).toBe('remove');
    expect(normalized.additives[0]?.choice).toBe('remove');
    expect(normalized.otherHetero.map((h) => [h.resname, h.choice])).toEqual([
      ['FAD', null],
      ['NDP', null],
    ]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <TargetReport
            receptor={normalized}
            onPatchChoices={vi.fn()}
            onPrepare={vi.fn()}
            preparing={false}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/112 waters are removed/)).toBeTruthy();
    expect(screen.getByText(/glycerol \(GOL\) ×3/)).toBeTruthy();
    expect(screen.getAllByText(/Needs your choice: Keep or Remove/)).toHaveLength(2);
    expect(screen.getByText(/The protein is held still/)).toBeTruthy();
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });
});
