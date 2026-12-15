// @copy-domains: engines install
// H8: an engine with no self-test (Vina-GPU) stays in `check_again` for ever: the server has nothing to check it with and says so (`engines[].has_selftest` of the status document).
// Its card read "Check again" in the amber of a pending check and offered a self-test it cannot run. The state is still the server's; the page says what is true and offers nothing.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, type ComponentDoc, type StatusDoc } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { cardFor } from './card';
import { EnginesPage } from './EnginesPage';

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const part = (id: string, title: string, over: Partial<ComponentDoc> = {}): ComponentDoc =>
  ({ id, name: title, title, description: '', group: 'engine', engine_id: id, installed: true, state: 'check_stale', reasons: [], remote_possible: false, requires: [], size_mb: 1, status: 'ok', ...over }) as ComponentDoc;
const engineStatus = (id: string, state: string, has?: boolean) => ({ id, state, selftest_age_s: null, ...(has === undefined ? {} : { has_selftest: has }) });
const status = (engines: unknown[]) => ({ engines }) as unknown as StatusDoc;

describe('cardFor an engine that has no self-test', () => {
  const vina = part('vina-gpu', 'Vina-GPU');

  it('says so in the self-test line and marks the card, when the status says the engine has no self-test', () => {
    const card = cardFor(vina, null, {}, status([engineStatus('vina-gpu', 'check_again', false)]));
    expect(card.noSelfTest).toBe(true);
    expect(card.state).toBe('check_stale');                                       // the state is the server's
    expect(card.selfTestText).toBe('This engine has no self-test.');
  });

  it('reads an engine that has a self-test, or a status that says nothing about it (an older server), as before', () => {
    for (const engines of [[engineStatus('vina-gpu', 'check_again', true)], [engineStatus('vina-gpu', 'check_again')], [], undefined]) {
      const card = cardFor(vina, { selftest: null } as never, {}, engines ? status(engines) : undefined);
      expect(card.noSelfTest, JSON.stringify(engines)).toBe(false);
      expect(card.selfTestText).toBe('Not tested on this computer yet');
    }
  });

  it('is about the engine of the card, not another one that has none', () => {
    const card = cardFor(part('gnina', 'GNINA'), { selftest: null } as never, {}, status([engineStatus('vina-gpu', 'check_again', false), engineStatus('gnina', 'check_again', true)]));
    expect(card.noSelfTest).toBe(false);
  });
});

describe('Engines and tools: the cards of an engine with and without a self-test', () => {
  beforeEach(() => {
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
      if (path === '/api/components') return ok([part('vina-gpu', 'Vina-GPU'), part('gnina', 'GNINA')]);
      if (path === '/api/engines') return ok([]);
      if (path === '/api/status') return ok(status([engineStatus('vina-gpu', 'check_again', false), engineStatus('gnina', 'check_again', true)]));
      if (path === '/api/system') return ok({});
      throw new AppError({ code: 'SERVER', status: 500, title: 'not needed here' });
    }) as never);
  });
  afterEach(() => vi.restoreAllMocks());

  async function open() {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const root = createRootRoute({ component: Outlet });
    const page = createRoute({ getParentRoute: () => root, path: '/engines', component: EnginesPage });
    const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/engines'] }) });
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await router.load();
    await screen.findByText('This engine has no self-test.');                  // GNINA's: the status has been read when it appears
  }
  const card = (id: string) => document.querySelector<HTMLElement>(`[data-component-card="${id}"]`) as HTMLElement;

  it('says plainly that the engine has no self-test, with no Check again and nothing to run', async () => {
    await open();
    const vina = within(card('vina-gpu'));
    expect(vina.getByText('This engine has no self-test.')).not.toBeNull();
    expect(vina.getByText('No self-test')).not.toBeNull();
    expect(vina.queryByText('Check again')).toBeNull();
    expect(vina.queryByRole('button', { name: 'Run self-test' })).toBeNull();
    expect(card('vina-gpu').getAttribute('data-state')).toBe('check_stale');
    expect(card('vina-gpu').querySelector('[data-status]')?.getAttribute('data-status')).not.toBe('heads_up');
  });

  it('shows engine facts without local maintenance actions on the hosted bench', async () => {
    vi.stubEnv('VITE_LIGANDRY_HOSTED', '1');
    try {
      await open();
      expect(card('gnina').getAttribute('data-state')).toBe('check_stale');
      expect(document.querySelector('[data-card-action]')).toBeNull();
      expect(document.querySelector('[data-updates-card]')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Run self-test' })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('leaves the card of an engine that has a self-test as it was', async () => {
    await open();
    const gnina = within(card('gnina'));
    expect(gnina.getByText('Check again')).not.toBeNull();
    expect(gnina.getByRole('button', { name: 'Run self-test' })).not.toBeNull();
    expect(gnina.queryByText('This engine has no self-test.')).toBeNull();
    expect(card('gnina').querySelector('[data-status]')?.getAttribute('data-status')).toBe('heads_up');
  });
});
