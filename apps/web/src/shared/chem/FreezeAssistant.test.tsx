// FreezeAssistant (UX_SPEC 5.7): it proposes and never applies, every number comes from the what-if, backbone bonds are
// never suggested and need a warning when chosen by hand, a class that is not enough says so and offers the next one.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FreezeAssistantPanel } from './FreezeAssistant';
import { golden, peptideWhatIf } from './fixtures';
import type { WhatIf, WhatIfIn } from './types';

const GOLDEN = golden();

function setup(overrides: Partial<React.ComponentProps<typeof FreezeAssistantPanel>> = {}) {
  const whatIf = vi.fn(async (body: WhatIfIn): Promise<WhatIf> => peptideWhatIf(body.freeze ?? []));
  const onApply = vi.fn();
  const onCancel = vi.fn();
  const previewRule = vi.fn(async () => ({
    matches: { bonds: 412, molecules: 188 },
    noop_molecules: 0,
    free_delta: { total: -1316, by_molecule_min: -7, by_molecule_max: -1 },
    over_limit_change: {},
    sample: [],
    valid_smarts: true,
    error: null,
    seconds: 0.1,
  }));
  render(<FreezeAssistantPanel ligand="peptide-15mer" engine="autodock-gpu" audit={GOLDEN.peptide15mer} whatIf={whatIf} previewRule={previewRule} canFreezeBond onApply={onApply} onCancel={onCancel} {...overrides} />);
  return { whatIf, onApply, onCancel, previewRule };
}

