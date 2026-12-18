// The Engines step as a page (UX_SPEC 4.4): the margin note `Ligandry recommends ... for this computer. [Use this]` on a new draft (F161).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, keys, type Draft } from '../../../shared/api';
import { planFixtures as f, wizard } from '../../../shared/plan';
import { CapabilitiesProvider, useShellSlots } from '../../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../../shared/ui';
import { NewEnginesPage } from './NewEnginesPage';

const ok = <T,>(data: T) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

async function mountEngines(draft: Draft, engines = f.engineList()) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  let stored = draft;
  const plan = f.planDoc({ draft_id: draft.id, draft_hash: draft.draft_hash });
  wizard.bind({
    transport: {
      listDrafts: async () => [stored],
      createDraft: async () => stored,
      patchDraft: async (_id, _etag, body) => {
        stored = { ...stored, ...(body as Partial<Draft>) };
        return stored;
      },
      computePlan: async () => plan,
      getPlan: async () => plan,
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(keys.engines(), engines);
  client.setQueryData(keys.defaults(), f.defaultsDoc());
  vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { path?: { id?: string } } }) => {
    if (path === '/api/engines') return ok(engines);
    if (path === '/api/engines/{id}/schema') return ok(f.engineSchema(init?.params?.path?.id === 'gnina' ? 'gnina' : 'autodock-gpu'));
    if (path === '/api/devices') return ok({ devices: [] });
    return ok({});
  }) as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const route = createRoute({ getParentRoute: () => root, path: '$', component: () => <NewEnginesPage /> });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/screens/new/engines'] }) });
  const view = render(
    <QueryClientProvider client={client}>
      <CapabilitiesProvider flags={{}} loaded={true}>
        <TooltipProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </TooltipProvider>
      </CapabilitiesProvider>
    </QueryClientProvider>,
  );
  await router.load();
  return view;
}

describe('NEW.ENGINES margin note Use this (F161)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });
  const entries = () => (wizard.getState().effective?.engines ?? []).map((e) => [e.id, e.use]);
  /** The shell draws the margin; the page hands it the note, and its button is this function. */
  const useThis = async () => {
    const note = await waitFor(() => {
      const unsure = useShellSlots.getState().marginNotes?.unsure;
      if (!unsure) throw new Error('no recommendation in the margin yet');
      return unsure;
    });
    expect(note.text).toBe('Ligandry recommends AutoDock-GPU and GNINA for this computer.');
    act(() => note.onUseThis());
  };

  it('on a new draft, which lists no engine, Use this adds the ready ones: the button does something', async () => {
    await mountEngines(f.draftDoc({ engines: [] }));
    await screen.findByText('How should we dock?');

    await useThis();

    await waitFor(() => expect(entries()).toEqual([['autodock-gpu', true], ['gnina', true]]));
    // What the note recommends is now what the draft says, so the note goes.
    await waitFor(() => expect(useShellSlots.getState().marginNotes?.unsure ?? null).toBeNull());
  });

  it('adds each ready engine with the preset it recommends, the same entry that switching its card on makes', async () => {
    await mountEngines(f.draftDoc({ engines: [] }));
    await screen.findByText('How should we dock?');
    await useThis();
    await waitFor(() => expect(entries()).toEqual([['autodock-gpu', true], ['gnina', true]]));
    expect((wizard.getState().effective?.engines ?? []).map((e) => e.preset)).toEqual(['balanced', 'balanced']);
  });

  it('writes an eligible manual choice to the draft without adding it to the recommendation', async () => {
    await mountEngines(f.draftDoc({ engines: [] }), f.engineList({
      'vina-gpu': { installed: true, state: 'check_again', usable: true, has_selftest: false, health: f.engineDoc('gnina').health },
    }));
    const boxes = await screen.findAllByRole('checkbox', { name: /Use this engine/ });
    const vina = boxes.find((box) => box.closest('[data-engine-card="vina-gpu"]')) as HTMLButtonElement;
    expect(vina.getAttribute('aria-checked')).toBe('false');
    await useThis();
    await waitFor(() => expect(entries()).toEqual([['autodock-gpu', true], ['gnina', true]]));
    act(() => vina.click());
    await waitFor(() => expect(entries()).toEqual([['autodock-gpu', true], ['gnina', true], ['vina-gpu', true]]));
    expect(screen.getByText('No self-test')).not.toBeNull();
  });

  it('switching an engine card on in a draft that lists none adds it with the preset it recommends too', async () => {
    await mountEngines(f.draftDoc({ engines: [] }));
    const boxes = await screen.findAllByRole('checkbox', { name: /Use this engine/ });

    act(() => boxes[0]!.click());

    await waitFor(() => expect((wizard.getState().effective?.engines ?? []).map((e) => [e.id, e.use, e.preset])).toEqual([['autodock-gpu', true, 'balanced']]));
  });

  it('on a draft that lists the engines but turned one off, Use this switches it on and adds nothing twice', async () => {
    await mountEngines(f.draftDoc({ engines: [f.draftEngine('autodock-gpu', { use: false }), f.draftEngine('gnina')] }));
    await screen.findByText('How should we dock?');

    await useThis();

    await waitFor(() => expect(entries()).toEqual([['autodock-gpu', true], ['gnina', true]]));
  });
});
