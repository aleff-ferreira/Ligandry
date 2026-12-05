// SETTINGS (UX_SPEC 7.4) on the settings pattern: every page says how many of its settings differ from the server's defaults, every row prints its default,
// marks a change and resets by sending `null` for the leaf; a number is checked as it is typed; while the defaults are not here a row says so and never
// guesses one. The server is the authority (L11): nothing here is a scientific default, and every write is a merge patch of `PUT /api/settings`.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, defaultsQuery, keys, settingsQuery, systemQuery } from '../../shared/api';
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
    privacy: { pdb_fetch: true, compound_lookup: true, msa_server: false, update_checks: 'manual', model_downloads: true, sends: [{ feature: 'PDB fetch', what: 'the 4-character id' }] },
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

  // N016: the server has a switch for the compound lookup (a name typed in the molecules step goes to PubChem) and lists it among what Ligandry sends; the page had no row for it.
  it('has a row for Compound lookup: what it sends, a switch that writes privacy.compound_lookup, and the server\'s default and reason', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc({ privacy: { compound_lookup: false } })));
    await open('privacy', doc());
    const row = document.querySelector('[data-setting="compound_lookup"]') as HTMLElement;
    expect(row).not.toBeNull();
    const toggle = within(row).getByRole('switch', { name: /Compound lookup/ });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(row.textContent).toContain('Sends: the compound name, CAS number or CID you typed, to PubChem');
    expect(row.querySelector('[data-setting-default]')?.textContent).toContain('on');
    expect(within(row).queryByText('Changed')).toBeNull();
    await userEvent.click(toggle);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ privacy: { compound_lookup: false } });
  });

  it('marks Compound lookup when it is off, counts it among the settings that differ, and Reset sends `null` for it', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('privacy', doc({ privacy: { compound_lookup: false } }));
    expect(screen.getByText('1 setting differs from the defaults.')).not.toBeNull();
    const row = document.querySelector('[data-setting="compound_lookup"]') as HTMLElement;
    expect(within(row).getByText('Changed')).not.toBeNull();
    expect(within(row).getByRole('switch', { name: /Compound lookup/ }).getAttribute('aria-checked')).toBe('false');
    expect(within(row).getByText('On: looking up a compound sends the name, CAS number or CID you typed to PubChem, and nothing else.', { selector: '.text-xs' })).not.toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: /^Reset/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ privacy: { compound_lookup: null } });
  });

  it('shows the switch as on when an older server sends none (the default is on)', async () => {
    const older = doc();
    delete (older as unknown as { privacy: Record<string, unknown> }).privacy.compound_lookup;
    await open('privacy', older);
    const row = document.querySelector('[data-setting="compound_lookup"]') as HTMLElement;
    expect(within(row).getByRole('switch', { name: /Compound lookup/ }).getAttribute('aria-checked')).toBe('true');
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

  // H2: the button read `Reset hints` and was disabled "until the server can clear the snoozes"; the server can (DELETE /api/home/attention/snoozes), and there are no hints to reset (1.5).
  describe('Reset snoozed notices', () => {
    const button = () => screen.getByRole('button', { name: 'Reset snoozed notices' }) as HTMLButtonElement;

    it('is a live button named for what it does, with a line saying what it brings back', async () => {
      await open('advanced', doc());
      expect(button().disabled).toBe(false);
      expect(screen.queryByRole('button', { name: /hints/i })).toBeNull();
      expect(screen.getByText('Notices you snoozed for 7 days are listed again.')).not.toBeNull();
    });

    it('asks the server to forget every snooze, says how many came back, and asks again for the notices and the count', async () => {
      const del = vi.spyOn(api, 'DELETE').mockResolvedValue(answer({ ok: true, cleared: 2 }));
      const { client } = await open('advanced', doc());
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      await userEvent.click(button());
      await waitFor(() => expect(del).toHaveBeenCalledWith('/api/home/attention/snoozes'));
      expect(await screen.findByText('2 snoozed notices are back.')).not.toBeNull();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.home() });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.status() });
    });

    it('says so in the singular, and says when nothing was snoozed', async () => {
      const del = vi.spyOn(api, 'DELETE').mockResolvedValueOnce(answer({ ok: true, cleared: 1 })).mockResolvedValueOnce(answer({ ok: true, cleared: 0 }));
      await open('advanced', doc());
      await userEvent.click(button());
      expect(await screen.findByText('1 snoozed notice is back.')).not.toBeNull();
      await userEvent.click(button());
      await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
      expect(await screen.findByText('No notice was snoozed.')).not.toBeNull();
    });

    it('writes no setting: it is not a `PUT /api/settings`', async () => {
      const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
      vi.spyOn(api, 'DELETE').mockResolvedValue(answer({ ok: true, cleared: 0 }));
      await open('advanced', doc());
      await userEvent.click(button());
      await screen.findByText('No notice was snoozed.');
      expect(put).not.toHaveBeenCalled();
    });

    it('says why in an error panel when the server refuses, with no toast of success, and the next try that works takes the message away', async () => {
      const refused = new AppError({ code: 'E_ORIGIN', status: 403, title: 'Another web page tried to change something in Ligandry.', cause: 'The request did not come from Ligandry.' });
      const del = vi.spyOn(api, 'DELETE').mockRejectedValueOnce(refused).mockResolvedValueOnce(answer({ ok: true, cleared: 3 }));
      await open('advanced', doc());
      await userEvent.click(button());
      const panel = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-error-code="E_ORIGIN"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      expect(within(panel).getByText('Another web page tried to change something in Ligandry.')).not.toBeNull();
      expect(screen.queryByText(/snoozed notices? (is|are) back/)).toBeNull();
      await userEvent.click(button());
      await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
      expect(await screen.findByText('3 snoozed notices are back.')).not.toBeNull();
      expect(document.querySelector('[data-error-code="E_ORIGIN"]')).toBeNull();
    });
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

