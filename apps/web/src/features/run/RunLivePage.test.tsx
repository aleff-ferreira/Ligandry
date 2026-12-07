// Unit tests for RUN.LIVE (F13 O3 multi-engine mixed-scale live feed & O7 controls_first stage).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { unexplainedDisabledControls } from '../../shared/plan';
import { api, keys, runQuery, toAppError, type StreamEvent, type StreamHandle, type StreamState } from '../../shared/api';
import type * as ApiModule from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { LIVE_TOP_K } from './liveHits';
import { RunLivePage } from './RunLivePage';

interface CapturedStreamOpts {
  onState?: (s: StreamState) => void;
  onEvents?: (events: StreamEvent[]) => void;
  onResync?: (reason?: string) => void;
}

let lastStreamOpts: CapturedStreamOpts | null = null;
/** How many times the page read the run document. */
let runReads = 0;
/** How many streams the page opened and closed (N083: a refetch of the same screen is neither). */
let streamOpened = 0;
let streamClosed = 0;
let currentRunData: Record<string, unknown> | null = null;
/** What the page last registered for `p` (null when it registered none): the test calls its handler like the keyboard would. */
let pauseShortcut: { id: string; handler: () => void } | null = null;

vi.mock('../../shared/api', async (importOriginal) => {
  const orig = await importOriginal<typeof ApiModule>();
  return {
    ...orig,
    runQuery: (runId: string) => ({
      queryKey: orig.keys.run(runId),
      queryFn: async () => {
        runReads += 1;
        return currentRunData;
      },
      staleTime: Infinity,
    }),
    openStream: (opts: CapturedStreamOpts): StreamHandle => {
      lastStreamOpts = opts;
      streamOpened += 1;
      return {
        close: () => {
          streamClosed += 1;
        },
        log: { snapshot: () => [], droppedCount: 0 } as unknown as StreamHandle['log'],
      } as unknown as StreamHandle;
    },
    api: {
      ...orig.api,
      GET: vi.fn(async () => ({ data: { lines: [] } })) as unknown as typeof orig.api.GET,
      POST: vi.fn(async () => ({ data: {} })) as unknown as typeof orig.api.POST,
    },
  };
});

vi.mock('../../shared/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  useBreadcrumb: () => undefined,
  useRunBanner: () => undefined,
  usePageShortcut: (shortcut: { id: string; handler: () => void } | null) => {
    if (shortcut === null || shortcut.id === 'run.pause') pauseShortcut = shortcut;
  },
  useFeature: () => true,
}));

const RUN_ID = 'run-live-f13';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 480 });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 960 });
  if (!Element.prototype.getBoundingClientRect) {
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, width: 600, height: 200, top: 0, left: 0, bottom: 200, right: 600, toJSON: () => ({}) }) as DOMRect;
  }
});

beforeEach(() => {
  lastStreamOpts = null;
  runReads = 0;
  streamOpened = 0;
  streamClosed = 0;
  pauseShortcut = null;
  (api.POST as unknown as Mock).mockClear();
});

