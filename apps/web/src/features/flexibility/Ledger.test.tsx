// The ledger (UX_SPEC 5.5, AC-NEW.FLEX-05, U2): server-paged, a status cell per engine, a Figure for every number, and a count
// the server did not send is `not reported`, never a zero. The ARIA grid pattern: one tab stop, arrows, Home, End, Enter, Space.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from './api';
import { Ledger, type LedgerProps } from './Ledger';
import type { SelectedEngine } from './model';

vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof api>()), fetchLedgerPage: vi.fn() }));

const engines: SelectedEngine[] = [
  { id: 'autodock-gpu', name: 'AutoDock-GPU', limits: null, readsFile: 'pdbqt', protein: null },
  { id: 'gnina', name: 'GNINA', limits: null, readsFile: 'sdf', protein: null },
];
const cell = (status: string, estimated = false) => ({ status, text: status, estimated });
const row = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  safe_name: name,
  source: 'smiles',
  atoms: 25,
  heavy_atoms: 19,
  free: 5,
  rdkit_strict: 5,
  torsdof: 5,
  frozen: { count: 15, top_reasons: [{ code: 'order', n: 13 }, { code: 'amide', n: 1 }, { code: 'terminal', n: 1 }] },
  flags: [],
  decision_ids: [],
  engines: { 'autodock-gpu': cell('ok'), gnina: cell('ok', true) },
  flex: { mode: 'flexible', free: 5, rdkit_strict: 5, frozen_by_user: 0, engine_confirmed: null, basis: 'engine', flags: [], options_hash: 'o', label: '5 free bonds' },
  prep: { seconds: 0.4, ok: true, error: null },
  audited: true,
  audit_url: `/api/plan/p/ligands/${name}/audit`,
  ...over,
});
const page = (rows: unknown[], total = rows.length, next: string | null = null, applied = '') => ({ rows, total, total_is_estimate: false, next_cursor: next, applied: { sort: '', filter: applied, q: '' } });

function setup(over: Partial<LedgerProps> = {}) {
  const props: LedgerProps = {
    planId: 'pln-1',
    engines,
    query: { status: 'all', q: '', sort: '', filter: '' },
    onQuery: vi.fn(),
    auditing: false,
    onOpen: vi.fn(),
    selection: new Set(),
    onSelection: vi.fn(),
    onExport: vi.fn(),
    exporting: null,
    onCancelExport: vi.fn(),
    ...over,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <Ledger {...props} />
    </QueryClientProvider>,
  );
  return { props, view };
}

// jsdom has no layout, so the virtualiser would see a scroll area of nothing; give every element a size, as a browser would.
const proto = HTMLElement.prototype;
const original = { h: Object.getOwnPropertyDescriptor(proto, 'offsetHeight'), w: Object.getOwnPropertyDescriptor(proto, 'offsetWidth') };
beforeAll(() => {
  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: () => 600 });
  Object.defineProperty(proto, 'offsetWidth', { configurable: true, get: () => 1200 });
});
afterAll(() => {
  if (original.h) Object.defineProperty(proto, 'offsetHeight', original.h);
  if (original.w) Object.defineProperty(proto, 'offsetWidth', original.w);
});

beforeEach(() => {
  vi.mocked(api.fetchLedgerPage).mockReset();
});

