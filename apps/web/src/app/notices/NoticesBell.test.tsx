// The notices bell (UX_SPEC 7.3) lists every Needs-attention item that is not snoozed (`GET /api/home/attention`). It used to read the list of Home, which has at most three items
// and says how many more there are, so the number on the bell counted notices that the popover did not show (H3). It shows what the server sends, snoozes through the server,
// says when that fails, and asks for the list again when the status strip's count of notices moves (a notice resolves itself when its check passes).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, attentionQuery, homeQuery, keys, statusQuery, type AttentionItem, type AttentionList, type StatusDoc } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { NoticesBell } from './NoticesBell';

const item = (id: string, code: string, text: string, over: Partial<AttentionItem> = {}): AttentionItem => ({
  id,
  code,
  text,
  blocking: false,
  snoozed_until: null,
  fix: { id: 'open', label: `Fix ${code}`, kind: 'navigate', to: '/engines' },
  ...over,
});
const list = (items: AttentionItem[]): AttentionList => ({ items });
const status = (attention: number) => ({ attention }) as unknown as StatusDoc;
const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

async function renderBell(doc: AttentionList, counted = 3) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(attentionQuery().queryKey, doc);
  qc.setQueryData(statusQuery(false).queryKey, status(counted));                        // present, so the bell never fetches the strip itself
  const root = createRootRoute({ component: () => <NoticesBell enabled /> });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <Outlet /> });
  const router = createRouter({ routeTree: root.addChildren([stub]), history: createMemoryHistory({ initialEntries: ['/'] }) });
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
  return { qc };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the bell', () => {
  const two = list([item('S42:machine', 'S42', 'AutoDock-GPU was built for another card', { blocking: true }), item('ENG-STALE:gnina', 'ENG-STALE', 'GNINA was last tested 9 days ago')]);

  it('counts the notices of the list the server sends, and the popover lists every one of them', async () => {
    const many = list(Array.from({ length: 5 }, (_, n) => item(`X-${n}:a`, `X-${n}`, `notice ${n}`)));
    await renderBell(many, 5);
    const bell = await screen.findByRole('button', { name: '5 notices' });
    expect(bell.textContent).toContain('5');
    await userEvent.click(bell);
    expect(document.querySelectorAll('[data-notice]')).toHaveLength(5);
    for (const n of [0, 1, 2, 3, 4]) expect(screen.getByText(`notice ${n}`)).not.toBeNull();
  });

  it('opens the list with each item, its fix, and no snooze on a blocking one', async () => {
    await renderBell(two);
    await userEvent.click(await screen.findByRole('button', { name: '2 notices' }));
    const blocking = document.querySelector('[data-notice="S42"]') as HTMLElement;
    expect(within(blocking).getByText('AutoDock-GPU was built for another card')).not.toBeNull();
    expect(within(blocking).getByRole('button', { name: 'Fix S42' })).not.toBeNull();
    expect(within(blocking).queryByRole('button', { name: 'Snooze for 7 days' })).toBeNull();
    expect(within(blocking).getByText('Cannot be snoozed')).not.toBeNull();
    const stale = document.querySelector('[data-notice="ENG-STALE"]') as HTMLElement;
    expect(within(stale).getByRole('button', { name: 'Snooze for 7 days' })).not.toBeNull();
  });

  it('is empty in words when the server lists nothing', async () => {
    await renderBell(list([]));
    await userEvent.click(await screen.findByRole('button', { name: 'Notices' }));
    expect(screen.getByText('Nothing needs your attention.')).not.toBeNull();
  });

  it('does not read the list of Home, which has three items and a count of the rest: it never asks for it', async () => {
    const { qc } = await renderBell(two);
    const get = vi.spyOn(api, 'GET').mockResolvedValue(answer(list([])));
    await act(async () => {
      await qc.invalidateQueries({ queryKey: keys.home() });                           // whatever asks Home again asks for the bell's list, and only that
    });
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/home/attention'));
    expect(get).not.toHaveBeenCalledWith('/api/home');
    expect(qc.getQueryData(homeQuery().queryKey)).toBeUndefined();
  });

  it('hides an item snoozed until a later date', async () => {
    const future = new Date(Date.now() + 86400_000).toISOString();
    await renderBell(list([item('A:x', 'A-ONE', 'hidden', { snoozed_until: future }), item('B:x', 'B-TWO', 'shown')]));
    await userEvent.click(await screen.findByRole('button', { name: '1 notice' }));
    expect(screen.queryByText('hidden')).toBeNull();
    expect(screen.getByText('shown')).not.toBeNull();
  });

  it('snoozes for 7 days through the server and shows the list it sends next', async () => {
    await renderBell(two);
    const post = vi.spyOn(api, 'POST').mockResolvedValue(answer({ ok: true, snoozed_until: '2026-12-12T12:00:00.000Z' }));
    const get = vi.spyOn(api, 'GET').mockResolvedValue(answer(list([two.items[0] as AttentionItem])));
    await userEvent.click(await screen.findByRole('button', { name: '2 notices' }));
    await userEvent.click(screen.getByRole('button', { name: 'Snooze for 7 days' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/home/attention/{id}/snooze', { params: { path: { id: 'ENG-STALE:gnina' } }, body: { days: 7 } }));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/home/attention'));
    await waitFor(() => expect(document.querySelector('[data-notice="ENG-STALE"]')).toBeNull());
    expect(screen.getByRole('button', { name: '1 notice' })).not.toBeNull();
  });

  it('says so in the list, with the server words, when the snooze is refused', async () => {
    await renderBell(two);
    vi.spyOn(api, 'POST').mockRejectedValue(new AppError({ code: 'BLOCKING', status: 409, title: 'This notice cannot be snoozed', cause: 'It blocks what you asked for.' }));
    await userEvent.click(await screen.findByRole('button', { name: '2 notices' }));
    await userEvent.click(screen.getByRole('button', { name: 'Snooze for 7 days' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The notice was not snoozed');
    expect(alert.textContent).toContain('This notice cannot be snoozed It blocks what you asked for.');
    expect(document.querySelector('[data-notice="ENG-STALE"]')).not.toBeNull();
  });

  it('asks for the list again when the status strip says the number of notices changed', async () => {
    const { qc } = await renderBell(two, 3);
    const get = vi.spyOn(api, 'GET').mockResolvedValue(answer(list([])));
    await act(async () => {
      qc.setQueryData(statusQuery(false).queryKey, status(3));              // the same count: nothing to ask
    });
    expect(get).not.toHaveBeenCalled();
    await act(async () => {
      qc.setQueryData(statusQuery(false).queryKey, status(0));              // the notices resolved
    });
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/home/attention'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Notices' })).not.toBeNull());
  });
});
