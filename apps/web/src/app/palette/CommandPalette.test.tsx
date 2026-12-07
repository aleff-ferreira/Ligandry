// The command palette (UX_SPEC 2.6), Why group: "Why is Start blocked?" focuses the first open Decision. It ran
// document.querySelector('[data-decision]')?.focus(), an attribute no element carries (the cards carry data-decision-card), and the optional
// chain made the miss silent: a help action that did nothing (F234). It now uses the plan module's own focusFirstDecision and, on a page that
// shows no Decision, takes the person to the review step, where the Decisions are listed.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enginesQuery, installCurrentQuery, librariesQuery, receptorsQuery, runsQuery } from '../../shared/api';
import { wizard } from '../../shared/plan';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { CommandPalette } from './CommandPalette';

function Page({ withDecision, scope = 'why' }: { withDecision: boolean; scope?: 'all' | 'why' }) {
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
      <CommandPalette open={open} onOpenChange={setOpen} scope={scope} />
    </>
  );
}

async function renderPalette(withDecision: boolean, scope: 'all' | 'why' = 'why') {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(enginesQuery().queryKey, []);
  qc.setQueryData(installCurrentQuery().queryKey, { install: null } as never);
  qc.setQueryData(runsQuery().queryKey, [] as never);
  qc.setQueryData(receptorsQuery().queryKey, [] as never);
  qc.setQueryData(librariesQuery().queryKey, [] as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({ getParentRoute: () => root, path: '/', component: () => <Page withDecision={withDecision} scope={scope} /> });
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

// N103: "Copy link to this view" called navigator.clipboard.writeText bare: a page the Clipboard API is closed to (plain http on a LAN name, a refused permission) threw in the
// handler and a refusal was an unhandled rejection with no word. The shared copy helper never throws; the toast says Copied, or carries the link so that it can be copied by hand.
describe('Copy link to this view', () => {
  const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  const copyLink = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Open the palette' }));
    await userEvent.click(await screen.findByText('Copy link to this view'));
    await later(40);
  };

  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
    if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
    else Reflect.deleteProperty(document, 'execCommand');
  });

  it('copies the address of the view and says Copied', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ writeText });
    await renderPalette(false, 'all');
    await copyLink();
    expect(writeText).toHaveBeenCalledWith(window.location.href);
    expect(screen.getByText('Copied')).not.toBeNull();
  });

  it('does not leave a rejection unhandled when the browser refuses, and puts the address in the message so that it can be copied by hand', async () => {
    clipboard({ writeText: () => Promise.reject(new Error('denied')) });
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    await renderPalette(false, 'all');
    await copyLink();
    expect(unhandled).toEqual([]);
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByText(`Could not copy it. Select it here and copy it yourself: ${window.location.href}`)).not.toBeNull();
  });

  it('does not throw where there is no Clipboard API, and says the same', async () => {
    clipboard(undefined);
    Object.defineProperty(document, 'execCommand', { value: undefined, configurable: true });
    await renderPalette(false, 'all');
    await copyLink();
    expect(unhandled).toEqual([]);
    expect(screen.getByText(/^Could not copy it\. Select it here/)).not.toBeNull();
  });
});

// H7 (e): the palette is a dialog opened by state, built on cmdk's own dialog, which gives Radix no `onCloseAutoFocus` to hand the focus back with (the fix of N101 reaches Dialog
// and Sheet only). Closing it left the focus at the top of the page: a keyboard user pressed Ctrl+K, chose or gave up, and had lost their place (WCAG 2.4.3).
describe('focus when the palette closes', () => {
  // Found once, before the palette opens: an open dialog hides the rest of the page from the accessibility tree, so the button cannot be asked for by role while it is open.
  const find = () => screen.getByRole('button', { name: 'Open the palette' });

  it('gives it back to the element that had it when the palette opened, whether the person gives up with Esc or chooses an entry that stays on the page', async () => {
    await renderPalette(false, 'all');
    const opener = find();
    await userEvent.click(opener);
    await screen.findByPlaceholderText('Search or run...');
    expect(document.activeElement).not.toBe(opener);                                     // the focus is in the palette
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(opener));

    await userEvent.click(opener);
    await userEvent.click(await screen.findByText('Copy link to this view'));            // runs, toasts, and stays on this page
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('does not take the focus from where the chosen entry put it (the first open Decision), not even after the palette has closed', async () => {
    await renderPalette(true, 'why');
    await userEvent.click(find());
    await userEvent.click(await screen.findByText('Why is Start blocked?'));             // moves the focus to the Decision
    const radio = screen.getByRole('radio', { name: 'Dock as it is' });
    await waitFor(() => expect(document.activeElement).toBe(radio));
    await later(150);
    expect(document.activeElement).toBe(radio);
  });
});
