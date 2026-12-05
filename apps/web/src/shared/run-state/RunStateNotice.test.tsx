// F203: a page of results says so when the screen behind it is live or ended before the end, and says nothing when it is over.
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RunStateNotice } from './RunStateNotice';
import type { RunStateDoc } from './runState';

const ONE_ENGINE = { counts: { done: 2 }, expected: { ligands: 4, pairs: 4, per_engine: { apislow: 4 } } };

async function mountNotice(run: RunStateDoc | undefined) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/', component: () => <RunStateNotice id="abc123" run={run} /> });
  const stub = createRoute({ getParentRoute: () => root, path: '$', component: () => <div>stub</div> });
  const router = createRouter({ routeTree: root.addChildren([page, stub]), history: createMemoryHistory({ initialEntries: ['/'] }) });
  const rendered = render(<RouterProvider router={router} />);
  await router.load();
  return rendered;
}

describe('RunStateNotice', () => {
  it('says the screen is still running, how far it got, and that the page refreshes by itself', async () => {
    const { container } = await mountNotice({ status: 'running', paused: false, ...ONE_ENGINE });
    const notice = container.querySelector('[data-run-state="running"]')!;
    expect(notice.textContent).toContain('This screen is still running: 2 of 4 molecules docked.');
    expect(notice.textContent).toContain('This page refreshes by itself.');
  });

  it('says a stopped screen holds only the molecules that were docked, and links to the page that continues it', async () => {
    const { container } = await mountNotice({ status: 'stopped', ...ONE_ENGINE });
    const notice = container.querySelector('[data-run-state="stopped"]')!;
    expect(notice.textContent).toContain('This screen was stopped before it finished: 2 of 4 molecules docked.');
    expect(notice.textContent).toContain('not the whole set');
    const link = screen.getByRole('link', { name: 'Open the progress page' });
    expect(link.getAttribute('href')).toBe('/screens/abc123');
  });

  it('has a sentence for a screen found interrupted, a failed one, a paused one and a queued one', async () => {
    expect((await mountNotice({ status: 'interrupted', ...ONE_ENGINE })).container.textContent).toContain('This screen stopped when Ligandry stopped: 2 of 4 molecules docked.');
    cleanup();
    expect((await mountNotice({ status: 'failed', ...ONE_ENGINE })).container.textContent).toContain('This screen ended with an error before it finished');
    cleanup();
    expect((await mountNotice({ status: 'running', paused: true, ...ONE_ENGINE })).container.textContent).toContain('This screen is paused: 2 of 4 molecules docked.');
    cleanup();
    expect((await mountNotice({ status: 'queued', counts: {} })).container.textContent).toContain('This screen is queued.');
  });

  it('counts molecule and engine pairs when several engines run', async () => {
    const { container } = await mountNotice({ status: 'running', counts: { done: 3 }, expected: { ligands: 4, pairs: 8, per_engine: { a: 4, b: 4 } } });
    expect(container.textContent).toContain('3 of 8 molecule and engine pairs docked');
  });

  it('draws nothing for a finished screen or a document it has not read', async () => {
    expect((await mountNotice({ status: 'done', ...ONE_ENGINE })).container.querySelector('[data-run-state]')).toBeNull();
    cleanup();
    expect((await mountNotice(undefined)).container.querySelector('[data-run-state]')).toBeNull();
  });
});