async function mountRunLive(runOverride?: Record<string, unknown>) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  window.history.replaceState(null, '', `/screens/${RUN_ID}`);
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } },
  });
  const runData = {
    id: RUN_ID,
    name: 'Multi-engine live run',
    status: 'running',
    epoch: 1,
    last_event_seq: 0,
    counts: { prepared: 10, docked: 6, failed: 0, total: 10 },
    engines: [
      {
        id: 'autodock-gpu',
        status: 'running',
        done: 4,
        total: 10,
        score_meta: { label: 'ΔG', unit: 'kcal/mol', direction: 'lower_better' },
      },
      {
        id: 'gnina',
        status: 'running',
        done: 3,
        total: 10,
        score_meta: { label: 'CNNscore', unit: '0 to 1', direction: 'higher_better' },
      },
      {
        id: 'dynamicbind',
        status: 'running',
        done: 1,
        total: 10,
        score_meta: { label: 'Affinity', unit: 'pKd', direction: 'higher_better' },
      },
    ],
    urls: { events: `/api/runs/${RUN_ID}/events` },
    ...(runOverride ?? {}),
  };
  currentRunData = runData;
  qc.setQueryData(runQuery(RUN_ID).queryKey, runData as never);

  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/screens/$id', component: RunLivePage });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({
    routeTree: root.addChildren([page, stub]),
    history: createMemoryHistory({ initialEntries: [`/screens/${RUN_ID}`] }),
  });

  const utils = render(
    <TooltipProvider>
      <ToastProvider>
        <QueryClientProvider client={qc}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ToastProvider>
    </TooltipProvider>,
  );

  // The page opens the event stream only for a screen that runs; any other state is read from the document alone.
  if (runData.status === 'running' || runData.status === 'queued') {
    await waitFor(() => {
      expect(lastStreamOpts?.onEvents).toBeTypeOf('function');
    });
  } else {
    await screen.findByRole('heading', { name: runData.name });
  }

  return { ...utils, router, qc };
}

