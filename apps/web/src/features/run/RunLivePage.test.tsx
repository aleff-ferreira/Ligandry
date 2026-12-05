// Unit tests for RUN.LIVE (F13 O3 multi-engine mixed-scale live feed & O7 controls_first stage).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runQuery, type StreamEvent, type StreamHandle, type StreamState } from '../../shared/api';
import type * as ApiModule from '../../shared/api';
import type * as ShellModule from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { RunLivePage } from './RunLivePage';

interface CapturedStreamOpts {
  onState?: (s: StreamState) => void;
  onEvents?: (events: StreamEvent[]) => void;
  onResync?: () => void;
}

let lastStreamOpts: CapturedStreamOpts | null = null;
let currentRunData: Record<string, unknown> | null = null;

vi.mock('../../shared/api', async (importOriginal) => {
  const orig = await importOriginal<typeof ApiModule>();
  return {
    ...orig,
    runQuery: (runId: string) => ({
      queryKey: orig.keys.run(runId),
      queryFn: async () => currentRunData,
      staleTime: Infinity,
    }),
    openStream: (opts: CapturedStreamOpts): StreamHandle => {
      lastStreamOpts = opts;
      return {
        close: () => undefined,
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
  usePageShortcut: () => undefined,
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

  if (runData.status === 'running' || runData.status === 'queued') {
    await waitFor(() => {
      expect(lastStreamOpts?.onEvents).toBeTypeOf('function');
    });
  } else {
    // a screen that has ended opens no stream: wait for the page itself
    await waitFor(() => {
      expect(utils.container.querySelector('h1')).not.toBeNull();
    });
  }

  return utils;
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
