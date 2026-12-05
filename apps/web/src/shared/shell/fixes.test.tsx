// Running a Fix (API_CONTRACT 1.2): a `navigate` fix names an interface route (`/engines`, `/setup/choose`) or, in the Plan's own notices, a
// step of the new-screen wizard (`molecules`, `engines`). A bare name must never reach the router as it is: TanStack Router reads it as a path
// relative to the page the person is on, so "Choose a protein" on the Review went to /screens/new/review/target, a route nothing defines (F153, F327).
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Fix } from '../api';
import { ToastProvider } from '../ui';
import { fixRoute, useFixRunner, type FixResult } from './fixes';

const ROUTES = [
  '/screens/new',
  '/screens/new/target',
  '/screens/new/pocket',
  '/screens/new/molecules',
  '/screens/new/engines',
  '/screens/new/flexibility',
  '/screens/new/review',
  '/engines',
  '/doctor',
  '/setup',
  '/setup/choose',
  '/targets',
  '/screens/abc123/record',
];

/** The real hook inside a real memory router that knows the routes above. `fire` runs a fix and says what the runner reported; `path` reads where the router is. */
async function mount(from: string) {
  let runner: ((fix: Fix) => FixResult) | undefined;
  function Probe() {
    runner = useFixRunner();
    return <p>probe</p>;
  }
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const root = createRootRoute();
  const tree = root.addChildren(ROUTES.map((path) => createRoute({ getParentRoute: () => root, path, component: Probe })));
  const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [from] }) });
  render(
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>,
  );
  await router.load();
  await waitFor(() => {
    if (!runner) throw new Error('the page has not drawn yet');
  });
  const fire = async (fix: Partial<Fix> & Pick<Fix, 'kind'>): Promise<FixResult> => {
    let result: FixResult = 'unhandled';
    await act(async () => {
      result = runner!({ id: 'fix', label: 'Fix', ...fix });
      // Give a navigation, right or wrong, the time to show itself before anyone reads the location.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return result;
  };
  const path = () => router.state.location.pathname;
  return { fire, path };
}

describe('a navigate fix that names a wizard step', () => {
  it.each([
    ['target', '/screens/new/target'],
    ['pocket', '/screens/new/pocket'],
    ['molecules', '/screens/new/molecules'],
    ['engines', '/screens/new/engines'],
    ['flexibility', '/screens/new/flexibility'],
    ['overview', '/screens/new'],
  ])('goes from the Review to the step "%s" (%s), not to a path below the Review', async (to, expected) => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'navigate', to })).toBe('navigated');
    expect(path()).toBe(expected);
  });

  it('goes to the Review from another step', async () => {
    const { fire, path } = await mount('/screens/new/engines');
    expect(await fire({ kind: 'navigate', to: 'review' })).toBe('navigated');
    expect(path()).toBe('/screens/new/review');
  });

  it('goes to the step it names from that very step, too (a relative path would stack: /screens/new/molecules/molecules)', async () => {
    const { fire, path } = await mount('/screens/new/molecules');
    expect(await fire({ kind: 'navigate', to: 'molecules' })).toBe('navigated');
    expect(path()).toBe('/screens/new/molecules');
    await fire({ kind: 'navigate', to: 'engines' });
    expect(path()).toBe('/screens/new/engines');
  });

  it('is read the same way for a `link` fix', async () => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'link', to: 'pocket' })).toBe('navigated');
    expect(path()).toBe('/screens/new/pocket');
  });
});

describe('a navigate fix that names a route', () => {
  it.each(['/engines', '/setup/choose', '/doctor', '/screens/abc123/record'])('passes %s to the router unchanged', async (to) => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'navigate', to })).toBe('navigated');
    expect(path()).toBe(to);
  });

  it('knows the sections the server names without a slash: doctor, setup and targets', async () => {
    const { fire, path } = await mount('/screens/new/review');
    await fire({ kind: 'navigate', to: 'doctor' });
    expect(path()).toBe('/doctor');
    await fire({ kind: 'navigate', to: 'setup' });
    expect(path()).toBe('/setup');
    await fire({ kind: 'navigate', to: 'targets' });
    expect(path()).toBe('/targets');
  });
});

describe('a navigate fix that cannot be followed', () => {
  it.each([['nowhere'], ['log'], ['https://example.org/'], ['//example.org/x'], ['../review'], ['']])('is reported as unhandled and leaves the page where it is: %j', async (to) => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'navigate', to })).toBe('unhandled');
    expect(path()).toBe('/screens/new/review');
  });

  it('is reported as unhandled when the fix names no target', async () => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'navigate' })).toBe('unhandled');
    expect(path()).toBe('/screens/new/review');
  });
});

// F248: a `command` fix copies its command. A refusal was an unhandled rejection and no word, and a page without the Clipboard API threw in the click handler.
describe('a command fix', () => {
  const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  const command = { kind: 'command' as const, command: { text: 'sudo apt install libgomp1' } } as Partial<Fix> & Pick<Fix, 'kind'>;
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));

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

  it('copies the command and says Copied', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ writeText });
    const { fire } = await mount('/screens/new/review');
    expect(await fire(command)).toBe('copied');
    await settle();
    expect(writeText).toHaveBeenCalledWith('sudo apt install libgomp1');
    expect(screen.getByText('Copied')).not.toBeNull();
  });

  it('does not leave a rejection unhandled when the browser refuses, and shows the command so it can be copied by hand', async () => {
    clipboard({ writeText: () => Promise.reject(new Error('denied')) });
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    const { fire } = await mount('/screens/new/review');
    await fire(command);
    await settle();
    expect(unhandled).toEqual([]);
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByText('Could not copy it. Select it here and copy it yourself: sudo apt install libgomp1')).not.toBeNull();
  });

  it('does not throw where there is no Clipboard API, and says the same', async () => {
    clipboard(undefined);
    Object.defineProperty(document, 'execCommand', { value: undefined, configurable: true });
    const { fire } = await mount('/screens/new/review');
    expect(await fire(command)).toBe('copied');
    await settle();
    expect(unhandled).toEqual([]);
    expect(screen.getByText(/Could not copy it/)).not.toBeNull();
  });
});

