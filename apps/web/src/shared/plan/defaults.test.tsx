import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { api, keys } from '../api';
import { makeDefaults, useDefaults } from './defaults';
import { planFixtures as f } from './index';

// The defaults are the server's (L2): while they are not here a row says why in words and shows none, and nothing is ever guessed.

describe('makeDefaults', () => {
  const ready = makeDefaults(f.defaultsDoc(), 'ready');

  it('answers one setting by its id, in either scope', () => {
    expect(ready.draft('pocket.padding')?.value).toBe(4);
    expect(ready.setting('advanced.port')?.value).toBe(8000);
    expect(ready.get('draft', 'target.ph')?.unit).toBeNull();
    expect(ready.status).toBe('ready');
  });

  it('answers nothing for a key the server does not list, and says so in words', () => {
    expect(ready.draft('pocket.nothing')).toBeUndefined();
    expect(ready.whyNot('draft', 'pocket.nothing')).toBe('Reset is not available: Ligandry states no default for this setting.');
    expect(ready.whyNot('draft', 'pocket.padding')).toBeNull();
  });

  it('says it is still loading, or could not be read, and shows no default meanwhile', () => {
    const loading = makeDefaults(undefined, 'loading');
    expect(loading.draft('pocket.padding')).toBeUndefined();
    expect(loading.status).toBe('loading');
    expect(loading.whyNot('draft', 'pocket.padding')).toBe('Reset waits: Ligandry has not sent its defaults yet.');
    const failed = makeDefaults(null, 'failed');
    expect(failed.status).toBe('failed');
    expect(failed.whyNot('settings', 'advanced.port')).toBe('Reset is not available: Ligandry could not read its defaults.');
  });

  it('never calls a missing document ready', () => {
    expect(makeDefaults(undefined, 'ready').status).toBe('failed');
  });
});

describe('useDefaults', () => {
  const wrap = (client: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

  it('reads the document once from /api/defaults', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({ data: f.defaultsDoc(), error: undefined, response: new Response(null, { status: 200 }) } as never);
    const client = new QueryClient();
    const { result, rerender } = renderHook(() => useDefaults(), { wrapper: wrap(client) });
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.draft('pocket.spacing')?.exclusive_minimum).toBe(true);
    rerender();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[0]).toBe('/api/defaults');
    expect(client.getQueryData(keys.defaults())).toBeDefined();
    get.mockRestore();
  });

  it('says it could not be read when the server answers with an error', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({ data: undefined, error: { code: 'E_X', title: 'No', status: 500 }, response: new Response(null, { status: 500 }) } as never);
    const client = new QueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    const { result } = renderHook(() => useDefaults(), { wrapper: wrap(client) });
    // The query retries once before it gives up.
    await waitFor(() => expect(result.current.status).toBe('failed'), { timeout: 5000 });
    expect(result.current.whyNot('draft', 'pocket.padding')).toContain('could not read its defaults');
    get.mockRestore();
  });
});
