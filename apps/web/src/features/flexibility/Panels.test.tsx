// The smaller panels (UX_SPEC 5.5, 4.5): the sampled-audit text and its radio with no preselection, the fixed `Not sampled`
// panel, and the Chemistry panel.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Plan } from '../../shared/api';
import type { SelectedEngine } from './model';
import { ChemistryPanel, NotSampled, SampledAudit } from './Panels';

const plan = (over: Record<string, unknown> = {}) => ({ notices: [], molecules: { drawn_neutral: 0, protonation_note: '' }, flexibility: { audit: { audited: 500, of: 16212, seed: 7, method: 'stratified_sample', status: 'sampled', remaining_policy: null } }, ...over }) as unknown as Plan;
const engines: SelectedEngine[] = [{ id: 'autodock-gpu', name: 'AutoDock-GPU', limits: { max_torsions: 12 } as never, readsFile: 'pdbqt', protein: null }];

describe('SampledAudit', () => {
  it('says how much was checked, in the final copy of 4.6', () => {
    render(<SampledAudit plan={plan()} engines={engines} value={null} onChange={vi.fn()} />);
    expect(screen.getByText('We checked a stratified sample of 500 of 16,212 molecules (seed 7). The rest are checked as they are prepared.')).toBeTruthy();
    expect(screen.getByText("Molecules that turn out to exceed AutoDock-GPU's limit of 12 free bonds:")).toBeTruthy();
  });

  it('offers the two answers a screen carries out with none preselected, and says Start stays blocked until one is chosen (MD9, L5)', () => {
    const onChange = vi.fn();
    render(<SampledAudit plan={plan()} engines={engines} value={null} onChange={onChange} />);
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(2);
    expect(screen.getByRole('radio', { name: /skip them and list them/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /pause/i })).toBeNull();                      // no screen waits for a Decision (F257)
    expect(radios.every((r) => r.getAttribute('aria-checked') !== 'true' && r.getAttribute('data-state') !== 'checked')).toBe(true);
    expect(screen.getByText('Start stays blocked until you choose.')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /fail them visibly/ }));
    expect(onChange).toHaveBeenCalledWith('fail_visibly');
  });

  it('U13 holds the two answers with the reason shown beside each, and changes nothing', () => {
    const onChange = vi.fn();
    render(<SampledAudit plan={plan()} engines={engines} value="skip_and_list" onChange={onChange} disabledReason="Read-only now that the screen exists." />);
    const radios = screen.getAllByRole('radio');
    expect(radios.every((r) => r.hasAttribute('disabled'))).toBe(true);
    expect(screen.getAllByText('Read-only now that the screen exists.')).toHaveLength(2);
    fireEvent.click(radios[1] as HTMLElement);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the saved choice and drops the warning', () => {
    render(<SampledAudit plan={plan()} engines={engines} value="skip_and_list" onChange={vi.fn()} />);
    expect(screen.getByRole('radio', { name: /skip them and list them/ }).getAttribute('data-state')).toBe('checked');
    expect(screen.queryByText('Start stays blocked until you choose.')).toBeNull();
  });
});

describe('NotSampled', () => {
  it('is the final copy of 5.5, always shown, with no control to close or fold it', () => {
    render(<NotSampled />);
    expect(screen.getByText(/^What these engines do not explore\. One starting shape per molecule\./)).toBeTruthy();
    expect(screen.getByText(/Docking is random: the same molecule can move about 1 kcal\/mol between seeds at 20 runs, and up to 2\.3 was measured for a 26-bond peptide\.$/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('details')).toBeNull();
  });
});

describe('ChemistryPanel', () => {
  it('says the four things of 4.5 in the final copy, and takes the server\'s own notice for the elements and the charges', () => {
    const notices = [
      { code: 'X-LIG-PROTONATION', title: '3 molecules have an acid or amine drawn neutral. They will be docked neutral.' },
      { code: 'X-LIG-ATOMTYPE', title: 'Extra maps are built for F, Cl found in your molecules.' },
    ];
    render(<ChemistryPanel plan={plan({ notices })} />);
    expect(screen.getByText('Ring shapes, cis or trans amides and stereochemistry stay as they are in the starting shape. Ligandry makes one starting shape per molecule.')).toBeTruthy();
    expect(screen.getByText('Docking keeps the charge specified for each molecule in the selected set.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Review ligand states at assay pH' })).toBeTruthy();
    expect(screen.getByText('3 molecules have an acid or amine drawn neutral. They will be docked neutral.')).toBeTruthy();
    expect(screen.getByText('Extra maps are built for F, Cl found in your molecules.')).toBeTruthy();
  });

  it('shows no charge model: neither the Plan nor the options carry one', () => {
    render(<ChemistryPanel plan={plan()} />);
    expect(screen.queryByText(/Gasteiger/)).toBeNull();
  });
});
