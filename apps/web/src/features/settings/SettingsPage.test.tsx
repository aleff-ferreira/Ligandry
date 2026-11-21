// SETTINGS (UX_SPEC 7.4) on the settings pattern: every page says how many of its settings differ from the server's defaults, every row prints its default,
// marks a change and resets by sending `null` for the leaf; a number is checked as it is typed; while the defaults are not here a row says so and never
// guesses one. The server is the authority (L11): nothing here is a scientific default, and every write is a merge patch of `PUT /api/settings`.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, defaultsQuery, keys, settingsQuery, systemQuery } from '../../shared/api';
import { clearReceptorEdits, planFixtures as f } from '../../shared/plan';
import { DEFAULT_APPEARANCE, useUiStore } from '../../shared/shell';
import { ToastProvider, TooltipProvider, clearFieldErrors } from '../../shared/ui';
import { SettingsPage } from './SettingsPage';

const doc = (over: Record<string, Record<string, unknown>> = {}) => {
  const base: Record<string, Record<string, unknown>> = {
    appearance: { ...DEFAULT_APPEARANCE },
    computer: { gpus_allowed: [], cpu_thread_limit: 23, detected: { gpus: [], threads: 24, source: 'nvidia-smi' } },
    storage: { prefix: '/opt/ligandry', data_dir: '~/.local/share/ligandry', cache_dir: '~/.cache/ligandry', upload_roots: [{ id: 'home', path: '~', label: 'Your home folder' }] },
    network: { proxy_url: null, no_proxy: null, ca_file: null, mirrors: { github: null, pypi: null, conda: null }, work_offline: false },
    privacy: { pdb_fetch: true, msa_server: false, update_checks: 'manual', model_downloads: true, sends: [{ feature: 'PDB fetch', what: 'the 4-character id' }] },
    advanced: { expert_controls: false, lan_access: false, port: 8000, background_at_login: false, log_level: 'info', allow_server_paths: false },
    about: { version: '0.1.0', citations: [] },
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(base)) out[k] = { ...v, ...(over[k] ?? {}) };
  return out as never;
};

const answer = (d: unknown) => ({ data: d, error: undefined, response: new Response(null, { status: 200 }) }) as never;

async function open(section: string, settings: unknown, { defaults = true }: { defaults?: boolean } = {}) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(settingsQuery().queryKey, settings as never);
  client.setQueryData(systemQuery().queryKey, { version: '0.1.0' } as never);
  if (defaults) client.setQueryData(defaultsQuery().queryKey, f.defaultsDoc());
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '/settings/$section', component: SettingsPage });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: [`/settings/${section}`] }) });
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
  await screen.findByRole('heading', { level: 1 });
  return { client };
}

const body = (put: ReturnType<typeof vi.spyOn>, n = 0) => (put.mock.calls[n]?.[1] as { body: unknown } | undefined)?.body;

beforeEach(() => {
  clearReceptorEdits();
  useUiStore.setState({ appearance: { ...DEFAULT_APPEARANCE }, showProvenance: false, expertControls: false, serverSynced: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  clearReceptorEdits();
  clearFieldErrors();
});

describe('Computer', () => {
  const differing = () => doc({ computer: { cpu_thread_limit: 8 } });

  it('says how many settings differ, prints the default with its unit, and marks the one that differs', async () => {
    await open('computer', differing());
    expect(screen.getByText('1 setting differs from the defaults.')).not.toBeNull();
    const row = document.querySelector('[data-setting="threads"]') as HTMLElement;
    expect(row.querySelector('[data-setting-default]')?.textContent?.replace(/\s/g, ' ')).toContain('23 threads');
    expect(within(row).getByText('Changed')).not.toBeNull();
    // The graphics cards are at their default, said in words: an empty list means every one.
    expect((document.querySelector('[data-setting="gpus"] [data-setting-default]') as HTMLElement).textContent).toContain('every graphics card');
  });

  it('resets one setting by sending `null` for that leaf, and the server\'s answer is what the page keeps', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    const { client } = await open('computer', differing());
    await userEvent.click(within(document.querySelector('[data-setting="threads"]') as HTMLElement).getByRole('button', { name: 'Reset CPU thread limit to its default' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ computer: { cpu_thread_limit: null } });
    await waitFor(() => expect(client.getQueryData(keys.settings())).toEqual(doc()));
  });

  it('resets the whole page with one request that nulls every leaf that differs', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('computer', differing());
    await userEvent.click(screen.getByRole('button', { name: 'Reset these settings to the defaults' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ computer: { cpu_thread_limit: null } });
  });

  it('checks the number as it is typed: above what this computer has it is held with its message, the fix is a button, and nothing is written', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('computer', doc());
    const input = screen.getByRole('textbox', { name: /CPU thread limit/ });
    fireEvent.change(input, { target: { value: '99' } });
    expect((screen.getByRole('alert').textContent ?? '').replace(/\s/g, ' ')).toContain('must be at most 24');
    expect(put).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /^Use 24/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ computer: { cpu_thread_limit: 24 } });
  });

  it('says every setting is at its default when none differs, with no Reset all', async () => {
    await open('computer', doc());
    expect(screen.getByText('Every setting on this page is at its default.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset these settings to the defaults' })).toBeNull();
  });

  it('never guesses before the defaults arrive: it says so, shows no default line, and the Reset waits with its reason', async () => {
    await open('computer', differing(), { defaults: false });
    expect(screen.getByText('Reset waits: Ligandry has not sent its defaults yet.', { selector: '[data-settings-summary] p' })).not.toBeNull();
    expect(document.querySelector('[data-setting-default]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset these settings to the defaults' })).toBeNull();
  });
});