describe('FreezeAssistant', () => {
  it('shows today\'s count against the limit, from the what-if and nowhere else', async () => {
    const { whatIf } = setup();
    const counter = await waitFor(() => {
      const c = document.querySelector('[data-assistant-counter]');
      if (!c) throw new Error('no counter yet');
      return c;
    });
    await waitFor(() => expect(within(counter as HTMLElement).getByText('does not fit yet')).toBeTruthy());
    expect(whatIf).toHaveBeenCalledWith({ changes: {} });
    expect(counter.textContent).toContain('62');
    expect(counter.textContent).toContain(String(GOLDEN.limits.max_torsions));
    expect(screen.getByRole('meter').getAttribute('aria-valuemax')).toBe(String(GOLDEN.limits.max_torsions));
  });

  it('lists the suggestions in the server\'s order and none of them is a backbone bond', async () => {
    setup();
    await screen.findByText('OH and NH hydrogens (polar-H)');
    const labels = [...document.querySelectorAll('[data-suggestion]')].map((li) => li.querySelector('.font-\\[500\\]')?.textContent);
    expect(labels).toEqual(['OH and NH hydrogens (polar-H)', 'Symmetric groups', 'Esters']);
    for (const s of peptideWhatIf([]).suggestions) expect(s.backbone).toBe(false);
  });

  it('previews without applying: the counter moves 62 to 55 / limit and says fits, and onApply is not called', async () => {
    const user = userEvent.setup();
    const { onApply, whatIf } = setup();
    await user.click(await screen.findByRole('button', { name: /^Preview OH and NH hydrogens/ }));
    await waitFor(() => expect(within(document.querySelector('[data-assistant-counter]') as HTMLElement).getByText('fits')).toBeTruthy(), { timeout: 3000 });
    const counter = document.querySelector('[data-assistant-counter]')!;
    expect(counter.textContent).toContain('62');
    expect(counter.textContent).toContain('55');
    expect(whatIf).toHaveBeenLastCalledWith({ changes: {}, freeze: [{ kind: 'named', rule: 'polar_h' }] });
    expect(onApply).not.toHaveBeenCalled();
  });

  it('applies on one click, passing the rule and the scope, and only then', async () => {
    const user = userEvent.setup();
    const { onApply } = setup();
    await user.click(await screen.findByRole('button', { name: /^Preview OH and NH hydrogens/ }));
    await waitFor(() => expect(within(document.querySelector('[data-assistant-counter]') as HTMLElement).getByText('fits')).toBeTruthy(), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'Apply to this molecule' }));
    expect(onApply).toHaveBeenCalledWith({ scope: 'ligand', rules: [{ kind: 'named', rule: 'polar_h' }], label: 'OH and NH hydrogens (polar-H)' });
  });

  it('offers the whole set only for a rule, with the match counts of the preview', async () => {
    const user = userEvent.setup();
    const { onApply, previewRule } = setup();
    await user.click(await screen.findByRole('button', { name: /^Preview OH and NH hydrogens/ }));
    await waitFor(() => expect(previewRule).toHaveBeenCalled());
    const set = await screen.findByLabelText(/Every molecule matching this rule \(412 bonds in 188 molecules\)/);
    await user.click(set);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Apply to every matching molecule' }) as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'Apply to every matching molecule' }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ scope: 'set' }));
  });

  it('disables a class that matches nothing and says why in text', async () => {
    setup();
    await screen.findByText('Symmetric groups');
    const row = document.querySelector('[data-suggestion="2"]') as HTMLElement;
    const preview = within(row).getByRole('button', { name: /Preview/ }) as HTMLButtonElement;
    expect(preview.disabled).toBe(true);
    expect(within(row).getByText('No bond of this molecule matches this class, so applying it changes nothing.')).toBeTruthy();
  });

  it('keeps Apply disabled, with its reason, until there is a proposal', async () => {
    setup();
    const apply = (await screen.findByRole('button', { name: 'Apply to this molecule' })) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getAllByText('Preview a suggestion or choose a bond first.').length).toBeGreaterThan(0);
  });

  it('says a class is not enough and offers the next one instead of reaching further', async () => {
    const user = userEvent.setup();
    const whatIf = vi.fn(async (body: WhatIfIn): Promise<WhatIf> => {
      const w = peptideWhatIf(body.freeze ?? []);
      return body.freeze?.length ? { ...w, not_enough: { engine: 'autodock-gpu', still_over_by: 3, next_class: 'Side-chain bonds that move up to 3 atoms' } } : w;
    });
    setup({ whatIf });
    await user.click(await screen.findByRole('button', { name: /^Preview OH and NH hydrogens/ }));
    expect(await screen.findByText(/alone is not enough\. 3 more are needed\./, undefined, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText('Next class to try: Side-chain bonds that move up to 3 atoms')).toBeTruthy();
  });

  it('warns before a backbone bond chosen by hand is frozen, and freezes it only on the second click', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole('button', { name: 'Peptide-15mer bonds' }).catch(() => screen.findByRole('button', { name: /Bonds of peptide-15mer/ })));
    const backbone = GOLDEN.peptide15mer.bonds.find((b) => b.backbone && b.state === 'free')!;
    fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(`Freeze ${backbone.atoms}`) }));
    const warning = await screen.findByRole('alertdialog');
    expect(within(warning).getByText("This changes the molecule's overall shape.")).toBeTruthy();
    await user.click(within(warning).getByRole('button', { name: 'Freeze it anyway' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect((screen.getByRole('checkbox', { name: new RegExp(`Freeze ${backbone.atoms}`) }) as HTMLInputElement).checked).toBe(true);
  });

  it('hides the choosing of single bonds when the hook is missing, leaving the rules', async () => {
    setup({ canFreezeBond: false });
    expect(await screen.findByText(/Freezing a single bond is not available in this version/)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('undoes and redoes a preview', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole('button', { name: /^Preview OH and NH hydrogens/ }));
    const undo = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    await user.click(undo);
    expect(screen.getByRole('button', { name: /^Preview OH and NH hydrogens/ }).getAttribute('aria-pressed')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Redo' }));
    expect(screen.getByRole('button', { name: /^Previewing OH and NH hydrogens/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('tells the person when the suggestions could not be worked out', async () => {
    setup({ whatIf: vi.fn(async () => { throw new Error('the worker is not responding'); }) });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/the worker is not responding/)).toBeTruthy();
  });
});
