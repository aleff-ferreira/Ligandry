// Unit tests for RUN.PROBLEMS (UX_SPEC 6.2) against the ledger document the server really sends (F201): one row per molecule and engine.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { api, toAppError } from '../../shared/api';
import { unexplainedDisabledControls } from '../../shared/plan';
import type * as ShellModule from '../../shared/shell';
import type * as SystemModule from '../../shared/system';
import { saveTextFile } from '../../shared/system';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { RunProblemsPage } from './RunProblemsPage';

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useSearchFocus: () => undefined,
}));
vi.mock('../../shared/system', async (importOriginal) => ({
  ...(await importOriginal<typeof SystemModule>()),
  saveTextFile: vi.fn(),
}));

const RUN_ID = 'run-problems-test';
/** The page size the CSV download asks for: larger than the table's, because it takes the whole ledger. */
const CSV_READ = 1000;

/** A row of `GET /api/runs/{id}/ledger`, as the server builds it (ligandry/api/runs.py `_ledger_rows`). */
const row = (ligand: string, engine: string, extra: Record<string, unknown> = {}) => ({
  ligand,
  engine,
  status: 'failed',
  scope: 'ligand',
  code: 'ENGINE_EXIT',
  message: 'exit 3: ',
  raw: '',
  flag: null,
  flags: [],
  retryable: true,
  decision_id: null,
  action: 'retry',
  ...extra,
});

/** The ledger document: its Page of rows is nested, with the cursor and the total of the filtered ledger. */
const ledgerDoc = (rows: unknown[], { next = null, total = rows.length }: { next?: string | null; total?: number } = {}) => ({
  counts: { input: 3, prepared: 3, docked: 0, failed: rows.length, skipped: 0, not_attempted: 0, by_engine: {}, per_engine: {}, problems: total, funnel: {} },
  groups: [],
  rows: { rows, next_cursor: next, total, total_is_estimate: false, applied: { sort: '', filter: '', q: '' } },
  total_rows: total,
});

type LedgerQuery = { cursor?: string; limit?: number };
interface Mounted extends ReturnType<typeof render> {
  ledgerCalls: LedgerQuery[];
}

async function mountProblems(pages: (query: LedgerQuery) => unknown, run: Record<string, unknown> = { id: RUN_ID, name: 'Broken screen', status: 'done', active: false }): Promise<Mounted> {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const ledgerCalls: LedgerQuery[] = [];
  vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { query?: LedgerQuery } }) => {
    if (path === '/api/runs/{id}/ledger') {
      const query = init?.params?.query ?? {};
      ledgerCalls.push(query);
      return { data: pages(query) };
    }
    if (path === '/api/runs/{id}') return { data: run };
    return { data: {} };
  }) as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id/problems', component: RunProblemsPage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}/problems`] }),
  });
  const rendered = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole('heading', { name: 'Problems and molecule ledger' });
  return { ...rendered, ledgerCalls };
}

