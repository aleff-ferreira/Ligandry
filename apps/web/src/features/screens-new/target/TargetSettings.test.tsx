// The Target step's settings on the settings pattern (UX_SPEC 4.4, 4.7): each row prints the server's default, says Changed, resets by the same request the
// control uses, can be put back (`Restore {previous}`), and compares the two values; where the server has no default (or has not sent it yet) it says
// so in words and offers no Reset.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultsQuery, type ReceptorDoc } from '../../../shared/api';
import { clearReceptorEdits, planFixtures as f, recordReceptorEdit } from '../../../shared/plan';
import { clearFieldErrors, TooltipProvider } from '../../../shared/ui';
import { AdditivesSetting, HydrogensDefault, PhSetting, WatersSetting } from './TargetSettings';
import { normalizeReceptor } from './model';

const doc = (over: Record<string, unknown> = {}): ReceptorDoc =>
  ({
    id: 'r1',
    name: 'tr.pdb',
    filename: 'tr.pdb',
    ph: 7.4,
    waters: { count: 3, choice: 'remove' },
    hydrogens_state: 'absent',
    hetero: [
      { key: 'GOL', resname: 'GOL', count: 2, atoms: 6, category: 'additive', default: 'remove', choice: 'remove' },
      { key: 'EDO', resname: 'EDO', count: 1, atoms: 4, category: 'additive', default: 'remove', choice: 'keep' },
    ],
    ...over,
  }) as unknown as ReceptorDoc;

function mount(ui: ReactElement, { defaults = true }: { defaults?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (defaults) client.setQueryData(defaultsQuery().queryKey, f.defaultsDoc());
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => clearReceptorEdits());
afterEach(() => {
  clearReceptorEdits();
  clearFieldErrors();
});

describe('PhSetting', () => {
  it('prints the server\'s default under the control, with no Changed marker while the pH is the default', () => {
    mount(<PhSetting receptor={normalizeReceptor(doc())} onPatchChoices={vi.fn()} />);
    const row = document.querySelector('[data-setting="target:ph"]') as HTMLElement;
    expect(row.querySelector('[data-setting-default]')?.textContent).toContain('7.4');
    expect(row.querySelector('[data-changed-chip]')).toBeNull();
    expect(within(row).queryByRole('button', { name: /^Reset/ })).toBeNull();
  });

  it('marks a pH that differs, and Reset sends the server\'s default through the same request', async () => {
    const onPatchChoices = vi.fn();
    mount(<PhSetting receptor={normalizeReceptor(doc({ ph: 8 }))} onPatchChoices={onPatchChoices} />);
    const row = document.querySelector('[data-setting="target:ph"]') as HTMLElement;
    expect(within(row).getByText('Changed')).not.toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: 'Reset Protonation pH to its default' }));
    expect(onPatchChoices).toHaveBeenCalledWith({ ph: 7.4 });
  });

  it('puts the previous pH back with Restore, from the step\'s own record of what changed', async () => {
    const restore = vi.fn();
    mount(<PhSetting receptor={normalizeReceptor(doc({ ph: 8 }))} onPatchChoices={vi.fn()} />);
    act(() => recordReceptorEdit({ receptorId: 'r1', key: 'ph', label: 'Protonation pH', from: '6.5', to: '8.0', restore }));
    await userEvent.click(screen.getByRole('button', { name: 'Restore 6.5' }));
    expect(restore).toHaveBeenCalledOnce();
  });

  it('compares the two values and the server\'s sentence, and says there is no estimate where the server states none', async () => {
    const onPatchChoices = vi.fn();
    mount(<PhSetting receptor={normalizeReceptor(doc({ ph: 8 }))} onPatchChoices={onPatchChoices} />);
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const body = await screen.findByText('Protonation pH', { selector: '[data-compare-values] p' });
    const popover = body.closest('[data-compare-values]') as HTMLElement;
    expect(popover.querySelector('[data-compare-default]')?.textContent).toBe('7.4');
    expect(popover.querySelector('[data-compare-yours]')?.textContent).toBe('8.0');
    expect(within(popover).getByText('Why this is the default: Physiological pH.')).not.toBeNull();
    expect(within(popover).getByText('No estimate for this setting.')).not.toBeNull();
    fireEvent.click(within(popover).getByRole('button', { name: 'Use the default' }));
    expect(onPatchChoices).toHaveBeenCalledWith({ ph: 7.4 });
  });

  it('never guesses a default: before the server has sent them there is none printed, and Reset waits with its reason in words', () => {
    mount(<PhSetting receptor={normalizeReceptor(doc({ ph: 8 }))} onPatchChoices={vi.fn()} />, { defaults: false });
    const row = document.querySelector('[data-setting="target:ph"]') as HTMLElement;
    expect(row.querySelector('[data-setting-default]')).toBeNull();
    expect(within(row).getByText('Reset waits: Ligandry has not sent its defaults yet.')).not.toBeNull();
    expect(within(row).queryByText(/7\.4/)).toBeNull();
  });

  it('shows nothing for a receptor that carries no pH: none is filled in', () => {
    mount(<PhSetting receptor={normalizeReceptor(doc({ ph: null }))} onPatchChoices={vi.fn()} />);
    expect(document.querySelector('[data-setting="target:ph"]')).toBeNull();
  });
});

