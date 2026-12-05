// Breadcrumb and Stepper (UX_SPEC 8.13) are links of the application. They rendered a bare <a href>, so every click on a breadcrumb parent or a setup step was a full page
// load: the query cache, the scroll position and anything not yet saved were lost. They now open their page inside the router when there is one and stay ordinary
// anchors otherwise (the gallery, a new tab on a modified click). The Stepper also says each step's status in words for assistive technology: the numbered marks are
// hidden from it and the status was only a border colour and an opacity (F252).
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Breadcrumb, Stepper } from './misc';

const crumbs = [{ label: 'Screens', href: '/screens' }, { label: 'Screen one', href: '/screens/abc' }, { label: 'Results' }];
const steps = [
  { id: 'check', label: 'Check', href: '/setup/check', status: 'done' as const },
  { id: 'choose', label: 'Choose', href: '/setup/choose', status: 'current' as const },
  { id: 'review', label: 'Review', href: '/setup/review', status: 'needs_you' as const },
  { id: 'install', label: 'Install', href: '/setup/install', status: 'todo' as const },
];

async function inRouter(ui: ReactElement) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const root = createRootRoute();
  const paths = ['/', '/screens', '/screens/abc', '/setup/check', '/setup/choose', '/setup/review', '/setup/install'];
  const tree = root.addChildren(paths.map((path) => createRoute({ getParentRoute: () => root, path, component: () => ui })));
  const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: ['/setup/choose'] }) });
  render(<RouterProvider router={router} />);
  await router.load();
  await waitFor(() => expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0));
  return router;
}

/** What the page would have done with a click: the document listener sees the event after React has handled it, and stops jsdom from "navigating". */
function watchClicks() {
  const seen: { prevented: boolean }[] = [];
  const spy = (event: Event) => {
    seen.push({ prevented: event.defaultPrevented });
    event.preventDefault();
  };
  document.addEventListener('click', spy);
  return { seen, stop: () => document.removeEventListener('click', spy) };
}

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

describe('Breadcrumb links', () => {
  it('open their page inside the router, without a page load', async () => {
    const router = await inRouter(<Breadcrumb crumbs={crumbs} />);
    const clicks = watchClicks();
    stop = clicks.stop;
    fireEvent.click(screen.getByRole('link', { name: 'Screen one' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens/abc'));
    expect(clicks.seen).toEqual([{ prevented: true }]);
  });

  it('are ordinary anchors with a real href for the browser: a modified click or a middle click is left alone', async () => {
    const router = await inRouter(<Breadcrumb crumbs={crumbs} />);
    const link = screen.getByRole('link', { name: 'Screens' });
    expect(link.getAttribute('href')).toBe('/screens');
    const clicks = watchClicks();
    stop = clicks.stop;
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { metaKey: true });
    fireEvent.click(link, { shiftKey: true });
    fireEvent.click(link, { button: 1 });
    expect(clicks.seen).toEqual([{ prevented: false }, { prevented: false }, { prevented: false }, { prevented: false }]);
    expect(router.state.location.pathname).toBe('/setup/choose');
  });

  it('stay ordinary anchors outside a router (the gallery, a component test)', () => {
    render(<Breadcrumb crumbs={crumbs} />);
    const clicks = watchClicks();
    stop = clicks.stop;
    fireEvent.click(screen.getByRole('link', { name: 'Screens' }));
    expect(clicks.seen).toEqual([{ prevented: false }]);
  });

  it('keep the last crumb and a crumb without a target as plain text', async () => {
    await inRouter(<Breadcrumb crumbs={crumbs} />);
    expect(screen.queryByRole('link', { name: 'Results' })).toBeNull();
    expect(screen.getByText('Results').getAttribute('aria-current')).toBe('page');
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Screens', 'Screen one']);
  });
});

describe('Stepper', () => {
  it('opens a step inside the router, and leaves a modified click to the browser', async () => {
    const router = await inRouter(<Stepper label="Setup steps" steps={steps} current="choose" />);
    const clicks = watchClicks();
    stop = clicks.stop;
    fireEvent.click(screen.getByRole('link', { name: /^Check/ }), { ctrlKey: true });
    expect(router.state.location.pathname).toBe('/setup/choose');
    fireEvent.click(screen.getByRole('link', { name: /^Check/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/setup/check'));
    expect(clicks.seen).toEqual([{ prevented: false }, { prevented: true }]);
  });

  it('says the status of each step in words, and marks the current one', async () => {
    await inRouter(<Stepper label="Setup steps" steps={steps} current="choose" />);
    const names = screen.getAllByRole('link').map((a) => a.textContent);
    expect(names).toEqual(['Check, done', 'Choose', 'Review, needs you', 'Install, not done yet']);
    expect(screen.getByRole('link', { name: 'Choose' }).getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('link', { name: 'Check, done' }).getAttribute('aria-current')).toBeNull();
  });

  it('keeps its numbered marks out of the accessible name', async () => {
    await inRouter(<Stepper label="Setup steps" steps={steps} current="choose" />);
    for (const mark of screen.getByRole('navigation', { name: 'Setup steps' }).querySelectorAll('li > span[aria-hidden="true"]')) expect(mark.textContent).toMatch(/^\d$/);
  });
});
