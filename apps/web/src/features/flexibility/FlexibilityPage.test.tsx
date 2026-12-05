// NEW.FLEX as a page (UX_SPEC 5.5, U13, FX-11): the wizard and its frame are replaced by a fixed draft and a fixed Plan, so what
// is under test is how the page assembles its parts. A draft that was started is read-only everywhere on the page, each held
// control says why in words, and no edit reaches the draft; a draft that was not started is editable.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enginesQuery, type Draft, type Plan } from '../../shared/api';
import type * as PlanModule from '../../shared/plan';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import type * as ShellModule from '../../shared/shell';
import * as api from './api';
import type * as Api from './api';
import { FlexibilityPage } from './FlexibilityPage';

const wizard = vi.hoisted(() => ({ current: null as unknown, patch: null as unknown }));
const historyOf = vi.hoisted(() => ({ current: { undoEntry: null as { label: string; step: string | null } | null, redoEntry: null, undoCount: 0, redoCount: 0, undo: () => undefined, redo: () => undefined } }));

vi.mock('../../shared/plan', async (importOriginal) => {
  const actual = await importOriginal<typeof PlanModule>();
  return {
    ...actual,
    useWizard: () => wizard.current,
    useHistory: () => historyOf.current,
    useDecisionActions: () => ({ answer: vi.fn() }),
    StepFrame: ({ children, title }: { children: ReactNode; title: string }) => (
      <main>
        <h1>{title}</h1>
        {children}
      </main>
    ),
    SoftLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
  };
});
vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useFeature: () => ({ enabled: true, reason: undefined, loaded: true }),
  useSearchFocus: () => undefined,
}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  fetchLedgerPage: vi.fn(async () => ({ rows: [], total: 0, total_is_estimate: false, next_cursor: null, applied: { sort: '', filter: '', q: '' } })),
  fetchAudit: vi.fn(),
  postWhatIf: vi.fn(),
  postRulePreview: vi.fn(async () => ({ error: null, free_delta: { total: 1, by_molecule_min: 0, by_molecule_max: 1 }, matches: { bonds: 1, molecules: 1 }, noop_molecules: 0, over_limit_change: {}, sample: [], seconds: 0.1, valid_smarts: true })),
}));

const SCREEN = 'a1b2c3d4e5f6';
const HELD = 'Read-only now that the screen exists.';
const BANNER = 'These settings are read-only now that the screen exists. Duplicate the screen with changes to change them.';
const limits = { max_torsions: 12, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'probe', engine_version: '1', checked_at: '2026-10-13T09:00:00.000Z', evidence: 'measured_here' };
const plan = {
  plan_id: 'pln-1',
  plan_hash: 'ph',
  decisions: [],
  notices: [],
  engines: [
    { id: 'autodock-gpu', name: 'AutoDock-GPU', use: true, limits, reads_file: 'pdbqt', protein: { sentence: 'The protein is held rigid.', treatment: 'rigid' } },
    { id: 'gnina', name: 'GNINA', use: true, limits: null, reads_file: 'sdf', protein: { sentence: 'The protein is held rigid.', treatment: 'rigid' } },
  ],
  molecules: { selected: 6, shape: 'keep_file_3d', shape_seed: 42, drawn_neutral: 0, protonation_note: '' },
  flexibility: {
    headline: [{ text: '6 molecules', status: 'default', ref: null }, { text: ': all free to bend. ', status: null, ref: null }],
    headline_plain: '6 molecules: all free to bend. ',
    mode: 'custom',
    stamp: null,
    options: { mode: 'custom', amides: 'flexible', macrocycles: 'open', macrocycle_allow_aromatic_cut: false, polar_h_rotors: 'flexible', symmetric_tops: 'flexible', esters: 'flexible', freeze: [], ring_opening: null },
    changed_from_defaults: ['amides'],
    audit: { audited: 6, of: 6, job_id: null, method: 'full', remaining_policy: null, seconds: 1, seed: null, status: 'complete' },
    histogram: { counts: [2, 3, 1], edges: [0, 5, 10, 15] },
    limits: { 'autodock-gpu': limits },
    per_engine: { 'autodock-gpu': { ok: 6, caution: 0, needs_you: 0, changed: 0, engine_decides: 0, skipped: 0, blocked: 0, estimated: false }, gnina: { ok: 6, caution: 0, needs_you: 0, changed: 0, engine_decides: 1, skipped: 0, blocked: 0, estimated: true } },
    gnina_input: { effective: 'sdf', reason: null },
    quality_bands: { caution_torsions: 8, ok_torsions: 4 },
  },
} as unknown as Plan;