describe('a save the server refused', () => {
  const refused = () => new AppError({ code: 'E_VALIDATION', status: 422, title: 'Ligandry could not save that setting.', cause: 'The server refused the value.' });
  // The error panel, not the live region that announces it to a screen reader.
  const errorPanel = () => document.querySelector<HTMLElement>('[data-error-code="E_VALIDATION"]');
  const saidOnPage = async () => {
    await waitFor(() => expect(errorPanel()).not.toBeNull());
    expect(within(errorPanel() as HTMLElement).getByText('Ligandry could not save that setting.')).not.toBeNull();
  };

  it('says so on the page instead of letting the switch snap back unexplained, and the next save that works takes the message away', async () => {
    const put = vi.spyOn(api, 'PUT').mockRejectedValueOnce(refused()).mockResolvedValueOnce(answer(doc({ privacy: { pdb_fetch: false } })));
    await open('privacy', doc());
    const row = document.querySelector('[data-setting="pdb_fetch"]') as HTMLElement;
    await userEvent.click(within(row).getByRole('switch'));
    await saidOnPage();
    expect(within(errorPanel() as HTMLElement).getByText('The server refused the value.')).not.toBeNull();
    // What is shown is what is stored: the switch is still on.
    expect(within(row).getByRole('switch').getAttribute('aria-checked')).toBe('true');

    await userEvent.click(within(row).getByRole('switch'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(errorPanel()).toBeNull());
  });

  it('says so on a page with a text setting', async () => {
    vi.spyOn(api, 'PUT').mockRejectedValue(refused());
    await open('network', doc());
    const field = screen.getByRole('textbox', { name: /Proxy/ });
    fireEvent.change(field, { target: { value: 'http://proxy:3128' } });
    fireEvent.blur(field);
    await saidOnPage();
  });

  it('says so on a page with a number, and the Reset all of a page that cannot save says so too', async () => {
    vi.spyOn(api, 'PUT').mockRejectedValue(refused());
    await open('computer', doc({ computer: { cpu_thread_limit: 8 } }));
    await userEvent.click(screen.getByRole('button', { name: 'Reset these settings to the defaults' }));
    await saidOnPage();
  });

  it('a LAN switch that was refused shows no token, and says why', async () => {
    vi.spyOn(api, 'PUT').mockRejectedValue(refused());
    await open('advanced', doc());
    await userEvent.click(within(document.querySelector('[data-setting="lan"]') as HTMLElement).getByRole('switch'));
    await saidOnPage();
    expect(screen.queryByText('This token is shown once.')).toBeNull();
  });

  // N080: the Appearance page applies a change here at once and then writes it. A Reset whose write failed said nothing (`.catch(() => undefined)`), so the page showed the default and
  // the record kept the old value until the next start of the page; the writer of the switches beside it did the same.
  it('says so when the Reset of an appearance setting is refused: the page already shows the default, the record does not keep it', async () => {
    const put = vi.spyOn(api, 'PUT').mockRejectedValue(refused());
    useUiStore.setState({ serverSynced: true, appearance: { ...DEFAULT_APPEARANCE, density: 'compact' } });
    await open('appearance', doc());
    await userEvent.click(within(document.querySelector('[data-setting="density"]') as HTMLElement).getByRole('button', { name: /^Reset/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(useUiStore.getState().appearance.density).toBe('comfortable');
    await saidOnPage();
  });

  it('says so when the Reset of the whole page is refused', async () => {
    vi.spyOn(api, 'PUT').mockRejectedValue(refused());
    useUiStore.setState({ serverSynced: true, appearance: { ...DEFAULT_APPEARANCE, density: 'compact', patterns: true } });
    await open('appearance', doc());
    await userEvent.click(screen.getByRole('button', { name: 'Reset appearance to the defaults' }));
    await saidOnPage();
  });

  it('says so when a change of the Appearance page is refused, and the next write that works takes the message away', async () => {
    const put = vi.spyOn(api, 'PUT').mockRejectedValueOnce(refused()).mockResolvedValueOnce(answer(doc()));
    useUiStore.setState({ serverSynced: true });
    await open('appearance', doc());
    const row = document.querySelector('[data-setting="density"]') as HTMLElement;
    await userEvent.click(within(row).getByRole('radio', { name: 'Compact' }));
    await saidOnPage();
    expect(useUiStore.getState().appearance.density).toBe('compact');
    await userEvent.click(within(row).getByRole('radio', { name: 'Comfortable' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(errorPanel()).toBeNull());
  });

  it('says nothing when the write works, and nothing is written before the interface has read its record', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    useUiStore.setState({ serverSynced: true, appearance: { ...DEFAULT_APPEARANCE, density: 'compact' } });
    await open('appearance', doc());
    await userEvent.click(within(document.querySelector('[data-setting="density"]') as HTMLElement).getByRole('button', { name: /^Reset/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(errorPanel()).toBeNull();
  });
});

// H1 (UX_SPEC 0.6, 7.4): "a control whose backend is not in this version stays disabled with its reason". The server lists those settings in `not_applied`, a sentence each; the page
// keeps their controls disabled, prints the sentence beside them, counts them among nothing, and never sends a write for them.
describe('what this version does not use', () => {
  const REASON = {
    'computer.cpu_thread_limit': 'This version does not use it yet: Ligandry chooses how many threads to use.',
    'network.mirrors.github': 'This version does not use it yet: downloads come from the original hosts.',
    'network.mirrors.pypi': 'This version does not use it yet: downloads come from the original hosts (packages).',
    'network.mirrors.conda': 'This version does not use it yet: downloads come from the original hosts (channel).',
    'network.mirrors.python': 'This version does not use it yet: downloads come from the original hosts (python).',
    'privacy.msa_server': 'This version does not use it yet: each screen asks before it sends a protein sequence.',
    'privacy.model_downloads': 'This version does not use it yet: a download does not wait for this switch.',
    'advanced.background_at_login': 'This version does not use it yet: it installs no background service.',
  };
  const served = (over: Record<string, Record<string, unknown>> = {}) => ({ ...(doc(over) as unknown as Record<string, unknown>), not_applied: REASON }) as never;
  const row = (id: string) => document.querySelector(`[data-setting="${id}"]`) as HTMLElement;
  const isDisabled = (el: HTMLElement) => (el as HTMLInputElement | HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');

  it('keeps the CPU thread limit disabled with the sentence beside it, and nothing typed or stepped is written', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('computer', served());
    const threads = row('threads');
    const input = within(threads).getByRole('textbox', { name: /CPU thread limit/ }) as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(within(threads).getByText(REASON['computer.cpu_thread_limit'])).not.toBeNull();
    await userEvent.type(input, '5');
    for (const name of ['Increase', 'Decrease']) expect(isDisabled(within(threads).getByRole('button', { name }))).toBe(true);
    expect(put).not.toHaveBeenCalled();
    // The row prints no default and no Changed: nothing about it can be changed here.
    expect(threads.querySelector('[data-setting-default]')).toBeNull();
  });

  it('does not count a stored value of it among the settings that differ, and offers no Reset for it', async () => {
    await open('computer', served({ computer: { cpu_thread_limit: 8 } }));
    expect(screen.getByText('Every setting on this page is at its default.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Reset/ })).toBeNull();
  });

  it('shows the mirrors as disabled fields with what is stored and the sentence beside each, and writes nothing', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('network', served({ network: { mirrors: { github: 'https://mirror.example/gh', pypi: null, conda: null } } }));
    const github = screen.getByRole('textbox', { name: 'GitHub downloads' }) as HTMLInputElement;
    expect(github.disabled).toBe(true);
    expect(github.value).toBe('https://mirror.example/gh');
    expect(screen.getByText(REASON['network.mirrors.github'])).not.toBeNull();
    for (const name of ['Python packages', 'conda channel']) expect((screen.getByRole('textbox', { name }) as HTMLInputElement).disabled).toBe(true);
    await userEvent.type(github, 'x');
    fireEvent.blur(github);
    expect(put).not.toHaveBeenCalled();
    // A mirror that is stored is not "a change" the person can undo here.
    expect(screen.getByText('Every setting on this page is at its default.')).not.toBeNull();
  });

  it('keeps the alignment-server and model-download switches disabled with their sentences, and a click writes nothing', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('privacy', served());
    for (const [id, leaf] of [['msa_server', 'privacy.msa_server'], ['model_downloads', 'privacy.model_downloads']] as const) {
      const toggle = within(row(id)).getByRole('switch');
      expect(isDisabled(toggle)).toBe(true);
      expect(within(row(id)).getByText(REASON[leaf])).not.toBeNull();
      await userEvent.click(toggle);
    }
    expect(put).not.toHaveBeenCalled();
    // ... and the switches that do something stay live and keep their default line.
    expect(isDisabled(within(row('pdb_fetch')).getByRole('switch'))).toBe(false);
    expect(row('pdb_fetch').querySelector('[data-setting-default]')).not.toBeNull();
  });

  it('keeps the background switch disabled with its sentence and the other Advanced controls live', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('advanced', served());
    const background = within(row('background')).getByRole('switch');
    expect(isDisabled(background)).toBe(true);
    expect(within(row('background')).getByText(REASON['advanced.background_at_login'])).not.toBeNull();
    await userEvent.click(background);
    expect(put).not.toHaveBeenCalled();
    expect(isDisabled(within(row('expert')).getByRole('switch'))).toBe(false);
    expect(isDisabled(within(row('lan')).getByRole('switch'))).toBe(false);
  });

  it('resets the live settings of a page with one request that leaves out the ones nothing reads', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(doc()));
    await open('privacy', served({ privacy: { pdb_fetch: false, msa_server: true, model_downloads: false } }));
    expect(screen.getByText('1 setting differs from the defaults.')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reset these settings to the defaults' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(body(put)).toEqual({ privacy: { pdb_fetch: null } });
  });

  it('leaves every control live when the server sends no list (an older server)', async () => {
    await open('privacy', doc());
    expect(isDisabled(within(row('msa_server')).getByRole('switch'))).toBe(false);
    expect(isDisabled(within(row('model_downloads')).getByRole('switch'))).toBe(false);
  });
});

describe('what only takes effect at the next start', () => {
  it('says so under the LAN switch and under the port, the two settings the server reads when it starts', async () => {
    await open('advanced', doc());
    for (const id of ['lan', 'port']) {
      const row = document.querySelector(`[data-setting="${id}"]`) as HTMLElement;
      expect(within(row).getByText('Takes effect the next time Ligandry starts.')).not.toBeNull();
    }
    // ... and under nothing else on the page.
    expect(screen.getAllByText('Takes effect the next time Ligandry starts.')).toHaveLength(2);
  });
});