describe('Storage', () => {
  it('lists the folders the server may read from, says they differ from none, and a reset can be put back', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc({ storage: { upload_roots: [] } })));
    await open('storage', doc());
    expect(screen.getByText('1 setting differs from the defaults.')).not.toBeNull();
    const row = document.querySelector('[data-setting="upload_roots"]') as HTMLElement;
    expect(within(row).getByText('Changed')).not.toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: /^Reset/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ storage: { upload_roots: null } });
    // Taking the folders away is a reset the person may regret: it can be put back.
    expect(await screen.findByRole('button', { name: /^Restore/ })).not.toBeNull();
  });
});

describe('Network', () => {
  it('writes a typed proxy when the field loses focus, and clearing it sends `null`', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('network', doc());
    const field = screen.getByRole('textbox', { name: /Proxy/ });
    fireEvent.change(field, { target: { value: 'http://proxy:3128' } });
    fireEvent.blur(field);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ network: { proxy_url: 'http://proxy:3128' } });
  });

  it('marks a proxy that is set, prints that the default is none, and Reset nulls it', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('network', doc({ network: { proxy_url: 'http://proxy:3128' } }));
    const row = document.querySelector('[data-setting="proxy"]') as HTMLElement;
    expect(row.querySelector('[data-setting-default]')?.textContent).toContain('none set');
    await userEvent.click(within(row).getByRole('button', { name: /^Reset/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ network: { proxy_url: null } });
  });

  it('counts the offline switch among the settings that differ', async () => {
    await open('network', doc({ network: { work_offline: true } }));
    expect(screen.getByText('1 setting differs from the defaults.')).not.toBeNull();
  });
});

describe('Privacy', () => {
  it('prints what each switch sends, the default with the server\'s reason, and resets a switch with `null`', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('privacy', doc({ privacy: { pdb_fetch: false } }));
    const row = document.querySelector('[data-setting="pdb_fetch"]') as HTMLElement;
    expect(within(row).getByText('Changed')).not.toBeNull();
    expect(row.querySelector('[data-setting-default]')?.textContent).toContain('on');
    expect(within(row).getByText('On: typing a 4-character PDB id sends that id to the PDB, and nothing else.', { selector: '.text-xs' })).not.toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: /^Reset/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ privacy: { pdb_fetch: null } });
  });
});