beforeEach(() => {
  (saveTextFile as unknown as Mock).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('RunProblemsPage', () => {
  it('F201: lists the same molecule once per engine that failed it, with the engine, and no duplicate keys', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const rows = ['aa', 'bbbb', 'cccccc'].flatMap((name) => [row(name, 'apibroken'), row(name, 'apibroken2')]);
    const { container } = await mountProblems(() => ledgerDoc(rows));
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(6));
    const pairs = Array.from(container.querySelectorAll('[data-ledger-row]')).map((tr) => [tr.getAttribute('data-ledger-row'), tr.getAttribute('data-ledger-engine')]);
    expect(pairs).toEqual([['aa', 'apibroken'], ['aa', 'apibroken2'], ['bbbb', 'apibroken'], ['bbbb', 'apibroken2'], ['cccccc', 'apibroken'], ['cccccc', 'apibroken2']]);
    expect(screen.getByRole('columnheader', { name: 'Engine' })).toBeTruthy();
    expect(errors.mock.calls.some((call) => String(call[0]).includes('same key'))).toBe(false);
  });

  it('F201: says how many of the ledger are shown and brings the next page with its cursor', async () => {
    const first = [row('m1', 'e1'), row('m2', 'e1'), row('m3', 'e1')];
    const second = [row('m4', 'e1'), row('m5', 'e1')];
    const { container, ledgerCalls } = await mountProblems((query) => (query.cursor === 'page-2' ? ledgerDoc(second, { total: 5 }) : ledgerDoc(first, { next: 'page-2', total: 5 })));
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(3));
    expect(container.textContent).toContain('Showing 3 of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(5));
    expect(ledgerCalls.map((q) => q.cursor)).toEqual([undefined, 'page-2']);
    expect(container.textContent).toContain('Showing 5 of 5');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('F201: gives an invalid pose and a failed preparation their own failure pills, and an invalid pose can be retried', async () => {
    const rows = [
      row('p1', 'autodock-gpu', { status: 'invalid', code: 'ENGINE_DISAGREES', message: 'the engine moved a different number of free bonds than Ligandry wrote' }),
      row('p2', 'autodock-gpu', { status: 'prep_failed', code: 'PREP_FAILED', retryable: false, message: 'could not build the molecule' }),
      row('p3', 'gnina', { status: 'not_attempted', code: 'NOT_ATTEMPTED', scope: 'engine', message: 'not attempted: the screen ended before this molecule reached the engine' }),
    ];
    const { container } = await mountProblems(() => ledgerDoc(rows));
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(3));
    const pill = (ligand: string) => container.querySelector(`[data-ledger-row="${ligand}"] [data-status]`)!;
    expect(pill('p1').getAttribute('data-status')).toBe('invalid');
    expect(pill('p2').getAttribute('data-status')).toBe('failure');
    expect(pill('p2').textContent).toContain('Preparation failed');
    expect(pill('p3').textContent).toContain('Not attempted');
    expect((screen.getByRole('button', { name: 'Retry failed molecules' }) as HTMLButtonElement).disabled).toBe(false);
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('F201: with only rows that cannot be retried, Retry says so', async () => {
    const { container } = await mountProblems(() => ledgerDoc([row('p2', 'autodock-gpu', { status: 'prep_failed', retryable: false })]));
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(1));
    expect((screen.getByRole('button', { name: 'Retry failed molecules' }) as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).toContain('No failed molecules can be retried.');
  });

  it('F201: does not offer Retry while the screen runs, and says why', async () => {
    const { container } = await mountProblems(() => ledgerDoc([row('a', 'e1')]), { id: RUN_ID, name: 'Running screen', status: 'running', active: true });
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(1));
    expect((screen.getByRole('button', { name: 'Retry failed molecules' }) as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).toContain('This screen is running. Retry after it ends.');
  });

  it('F201: after Retry, says what the server will redo and reads the ledger and the screen again', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { id: RUN_ID, retrying: 3, retried: 3, launched: true, message: '3 molecule-engine pair(s) will be redone.' },
      error: undefined,
      response: new Response(null, { status: 202 }),
    } as never);
    const { container, ledgerCalls } = await mountProblems(() => ledgerDoc([row('a', 'e1'), row('b', 'e1'), row('c', 'e1')]));
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(3));
    const getCalls = (api.GET as unknown as Mock).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed molecules' }));
    expect(await screen.findByText('3 molecule-engine pair(s) will be redone.')).toBeTruthy();
    expect(post).toHaveBeenCalledWith('/api/runs/{id}/retry', expect.objectContaining({ body: { items: { all_retryable: true } } }));
    await waitFor(() => expect((api.GET as unknown as Mock).mock.calls.length).toBeGreaterThan(getCalls + 1));
    const paths = (api.GET as unknown as Mock).mock.calls.slice(getCalls).map((call) => call[0]);
    expect(paths).toContain('/api/runs/{id}');
    expect(ledgerCalls.length).toBeGreaterThan(1);
  });

  it('F201: a refused Retry shows the server\'s error', async () => {
    vi.spyOn(api, 'POST').mockRejectedValue(
      toAppError(409, { code: 'RUN_ACTIVE', severity: 'blocker', title: 'This screen is running; retry after it ends.', effect: 'Nothing was changed.', fixes: [] }),
    );
    const { container } = await mountProblems(() => ledgerDoc([row('a', 'e1')]));
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed molecules' }));
    const title = await screen.findByText('This screen is running; retry after it ends.');
    expect(title.closest('[data-error-code]')?.getAttribute('data-error-code')).toBe('RUN_ACTIVE');
  });

  it('F201: Download CSV writes a CSV of every row of every page, one line per molecule and engine (not a JSON file behind a ?format=csv link)', async () => {
    const all = [row('aa', 'apibroken'), row('aa', 'apibroken2'), row('bbbb', 'apibroken')];
    const { container, ledgerCalls } = await mountProblems((query) => {
      if (query.limit === CSV_READ && !query.cursor) return ledgerDoc(all.slice(0, 2), { next: 'csv-2', total: 3 });
      if (query.cursor === 'csv-2') return ledgerDoc(all.slice(2), { total: 3 });
      return ledgerDoc(all);
    });
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(3));
    expect(container.querySelector('a[href*="format=csv"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Download ledger CSV' }));
    await waitFor(() => expect(saveTextFile).toHaveBeenCalledTimes(1));
    const [name, text, type] = (saveTextFile as unknown as Mock).mock.calls[0]!;
    expect(name).toBe(`ligandry_${RUN_ID}_ledger.csv`);
    expect(type).toBe('text/csv;charset=utf-8');
    expect(String(text).split('\n').filter(Boolean)).toEqual([
      'ligand,engine,status,scope,code,message,raw,flags,retryable',
      'aa,apibroken,failed,ligand,ENGINE_EXIT,exit 3: ,,,true',
      'aa,apibroken2,failed,ligand,ENGINE_EXIT,exit 3: ,,,true',
      'bbbb,apibroken,failed,ligand,ENGINE_EXIT,exit 3: ,,,true',
    ]);
    expect(ledgerCalls.some((q) => q.cursor === 'csv-2')).toBe(true);
  });

  it('F201: a failed CSV download shows the error and writes no file', async () => {
    const { container } = await mountProblems((query) => {
      if (query.limit === CSV_READ) throw toAppError(500, { code: 'E_INTERNAL', severity: 'failure', title: 'The ledger could not be read.', fixes: [] });
      return ledgerDoc([row('a', 'e1')]);
    });
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Download ledger CSV' }));
    expect(await screen.findByText('The ledger could not be read.')).toBeTruthy();
    expect(saveTextFile).not.toHaveBeenCalled();
  });
});
