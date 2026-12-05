// N117: the top bar's graphics-card chip has an amber dot "when the self-test is stale" (UX_SPEC 2.2). It was on for every engine whose state is `check_again`, and that state is also
// what an engine with no self-test at all (Vina-GPU) stays in for ever, so the dot was on for good with nothing to run again. The status document says which engines have a
// self-test (`has_selftest`, the same fact that keeps such an engine out of Home's stale-self-test items); a server that says nothing is read as before.
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StatusDoc } from '../../shared/api';
import { GpuChip, hasStaleSelftest } from './TopBar';

type Engines = StatusDoc['engines'];
/** An engine of the status strip: `has` is the server's `has_selftest`, left out when it is undefined (a server that sends none). */
const engine = (id: string, state: string, has?: boolean, age: number | null = null) => ({ id, state, selftest_age_s: age, ...(has === undefined ? {} : { has_selftest: has }) }) as unknown as Engines[number];

describe('hasStaleSelftest', () => {
  it('is true for an engine in check_again that has a self-test: it is old, was run on another card, or has not been run yet', () => {
    expect(hasStaleSelftest([engine('autodock-gpu', 'ready', true, 100), engine('gnina', 'check_again', true, 9 * 86_400)])).toBe(true);
    expect(hasStaleSelftest([engine('boltz2', 'check_again', true, null)])).toBe(true);
  });

  it('is false when the only engines in check_again are ones with no self-test (Vina-GPU): there is nothing to run again', () => {
    expect(hasStaleSelftest([engine('vina-gpu', 'check_again', false)])).toBe(false);
    expect(hasStaleSelftest([engine('autodock-gpu', 'ready', true, 3600), engine('vina-gpu', 'check_again', false)])).toBe(false);
  });

  it('still warns about an engine that has a self-test when one without is in check_again beside it', () => {
    expect(hasStaleSelftest([engine('vina-gpu', 'check_again', false), engine('gnina', 'check_again', true, 9 * 86_400)])).toBe(true);
  });

  it('is false while every engine is in another state, and for no engines', () => {
    expect(hasStaleSelftest([engine('autodock-gpu', 'ready', true, 3600), engine('gnina', 'needs_repair', true, 3600), engine('boltz2', 'not_installed', true)])).toBe(false);
    expect(hasStaleSelftest([])).toBe(false);
  });

  it('reads a status that says nothing about it (an older server) as it always did: check_again is stale', () => {
    expect(hasStaleSelftest([engine('gnina', 'check_again')])).toBe(true);
  });
});

describe('the graphics-card chip', () => {
  const gpu = { id: '0', name: 'NVIDIA RTX 5070 Laptop GPU', memory_total_mb: 8151, memory_used_mb: 1021, utilisation_pct: 3, power_w: 10, temperature_c: 40, sampled_at: '2026-12-05T12:00:00.000Z', unavailable_reason: null };
  const status = (engines: Engines) => ({ gpus: [gpu], engines }) as unknown as StatusDoc;
  async function show(doc: StatusDoc) {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    const root = createRootRoute({ component: () => <Outlet /> });
    const index = createRoute({ getParentRoute: () => root, path: '/', component: () => <GpuChip status={doc} /> });
    const router = createRouter({ routeTree: root.addChildren([index]), history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(<RouterProvider router={router} />);
    await router.load();
    return (await screen.findByRole('link')) as HTMLElement;
  }
  const dot = (chip: HTMLElement) => chip.querySelector('span[aria-hidden="true"]') as HTMLElement;

  it('has the amber dot and says the self-test is stale when an engine that has a self-test is in check_again', async () => {
    const chip = await show(status([engine('autodock-gpu', 'ready', true, 60), engine('gnina', 'check_again', true, 9 * 86_400)]));
    expect(dot(chip).className).toContain('bg-warn');
    expect(chip.getAttribute('title')).toBe('The engine self-test is stale. Open Engines to run it again.');
    expect(chip.textContent).toContain('The engine self-test is stale.');
  });

  it('has the green dot when the only engine in check_again is one with no self-test (Vina-GPU)', async () => {
    const chip = await show(status([engine('autodock-gpu', 'ready', true, 60), engine('vina-gpu', 'check_again', false)]));
    expect(dot(chip).className).toContain('bg-ok');
    expect(dot(chip).className).not.toContain('bg-warn');
    expect(chip.getAttribute('title')).toContain('NVIDIA RTX 5070 Laptop GPU');
    expect(chip.textContent).not.toContain('self-test');
  });
});
