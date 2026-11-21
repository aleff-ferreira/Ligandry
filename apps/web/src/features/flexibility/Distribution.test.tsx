// The distribution (UX_SPEC 5.5, AC-NEW.FLEX-04): a rule at each SELECTED engine's limit and at the caution value, from the
// description; each limit printed with its source and date (U12); a table twin; brushing filters the ledger.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Distribution, type DistributionEngine } from './Distribution';

const histogram = { counts: [3, 5, 2, 1], edges: [0, 10, 20, 30, 40] };
const engine = (id: string, max: number | null): DistributionEngine => ({ id, name: id === 'gnina' ? 'GNINA' : 'AutoDock-GPU', max, source: max === null ? null : 'probe', checkedAt: max === null ? null : '2026-10-13T09:00:00.000Z' });
const LIMIT = 34;
const x1 = (el: Element | null) => Number(el?.querySelector('line')?.getAttribute('x1'));

describe('Distribution', () => {
  it('AC-NEW.FLEX-04 draws one rule per engine that has a limit, at the limit it is given, and another limit moves it', () => {
    const { rerender } = render(<Distribution histogram={histogram} engines={[engine('autodock-gpu', LIMIT), engine('gnina', null)]} caution={12} active={null} onFilter={vi.fn()} basis="plan:p" />);
    const adg = document.querySelector('[data-rule="autodock-gpu"]');
    expect(adg).not.toBeNull();
    expect(document.querySelector('[data-rule="gnina"]')).toBeNull();
    const before = x1(adg);
    rerender(<Distribution histogram={histogram} engines={[engine('autodock-gpu', LIMIT + 6), engine('gnina', null)]} caution={12} active={null} onFilter={vi.fn()} basis="plan:p" />);
    expect(x1(document.querySelector('[data-rule="autodock-gpu"]'))).toBeGreaterThan(before);
    // The rule is named and dashed or solid, never a colour: the caution rule is dashed.
    expect(document.querySelector('[data-rule="caution"]')?.getAttribute('data-dashed')).toBe('true');
    expect(within(document.querySelector('[data-chart]') as HTMLElement).getByText('AutoDock-GPU limit')).toBeTruthy();
  });

  it('prints each limit with its source and date, and says plainly when an engine has none (U12)', () => {
    render(<Distribution histogram={histogram} engines={[engine('autodock-gpu', LIMIT), engine('gnina', null)]} caution={null} active={null} onFilter={vi.fn()} basis="plan:p" />);
    const line = document.querySelector('[data-limit-line="autodock-gpu"]') as HTMLElement;
    expect(line.textContent).toContain(String(LIMIT));
    expect(line.textContent).toContain('probed on this computer');
    expect((document.querySelector('[data-limits-note]') as HTMLElement).textContent).toMatch(/checked .*2026/);
    expect((document.querySelector('[data-limit-line="gnina"]') as HTMLElement).textContent).toContain('No limit is known for GNINA');
    expect(document.querySelector('[data-rule="caution"]')).toBeNull();
  });

  it('has a table twin with the same bins and a button per bin to filter the ledger', () => {
    const onFilter = vi.fn();
    render(<Distribution histogram={histogram} engines={[engine('autodock-gpu', LIMIT)]} caution={null} active={null} onFilter={onFilter} basis="plan:p" />);
    const rows = document.querySelectorAll('[data-bin-row]');
    expect(rows).toHaveLength(4);
    expect(rows[1]?.textContent).toContain('10 to 19');
    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: /Show/ }));
    expect(onFilter).toHaveBeenCalledWith({ from: 10, to: 19 });
  });

  it('filters by clicking a bar, and clears the filter from the sentence that names it', () => {
    const onFilter = vi.fn();
    const { rerender } = render(<Distribution histogram={histogram} engines={[]} caution={null} active={null} onFilter={onFilter} basis="plan:p" />);
    fireEvent.click(document.querySelector('[data-bin="0-9"]') as Element);
    expect(onFilter).toHaveBeenCalledWith({ from: 0, to: 9 });
    rerender(<Distribution histogram={histogram} engines={[]} caution={null} active={{ from: 0, to: 9 }} onFilter={onFilter} basis="plan:p" />);
    expect(screen.getByText(/Showing the molecules with 0 to 9 free bonds\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show every molecule' }));
    expect(onFilter).toHaveBeenLastCalledWith(null);
  });

  it('draws nothing it was not given: no histogram says so', () => {
    render(<Distribution histogram={null} engines={[]} caution={null} active={null} onFilter={vi.fn()} basis="plan:p" />);
    expect(screen.getByText('The distribution appears when the audit has run.')).toBeTruthy();
    expect(document.querySelector('[data-chart]')).toBeNull();
  });

  it('explains a free bond beside the title of the chart', () => {
    render(<Distribution histogram={histogram} engines={[engine('autodock-gpu', LIMIT)]} caution={null} active={null} onFilter={vi.fn()} basis="plan:p" />);
    expect(screen.getAllByRole('button', { name: /^Explain/ }).length).toBeGreaterThan(0);
  });
});