describe('RUN.LIVE multi-engine O3 & controls_first O7', () => {
  it('groups top live hits per engine with engine-specific sort direction and units without kcal/mol leakage', async () => {
    const { container } = await mountRunLive();

    const makeResult = (seq: number, ligand: string, engine: string, score: number, unit: string, direction: 'lower_better' | 'higher_better', label: string, invalid?: string) => ({
      seq,
      ts: '2026-11-26T12:00:00Z',
      type: 'result',
      ligand,
      engine,
      status: 'done',
      score,
      invalid: invalid ?? null,
      score_figure: { state: 'value', value: score, unit, basis: engine, direction, label },
    });

    act(() => {
      lastStreamOpts?.onEvents?.([
        // 6 autodock-gpu hits (only top 5 kept, sorted lowest kcal/mol first)
        makeResult(1, 'ad_worst', 'autodock-gpu', -4.2, 'kcal/mol', 'lower_better', 'ΔG') as unknown as StreamEvent,
        makeResult(2, 'ad_mid', 'autodock-gpu', -7.5, 'kcal/mol', 'lower_better', 'ΔG') as unknown as StreamEvent,
        makeResult(3, 'ad_best', 'autodock-gpu', -10.4, 'kcal/mol', 'lower_better', 'ΔG') as unknown as StreamEvent,
        makeResult(4, 'ad_four', 'autodock-gpu', -8.1, 'kcal/mol', 'lower_better', 'ΔG') as unknown as StreamEvent,
        makeResult(5, 'ad_five', 'autodock-gpu', -7.9, 'kcal/mol', 'lower_better', 'ΔG') as unknown as StreamEvent,
        makeResult(6, 'ad_six', 'autodock-gpu', -6.0, 'kcal/mol', 'lower_better', 'ΔG') as unknown as StreamEvent,
        // Invalid pose must be excluded
        makeResult(7, 'ad_invalid', 'autodock-gpu', -15.0, 'kcal/mol', 'lower_better', 'ΔG', 'UNPHYSICAL_POSE') as unknown as StreamEvent,
        // gnina hits (higher_better, 0 to 1 — must NEVER show kcal/mol and must NOT be evicted by autodock-gpu)
        makeResult(8, 'gn_low', 'gnina', 0.41, '0 to 1', 'higher_better', 'CNNscore') as unknown as StreamEvent,
        makeResult(9, 'gn_top', 'gnina', 0.94, '0 to 1', 'higher_better', 'CNNscore') as unknown as StreamEvent,
        // dynamicbind hit (pKd, higher_better)
        makeResult(10, 'db_top', 'dynamicbind', 8.35, 'pKd', 'higher_better', 'Affinity') as unknown as StreamEvent,
      ]);
    });

    await waitFor(() => {
      expect(container.querySelector('[data-live-top-hits]')).toBeTruthy();
    });

    const adGroup = container.querySelector('[data-live-engine-group="autodock-gpu"]')!;
    const gnGroup = container.querySelector('[data-live-engine-group="gnina"]')!;
    const dbGroup = container.querySelector('[data-live-engine-group="dynamicbind"]')!;
    expect(adGroup).toBeTruthy();
    expect(gnGroup).toBeTruthy();
    expect(dbGroup).toBeTruthy();

    // AutoDock-GPU keeps 5 valid hits sorted ascending (most negative first); ad_worst & ad_invalid excluded
    const adItems = Array.from(adGroup.querySelectorAll('a')).map((a) => a.textContent ?? '');
    expect(adItems.length).toBe(5);
    expect(adItems[0]).toContain('ad_best');
    expect(adGroup.textContent).not.toContain('ad_worst');
    expect(adGroup.textContent).not.toContain('ad_invalid');
    expect(adGroup.textContent).toContain('lower ranks first');
    expect(adGroup.textContent).toContain('kcal/mol');

    // GNINA sorts descending (0.94 before 0.41) and never leaks kcal/mol
    const gnItems = Array.from(gnGroup.querySelectorAll('a')).map((a) => a.textContent ?? '');
    expect(gnItems.length).toBe(2);
    expect(gnItems[0]).toContain('gn_top');
    expect(gnItems[1]).toContain('gn_low');
    expect(gnGroup.textContent).toContain('higher ranks first');
    expect(gnGroup.textContent).toContain('0 to 1');
    expect(gnGroup.textContent).not.toContain('kcal/mol');

    // DynamicBind shows pKd and never leaks kcal/mol
    expect(dbGroup.textContent).toContain('db_top');
    expect(dbGroup.textContent).toContain('pKd');
    expect(dbGroup.textContent).not.toContain('kcal/mol');

    // Engine filter bar toggles per-engine visibility and restores All engines
    const filterBar = container.querySelector('[data-live-engine-filter]')!;
    expect(filterBar).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /GNINA/i }));
    expect(container.querySelector('[data-live-engine-group="autodock-gpu"]')).toBeNull();
    expect(container.querySelector('[data-live-engine-group="gnina"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /All engines/i }));
    expect(container.querySelector('[data-live-engine-group="autodock-gpu"]')).toBeTruthy();
    expect(container.querySelector('[data-live-engine-group="gnina"]')).toBeTruthy();
  });

  it('renders controls_first banner from pending to failed/passed on SSE run.stage updates', async () => {
    const { container } = await mountRunLive({
      controls_first: { enabled: true, phase: 'controls', controls_done: 1, controls_total: 2, passed: null },
    });

    await waitFor(() => {
      const banner = container.querySelector('[data-testid="controls-first-banner"]');
      expect(banner?.getAttribute('data-controls-passed')).toBe('pending');
    });

    act(() => {
      lastStreamOpts?.onEvents?.([
        {
          seq: 11,
          ts: '2026-11-26T12:01:00Z',
          type: 'run.stage',
          stage: 'controls_first',
          state: 'failed',
          engine: 'autodock-gpu',
          counts: { done: 2, total: 2 },
          controls_passed: false,
          failed_controls: ['pos_ctrl'],
          roc_auc: 0.35,
        } as unknown as StreamEvent,
      ]);
    });

    await waitFor(() => {
      const banner = container.querySelector('[data-testid="controls-first-banner"]')!;
      expect(banner.getAttribute('data-controls-passed')).toBe('false');
      expect(banner.textContent).toContain('pos_ctrl');
    });
  });

  it('aggregates multi-engine controls_first events so a passing second engine never masks an earlier engine failure', async () => {
    const { container } = await mountRunLive({
      controls_first: { enabled: true, phase: 'queued', controls_done: 0, controls_total: 3, passed: null, by_engine: {} },
    });

    act(() => {
      lastStreamOpts?.onEvents?.([
        {
          seq: 1,
          ts: '2026-11-26T12:00:00Z',
          type: 'run.stage',
          stage: 'controls_first',
          state: 'running',
          engine: 'autodock-gpu',
          counts: { done: 0, total: 3 },
        } as unknown as StreamEvent,
        {
          seq: 2,
          ts: '2026-11-26T12:00:30Z',
          type: 'run.stage',
          stage: 'controls_first',
          state: 'failed',
          engine: 'autodock-gpu',
          counts: { done: 2, total: 3 },
          controls_passed: false,
          failed_controls: ['pos_ctrl'],
          roc_auc: 0.35,
        } as unknown as StreamEvent,
      ]);
    });

    await waitFor(() => {
      const banner = container.querySelector('[data-testid="controls-first-banner"]')!;
      expect(banner.getAttribute('data-controls-passed')).toBe('false');
      expect(banner.textContent).toContain('pos_ctrl');
    });

    // Second engine starts running and then passes its controls check; first engine's failure MUST remain active
    act(() => {
      lastStreamOpts?.onEvents?.([
        {
          seq: 3,
          ts: '2026-11-26T12:01:00Z',
          type: 'run.stage',
          stage: 'controls_first',
          state: 'running',
          engine: 'gnina',
          counts: { done: 0, total: 3 },
        } as unknown as StreamEvent,
        {
          seq: 4,
          ts: '2026-11-26T12:01:30Z',
          type: 'run.stage',
          stage: 'controls_first',
          state: 'done',
          engine: 'gnina',
          counts: { done: 3, total: 3 },
          controls_passed: true,
          failed_controls: [],
          roc_auc: 0.96,
        } as unknown as StreamEvent,
      ]);
    });

    await waitFor(() => {
      const banner = container.querySelector('[data-testid="controls-first-banner"]')!;
      expect(banner.getAttribute('data-controls-passed')).toBe('false');
      expect(banner.textContent).toContain('pos_ctrl');
    });
  });
});

