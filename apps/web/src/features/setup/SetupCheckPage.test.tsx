// @copy-domains: install
// SETUP.CHECK (UX_SPEC 3.6): "Copy as JSON" called navigator.clipboard.writeText bare and said nothing, whether it worked or not (N103). The shared copy helper never throws
// and never leaves a rejection unhandled; the person is told that it was copied, or, when the browser will not copy, is given the text to select and copy by hand.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../shared/api';
import { resetSelection } from '../../shared/system';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { SetupCheckPage } from './SetupCheckPage';

const CHECKS = [
  { id: 'P01', group: 'computer', status: 'ok', title: 'Operating system', detail: 'Ubuntu 24.04 (WSL2)', fixes: [], blocks: [], measured: {}, state_id: null, how_we_know: 'uname', evidence: null },
  { id: 'P05', group: 'gpu', status: 'ok', title: 'Graphics card', detail: 'NVIDIA RTX 5070 Laptop, 8 GB', fixes: [], blocks: [], measured: {}, state_id: null, how_we_know: 'nvidia-smi', evidence: null },
];
const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;

async function open() {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/preflight') return answer({ worst: 'ok', title: 'This computer is ready', checks: CHECKS, prefix: { path: '~/.ligandry', ok: true, problems: [] }, system_step: null, network_speed: null });
    if (path === '/api/system') return answer({ gpus: [], wsl: true, prefix: { path: '~/.ligandry', exists: false, state: 'absent' } });
    if (path === '/api/profiles') return answer({ profiles: [] });
    if (path === '/api/components') return answer([]);
    throw new Error(`unexpected GET ${path}`);
  }) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  const check = createRoute({ getParentRoute: () => root, path: '/setup/check', component: SetupCheckPage });
  const router = createRouter({ routeTree: root.addChildren([check]), history: createMemoryHistory({ initialEntries: ['/setup/check'] }) });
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
  await screen.findByRole('button', { name: 'Copy as JSON' });
}

const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));

beforeEach(() => {
  resetSelection();
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  if (original) Object.defineProperty(navigator, 'clipboard', original);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
  else Reflect.deleteProperty(document, 'execCommand');
  vi.restoreAllMocks();
});

describe('Copy as JSON', () => {
  it('copies the checks as JSON and says Copied', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ writeText });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }));
    await settle();
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = JSON.parse((writeText.mock.calls[0] as unknown as [string])[0]) as Array<{ id: string }>;
    expect(copied.map((c) => c.id)).toEqual(['P01', 'P05']);
    expect(screen.getByText('Copied')).not.toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Details to copy' })).toBeNull();
  });

  it('does not leave a rejection unhandled when the browser refuses, and shows the JSON to select and copy by hand', async () => {
    clipboard({ writeText: () => Promise.reject(new Error('denied')) });
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }));
    await settle();
    expect(unhandled).toEqual([]);
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByText('Your browser did not allow copying. Select the text below and copy it yourself.')).not.toBeNull();
    const field = screen.getByRole('textbox', { name: 'Details to copy' }) as HTMLTextAreaElement;
    expect(field.readOnly).toBe(true);
    expect((JSON.parse(field.value) as Array<{ id: string }>).map((c) => c.id)).toEqual(['P01', 'P05']);
  });

  it('does not throw where there is no Clipboard API, and says the same', async () => {
    clipboard(undefined);
    Object.defineProperty(document, 'execCommand', { value: undefined, configurable: true });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }));
    await settle();
    expect(unhandled).toEqual([]);
    expect(screen.getByText('Your browser did not allow copying. Select the text below and copy it yourself.')).not.toBeNull();
  });

  it('takes the text away again once a later copy works', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    clipboard({ writeText });
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }));
    await settle();
    expect(screen.getByRole('textbox', { name: 'Details to copy' })).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }));
    await settle();
    expect(screen.queryByRole('textbox', { name: 'Details to copy' })).toBeNull();
    expect(screen.getByText('Copied')).not.toBeNull();
  });
});
