// N117: the top bar's graphics-card chip has an amber dot "when the self-test is stale" (UX_SPEC 2.2). It was on for every engine whose state is `check_again`, and that state is also
// what an engine with no self-test at all (Vina-GPU) stays in for ever, so the dot was on for good with nothing to run again. The status document says which engines have a
// self-test (`has_selftest`, the same fact that keeps such an engine out of Home's stale-self-test items); a server that says nothing is read as before.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, type StatusDoc } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { GpuChip, InstallPill, TopBar, hasStaleSelftest } from './TopBar';

type Engines = StatusDoc['engines'];
/** An engine of the status strip: `has` is the server's `has_selftest`, left out when it is undefined (a server that sends none). */
const engine = (id: string, state: string, has?: boolean, age: number | null = null) => ({ id, state, selftest_age_s: age, ...(has === undefined ? {} : { has_selftest: has }) }) as unknown as Engines[number];

describe('hasStaleSelftest', () => {
  it('is true for an engine in check_again that has a self-test: it is old, was run on another card, or has not been run yet', () => {
    expect(hasStaleSelftest([engine('autodock-gpu', 'ready', true, 100), engine('gnina', 'check_again', true, 9 * 86_400)])).toBe(true);
    expect(hasStaleSelftest([engine('boltz2', 'check_again', true, null)])).toBe(true);
  });

  it('is false when the only engines in check_again are ones with no self-test (Vina-GPU): there is nothing to run again', () => {
    expect(hasStaleSelftest([engine('vina-gpu', 'check_again', false)])).toBe(false);
    expect(hasStaleSelftest([engine('autodock-gpu', 'ready', true, 3600), engine('vina-gpu', 'check_again', false)])).toBe(false);
  });

  it('still warns about an engine that has a self-test when one without is in check_again beside it', () => {
    expect(hasStaleSelftest([engine('vina-gpu', 'check_again', false), engine('gnina', 'check_again', true, 9 * 86_400)])).toBe(true);
  });

  it('is false while every engine is in another state, and for no engines', () => {
    expect(hasStaleSelftest([engine('autodock-gpu', 'ready', true, 3600), engine('gnina', 'needs_repair', true, 3600), engine('boltz2', 'not_installed', true)])).toBe(false);
    expect(hasStaleSelftest([])).toBe(false);
  });

  it('reads a status that says nothing about it (an older server) as it always did: check_again is stale', () => {
    expect(hasStaleSelftest([engine('gnina', 'check_again')])).toBe(true);
  });
});

describe('the graphics-card chip', () => {
  const gpu = { id: '0', name: 'NVIDIA RTX 5070 Laptop GPU', memory_total_mb: 8151, memory_used_mb: 1021, utilisation_pct: 3, power_w: 10, temperature_c: 40, sampled_at: '2026-12-05T12:00:00.000Z', unavailable_reason: null };
  const status = (engines: Engines) => ({ gpus: [gpu], engines }) as unknown as StatusDoc;
  async function show(doc: StatusDoc) {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const root = createRootRoute({ component: () => <Outlet /> });
    const index = createRoute({ getParentRoute: () => root, path: '/', component: () => <GpuChip status={doc} /> });
    const router = createRouter({ routeTree: root.addChildren([index]), history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(<RouterProvider router={router} />);
    await router.load();
    return (await screen.findByRole('link')) as HTMLElement;
  }
  const dot = (chip: HTMLElement) => chip.querySelector('span[aria-hidden="true"]') as HTMLElement;

  it('has the amber dot and says the self-test is stale when an engine that has a self-test is in check_again', async () => {
    const chip = await show(status([engine('autodock-gpu', 'ready', true, 60), engine('gnina', 'check_again', true, 9 * 86_400)]));
    expect(dot(chip).className).toContain('bg-warn');
    expect(chip.getAttribute('title')).toBe('The engine self-test is stale. Open Engines to run it again.');
    expect(chip.textContent).toContain('The engine self-test is stale.');
  });

  it('has the green dot when the only engine in check_again is one with no self-test (Vina-GPU)', async () => {
    const chip = await show(status([engine('autodock-gpu', 'ready', true, 60), engine('vina-gpu', 'check_again', false)]));
    expect(dot(chip).className).toContain('bg-ok');
    expect(dot(chip).className).not.toContain('bg-warn');
    expect(chip.getAttribute('title')).toContain('NVIDIA RTX 5070 Laptop GPU');
    expect(chip.textContent).not.toContain('self-test');
  });
});

// Before the first status arrived the chip read "Nothing needs you": a claim nobody had checked. It keeps its place and is not shown until there is an answer.
describe('the Needs-you chip', () => {
  const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is not shown until the first status arrives, then says what the status says', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    let release: () => void = () => undefined;
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
      if (path === '/api/status') {
        return new Promise((resolve) => {
          release = () => resolve(answer({ needs_you: 3, gpus: [], engines: [], attention: 0, install: null }));
        });
      }
      return answer({ attention: [], attention_more: 0, install: null });
    }) as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRootRoute({ component: () => <TopBar onPalette={() => undefined} onWhy={() => undefined} signedIn /> });
    const router = createRouter({ routeTree: root.addChildren([]), history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await router.load();
    const chip = (await waitFor(() => {
      const found = document.querySelector('[data-needs-you]');
      expect(found).not.toBeNull();
      return found;
    })) as HTMLElement;
    expect(chip.className).toContain('invisible');
    release();
    await waitFor(() => expect(chip.className).not.toContain('invisible'));
    expect(chip.getAttribute('data-needs-you')).toBe('3');
  });
});

// The pill asked `install/current` every 2 s on every page for as long as the tab was open, whether or not an install was on. The status strip (polled anyway) says
// whether one is on; only then is the progress asked for, and a pill that was shown is gone the moment the status stops saying so.
describe('the install pill', () => {
  const running = { install: { id: 'inst01', status: 'running', progress: { fraction: 0.4, indeterminate: false } } };
  const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The pill with a button that makes the status stop saying an install is on, the way the status strip does when the install ends. */
  function Harness({ initial }: { initial: boolean }) {
    const [on, setOn] = useState(initial);
    return (
      <>
        <button type="button" onClick={() => setOn(false)}>
          status says no install
        </button>
        <InstallPill enabled active={on} />
      </>
    );
  }

  async function show(active: boolean) {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const get = vi.spyOn(api, 'GET').mockResolvedValue(answer(running));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRootRoute({ component: () => <Outlet /> });
    const index = createRoute({ getParentRoute: () => root, path: '/', component: () => <Harness initial={active} /> });
    const router = createRouter({ routeTree: root.addChildren([index]), history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await router.load();
    return { get };
  }
  const pill = () => document.querySelector('[data-install-pill]');

  it('asks nothing and shows nothing while the status says no install is on', async () => {
    const { get } = await show(false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(get).not.toHaveBeenCalled();
    expect(pill()).toBeNull();
  });

  it('asks for the progress and shows it while the status says an install is on', async () => {
    const { get } = await show(true);
    await waitFor(() => expect(pill()).not.toBeNull());
    expect(get.mock.calls.map((call) => call[0])).toContain('/api/install/current');
    expect(pill()?.getAttribute('aria-label')).toContain('40');
  });

  it('is gone when the status stops saying an install is on, though the last answer it has still says running', async () => {
    await show(true);
    await waitFor(() => expect(pill()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'status says no install' }));
    await waitFor(() => expect(pill()).toBeNull());
  });
});
