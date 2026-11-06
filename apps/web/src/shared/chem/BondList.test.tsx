// BondList (UX_SPEC 5.6): the keyboard and screen-reader twin of the drawing. Every bond, its state, its reason in words
// and its remedy; terminal bonds collapsed and counted; one tab stop; focus highlights the bond; nothing changes on a
// finished screen (U13); the counts on the chips are the server's (U1).
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BondList, actionsFor } from './BondList';
import { golden } from './fixtures';

const { benznidazole: BENZNIDAZOLE, muscone: MUSCONE, peptide15mer: PEPTIDE_15MER } = golden();

const rowOf = (key: string) => document.querySelector(`[data-bond-row="${key}"]`) as HTMLElement;

describe('BondList', () => {
  it('lists every bond with its state and reason in words, the terminal bond behind a counted disclosure', () => {
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} counts={BENZNIDAZOLE.counts} perBond={0.2983} />);
    expect(screen.getByRole('heading', { name: 'Bonds (20)' })).toBeTruthy();
    expect(document.querySelectorAll('[data-bond-row]')).toHaveLength(19);
    const amide = rowOf('2-12');
    expect(within(amide).getByText('Frozen')).toBeTruthy();
    expect(within(amide).getByText('Amide')).toBeTruthy();
    expect(within(amide).getByText(/planar and partly double/)).toBeTruthy();
    const toggle = screen.getByRole('button', { name: /1 bond that rotates nothing/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(document.querySelectorAll('[data-bond-row]')).toHaveLength(20);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('never hides a free bond behind the terminal disclosure', () => {
    const odd = BENZNIDAZOLE.bonds.map((b) => (b.state === 'free' ? { ...b, trivial: true } : b));
    render(<BondList name="x" bonds={odd} />);
    expect(document.querySelectorAll('[data-bond-row][data-state="free"]')).toHaveLength(5);
  });

  it('prints the counts the server sent on the chips, not the rows it was given (U1)', () => {
    const partial = BENZNIDAZOLE.bonds.slice(0, 4);
    render(<BondList name="x" bonds={partial} counts={{ free: 5, frozen: 15, cut: 0 }} />);
    expect(screen.getByRole('button', { name: /Free 5/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Frozen 15/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Cut 0/ })).toBeTruthy();
  });

  it('filters by state with the chips and says when nothing matches', async () => {
    const user = userEvent.setup();
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} counts={BENZNIDAZOLE.counts} />);
    await user.click(screen.getByRole('button', { name: /Free 5/ }));
    expect(document.querySelectorAll('[data-bond-row]')).toHaveLength(5);
    await user.click(screen.getByRole('button', { name: /Cut 0/ }));
    expect(screen.getByText('No bond of this molecule matches the filter.')).toBeTruthy();
  });

  it('shows Keep fixed and Let amides rotate only where the server says the bond can change', () => {
    const onChange = vi.fn();
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} canFreezeBond onChange={onChange} />);
    const amide = rowOf('2-12');
    fireEvent.click(within(amide).getByRole('button', { name: /Let amides rotate/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: 'option', option: 'amides', value: 'flexible' }));
    const free = rowOf('2-3');
    fireEvent.click(within(free).getByRole('button', { name: /^Keep fixed/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: 'freeze_bond' }));
    // A double bond cannot change, and the reason says so in words.
    const order = rowOf('1-2');
    expect(within(order).queryByRole('button')?.getAttribute('data-bond-button')).toBe('1-2');
    expect(within(order).getByText('Cannot be changed')).toBeTruthy();
  });

  it('shows the pattern control disabled, with its reason, on the bond the person picked', () => {
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} canFreezeBond selected="2-3" />);
    const row = rowOf('2-3');
    const button = within(row).getByRole('button', { name: /^Keep every bond like this fixed/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(within(row).getByText('Not available yet in this version')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /^Keep every bond like this fixed/ })).toHaveLength(1);
  });

  it('hides the per-bond control when the freeze hook is missing, leaving the rules (bond_freeze)', () => {
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} canFreezeBond={false} />);
    expect(screen.queryByRole('button', { name: /^Keep fixed/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Let amides rotate/ })).toBeTruthy();
  });

  it('is read-only on a finished screen: no remedy at all and one sentence saying why (U13)', () => {
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} canFreezeBond readOnly />);
    expect(screen.queryByRole('button', { name: /Let amides rotate/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Keep fixed/ })).toBeNull();
    expect(screen.getByText(/read-only now that the screen exists/)).toBeTruthy();
  });

  it('offers a bond fixed by you the way back, and Expert-only changes only with Expert controls', () => {
    const user = { ...BENZNIDAZOLE.bonds[1]!, state: 'frozen' as const, reason: 'user' as const };
    expect(actionsFor(user, { readOnly: false, canFreezeBond: true, expert: false }).map((a) => a.id)).toEqual(['unfreeze']);
    const ring = { ...BENZNIDAZOLE.bonds[0]!, reason: 'ring' as const, overridable: 'ring_opening' };
    expect(actionsFor(ring, { readOnly: false, canFreezeBond: false, expert: false })[0]?.change).toBeNull();
    expect(actionsFor(ring, { readOnly: false, canFreezeBond: false, expert: true })[0]?.change).toEqual(expect.objectContaining({ option: 'ring_opening' }));
  });

  it('is one tab stop; the arrow keys move between bonds and Home and End jump', async () => {
    const u = userEvent.setup();
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} />);
    const stops = [...document.querySelectorAll('[data-bond-row] button')].filter((b) => b.getAttribute('tabindex') === '0');
    expect(stops).toHaveLength(1);
    const first = document.querySelector('[data-bond-button]') as HTMLElement;
    first.focus();
    await u.keyboard('{ArrowDown}');
    const second = document.querySelectorAll('[data-bond-button]')[1] as HTMLElement;
    expect(document.activeElement).toBe(second);
    await u.keyboard('{End}');
    const all = document.querySelectorAll('[data-bond-button]');
    expect(document.activeElement).toBe(all[all.length - 1]);
    await u.keyboard('{Home}');
    expect(document.activeElement).toBe(all[0]);
  });

  it('highlights the bond in the drawing while a row has focus or the pointer', () => {
    const onHighlight = vi.fn();
    render(<BondList name="benznidazole" bonds={BENZNIDAZOLE.bonds} onHighlight={onHighlight} />);
    const button = rowOf('2-3').querySelector('[data-bond-button]') as HTMLElement;
    button.focus();
    expect(onHighlight).toHaveBeenLastCalledWith('2-3');
    button.blur();
    expect(onHighlight).toHaveBeenLastCalledWith(null);
    fireEvent.mouseEnter(rowOf('3-4'));
    expect(onHighlight).toHaveBeenLastCalledWith('3-4');
  });

  it('says cut for the bond Meeko removed to open a ring, and names the opened ring bonds', () => {
    render(<BondList name="muscone" bonds={MUSCONE.bonds} counts={MUSCONE.counts} />);
    expect(within(rowOf('9-10')).getByText('Cut bond')).toBeTruthy();
    expect(within(rowOf('1-2')).getByText('Opened ring bond')).toBeTruthy();
  });

  it('shows tick boxes for the freeze assistant and reports the tick, never applying anything', () => {
    const onToggle = vi.fn();
    render(<BondList name="p" bonds={PEPTIDE_15MER.bonds.slice(0, 6)} pick={{ picked: new Set(['1-2']), onToggle }} />);
    const box = screen.getByRole('checkbox', { name: /Freeze C1-C2/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Freeze N3-C4/ }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ a: 3, b: 4 }));
  });
});