const draft = (over: Record<string, unknown> = {}) => ({ id: 'drf-1', status: 'draft', run_id: null, flexibility: { amides: 'flexible', mode: 'custom' }, decisions: {}, acks: [], over_limit_remainder: null, ...over }) as unknown as Draft;
const setWizard = (d: Draft) => {
  const patch = vi.fn();
  wizard.patch = patch;
  wizard.current = { draft: d, loading: false, patch, planApi: { plan, phase: 'ready', error: null, audit: null, refresh: vi.fn() } };
  return patch;
};

async function renderPage() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(enginesQuery().queryKey, []);
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '$', component: FlexibilityPage });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/screens/new/flexibility'] }) });
  const utils = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole('heading', { name: 'How may the molecules move?' });
  return utils;
}

beforeAll(() => {
  // jsdom has no layout: the virtualised ledger needs a height to decide how many rows to draw.
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 600 });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 900 });
});
beforeEach(() => {
  window.localStorage.clear();
  historyOf.current = { undoEntry: null, redoEntry: null, undoCount: 0, redoCount: 0, undo: vi.fn(), redo: vi.fn() };
});

describe('FlexibilityPage', () => {
  it('U13 and FX-11 holds every setting once the screen exists, says why in words, and sends no edit', async () => {
    const patch = setWizard(draft({ status: 'started', run_id: SCREEN }));
    await renderPage();
    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the screen' }).getAttribute('href')).toBe(`/screens/${SCREEN}`);
    // The three cards are held, with one line of reason beside them.
    const modes = document.querySelector('[data-mode-cards]') as HTMLElement;
    expect(within(modes).getByText(HELD)).toBeTruthy();
    const cards = within(modes).getAllByRole('radio') as HTMLInputElement[];
    expect(cards).toHaveLength(3);
    expect(cards.every((c) => c.disabled)).toBe(true);
    for (const c of cards) fireEvent.click(c);
    // The rules can be read, and none can be changed.
    fireEvent.click(screen.getByRole('button', { name: /Rules for the whole set/ }));
    const body = document.querySelector('[data-rules-body]') as HTMLElement;
    expect(within(body).getAllByText(HELD).length).toBeGreaterThanOrEqual(1);
    const segments = within(body).getAllByRole('radio');
    expect(segments.length).toBeGreaterThanOrEqual(10);
    expect(segments.every((s) => s.hasAttribute('disabled'))).toBe(true);
    for (const s of segments) fireEvent.click(s);
    // The GNINA file is a setting too.
    const gnina = within(document.querySelector('[data-gnina-switch]') as HTMLElement).getByRole('switch');
    expect(gnina.hasAttribute('disabled')).toBe(true);
    fireEvent.click(gnina);
    expect(patch).not.toHaveBeenCalled();
  });

  it('keeps a draft that was not started editable: no banner, the cards answer, and the edit is a patch of the draft', async () => {
    const patch = setWizard(draft());
    await renderPage();
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(screen.queryByText(HELD)).toBeNull();
    const cards = within(document.querySelector('[data-mode-cards]') as HTMLElement).getAllByRole('radio') as HTMLInputElement[];
    expect(cards.filter((c) => c.disabled)).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: /Let every free bond move/ }));
    // The reset is one named step of Undo, which says what it goes back from and to.
    expect(patch).toHaveBeenCalledWith({ flexibility: null }, expect.objectContaining({ step: 'flexibility', setting: 'flexibility:all#reset', label: 'Rules for the whole set: 1 rule changed to all at their defaults' }));
  });

  it('names each edit of a rule as one step of Undo, and a reset says what it went back to', async () => {
    const patch = setWizard(draft());
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Rules for the whole set/ }));
    const esters = document.querySelector('[data-rule-row="esters"]') as HTMLElement;
    fireEvent.click(within(esters).getByRole('radio', { name: 'Frozen' }));
    expect(patch).toHaveBeenLastCalledWith({ flexibility: { esters: 'frozen' } }, { step: 'flexibility', setting: 'flexibility:esters', label: 'Esters: Free to Frozen' });
    // Amide bonds are Rotate in this Plan and the Plan lists them as changed, so their default is the other value, Frozen.
    const amides = document.querySelector('[data-rule-row="amides"]') as HTMLElement;
    fireEvent.click(within(amides).getByRole('button', { name: 'Reset' }));
    expect(patch).toHaveBeenLastCalledWith({ flexibility: { amides: null } }, { step: 'flexibility', setting: 'flexibility:amides#reset', label: 'Amide bonds: Rotate to Frozen' });
  });

  it('never makes a rigid body by a click on a card: the acknowledgement is its own dialog, nothing is written before it, and nothing is recorded for Undo', async () => {
    const patch = setWizard(draft());
    await renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /Rigid body/ }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(patch).not.toHaveBeenCalled();
  });

  it('offers the line Undo after a reset only while that reset is the step Undo would take back, and it is the history that undoes it', async () => {
    const patch = setWizard(draft());
    const undo = vi.fn();
    historyOf.current = { ...historyOf.current, undoEntry: { label: 'Rules for the whole set: 1 rule changed to all at their defaults', step: 'flexibility' }, undo };
    await renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /Let every free bond move/ }));
    expect(patch).toHaveBeenCalledTimes(1);
    const line = document.querySelector('[data-undo]') as HTMLElement;
    expect(line).not.toBeNull();
    fireEvent.click(within(line).getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-undo]')).toBeNull();
  });

  describe('F166 the free-bond brush', () => {
    // A server that answers as the contract says: the view it served is repeated in `applied.filter`; or one that drops the filter.
    const serve = (honours: boolean) =>
      vi.mocked(api.fetchLedgerPage).mockImplementation(async (_plan, query) => ({
        rows: [],
        total: 0,
        total_is_estimate: false,
        next_cursor: null,
        applied: { sort: '', filter: `status=all${honours && query.filter ? `;${query.filter}` : ''}`, q: '' },
      }));

    it('asks the server for the range of the bar that was clicked, says so, and has nothing to retract', async () => {
      setWizard(draft());
      serve(true);
      await renderPage();
      fireEvent.click(document.querySelector('[data-bin="5-9"]') as Element);
      await waitFor(() => expect(api.fetchLedgerPage).toHaveBeenCalledWith('pln-1', expect.objectContaining({ filter: 'free:5..9' }), undefined, expect.anything()));
      expect(screen.getByText(/Showing the molecules with 5 to 9 free bonds\./)).toBeTruthy();
      await waitFor(() => expect(document.querySelector('[data-ledger-count]')?.textContent).toContain('0 molecules'));
      expect(document.querySelector('[data-ledger-filter-ignored]')).toBeNull();
    });

    it('does not leave the sentence standing over a list the server did not narrow', async () => {
      setWizard(draft());
      serve(false);
      await renderPage();
      fireEvent.click(document.querySelector('[data-bin="5-9"]') as Element);
      const alert = await screen.findByRole('alert');
      expect(alert.hasAttribute('data-ledger-filter-ignored')).toBe(true);
    });
  });

  it('does not offer the line Undo when another edit has come after the reset', async () => {
    setWizard(draft());
    historyOf.current = { ...historyOf.current, undoEntry: { label: 'Esters: Free to Frozen', step: 'flexibility' } };
    await renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /Let every free bond move/ }));
    expect(document.querySelector('[data-undo]')).toBeNull();
  });
});
