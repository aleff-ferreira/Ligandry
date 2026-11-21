import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Draft, type Plan } from '../api';
import { planFixtures as f } from './index';
import { wizard, type DraftTransport } from './store';
import { ValueCompare, useFlexibilityDefaults, useFlexibilityDefaultsFor } from './WhatIf';

// Compare for a setting whose consequence the Plan does not carry, and the defaults of the Flexibility options (UX_SPEC 4.4, 4.7): asked of the
// server only when they are needed, and never guessed.

describe('ValueCompare', () => {
  it('sets the default and the person\'s value side by side, with the server\'s own sentence, and says there is no estimate', () => {
    const onUseDefault = vi.fn();
    render(<ValueCompare label="Protonation pH" yoursText="8.0" defaultText="7.4" reason="Physiological pH." onUseDefault={onUseDefault} />);
    const body = document.querySelector('[data-compare-values]') as HTMLElement;
    expect(within(body).getByText('Protonation pH')).not.toBeNull();
    expect(body.querySelector('[data-compare-default]')?.textContent).toBe('7.4');
    expect(body.querySelector('[data-compare-yours]')?.textContent).toBe('8.0');
    expect(within(body).getByText('Why this is the default: Physiological pH.')).not.toBeNull();
    expect(within(body).getByText('No estimate for this setting.')).not.toBeNull();
    fireEvent.click(within(body).getByRole('button', { name: 'Use the default' }));
    expect(onUseDefault).toHaveBeenCalledOnce();
  });

  it('leaves out the reason when the server states none', () => {
    render(<ValueCompare label="Waters" yoursText="Keep" defaultText="Remove" reason={null} onUseDefault={vi.fn()} />);
    expect(screen.queryByText(/Why this is the default/)).toBeNull();
    expect(screen.getByText('No estimate for this setting.')).not.toBeNull();
  });
});

describe('the defaults of the Flexibility options', () => {
  let client: QueryClient;
  const draft = f.draftDoc();
  const transport: DraftTransport = {
    listDrafts: async () => [draft as Draft],
    createDraft: async () => draft as Draft,
    patchDraft: async () => draft as Draft,
    computePlan: async (id, hash) => ({ ...f.planDoc(), draft_id: id, draft_hash: hash }) as Plan,
    getPlan: async () => f.planDoc(),
  };
  const wrap = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const answer = (options: Record<string, unknown>) => ({ data: { flexibility: { options } }, error: undefined, response: new Response(null, { status: 200 }) }) as never;
  const planWith = (options: Record<string, unknown>, changed: string[]) => {
    const base = f.planDoc();
    return f.planDoc({ flexibility: { ...base.flexibility, options: { ...base.flexibility.options, ...options }, changed_from_defaults: changed } });
  };

  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    wizard.bind({ transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  it('asks the server for this draft with its flexibility choices cleared, once, and returns the options it answers with', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue(answer({ mode: 'flexible', amides: 'frozen', ring_opening: null }));
    const { result, rerender } = renderHook(() => useFlexibilityDefaults(true), { wrapper: wrap });
    await waitFor(() => expect(result.current.data).toEqual({ mode: 'flexible', amides: 'frozen', ring_opening: null }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toBe('/api/plan');
    expect(post.mock.calls[0]?.[1]).toMatchObject({ body: { draft: { id: draft.id, flexibility: {} } } });
    rerender();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while it is not wanted', async () => {
    const post = vi.spyOn(api, 'POST');
    renderHook(() => useFlexibilityDefaults(false), { wrapper: wrap });
    await new Promise((r) => setTimeout(r, 30));
    expect(post).not.toHaveBeenCalled();
  });

  it('does not ask when the Plan can name every default by itself: an unlisted option, or a two-valued one that differs', async () => {
    const post = vi.spyOn(api, 'POST');
    const plan = planWith({ amides: 'flexible', esters: 'frozen' }, ['amides', 'esters']);
    const { result } = renderHook(() => useFlexibilityDefaultsFor(plan, true), { wrapper: wrap });
    await new Promise((r) => setTimeout(r, 30));
    expect(post).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it('asks when an option that differs is one the Plan cannot name, and only while enabled', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue(answer({ ring_opening: null, freeze: [] }));
    const plan = planWith({ ring_opening: { min_ring_size: 6 } }, ['ring_opening']);
    const closed = renderHook(() => useFlexibilityDefaultsFor(plan, false), { wrapper: wrap });
    await new Promise((r) => setTimeout(r, 30));
    expect(post).not.toHaveBeenCalled();
    expect(closed.result.current).toBeNull();
    const open = renderHook(() => useFlexibilityDefaultsFor(plan, true), { wrapper: wrap });
    await waitFor(() => expect(open.result.current).toEqual({ ring_opening: null, freeze: [] }));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('answers null, not a guess, when the server cannot be asked', async () => {
    vi.spyOn(api, 'POST').mockResolvedValue({ data: undefined, error: { code: 'E_X', title: 'No', status: 500 }, response: new Response(null, { status: 500 }) } as never);
    const plan = planWith({ mode: 'custom' }, ['mode']);
    const { result } = renderHook(() => useFlexibilityDefaultsFor(plan, true), { wrapper: wrap });
    await new Promise((r) => setTimeout(r, 60));
    expect(result.current).toBeNull();
  });
});