describe('WatersSetting', () => {
  it('prints the default in words, marks Keep as a change, and Reset sends the default', async () => {
    const onPatchChoices = vi.fn();
    mount(<WatersSetting receptor={normalizeReceptor(doc({ waters: { count: 3, choice: 'keep' } }))} onPatchChoices={onPatchChoices} />);
    const row = document.querySelector('[data-setting="target:waters"]') as HTMLElement;
    expect(row.querySelector('[data-setting-default]')?.textContent).toContain('Remove');
    expect(within(row).getByText('Changed')).not.toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: /^Reset/ }));
    expect(onPatchChoices).toHaveBeenCalledWith({ waters: 'remove' });
  });

  it('writes a choice through the switch, and has no Reset while the choice is the default', async () => {
    const onPatchChoices = vi.fn();
    mount(<WatersSetting receptor={normalizeReceptor(doc())} onPatchChoices={onPatchChoices} />);
    expect(screen.queryByRole('button', { name: /^Reset/ })).toBeNull();
    await userEvent.click(screen.getByRole('switch'));
    expect(onPatchChoices).toHaveBeenCalledWith({ waters: 'keep' });
  });

  it('is not there when the structure has no waters', () => {
    mount(<WatersSetting receptor={normalizeReceptor(doc({ waters: { count: 0, choice: 'remove' } }))} onPatchChoices={vi.fn()} />);
    expect(document.querySelector('[data-setting="target:waters"]')).toBeNull();
  });
});

describe('AdditivesSetting', () => {
  it('has one switch for each listed additive and one default and Reset for the group', async () => {
    const onPatchChoices = vi.fn();
    mount(<AdditivesSetting receptor={normalizeReceptor(doc())} onPatchChoices={onPatchChoices} />);
    const row = document.querySelector('[data-setting="target:additives"]') as HTMLElement;
    expect(within(row).getAllByRole('switch')).toHaveLength(2);
    expect(row.querySelector('[data-setting-default]')?.textContent).toContain('Remove');
    // EDO is kept, which differs from the default for the group.
    expect(within(row).getByText('Changed')).not.toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: /^Reset/ }));
    expect(onPatchChoices).toHaveBeenCalledWith({ hetero: { GOL: 'remove', EDO: 'remove' } });
  });

  it('offers the Restore of the newest change to any additive of the group', () => {
    mount(<AdditivesSetting receptor={normalizeReceptor(doc())} onPatchChoices={vi.fn()} />);
    act(() => {
      recordReceptorEdit({ receptorId: 'r1', key: 'hetero:GOL', label: 'GOL', from: 'Remove', to: 'Keep', restore: vi.fn() });
      recordReceptorEdit({ receptorId: 'r1', key: 'hetero:EDO', label: 'EDO', from: 'Keep', to: 'Remove', restore: vi.fn() });
    });
    // The newest (EDO) is the one offered.
    // Words are quoted, a number is not: `Restore “Keep”`, `Restore 7.4`.
    expect(screen.getByRole('button', { name: 'Restore “Keep”' })).not.toBeNull();
  });

  it('is not there when there is no additive', () => {
    mount(<AdditivesSetting receptor={normalizeReceptor(doc({ hetero: [] }))} onPatchChoices={vi.fn()} />);
    expect(document.querySelector('[data-setting="target:additives"]')).toBeNull();
  });
});

describe('HydrogensDefault', () => {
  it('states the server\'s default for the hydrogens and why, with no control to reset', () => {
    mount(<HydrogensDefault />);
    // In words, never the server's value `auto`.
    expect(document.querySelector('[data-setting-default]')?.textContent).toContain('Automatic');
    expect(document.querySelector('[data-setting-default]')?.textContent).not.toContain('auto ');
    expect(screen.getByText('Kept when the file already has them; added at the chosen pH when it has none.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Reset/ })).toBeNull();
  });

  it('is not there until the server has sent it', () => {
    mount(<HydrogensDefault />, { defaults: false });
    expect(document.querySelector('[data-setting-meta]')).toBeNull();
  });
});