// N104, N105, N106: a `link` fix is not a route. E_ORIGIN offers the address this server answers to (it opens in a new tab) and a skipped entry of a molecule
// set offers the list of problems as a file (a download); the resolver read both as a route and the button did nothing. `engines` stays the Engines step
// of the wizard, and the engines manager is the route `/engines`.
describe('a link fix', () => {
  const opened = vi.fn();
  const clicks: Array<{ href: string | null; download: boolean }> = [];
  beforeEach(() => {
    opened.mockReset();
    clicks.length = 0;
    vi.spyOn(window, 'open').mockImplementation(opened);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ href: this.getAttribute('href'), download: this.hasAttribute('download') });
    });
  });

  it('opens an http or https address in a new tab that does not get this page, and leaves this page where it is', async () => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'link', to: 'http://127.0.0.1:8123/' })).toBe('opened');
    expect(await fire({ kind: 'link', to: 'https://example.org/docs?a=1' })).toBe('opened');
    expect(opened.mock.calls).toEqual([
      ['http://127.0.0.1:8123/', '_blank', 'noopener,noreferrer'],
      ['https://example.org/docs?a=1', '_blank', 'noopener,noreferrer'],
    ]);
    expect(path()).toBe('/screens/new/review');
    expect(clicks).toEqual([]);
  });

  it.each([['javascript:alert(1)'], ['data:text/html,<p>x</p>'], ['file:///etc/passwd'], ['ftp://example.org/x'], ['http://'], ['//example.org/x']])('does not follow %s', async (to) => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'link', to })).toBe('unhandled');
    expect(opened).not.toHaveBeenCalled();
    expect(clicks).toEqual([]);
    expect(path()).toBe('/screens/new/review');
  });

  it('downloads a file of this server (a path under /api/) with the browser\'s own download, and does not navigate to it', async () => {
    const { fire, path } = await mount('/screens/new/molecules');
    expect(await fire({ kind: 'link', to: '/api/libraries/lib-ab12/problems?format=csv' })).toBe('downloaded');
    expect(clicks).toEqual([{ href: '/api/libraries/lib-ab12/problems?format=csv', download: true }]);
    expect(opened).not.toHaveBeenCalled();
    expect(path()).toBe('/screens/new/molecules');
    expect(document.querySelector('a[download]')).toBeNull();                     // the helper link is removed again
  });

  it('follows a route or a name as a navigate fix does', async () => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'link', to: '/engines' })).toBe('navigated');
    expect(path()).toBe('/engines');
    expect(await fire({ kind: 'link', to: 'doctor' })).toBe('navigated');
    expect(path()).toBe('/doctor');
  });

  it('is not what a navigate fix may carry: an address or a file of the API is not an interface route', async () => {
    const { fire, path } = await mount('/screens/new/review');
    expect(await fire({ kind: 'navigate', to: 'http://127.0.0.1:8123/' })).toBe('unhandled');
    expect(await fire({ kind: 'navigate', to: '/api/libraries/lib-ab12/problems?format=csv' })).toBe('unhandled');
    expect(opened).not.toHaveBeenCalled();
    expect(clicks).toEqual([]);
    expect(path()).toBe('/screens/new/review');
  });
});

describe('the engines manager and the Engines step', () => {
  it('are two targets: the bare name is the wizard step, the rooted route is the manager', async () => {
    const { fire, path } = await mount('/screens/new/review');
    await fire({ kind: 'navigate', to: 'engines' });
    expect(path()).toBe('/screens/new/engines');
    await fire({ kind: 'navigate', to: '/engines' });
    expect(path()).toBe('/engines');
  });
});

describe('fixRoute', () => {
  it('does not take a file of the API for a route of the interface', () => {
    expect(fixRoute('/api/libraries/lib-ab12/problems?format=csv')).toBeNull();
    expect(fixRoute('/api')).toBeNull();
    expect(fixRoute('/apiary')).toBe('/apiary');
  });

  it('maps a step id or a section to its route, keeps a rooted route, and refuses the rest', () => {
    expect(fixRoute('molecules')).toBe('/screens/new/molecules');
    expect(fixRoute('overview')).toBe('/screens/new');
    expect(fixRoute('doctor')).toBe('/doctor');
    expect(fixRoute('/engines/vina')).toBe('/engines/vina');
    expect(fixRoute('/screens/abc/problems?code=E_X')).toBe('/screens/abc/problems?code=E_X');
    expect(fixRoute('Molecules')).toBeNull();
    expect(fixRoute('//example.org')).toBeNull();
    expect(fixRoute('http://example.org')).toBeNull();
    expect(fixRoute(' engines')).toBeNull();
    expect(fixRoute('')).toBeNull();
  });
});