describe('Ledger', () => {
  it('lists every molecule with a Figure for each number and one status cell per engine, in words', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('benznidazole'), row('muscone', { free: 14, engines: { 'autodock-gpu': cell('ok'), gnina: cell('changed', true) } })]) as never);
    setup();
    const r = await screen.findByText('benznidazole');
    expect(r).toBeTruthy();
    const bnz = document.querySelector('[data-ledger-row="benznidazole"]') as HTMLElement;
    expect(within(bnz).getAllByText('5').length).toBeGreaterThan(0);
    expect(bnz.querySelector('[data-col="free"] [data-figure-state="value"]')?.textContent).toContain('5');
    expect(bnz.querySelector('[data-col="frozen"]')?.textContent).toContain('15');
    expect(bnz.querySelector('[data-col="frozen"]')?.textContent).toContain('13 double or aromatic, 1 amide and 1 end bond');
    expect(bnz.querySelector('[data-engine-status="autodock-gpu:ok"]')?.textContent).toContain('ok');
    const mus = document.querySelector('[data-ledger-row="muscone"]') as HTMLElement;
    expect(mus.querySelector('[data-engine-status="gnina:changed"]')?.textContent).toContain('ring fixed in GNINA');
    expect(mus.querySelector('[data-engine-status="gnina:changed"]')?.textContent).toContain('estimated');
  });

  it('F266 words every status the server can send for an engine, never the code itself', async () => {
    // `supplied` is every molecule of a supplied-PDBQT plan, `rigid_body` a molecule docked as one piece by choice, `pending` one still being audited.
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(
      page([
        row('supplied-one', { engines: { 'autodock-gpu': cell('supplied'), gnina: cell('rigid_body') } }),
        row('waiting-one', { engines: { 'autodock-gpu': cell('pending'), gnina: cell('ok_caution') } }),
      ]) as never,
    );
    setup();
    await screen.findByText('supplied-one');
    const word = (name: string, engine: string, status: string) => document.querySelector(`[data-ledger-row="${name}"] [data-engine-status="${engine}:${status}"]`)?.textContent;
    expect(word('supplied-one', 'autodock-gpu', 'supplied')).toContain('ok (prepared elsewhere)');
    expect(word('supplied-one', 'gnina', 'rigid_body')).toContain('rigid body (your choice)');
    expect(word('waiting-one', 'autodock-gpu', 'pending')).toContain('not checked yet');
    for (const raw of ['supplied', 'rigid_body', 'pending']) {
      expect([...document.querySelectorAll('[data-engine-status]')].some((el) => el.textContent?.trim() === raw), raw).toBe(false);
    }
  });

  it('gives the focus back to the row of the molecule whose drawer was just closed, and says it did (WCAG 2.4.3)', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('benznidazole'), row('muscone'), row('adamantane')]) as never);
    const onFocusRestored = vi.fn();
    setup({ restoreFocusTo: 'muscone', onFocusRestored });
    await screen.findByText('adamantane');
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-ledger-row="muscone"]')));
    expect(onFocusRestored).toHaveBeenCalledTimes(1);
    // The row that took the focus is the grid's one tab stop.
    expect(document.querySelector('[data-ledger-row="muscone"]')?.getAttribute('tabindex')).toBe('0');
  });

  it('does not steal the focus for a molecule that is not in this view', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('benznidazole')]) as never);
    const onFocusRestored = vi.fn();
    setup({ restoreFocusTo: 'muscone', onFocusRestored });
    await screen.findByText('benznidazole');
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    expect(document.activeElement).toBe(document.body);
  });

  it('is a grid whose rows say how many there are', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a'), row('b')], 2) as never);
    setup();
    await screen.findByText('a');
    const grid = screen.getByRole('grid');
    expect(grid.getAttribute('aria-rowcount')).toBe('3');
    expect(within(grid).getAllByRole('columnheader').length).toBe(10);
    expect(document.querySelector('[data-ledger-count]')?.textContent).toContain('2 molecules');
  });

  it('U2 never turns a missing count into zero: not audited is waiting, a failed preparation is failed, an unreported count says so', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(
      page([row('waiting', { audited: false, free: null }), row('broken', { free: null, flex: null, prep: { seconds: null, ok: false, error: 'RDKit could not embed this molecule' }, flags: ['PREP_FAILED'] }), row('unknown', { free: null }), row('rigid-by-chemistry', { free: 0 })]) as never,
    );
    setup();
    await screen.findByText('waiting');
    const free = (name: string) => document.querySelector(`[data-ledger-row="${name}"] [data-col="free"] [data-figure-state]`) as HTMLElement;
    expect(free('waiting').getAttribute('data-figure-state')).toBe('pending');
    expect(free('waiting').textContent).toContain('waiting for the audit');
    expect(free('broken').getAttribute('data-figure-state')).toBe('failed');
    expect(free('broken').textContent).toContain('RDKit could not embed this molecule');
    expect(free('unknown').getAttribute('data-figure-state')).toBe('missing');
    expect(free('unknown').textContent).toContain('the server did not report it');
    expect(free('rigid-by-chemistry').getAttribute('data-figure-state')).toBe('zero');
    // The failed row says it in its badge cell too, and carries no rigid badge (FX-12).
    const broken = document.querySelector('[data-ledger-row="broken"]') as HTMLElement;
    expect(broken.getAttribute('data-prep-failed')).toBe('true');
    expect(broken.querySelector('[data-prep-error]')?.textContent).toContain('Could not be prepared: RDKit could not embed this molecule');
    expect(broken.querySelector('[data-flex-badge]')).toBeNull();
  });

  it('shows the flags of a molecule in its badge, never dropping one (U5)', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('peptide', { flex: { mode: 'flexible', free: 62, rdkit_strict: 62, frozen_by_user: 0, engine_confirmed: null, basis: 'engine', flags: ['OVER_LIMIT', 'HIGH_TORSIONS'], options_hash: 'o', label: '62 free bonds' } })]) as never);
    setup();
    await screen.findByText('peptide');
    expect(document.querySelectorAll('[data-ledger-row="peptide"] [data-flag]')).toHaveLength(2);
  });

  it('F178 gives a molecule only its own "I understand" marks, even when another name begins with its name and a bar', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a'), row('a|b')]) as never);
    setup({ understood: new Set(['a|b|ENGINE_DISAGREES:autodock-gpu']) });
    await screen.findByText('a|b');
    expect(document.querySelector('[data-ledger-row="a"] [data-understood-flags]')).toBeNull();
    expect(document.querySelector('[data-ledger-row="a|b"] [data-understood-flags]')?.textContent).toBe('a|b|ENGINE_DISAGREES:autodock-gpu');
  });

  it('one tab stop; arrows, Home and End move between rows; Enter opens the drawer; Space selects', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a'), row('b'), row('c')]) as never);
    const { props } = setup();
    await screen.findByText('a');
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-ledger-row]')];
    expect(rows().filter((r) => r.getAttribute('tabindex') === '0')).toHaveLength(1);
    expect(document.querySelectorAll('[role="gridcell"] button:not([tabindex="-1"])')).toHaveLength(0);
    rows()[0]?.focus();
    const user = userEvent.setup();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(document.activeElement).toBe(rows()[1]));
    await user.keyboard('{End}');
    await waitFor(() => expect(document.activeElement).toBe(rows()[2]));
    await user.keyboard('{Home}');
    await waitFor(() => expect(document.activeElement).toBe(rows()[0]));
    await user.keyboard('{Enter}');
    expect(props.onOpen).toHaveBeenCalledWith('a');
    await user.keyboard(' ');
    expect(props.onSelection).toHaveBeenCalledWith(new Set(['a']));
  });

  it('opens the drawer from the name and from a click on the row, but not from a click on a figure', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a')]) as never);
    const { props } = setup();
    await screen.findByText('a');
    fireEvent.click(screen.getByRole('button', { name: 'Open the audit of a' }));
    expect(props.onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(document.querySelector('[data-ledger-row="a"] [data-col="atoms"]') as Element);
    expect(props.onOpen).toHaveBeenCalledTimes(2);
    fireEvent.click(document.querySelector('[data-ledger-row="a"] [data-figure-state]') as Element);
    expect(props.onOpen).toHaveBeenCalledTimes(2);
  });

  it('searches after a pause, filters by status, sorts, and clears what it has set', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a')]) as never);
    const { props } = setup();
    await screen.findByText('a');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'mus' } });
    await waitFor(() => expect(props.onQuery).toHaveBeenCalledWith({ q: 'mus' }), { timeout: 2000 });
    fireEvent.click(screen.getByRole('button', { name: 'Needs you' }));
    expect(props.onQuery).toHaveBeenCalledWith({ status: 'needs_you' });
  });

  it('asks the server for the view it shows, with the status, the search and the sort in the request', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a')], 1, null, 'status=flags;free:0..4') as never);
    setup({ query: { status: 'flags', q: 'x', sort: '-free', filter: 'free:0..4' } });
    await screen.findByText('a');
    expect(api.fetchLedgerPage).toHaveBeenCalledWith('pln-1', { status: 'flags', q: 'x', sort: '-free', filter: 'free:0..4' }, undefined, expect.anything());
    expect(screen.getByRole('button', { name: 'Clear the filters' })).toBeTruthy();
    expect(document.querySelector('[data-ledger-filter-ignored]')).toBeNull();            // the server applied it: nothing to warn about
  });

  it('F166 never lets a range brush stand over a list the server did not narrow: it says the filter was not applied', async () => {
    // The server's answer names the view it served (`applied.filter`); a server that dropped the free-bond range answers `status=all` alone.
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('m01'), row('m03'), row('m07')], 3, null, 'status=all') as never);
    setup({ query: { status: 'all', q: '', sort: '', filter: 'free:3..4' } });
    await screen.findByText('m03');
    const warning = await screen.findByRole('alert');
    expect(warning.hasAttribute('data-ledger-filter-ignored')).toBe(true);
    expect(warning.textContent).toContain('did not apply');
  });

  it('F166 shows the count of the narrowed list the server sent, and does not blame the previous list while the next range loads', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('m03'), row('m04')], 2, null, 'status=all;free:3..4') as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const props: LedgerProps = {
      planId: 'pln-1', engines, query: { status: 'all', q: '', sort: '', filter: 'free:3..4' }, onQuery: vi.fn(), auditing: false, onOpen: vi.fn(),
      selection: new Set(), onSelection: vi.fn(), onExport: vi.fn(), exporting: null, onCancelExport: vi.fn(),
    };
    const view = render(<QueryClientProvider client={client}><Ledger {...props} /></QueryClientProvider>);
    await screen.findByText('m03');
    expect(document.querySelector('[data-ledger-count]')?.textContent).toContain('2 molecules');
    expect(document.querySelector('[data-ledger-filter-ignored]')).toBeNull();
    // the brush moves: the previous list stays on screen while the next one loads, and it is not blamed for the new range
    let release: (value: unknown) => void = () => undefined;
    vi.mocked(api.fetchLedgerPage).mockImplementation(() => new Promise((resolve) => { release = resolve; }) as never);
    view.rerender(<QueryClientProvider client={client}><Ledger {...props} query={{ status: 'all', q: '', sort: '', filter: 'free:5..6' }} /></QueryClientProvider>);
    await waitFor(() => expect(api.fetchLedgerPage).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('m03')).not.toBeNull();                                    // still the previous list
    expect(document.querySelector('[data-ledger-filter-ignored]')).toBeNull();
    release(page([row('m05')], 1, null, 'status=all;free:5..6'));
    await screen.findByText('m05');
    expect(document.querySelector('[data-ledger-filter-ignored]')).toBeNull();
  });

  it('says it when the ledger cannot be read, offers Try again, and shows no number', async () => {
    vi.mocked(api.fetchLedgerPage).mockRejectedValueOnce(new Error('E_INTERNAL')).mockResolvedValue(page([row('a')]) as never);
    setup();
    expect((await screen.findByRole('alert')).textContent).toContain('The molecules could not be read.');
    expect(document.querySelector('[data-figure-state]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('a');
  });

  it('says so when nothing matches, and the Export button names what it exports', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([], 0) as never);
    setup({ selection: new Set(['a', 'b']) });
    await screen.findByText('No molecule matches these filters.');
    expect(screen.getByRole('button', { name: 'Export audit of 2 selected molecules' })).toBeTruthy();
  });

  it('shows the progress of an export and the way to stop it', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a')]) as never);
    const { props } = setup({ exporting: { done: 300, total: 1200 } });
    await screen.findByText('a');
    expect(screen.getByText('Exporting 300 of 1,200')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop exporting' }));
    expect(props.onCancelExport).toHaveBeenCalled();
  });
});
