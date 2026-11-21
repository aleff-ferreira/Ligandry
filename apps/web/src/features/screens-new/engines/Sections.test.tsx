import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { planFixtures as f, unexplainedDisabledControls } from '../../../shared/plan';
import { TooltipProvider } from '../../../shared/ui';
import type { Device } from './engineModel';
import { CombineEngines, Hardware, Repeatability } from './Sections';

// The sections of NEW.ENGINES that belong to the whole screen (UX_SPEC 4.4). Test titles name the acceptance criteria they prove.

const wrap = (ui: React.ReactElement) => render(<TooltipProvider>{ui}</TooltipProvider>);
const names = (id: string) => ({ 'autodock-gpu': 'AutoDock-GPU', gnina: 'GNINA' })[id] ?? id;

describe('Repeatability: a concrete seed that is recorded, and replicates gated by the server flag', () => {
  it('prints the seed the plan chose as a value the person can read, change and re-roll', () => {
    wrap(<Repeatability draft={f.draftDoc()} plan={f.planDoc({ engines: [f.planEngine('autodock-gpu', { seeds: [8415] })] })} patch={vi.fn()} replicatesEnabled replicatesReason={undefined} />);
    expect((screen.getByRole('textbox', { name: 'Random seed' }) as HTMLInputElement).value).toBe('8415');
    expect(screen.getByRole('button', { name: 'Re-roll' })).not.toBeNull();
  });

  it('says that a seed is being chosen while the plan has none, instead of showing an empty field', () => {
    wrap(<Repeatability draft={f.draftDoc()} plan={null} patch={vi.fn()} replicatesEnabled replicatesReason={undefined} />);
    expect(screen.getByText('Ligandry is choosing a seed for this screen.')).not.toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Random seed' })).toBeNull();
  });

  it('offers 1, 3 or 5 replicates as native radios in a group, and writes the choice to every engine in use', async () => {
    const patch = vi.fn();
    wrap(<Repeatability draft={f.draftDoc()} plan={null} patch={patch} replicatesEnabled replicatesReason={undefined} />);
    const group = screen.getByRole('group', { name: 'Replicates' });
    expect(group.tagName).toBe('FIELDSET');
    expect(within(group).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['1', '3', '5']);
    expect((within(group).getByRole('radio', { name: '1' }) as HTMLInputElement).checked).toBe(true);
    await userEvent.click(within(group).getByRole('radio', { name: '3' }));
    const change = patch.mock.calls[0]?.[0] as (draft: ReturnType<typeof f.draftDoc>) => { engines: { id: string; replicates: number }[] };
    expect(change(f.draftDoc()).engines.map((e) => [e.id, e.replicates])).toEqual([['autodock-gpu', 3], ['gnina', 3]]);
    expect(screen.getByText('3 or 5 show how much the answer moves. Costs 1 times as long.')).not.toBeNull();
  });

  it('AC-NEW-04: when the server does not offer replicates yet, the radios are disabled and the group says why, in text', () => {
    wrap(<Repeatability draft={f.draftDoc()} plan={null} patch={vi.fn()} replicatesEnabled={false} replicatesReason="Not available yet in this version." />);
    const group = screen.getByRole('group', { name: 'Replicates' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.disabled)).toEqual([true, true, true]);
    expect(within(group).getByText('Not available yet in this version.')).not.toBeNull();
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('can be reached with the keyboard alone: Tab lands on the checked replicate and the arrows move the choice', async () => {
    const patch = vi.fn();
    wrap(<Repeatability draft={f.draftDoc()} plan={null} patch={patch} replicatesEnabled replicatesReason={undefined} />);
    // The seed and the replicates each have a small help button before their controls (the glossary's one plain sentence): Tab passes them on its way.
    const checked = screen.getByRole('radio', { name: '1' });
    for (let i = 0; i < 8 && document.activeElement !== checked; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(checked);
    await userEvent.keyboard('{ArrowRight}');
    expect(patch).toHaveBeenCalledTimes(1);
  });
});

describe('Hardware: a graphics card by name, never only a number', () => {
  const devices: Device[] = [
    { id: 'gpu:0', name: 'RTX 5070 Laptop', freeMb: 7000, totalMb: 8151, allowed: true },
    { id: 'gpu:1', name: 'Second card', freeMb: 2000, totalMb: 4000, allowed: false },
  ] as Device[];

  it('lists the cards with their free memory and says in the option why one cannot be chosen', () => {
    wrap(<Hardware draft={f.draftDoc()} devices={devices} engines={[f.engineDoc('autodock-gpu')]} patch={vi.fn()} />);
    const select = screen.getByRole('combobox', { name: 'Graphics card' });
    const options = within(select).getAllByRole('option') as HTMLOptionElement[];
    expect(options.map((o) => o.textContent)).toEqual(['The first allowed graphics card', expect.stringContaining('RTX 5070 Laptop'), expect.stringMatching(/Second card.*Not allowed in Settings/)]);
    expect(options[2]?.disabled).toBe(true);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('says so when there is no graphics card, with no control to operate', () => {
    wrap(<Hardware draft={f.draftDoc()} devices={[]} engines={[f.engineDoc('autodock-gpu')]} patch={vi.fn()} />);
    expect(screen.getByText('No graphics card was found. Engines that need one cannot run.')).not.toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});

describe('Combine engines: separate, or a recipe the server lists', () => {
  const onlyGnina = () => f.draftDoc({ engines: [f.draftEngine('gnina')] });

  it('starts with each engine separately and lists the recipes with their formula', () => {
    wrap(<CombineEngines draft={f.draftDoc()} presets={f.consensusPresets().presets} engineNames={names} patch={vi.fn()} />);
    const group = screen.getByRole('group', { name: 'How should results from several engines be combined?' });
    expect((within(group).getByRole('radio', { name: /Show each engine separately/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(group).getByRole('radio', { name: /AutoDock-GPU with GNINA/ })).not.toBeNull();
  });

  it('keeps the old recipes in a Compatibility fold, with its own count', () => {
    wrap(<CombineEngines draft={f.draftDoc()} presets={f.consensusPresets().presets} engineNames={names} patch={vi.fn()} />);
    const fold = screen.getByText('Compatibility').closest('details') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(within(fold).getByText('1')).not.toBeNull();
    expect(within(fold).getByText(/The old pipeline/)).not.toBeNull();
  });

  it('AC-NEW-04: a recipe that needs an engine the screen does not use is disabled, and says which engine it needs', () => {
    wrap(<CombineEngines draft={onlyGnina()} presets={f.consensusPresets().presets} engineNames={names} patch={vi.fn()} />);
    const recipe = screen.getByRole('radio', { name: /AutoDock-GPU with GNINA/ }) as HTMLInputElement;
    expect(recipe.disabled).toBe(true);
    expect(document.getElementById(recipe.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Needs AutoDock-GPU.');
    // The recipe that only needs GNINA stays available.
    expect((screen.getByRole('radio', { name: /Vina score with the network score/ }) as HTMLInputElement).disabled).toBe(false);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('writes the recipe the person picks, with the method the server named', async () => {
    const patch = vi.fn();
    wrap(<CombineEngines draft={f.draftDoc()} presets={f.consensusPresets().presets} engineNames={names} patch={patch} />);
    await userEvent.click(screen.getByRole('radio', { name: /AutoDock-GPU with GNINA/ }));
    const change = patch.mock.calls[0]?.[0] as () => unknown;
    expect(change()).toEqual({ consensus: { mode: 'recipe', recipe_id: 'dbsa', terms: null, method: 'minmax' } });
  });
});