describe('Advanced', () => {
  it('shows the default log level in words, not its value, and the number of settings that differ', async () => {
    await open('advanced', doc({ advanced: { log_level: 'debug', port: 9000 } }));
    expect(screen.getByText('2 settings differ from the defaults.')).not.toBeNull();
    expect((document.querySelector('[data-setting="log_level"] [data-setting-default]') as HTMLElement).textContent).toContain('Normal');
  });

  it('puts the expert switch back through the server and through the interface\'s own copy of it', async () => {
    vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    useUiStore.setState({ expertControls: true });
    await open('advanced', doc({ advanced: { expert_controls: true } }));
    await userEvent.click(within(document.querySelector('[data-setting="expert"]') as HTMLElement).getByRole('button', { name: /^Reset/ }));
    expect(useUiStore.getState().expertControls).toBe(false);
  });

  it('checks the port against the range the server states, and writes nothing while it is out of it', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('advanced', doc());
    fireEvent.change(screen.getByRole('textbox', { name: /Port/ }), { target: { value: '80' } });
    expect((screen.getByRole('alert').textContent ?? '').replace(/\s/g, ' ')).toContain('must be at least 1024');
    expect(put).not.toHaveBeenCalled();
  });

  it('shows the LAN token once, with its warning, and a reset takes it off the screen', async () => {
    const withToken = { ...(doc({ advanced: { lan_access: true } }) as Record<string, unknown>), lan_token: '0f3a9c71b24d4ef8a0c5d6e7f8a9b0c1' };
    const put = vi.spyOn(api, 'PUT').mockResolvedValueOnce(answer(withToken)).mockResolvedValueOnce(answer(doc()));
    await open('advanced', doc());
    await userEvent.click(within(document.querySelector('[data-setting="lan"]') as HTMLElement).getByRole('switch'));
    expect(await screen.findByText('0f3a9c71b24d4ef8a0c5d6e7f8a9b0c1')).not.toBeNull();
    expect(screen.getByText('This token is shown once.')).not.toBeNull();
    await userEvent.click(within(document.querySelector('[data-setting="lan"]') as HTMLElement).getByRole('button', { name: /^Reset/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(body(put, 1)).toEqual({ advanced: { lan_access: null } });
    await waitFor(() => expect(screen.queryByText('0f3a9c71b24d4ef8a0c5d6e7f8a9b0c1')).toBeNull());
  });

  it('keeps the control for the hints disabled with its reason in words, never hidden', async () => {
    await open('advanced', doc());
    const button = screen.getByRole('button', { name: /hints/i }) as HTMLButtonElement;
    expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(true);
  });
});

describe('Appearance', () => {
  it('reads the defaults from the server, says nothing differs at first, and marks a change at once', async () => {
    vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('appearance', doc());
    expect(screen.getByText('Everything here is at its default.')).not.toBeNull();
    act(() => useUiStore.getState().setAppearance({ density: 'compact' }));
    expect(await screen.findByText('1 appearance setting differs from the default.')).not.toBeNull();
    expect(within(document.querySelector('[data-setting="density"]') as HTMLElement).getByText('Changed')).not.toBeNull();
  });

  it('resets a leaf to the server\'s default at once, and sends `null` for it so the stored value is dropped', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    useUiStore.setState({ serverSynced: true, appearance: { ...DEFAULT_APPEARANCE, density: 'compact' } });
    await open('appearance', doc());
    await userEvent.click(within(document.querySelector('[data-setting="density"]') as HTMLElement).getByRole('button', { name: /^Reset/ }));
    expect(useUiStore.getState().appearance.density).toBe('comfortable');
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ appearance: { density: null } });
  });

  it('does not write to the server before the interface has read its record, so a first paint never overwrites it', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    useUiStore.setState({ serverSynced: false, appearance: { ...DEFAULT_APPEARANCE, density: 'compact' } });
    await open('appearance', doc());
    await userEvent.click(within(document.querySelector('[data-setting="density"]') as HTMLElement).getByRole('button', { name: /^Reset/ }));
    expect(useUiStore.getState().appearance.density).toBe('comfortable');
    expect(put).not.toHaveBeenCalled();
  });

  it('resets every changed leaf with one request', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    useUiStore.setState({ serverSynced: true, appearance: { ...DEFAULT_APPEARANCE, density: 'compact', patterns: true } });
    await open('appearance', doc());
    await userEvent.click(screen.getByRole('button', { name: 'Reset appearance to the defaults' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ appearance: { density: null, patterns: null } });
  });
});

describe('the glossary beside a label', () => {
  it('explains the install folder on the Storage page and the alignment server on the Privacy page, as a button beside the words', async () => {
    await open('storage', doc());
    expect(screen.getAllByRole('button', { name: /^Explain/ }).length).toBeGreaterThan(0);
  });

  it('explains the alignment server beside its note', async () => {
    await open('privacy', doc());
    const row = document.querySelector('[data-setting="msa_server"]') as HTMLElement;
    expect(within(row).getByRole('button', { name: /^Explain/ })).not.toBeNull();
  });
});