describe('RUN.LIVE elapsed time and run notices (F005, F209, F329)', () => {
  it('shows the elapsed time the server measured, not the difference of the timestamps it also sends', async () => {
    const { container } = await mountRunLive({
      status: 'stopped',
      started_at: '2026-11-01T10:00:00Z',
      finished_at: '2026-11-03T10:00:00Z', // two days apart: a screen that was stopped and continued two days later
      elapsed_s: 125,
    });
    await waitFor(() => {
      expect(container.textContent).toContain('Elapsed 2 min 5 s');
    });
    expect(container.textContent).not.toContain('Elapsed 2 d');
  });

  it('shows no elapsed tag when the server has no figure', async () => {
    const { container } = await mountRunLive({ status: 'queued', elapsed_s: null });
    await waitFor(() => {
      expect(container.querySelector('h1')?.textContent).toBe('Multi-engine live run');
    });
    expect(container.textContent).not.toContain('Elapsed');
  });

  it('says the heads-ups the engines raised, grouped by cause, beside a Problems count that does not include them', async () => {
    const capture = (ligand: string, distance: string) => ({
      id: `ADG-NA-TZ-CAPTURE:${ligand}`,
      code: 'ADG-NA-TZ-CAPTURE',
      severity: 'heads_up',
      title: `The top pose holds a nitrogen typed NA ${distance} Å from a TZ pseudo-atom.`,
      cause: 'The maps reward an NA atom on a TZ pseudo-atom.',
      effect: 'Read this pose as a possible artefact of the grid.',
      raw: null,
      subject: { kind: 'ligand', id: ligand },
      fixes: [],
      evidence: 'measured_here',
      persistent: true,
      group: 'ADG-NA-TZ-CAPTURE',
      engine: 'autodock-gpu',
    });
    const { container } = await mountRunLive({
      status: 'done',
      problems: 0,
      notices: [capture('lig-a', '1.20'), capture('lig-b', '1.45'), capture('lig-c', '1.60')],
      notices_total: 250,
    });
    await waitFor(() => {
      expect(container.querySelector('[data-run-notices]')).not.toBeNull();
    });
    const section = container.querySelector('[data-run-notices]')!;
    expect(section.querySelectorAll('li[data-notice="ADG-NA-TZ-CAPTURE"]')).toHaveLength(1); // one row for the cause
    expect(section.textContent).toContain('The top pose holds a nitrogen typed NA 1.20');
    expect(section.textContent).toContain('3 items'); // the row says how many notices it stands for
    expect(section.textContent).toContain('Showing the latest 3 of 250.');
    expect(container.textContent).toContain('Problems (0)'); // the chip keeps its meaning
  });

  it('shows no notices section when the screen raised none', async () => {
    const { container } = await mountRunLive({ status: 'done', notices: [], notices_total: 0 });
    await waitFor(() => {
      expect(container.querySelector('h1')?.textContent).toBe('Multi-engine live run');
    });
    expect(container.querySelector('[data-run-notices]')).toBeNull();
  });
});

