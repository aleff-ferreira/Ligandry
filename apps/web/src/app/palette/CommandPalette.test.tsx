// The command palette (UX_SPEC 2.6), Why group: "Why is Start blocked?" focuses the first open Decision. It ran
// document.querySelector('[data-decision]')?.focus(), an attribute no element carries (the cards carry data-decision-card), and the optional
// chain made the miss silent: a help action that did nothing (F234). It now uses the plan module's own focusFirstDecision and, on a page that
// shows no Decision, takes the person to the review step, where the Decisions are listed.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enginesQuery, installCurrentQuery, librariesQuery, receptorsQuery, runsQuery } from '../../shared/api';
import { wizard } from '../../shared/plan';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { CommandPalette } from './CommandPalette';

function Page({ withDecision }: { withDecision: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <main>
        {withDecision ? (
          <div data-decision-card="dec-0">
            <input type="radio" name="dec-0" aria-label="Dock as it is" />
            <button type="button">Other way</button>
          </div>
        ) : (
          <p>No decision here</p>
        )}
      </main>
      <button type="button" onClick={() => setOpen(true)}>
        Open the palette
      </button>
      <CommandPalette open={open} onOpenChange={setOpen} scope="why" />
    </>
  );
}

async function renderPalette(withDecision: boolean) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(enginesQuery().queryKey, []);
  qc.setQueryData(installCurrentQuery().queryKey, { install: null } as never);
  qc.setQueryData(runsQuery().queryKey, [] as never);
  qc.setQueryData(receptorsQuery().queryKey, [] as never);
  qc.setQueryData(librariesQuery().queryKey, [] as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({ getParentRoute: () => root, path: '/', component: () => <Page withDecision={withDecision} /> });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div data-testid="stub">stub</div> });
  const router = createRouter({ routeTree: root.addChildren([index, stub]), history: createMemoryHistory({ initialEntries: ['/'] }) });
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
  return { router };
}

const choose = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Open the palette' }));                 // a real element holds focus when the palette opens
  await userEvent.click(await screen.findByText('Why is Start blocked?'));
};
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Why is Start blocked?', () => {
  it('moves focus to the first open Decision, and keeps it there once the palette has closed', async () => {
    await import('../../shared/plan');                                                  // the usual case: a person who was in the wizard has the module already
    await renderPalette(true);
    await choose();
    const radio = screen.getByRole('radio', { name: 'Dock as it is' });
    await waitFor(() => expect(document.activeElement).toBe(radio));
    await later(150);                                                                   // closing the dialog must not take the focus back from the Decision
    expect(document.activeElement).toBe(radio);
  });

  it('takes the person to the review step when this page shows no Decision', async () => {
    const { router } = await renderPalette(false);
    await choose();
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens/new/review'));
    expect(router.state.location.search).toEqual({});
  });

  it('opens the review of the draft the wizard holds, so the Decisions are the ones that block it', async () => {
    const draftId = '0123456789ab';
    vi.spyOn(wizard, 'getState').mockReturnValue({ draftId } as never);
    const { router } = await renderPalette(false);
    await choose();
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens/new/review'));
    expect(String((router.state.location.search as { draft?: unknown }).draft)).toBe(draftId);
  });
});
