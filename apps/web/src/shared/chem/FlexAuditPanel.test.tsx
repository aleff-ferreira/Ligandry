// FlexAuditPanel (UX_SPEC 5.6): the five tabs of the per-molecule drawer. The golden molecules are the contract: benznidazole
// 5, muscone 14 with TORSDOF 0, the 15-mer 62 over the limit, and a rigid-converter PDBQT that raises RIGID_BODY.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FlexAuditPanel } from './FlexAuditPanel';
import { golden, peptideWhatIf } from './fixtures';
import type { WhatIf } from './types';

const GOLDEN = golden();

const panel = (props: Partial<React.ComponentProps<typeof FlexAuditPanel>> & Pick<React.ComponentProps<typeof FlexAuditPanel>, 'audit'>) =>
  render(<FlexAuditPanel bands={GOLDEN.bands} limitInfo={GOLDEN.limitInfo} {...props} />);

const header = () => document.querySelector('[data-audit-header]') as HTMLElement;

describe('FlexAuditPanel', () => {
  it('prints the golden benznidazole: 5 free bonds, RDKit 5, wrote 5, +1.49 for 5 x 0.2983', () => {
    panel({ audit: GOLDEN.benznidazole });
    expect(within(header()).getByText('5 free bonds')).toBeTruthy();
    const counts = header().querySelector('[data-audit-counts-line]')!.textContent!;
    expect(counts).toContain('RDKit counts');
    expect(counts).toContain('Ligandry wrote');
    expect(counts).toContain('the engine will confirm it after the run');
    const penalty = header().querySelector('[data-audit-penalty]')!.textContent!;
    expect(penalty).toContain('AutoDock adds');
    expect(penalty).toContain('+1.49');
    expect(penalty).toContain('5 × 0.2983');
  });

  it('shows what the engines confirmed after a run, and which one does not report', () => {
    panel({ audit: GOLDEN.benznidazoleAfterRun });
    const line = header().querySelector('[data-audit-counts-line]')!.textContent!;
    expect(line).toContain('AutoDock-GPU the engine confirmed');
    expect(line).toContain('GNINA does not report this');
  });

  it('counts 14 for muscone, not the 0 of Meeko\'s TORSDOF line, and says why (HT05, I9)', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.muscone });
    expect(within(header()).getByText('14 free bonds')).toBeTruthy();
    expect(header().querySelector('[data-audit-penalty]')!.textContent).toContain('+4.18');
    expect(screen.getByText('TORSDOF_MISMATCH')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Counts' }));
    expect(screen.getByText("Meeko's own TORSDOF line says 0; the engine uses the 14 BRANCH lines, so 14 is what is docked and charged for.")).toBeTruthy();
  });

  it('splits the written count by class on the Counts tab and adds the budget bar for a peptide', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.peptide15mer });
    await user.click(screen.getByRole('tab', { name: 'Counts' }));
    expect(screen.getByText('Skeleton bonds')).toBeTruthy();
    expect(screen.getByText('OH, NH or SH hydrogens', { selector: 'th' })).toBeTruthy();
    expect(document.querySelector('[data-budget-bar]')).not.toBeNull();
  });

  it('draws no budget bar when the listed bonds do not add up to the server count (U1)', async () => {
    const user = userEvent.setup();
    panel({ audit: { ...GOLDEN.peptide15mer, bonds: GOLDEN.peptide15mer.bonds.slice(0, 20) } });
    await user.click(screen.getByRole('tab', { name: 'Counts' }));
    expect(document.querySelector('[data-budget-bar]')).toBeNull();
  });

  it('keeps a heads-up flag after "I understand": in the panel, with the sentence that says it stays (U5, HT07)', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.peptide15mer });
    const card = document.querySelector('[data-flag="HIGH_TORSIONS"]') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: /^I understand/ }));
    expect(document.querySelector('[data-flag="HIGH_TORSIONS"]')).not.toBeNull();
    expect(within(card).getByText('Understood. The flag stays in the ledger, the badge and the export.')).toBeTruthy();
    expect(card.getAttribute('data-understood')).toBe('true');
  });

  it('sends a blocking flag to its Decision and offers no way to dismiss it', async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn();
    panel({ audit: GOLDEN.peptide15mer, onDecide });
    const card = document.querySelector('[data-flag="OVER_LIMIT"]') as HTMLElement;
    expect(within(card).queryByRole('button', { name: /understand/i })).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'Decide under Needs you' }));
    expect(onDecide).toHaveBeenCalledWith('dec-over-limit');
  });

  it('states the RIGID_BODY block and the unaudited file for a supplied PDBQT, and has nothing to draw (HT03)', () => {
    panel({ audit: GOLDEN.suppliedRigid });
    expect(document.querySelector('[data-flag="RIGID_BODY"][data-severity="block"]')).not.toBeNull();
    expect(screen.getByText(/This molecule has 5 bonds that could twist, but its prepared file lets none of them move\./)).toBeTruthy();
    expect(document.querySelector('[data-flag="SUPPLIED_FILE_UNAUDITED"][data-severity="warn"]')).not.toBeNull();
    expect(screen.getByText('RDKit has no structure to count')).toBeTruthy();
    expect(screen.getByText('No drawing: this file came prepared, so there is no structure to draw.')).toBeTruthy();
  });

  it('is read-only on a finished screen: no change, no Decide, no GNINA switch (U13)', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.muscone, readOnly: true, canFreezeBond: true, onDecide: () => undefined, onUsePdbqtForGnina: () => undefined });
    expect(screen.queryByRole('button', { name: /Decide under Needs you/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Keep fixed/ })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Engines' }));
    expect(screen.queryByRole('button', { name: 'Use the prepared PDBQT for GNINA' })).toBeNull();
  });

  it('prints each limit with its source and date, and the molecule against it (U12)', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.benznidazole });
    await user.click(screen.getByRole('tab', { name: 'Engines' }));
    const adg = document.querySelector('[data-engine-row="autodock-gpu"]') as HTMLElement;
    expect(within(adg).getByText(/probed on this computer/)).toBeTruthy();
    expect(within(adg).getByText(/Limits checked/)).toBeTruthy();
    expect(within(adg).getByText('AutoDock-GPU reads the prepared PDBQT.')).toBeTruthy();
    const gn = document.querySelector('[data-engine-row="gnina"]') as HTMLElement;
    expect(within(gn).getByText(/GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate\./)).toBeTruthy();
    expect(within(gn).getByText('estimated: GNINA does not report this')).toBeTruthy();
    expect(within(gn).getAllByText('No limit is known for this engine.')).toHaveLength(3);
  });

  it('lets GNINA read the prepared PDBQT with one click, and opens the assistant for an engine the molecule is over', async () => {
    const user = userEvent.setup();
    const onUsePdbqtForGnina = vi.fn();
    const onOpenAssistant = vi.fn();
    panel({ audit: GOLDEN.peptide15mer, onUsePdbqtForGnina, onOpenAssistant });
    await user.click(screen.getByRole('tab', { name: 'Engines' }));
    await user.click(screen.getByRole('button', { name: 'Use the prepared PDBQT for GNINA' }));
    expect(onUsePdbqtForGnina).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Freeze bonds so they fit' }));
    expect(onOpenAssistant).toHaveBeenCalledWith('autodock-gpu');
  });

  it('names the engine\'s own words for a change it makes (GNINA keeps the ring fixed)', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.muscone });
    await user.click(screen.getByRole('tab', { name: 'Engines' }));
    const gn = document.querySelector('[data-engine-row="gnina"]') as HTMLElement;
    expect(within(gn).getByText('honoured with change')).toBeTruthy();
    expect(within(gn).getByText('GNINA keeps this 15-atom ring fixed and cannot read the glue atoms.')).toBeTruthy();
  });

  it('shows the head of the torsion tree on request, the BRANCH lines marked', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.benznidazole });
    await user.click(screen.getByRole('tab', { name: 'File' }));
    expect(document.querySelector('[data-file-head]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show me the actual file' }));
    expect(document.querySelectorAll('[data-file-head] [data-branch]').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-file-hash]')!.textContent).toBe(GOLDEN.benznidazole.file.sha256);
  });

  it('says the state of the starting shape in the server\'s words and that other shapes are not sampled', async () => {
    const user = userEvent.setup();
    panel({ audit: GOLDEN.benznidazole });
    await user.click(screen.getByRole('tab', { name: 'Starting shape' }));
    expect(screen.getByText('Starting shape: ETKDGv3 seed 42, MMFF94.')).toBeTruthy();
    expect(screen.getByText('Other shapes are not sampled.')).toBeTruthy();
  });

  it('asks the server what a change would do before it is applied, and shows the answer in one line', async () => {
    const whatIf = vi.fn(async (): Promise<WhatIf> => ({ ...peptideWhatIf([]), before: { ...GOLDEN.benznidazole.counts, free: 5 }, after: { ...GOLDEN.benznidazole.counts, free: 6 }, delta_free: 1, penalty_delta_kcal: 0.3, bonds_affected: [{ a: 2, b: 12, atoms: 'C2-N12', from: 'frozen', to: 'free', reason: 'amide' }], fits: { 'autodock-gpu': { before: true, after: true, free_after: 6, max: GOLDEN.limits.max_torsions } } }));
    panel({ audit: GOLDEN.benznidazole, whatIf });
    await waitFor(() => expect(screen.getByText('Let amides rotate: 5 to 6 free bonds, search harder, +0.3 kcal/mol term')).toBeTruthy());
    expect(whatIf).toHaveBeenCalledWith({ changes: { amides: 'flexible' } });
    // The preview outlines the bonds that would change in the drawing; nothing is applied.
    fireEvent.click(screen.getByRole('button', { name: 'Show these bonds in the drawing' }));
    expect(document.querySelector('[data-role="outline"]')).not.toBeNull();
  });

  it('says it when a what-if cannot be worked out, instead of leaving a blank', async () => {
    panel({ audit: GOLDEN.benznidazole, whatIf: vi.fn(async () => { throw new Error('no worker'); }) });
    expect(await screen.findByText('The effect could not be worked out: no worker')).toBeTruthy();
  });

  it('shows the molecule that failed to prepare as failed with the worker\'s reason, never a count (FX-12)', () => {
    const failed = { ...GOLDEN.benznidazole, prep: { ...GOLDEN.benznidazole.prep, ok: false, error: 'RDKit could not embed this molecule' }, flags: [{ code: 'PREP_FAILED' as const, severity: 'fail' as const, engine: null, text: 'This molecule could not be prepared: RDKit could not embed this molecule. It was not docked, rather than docked with a hidden change.', values: {}, decision_id: null }] };
    panel({ audit: failed });
    expect(document.querySelector('[data-prep-failed]')!.textContent).toContain('RDKit could not embed this molecule');
    expect(document.querySelector('[data-flag="PREP_FAILED"][data-severity="fail"]')).not.toBeNull();
    expect(screen.getByText('Fix the structure, or leave it out')).toBeTruthy();
  });
});
