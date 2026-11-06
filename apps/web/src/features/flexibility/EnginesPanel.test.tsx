// The engine status cells (UX_SPEC 5.5, 5.8): one cell per selected engine in words, which file each engine reads, the GNINA
// file switch of FX-16, and the switch held with its reason once the screen exists (U13). The counts are the plan's.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EnginesPanel, type EnginesPanelProps } from './EnginesPanel';
import type { SelectedEngine } from './model';

const engines: SelectedEngine[] = [
  { id: 'autodock-gpu', name: 'AutoDock-GPU', limits: null, readsFile: 'pdbqt', protein: null },
  { id: 'gnina', name: 'GNINA', limits: null, readsFile: 'sdf', protein: null },
];
const counts = (over: Record<string, unknown> = {}) => ({ ok: 0, caution: 0, needs_you: 0, changed: 0, engine_decides: 0, skipped: 0, blocked: 0, estimated: false, ...over });

function setup(over: Partial<EnginesPanelProps> = {}) {
  const props: EnginesPanelProps = {
    engines,
    perEngine: { 'autodock-gpu': counts({ ok: 1203, caution: 40, needs_you: 2 }), gnina: counts({ ok: 1240, changed: 5, engine_decides: 1, estimated: true }) } as never,
    gnina: { effective: 'sdf', reason: null, chosen: false },
    onGninaPdbqt: vi.fn(),
    ...over,
  };
  render(<EnginesPanel {...props} />);
  return props;
}

const cell = (id: string) => document.querySelector(`[data-engine-cell="${id}"]`) as HTMLElement;

describe('EnginesPanel', () => {
  it('says each engine\'s state in words, with the numbers the plan carries and no colour doing the saying', () => {
    setup();
    expect(within(cell('autodock-gpu')).getByText('1,203 ok · 40 ok (caution) · 2 need you')).toBeTruthy();
    expect(within(cell('gnina')).getByText(/1,240 ok · 5 large rings fixed here · the engine decides/)).toBeTruthy();
    expect(within(cell('gnina')).getByText('counts estimated')).toBeTruthy();
    expect(within(cell('autodock-gpu')).queryByText('counts estimated')).toBeNull();
  });

  it('says which file each engine reads, and that an SDF reader decides its own rotatable bonds', () => {
    setup();
    expect(cell('autodock-gpu').querySelector('[data-reads-file="pdbqt"]')?.textContent).toBe('AutoDock-GPU reads the prepared PDBQT.');
    expect(cell('gnina').querySelector('[data-reads-file="sdf"]')?.textContent).toBe('GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate.');
  });

  it('says plainly when nothing was counted for an engine yet, instead of printing a zero (U2)', () => {
    setup({ perEngine: undefined });
    expect(screen.getAllByText('No molecule was counted for this engine yet.')).toHaveLength(2);
  });

  it('offers the GNINA file switch only when GNINA is selected, and asks the page to change it (FX-16)', () => {
    const props = setup();
    const toggle = screen.getByRole('switch', { name: 'Use the prepared PDBQT for GNINA' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(props.onGninaPdbqt).toHaveBeenCalledWith(true);
  });

  it('shows no GNINA switch when GNINA is not among the engines', () => {
    setup({ engines: [engines[0] as SelectedEngine], gnina: null });
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('says why the switch is on when the plan chose the PDBQT for you, and holds it', () => {
    setup({ gnina: { effective: 'pdbqt', reason: 'frozen bonds need the prepared file.', chosen: false } });
    const toggle = screen.getByRole('switch', { name: 'Use the prepared PDBQT for GNINA' });
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('GNINA already reads the prepared PDBQT: frozen bonds need the prepared file.')).toBeTruthy();
  });

  it('U13 holds the switch with the reason in words once the screen exists, and changes nothing', () => {
    const props = setup({ disabledReason: 'Read-only now that the screen exists.' });
    const toggle = screen.getByRole('switch', { name: 'Use the prepared PDBQT for GNINA' });
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Read-only now that the screen exists.')).toBeTruthy();
    fireEvent.click(toggle);
    expect(props.onGninaPdbqt).not.toHaveBeenCalled();
  });
});