// H7 (b): the page drew "Paused for your decision" from `decisions_open`. Since `pause_and_ask` was removed no Decision opens while a screen runs (API_CONTRACT 8.6): the server
// sends the field as `[]` for every screen, and every Decision is answered before Start, so the banner could not be seen and promised a question that is never asked.
describe('RUN.LIVE and Decisions', () => {
  it('draws no banner about a Decision for a paused screen: none opens while a screen runs, so the page does not look for one', async () => {
    const { container } = await mountRunLive({
      status: 'running',
      paused: true,
      decisions_open: [{ id: 'over_limit:autodock-gpu', kind: 'over_limit', question: 'Three molecules have more free bonds than AutoDock-GPU can take.', options: [] }],
    });
    await waitFor(() => {
      expect(container.querySelector('h1')?.textContent).toBe('Multi-engine live run');
    });
    expect(container.textContent).not.toContain('Paused for your decision');
    expect(container.textContent).not.toContain('Three molecules have more free bonds');
    expect(container.querySelector('[data-kind="decision"]')).toBeNull();
  });

  it('keeps the words for it out of the catalogue', async () => {
    const results = (await import('../../../messages/results.json')) as unknown as { default: Record<string, unknown> };
    expect(Object.keys(results.default)).not.toContain('results.live.decisions_open');
  });
});

// ---- F198, F206: the buttons say what the server will do, and what it answered ------------------------------------------------
const post = () => api.POST as unknown as Mock;
const posted = (path: string) => post().mock.calls.filter((call) => call[0] === path);
const SINGLE_ENGINE = { engines: [{ id: 'apislow', status: 'running', done: 2, expected: 4, total: 4 }], counts: { done: 2, failed: 0, skipped: 0 }, expected: { ligands: 4, pairs: 4, per_engine: { apislow: 4 } } };

