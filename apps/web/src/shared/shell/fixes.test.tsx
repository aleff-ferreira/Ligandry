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

describe('fixRoute', () => {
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