describe('RUN.LIVE controls', () => {
  it('F198: an interrupted screen offers Continue (the restart, from the stored plan), not Resume, and the p shortcut does nothing', async () => {
    // GET /api/runs/{id} of a screen found running with no process: resumable, not active. POST /resume answers 409 RUN_NOT_ACTIVE for it.
    await mountRunLive({ status: 'interrupted', paused: false, active: false, resumable: true, interrupted: true, ...SINGLE_ENGINE });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(pauseShortcut).toBeNull();
    expect(screen.getByText('Continue where it stopped: 2 finished results are kept and not redone.')).toBeTruthy();
    expect(screen.getByText(/This screen stopped when Ligandry stopped/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(posted('/api/runs/{id}/restart')).toHaveLength(1));
    expect(posted('/api/runs/{id}/resume')).toHaveLength(0);
  });

  it('F198: a stopped or failed screen offers Continue too; one that is running offers Pause and Stop and no Continue', async () => {
    const stopped = await mountRunLive({ status: 'stopped', active: false, resumable: true, ...SINGLE_ENGINE });
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
    stopped.unmount();
    const failed = await mountRunLive({ status: 'failed', active: false, resumable: true, ...SINGLE_ENGINE });
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    failed.unmount();
    await mountRunLive({ status: 'running', active: true, resumable: false, ...SINGLE_ENGINE });
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('F198: a finished screen has no control but the log', async () => {
    await mountRunLive({ status: 'done', active: false, resumable: false, ...SINGLE_ENGINE });
    for (const name of ['Pause', 'Resume', 'Stop', 'Continue']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('F198: a paused screen offers Resume and Stop; p pauses a running screen and resumes a paused one', async () => {
    const paused = await mountRunLive({ status: 'running', paused: true, active: true, ...SINGLE_ENGINE });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(posted('/api/runs/{id}/resume')).toHaveLength(1));
    act(() => pauseShortcut?.handler());
    await waitFor(() => expect(posted('/api/runs/{id}/resume')).toHaveLength(2));
    paused.unmount();

    await mountRunLive({ status: 'running', paused: false, active: true, ...SINGLE_ENGINE });
    expect(pauseShortcut).not.toBeNull();
    act(() => pauseShortcut?.handler());
    await waitFor(() => expect(posted('/api/runs/{id}/pause')).toHaveLength(1));
  });

  it('F206: shows the server\'s refusal of a control, in four parts, instead of dropping it', async () => {
    await mountRunLive({ status: 'running', active: true, ...SINGLE_ENGINE });
    post().mockRejectedValueOnce(
      toAppError(409, { code: 'RUN_NOT_ACTIVE', severity: 'blocker', title: 'This screen is not running.', effect: 'Nothing was changed.', fixes: [] }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    const panel = await screen.findByText('This screen is not running.');
    expect(panel.closest('[data-error-code]')?.getAttribute('data-error-code')).toBe('RUN_NOT_ACTIVE');
    expect(screen.getByText('Nothing was changed.')).toBeTruthy();
  });

  it('F206: prints what Stop will discard, in the words the server answered with', async () => {
    await mountRunLive({ status: 'running', active: true, ...SINGLE_ENGINE });
    post().mockResolvedValueOnce({
      data: { ok: true, state: 'stopping', message: 'Stopping. The molecule in progress is discarded and will be redone if you continue.', discarding: { engine: 'apislow', batch: null, ligands: 1 } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stopping. The molecule in progress is discarded and will be redone if you continue.')).toBeTruthy();
  });

  it('F206: while the screen is stopping, Pause and Stop say so and cannot be pressed again', async () => {
    const { container } = await mountRunLive({ status: 'running', active: true, stopping: true, ...SINGLE_ENGINE });
    const stop = screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).toContain('The screen is stopping');
    fireEvent.click(stop);
    expect(posted('/api/runs/{id}/stop')).toHaveLength(0);
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('F206: while the screen is pausing, Pause names what it waits for and the screen can still be stopped', async () => {
    const { container } = await mountRunLive({ status: 'running', active: true, pausing: { waiting_for: 'apislow: aa', eta_s: null }, ...SINGLE_ENGINE });
    expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).toContain('Pausing: waiting for apislow: aa to finish');
    expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(false);
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });
});

// ---- F205: a screen opened from another screen starts from itself --------------------------------------------------------------
const resultEvent = (seq: number, ligand: string, engine: string, score: number) => ({
  seq,
  ts: '2026-11-26T12:00:00Z',
  type: 'result',
  ligand,
  engine,
  status: 'done',
  score,
  invalid: null,
  score_figure: { state: 'value', value: score, unit: 'kcal/mol', basis: engine, direction: 'lower_better', label: 'ΔG' },
});

describe('RUN.LIVE event stream (N083, N084)', () => {
  it('N083: reading the screen again does not close and reopen the stream, and the stream\'s handler reads the new document\'s lane figures', async () => {
    const { container, qc } = await mountRunLive();
    expect(streamOpened).toBe(1);
    const stream = lastStreamOpts;

    // The screen moved on: the next read of the same screen has a new engines array (progress changed), and one lane now declares another unit.
    const engines = (currentRunData!.engines as Array<Record<string, unknown>>).map((engine) =>
      engine.id === 'autodock-gpu' ? { ...engine, done: 5, expected: 10, score_meta: { label: 'ΔG', unit: 'kJ/mol', direction: 'lower_better' } } : { ...engine, done: (engine.done as number) + 1 },
    );
    currentRunData = { ...currentRunData!, engines };
    await act(async () => {
      await qc.invalidateQueries({ queryKey: keys.run(RUN_ID) });
    });
    // the page has the new document (the query client hands it to the page a tick after the read)
    await waitFor(() => expect(container.querySelector('[data-engine-lane="autodock-gpu"] p[aria-label]')?.getAttribute('aria-label')).toBe('5 of 10 molecules'));

    expect(streamOpened).toBe(1);                        // an open stream is kept: closing it can miss events and reopening it replays them
    expect(streamClosed).toBe(0);
    expect(lastStreamOpts).toBe(stream);
    act(() => {
      lastStreamOpts?.onEvents?.([{ seq: 1, ts: '2026-11-26T12:00:00Z', type: 'result', ligand: 'after_refetch', engine: 'autodock-gpu', status: 'done', score: -7, invalid: null } as unknown as StreamEvent]);
    });
    await waitFor(() => expect(container.querySelector('[data-live-engine-group="autodock-gpu"]')?.textContent).toContain('kJ/mol'));
  });

  it('N083: the stream is opened again when the screen\'s own address or epoch changes', async () => {
    const { qc } = await mountRunLive();
    currentRunData = { ...currentRunData!, epoch: 2 };
    await act(async () => {
      await qc.invalidateQueries({ queryKey: keys.run(RUN_ID) });
    });
    await waitFor(() => expect(streamOpened).toBe(2));
    expect(streamClosed).toBe(1);
  });

  it('N084: a snapshot read asked for by the stream (it is quiet: nothing arrived for 30 s) reads the run document again', async () => {
    await mountRunLive();
    const reads = runReads;
    act(() => lastStreamOpts?.onResync?.('quiet'));
    await waitFor(() => expect(runReads).toBe(reads + 1));
  });
});

describe('RUN.LIVE when the screen changes under the page', () => {
  it('F205: the leading molecules and lane figures of the first screen do not stay on the second', async () => {
    const { container, router } = await mountRunLive();
    act(() => {
      lastStreamOpts?.onEvents?.([
        { seq: 1, ts: '2026-11-26T12:00:00Z', type: 'engine.progress', engine: 'autodock-gpu', done: 9, total: 10, rate_per_s: 2, eta_s: 1 } as unknown as StreamEvent,
        resultEvent(2, 'first_screen_mol', 'autodock-gpu', -9.1) as unknown as StreamEvent,
      ]);
    });
    await waitFor(() => expect(container.querySelector('[data-live-top-hits]')).toBeTruthy());
    expect(container.querySelector('[data-engine-lane="autodock-gpu"] p[aria-label]')?.getAttribute('aria-label')).toBe('9 of 10 molecules');
    expect(container.textContent).toContain('first_screen_mol');

    // Ctrl+K, "find screen": the same page component, another id, a finished screen.
    currentRunData = {
      ...(currentRunData as Record<string, unknown>),
      id: 'other-screen',
      name: 'Other screen',
      status: 'done',
      active: false,
      engines: [{ id: 'autodock-gpu', status: 'done', done: 4, expected: 10, total: 10 }],
    };
    void router.navigate({ to: '/screens/$id', params: { id: 'other-screen' } });
    await screen.findByRole('heading', { name: 'Other screen' });
    expect(container.querySelector('[data-live-top-hits]')).toBeNull();
    expect(container.textContent).not.toContain('first_screen_mol');
    expect(container.querySelector('[data-engine-lane="autodock-gpu"] p[aria-label]')?.getAttribute('aria-label')).toBe('4 of 10 molecules');
  });
});

// ---- F019 --------------------------------------------------------------------------------------------------------------------
describe('RUN.LIVE leading molecules after a reload', () => {
  afterEach(() => {
    (api.GET as unknown as Mock).mockImplementation(async () => ({ data: { lines: [] } }));
  });

  it('F019: starts from the server\'s best rows of each engine instead of from nothing, and asks for no more than the panel shows', async () => {
    const asked: Array<{ sort?: string; limit?: number }> = [];
    (api.GET as unknown as Mock).mockImplementation(async (path: string, init?: { params?: { query?: { sort?: string; limit?: number } } }) => {
      if (path !== '/api/runs/{id}/results') return { data: { lines: [] } };
      const query = init?.params?.query ?? {};
      asked.push(query);
      const engine = String(query.sort).split('.')[0]!;
      const score = { state: 'value', value: -9.9, unit: 'kcal/mol', direction: 'lower_better', basis: engine };
      return { data: { rows: [{ ligand: `${engine}_best`, rank: 1, status: 'done', engines: { [engine]: { status: 'done', score, invalid: null } } }], total: 1 } };
    });
    const { container } = await mountRunLive({ counts: { done: 3, failed: 0, skipped: 0 } });
    await waitFor(() => expect(container.querySelector('[data-live-engine-group="gnina"]')).toBeTruthy());
    expect(asked.map((q) => q.sort).sort()).toEqual(['autodock-gpu.score:best', 'dynamicbind.score:best', 'gnina.score:best']);
    expect(asked.every((q) => q.limit === LIVE_TOP_K)).toBe(true);
    expect(container.querySelector('[data-live-engine-group="gnina"]')!.textContent).toContain('gnina_best');
  });

  it('F019: asks for nothing when no molecule has been scored yet', async () => {
    const asked: string[] = [];
    (api.GET as unknown as Mock).mockImplementation(async (path: string) => {
      asked.push(path);
      return { data: { lines: [] } };
    });
    await mountRunLive({ counts: { done: 0, failed: 0, skipped: 0 } });
    expect(asked).not.toContain('/api/runs/{id}/results');
  });
});

describe('RUN.LIVE leading molecules on a large screen', () => {
  it('F019: shows the best five of each engine after 20,000 scores arrived in batches of 50', async () => {
    const { container } = await mountRunLive();
    for (let batch = 0; batch < 400; batch++) {
      const events = Array.from({ length: 50 }, (_, i) => {
        const n = batch * 50 + i;
        return resultEvent(n + 1, `mol-${n}`, 'autodock-gpu', -4 - (n % 977) / 100) as unknown as StreamEvent;
      });
      act(() => {
        lastStreamOpts?.onEvents?.(events);
      });
    }
    const group = container.querySelector('[data-live-engine-group="autodock-gpu"]')!;
    const links = Array.from(group.querySelectorAll('a'));
    expect(links).toHaveLength(5);
    // -4 - 9.76 = -13.76 is the best score; mol-976, mol-1953, ... share it, and the first five of them by name lead.
    expect(links.map((a) => (a.textContent ?? '').slice(0, 9))).toEqual(['mol-10746', 'mol-11723', 'mol-12700', 'mol-13677', 'mol-14654']);
  }, 30_000);                                                   // 400 batches of 50 results: 1 s alone, 7 s on a loaded machine
});
