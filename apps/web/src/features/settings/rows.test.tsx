// The pattern of the settings pages (UX_SPEC 4.4, 7.4): each setting says what its default is (the server's), when it differs, resets with a `null` leaf and
// can be put back; the page says how many differ; a number is checked as it is typed. While the defaults are not here a row says so and never guesses one.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, defaultsQuery, keys, type SettingsDoc } from '../../shared/api';
import { clearReceptorEdits, planFixtures as f } from '../../shared/plan';
import { clearFieldErrors, TooltipProvider } from '../../shared/ui';
import { CheckedNumberSetting, SavedTextField, SectionSummary, SettingMetaLine, getLeaf, leafPatch, useSettingRows } from './rows';

const settings = (over: Record<string, unknown> = {}): SettingsDoc =>
  ({
    appearance: { theme: 'auto' },
    computer: { gpus_allowed: [], cpu_thread_limit: 23, detected: { gpus: [], threads: 24, source: 'nvidia-smi' } },
    storage: { prefix: '/p', data_dir: '/d', cache_dir: '/c', upload_roots: [] },
    network: { proxy_url: null, no_proxy: null, ca_file: null, mirrors: { github: null, pypi: null, conda: null }, work_offline: false },
    privacy: { pdb_fetch: true, msa_server: false, model_downloads: true, update_checks: 'manual', sends: [] },
    advanced: { expert_controls: false, lan_access: false, port: 8000, background_at_login: false, log_level: 'info' },
    about: { version: '0.1.0', citations: [] },
    ...over,
  }) as unknown as SettingsDoc;

const answer = (doc: unknown) => ({ data: doc, error: undefined, response: new Response(null, { status: 200 }) }) as never;

function mount(ui: ReactElement, { defaults = true }: { defaults?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (defaults) client.setQueryData(defaultsQuery().queryKey, f.defaultsDoc());
  const utils = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
  return { ...utils, client };
}

beforeEach(() => clearReceptorEdits());
afterEach(() => {
  vi.restoreAllMocks();
  clearReceptorEdits();
  clearFieldErrors();
});

describe('getLeaf and leafPatch', () => {
  it('reads a dotted leaf of the document, and nothing for a path that is not there', () => {
    const doc = settings({ network: { mirrors: { github: 'https://m.example' } } });
    expect(getLeaf(doc, 'network.mirrors.github')).toBe('https://m.example');
    expect(getLeaf(doc, 'computer.cpu_thread_limit')).toBe(23);
    expect(getLeaf(doc, 'network.mirrors.nothing')).toBeUndefined();
    expect(getLeaf(doc, 'nothing.at.all')).toBeUndefined();
    expect(getLeaf(null, 'a.b')).toBeUndefined();
  });

  it('writes the merge patch of one leaf, and `null` is how a setting goes back to its default', () => {
    expect(leafPatch('network.mirrors.github', null)).toEqual({ network: { mirrors: { github: null } } });
    expect(leafPatch('advanced.port', 9000)).toEqual({ advanced: { port: 9000 } });
  });
});

function Row({ doc, leaf, label, options }: { doc: SettingsDoc; leaf: string; label: string; options?: Parameters<ReturnType<typeof useSettingRows>['meta']>[2] }) {
  const rows = useSettingRows(doc);
  return <SettingMetaLine meta={rows.meta(leaf, label, options)} />;
}

describe('useSettingRows, one row', () => {
  it('prints the server\'s default with its unit and why, and offers nothing while the value is the default', () => {
    mount(<Row doc={settings()} leaf="computer.cpu_thread_limit" label="CPU threads" />);
    const meta = document.querySelector('[data-setting-meta]') as HTMLElement;
    expect(meta.querySelector('[data-setting-default]')?.textContent?.replace(/\s/g, ' ')).toContain('23 threads');
    expect(within(meta).getByText("All of this computer's threads but one, so the interface stays responsive.")).not.toBeNull();
    expect(within(meta).queryByText('Changed')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Reset/ })).toBeNull();
  });

  it('marks a value that differs, and Reset sends `null` for the leaf and nothing else', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(settings()));
    mount(<Row doc={settings({ computer: { gpus_allowed: [], cpu_thread_limit: 8, detected: { gpus: [], threads: 24, source: 'x' } } })} leaf="computer.cpu_thread_limit" label="CPU threads" />);
    expect(screen.getByText('Changed')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reset CPU threads to its default' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0]?.[0]).toBe('/api/settings');
    expect(put.mock.calls[0]?.[1]).toEqual({ body: { computer: { cpu_thread_limit: null } } });
  });

  it('puts the previous value back with Restore, which writes it again by the same request', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(settings()));
    mount(<Row doc={settings({ computer: { gpus_allowed: [], cpu_thread_limit: 8, detected: { gpus: [], threads: 24, source: 'x' } } })} leaf="computer.cpu_thread_limit" label="CPU threads" />);
    await userEvent.click(screen.getByRole('button', { name: 'Reset CPU threads to its default' }));
    const restore = await screen.findByRole('button', { name: /^Restore/ });
    expect((restore.textContent ?? '').replace(/\s/g, ' ')).toContain('8 threads');
    await userEvent.click(restore);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put.mock.calls[1]?.[1]).toEqual({ body: { computer: { cpu_thread_limit: 8 } } });
  });

  it('keeps the document the server answers with, so the page shows the reset at once', async () => {
    const after = settings();
    vi.spyOn(api, 'PUT').mockResolvedValue(answer(after));
    const { client } = mount(<Row doc={settings({ computer: { gpus_allowed: [], cpu_thread_limit: 8, detected: { gpus: [], threads: 24, source: 'x' } } })} leaf="computer.cpu_thread_limit" label="CPU threads" />);
    await userEvent.click(screen.getByRole('button', { name: 'Reset CPU threads to its default' }));
    await waitFor(() => expect(client.getQueryData(keys.settings())).toBe(after));
  });

  it('runs afterReset with the default, so the interface\'s own copy of a setting follows', async () => {
    vi.spyOn(api, 'PUT').mockResolvedValue(answer(settings()));
    const afterReset = vi.fn();
    mount(<Row doc={settings({ advanced: { expert_controls: true, port: 8000, lan_access: false, background_at_login: false, log_level: 'info' } })} leaf="advanced.expert_controls" label="Expert controls" options={{ afterReset }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reset Expert controls to its default' }));
    expect(afterReset).toHaveBeenCalledWith(false);
  });

  it('says an empty list of graphics cards means every one, instead of printing none', () => {
    mount(<Row doc={settings()} leaf="computer.gpus_allowed" label="Graphics cards" options={{ defaultLabel: 'Every graphics card' }} />);
    expect(document.querySelector('[data-setting-default]')?.textContent).toContain('Every graphics card');
  });

  it('prints a choice by its label, not its value', () => {
    mount(<Row doc={settings({ advanced: { expert_controls: false, port: 8000, lan_access: false, background_at_login: false, log_level: 'debug' } })} leaf="advanced.log_level" label="Log level" options={{ optionLabel: (v) => (v === 'info' ? 'Normal' : 'Detailed') }} />);
    expect(document.querySelector('[data-setting-default]')?.textContent).toContain('Normal');
    expect(screen.getByText('Changed')).not.toBeNull();
  });

  it('never guesses a default: while they load, no default line and a Reset that says why it waits', () => {
    mount(<Row doc={settings()} leaf="computer.cpu_thread_limit" label="CPU threads" />, { defaults: false });
    const meta = document.querySelector('[data-setting-meta]') as HTMLElement;
    expect(meta.hasAttribute('data-defaults-unavailable')).toBe(true);
    expect(meta.querySelector('[data-setting-default]')).toBeNull();
    expect(within(meta).getByText('Reset waits: Ligandry has not sent its defaults yet.')).not.toBeNull();
  });

  it('says so in words for a setting the server lists no default for', () => {
    mount(<Row doc={settings()} leaf="advanced.something_new" label="Something new" />);
    expect(screen.getByText('Reset is not available: Ligandry states no default for this setting.')).not.toBeNull();
  });
});

function Summary({ doc, leaves }: { doc: SettingsDoc; leaves: readonly string[] }) {
  const rows = useSettingRows(doc);
  const sum = rows.summary(leaves);
  return (
    <div>
      <p data-changed={sum.changed.join(',')} />
      <p data-patch={JSON.stringify(sum.patch)} />
      <button type="button" onClick={sum.reset}>
        go
      </button>
    </div>
  );
}

describe('useSettingRows, a page', () => {
  const differing = settings({
    computer: { gpus_allowed: [], cpu_thread_limit: 8, detected: { gpus: [], threads: 24, source: 'x' } },
    network: { proxy_url: 'http://proxy:3128', no_proxy: null, ca_file: null, mirrors: { github: null, pypi: null, conda: null }, work_offline: true },
  });
  const leaves = ['computer.cpu_thread_limit', 'network.proxy_url', 'network.no_proxy', 'network.work_offline'];

  it('lists the leaves that differ from their defaults, and builds the one request that resets them all', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(settings()));
    mount(<Summary doc={differing} leaves={leaves} />);
    expect(document.querySelector('[data-changed]')?.getAttribute('data-changed')).toBe('computer.cpu_thread_limit,network.proxy_url,network.work_offline');
    expect(JSON.parse(document.querySelector('[data-patch]')?.getAttribute('data-patch') ?? '{}')).toEqual({ computer: { cpu_thread_limit: null }, network: { proxy_url: null, work_offline: null } });
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0]?.[1]).toEqual({ body: { computer: { cpu_thread_limit: null }, network: { proxy_url: null, work_offline: null } } });
  });

  it('counts nothing while the defaults are not here: a leaf cannot differ from a default nobody has sent', () => {
    mount(<Summary doc={differing} leaves={leaves} />, { defaults: false });
    expect(document.querySelector('[data-changed]')?.getAttribute('data-changed')).toBe('');
  });
});

// H1: the server says which settings nothing in this version reads (`not_applied`, a sentence each). Such a row has no default line, no Changed and no Reset, it is not counted among
// the settings that differ, and the page's one Reset never reaches it: a control that does nothing must not look as if it did something, and no write is sent for it.
describe('a setting nothing reads', () => {
  const REASON = 'This version does not use it yet: each screen asks before it sends a protein sequence.';
  const unread = (over: Record<string, unknown> = {}) => settings({ not_applied: { 'privacy.msa_server': REASON, 'computer.cpu_thread_limit': 'This version does not use it yet.' }, ...over });
  const stored = unread({ privacy: { pdb_fetch: false, msa_server: true, model_downloads: true, update_checks: 'manual', sends: [] } });

  function Reason({ doc, leaf }: { doc: SettingsDoc; leaf: string }) {
    const rows = useSettingRows(doc);
    return <p data-reason={rows.notApplied(leaf) ?? ''} />;
  }

  it('is named by the server\'s list and by nothing else', () => {
    mount(
      <>
        <Reason doc={unread()} leaf="privacy.msa_server" />
        <Reason doc={unread()} leaf="privacy.pdb_fetch" />
      </>,
    );
    const [alignment, pdb] = Array.from(document.querySelectorAll('[data-reason]')).map((p) => p.getAttribute('data-reason'));
    expect(alignment).toBe(REASON);
    expect(pdb).toBe('');
  });

  it('is read as live from a server that sends no list (an older one)', () => {
    mount(<Reason doc={settings()} leaf="privacy.msa_server" />);
    expect(document.querySelector('[data-reason]')?.getAttribute('data-reason')).toBe('');
  });

  it('prints no default, no Changed and no Reset, even when a value that differs is stored', () => {
    mount(<Row doc={stored} leaf="privacy.msa_server" label="Alignment server" />);
    expect(document.querySelector('[data-setting-meta]')).toBeNull();
    expect(screen.queryByText('Changed')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Reset/ })).toBeNull();
  });

  it('is left out of the settings that differ and out of the one request that resets them', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(answer(settings()));
    mount(<Summary doc={stored} leaves={['privacy.pdb_fetch', 'privacy.msa_server', 'privacy.model_downloads']} />);
    expect(document.querySelector('[data-changed]')?.getAttribute('data-changed')).toBe('privacy.pdb_fetch');
    expect(JSON.parse(document.querySelector('[data-patch]')?.getAttribute('data-patch') ?? '{}')).toEqual({ privacy: { pdb_fetch: null } });
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0]?.[1]).toEqual({ body: { privacy: { pdb_fetch: null } } });
  });

  it('is a number field that is disabled with the reason beside it, and writes nothing whatever is typed', async () => {
    const onSave = vi.fn();
    render(
      <TooltipProvider>
        <CheckedNumberSetting id="threads" label="CPU threads" value={8} min={1} max={24} step={1} unit="threads" disabledReason="This version does not use it yet." onSave={onSave} />
      </TooltipProvider>,
    );
    const input = screen.getByRole('textbox', { name: /CPU threads/ }) as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(screen.getByText('This version does not use it yet.')).not.toBeNull();
    await userEvent.type(input, '5');
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe('SectionSummary', () => {
  it('says how many settings differ and offers one button that resets them', async () => {
    const onReset = vi.fn();
    render(<SectionSummary count={3} onReset={onReset} unavailable={null} />);
    expect(screen.getByText('3 settings differ from the defaults.')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reset these settings to the defaults' }));
    expect(onReset).toHaveBeenCalledOnce();
  });

  it('says one differs in the singular', () => {
    render(<SectionSummary count={1} onReset={vi.fn()} unavailable={null} />);
    expect(screen.getByText('1 setting differs from the defaults.')).not.toBeNull();
  });

  it('says every setting is at its default, with no button, when none differs', () => {
    render(<SectionSummary count={0} onReset={vi.fn()} unavailable={null} />);
    expect(screen.getByText('Every setting on this page is at its default.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset these settings to the defaults' })).toBeNull();
  });

  it('says why when the defaults are not here, in place of a count it could not know', () => {
    render(<SectionSummary count={0} onReset={vi.fn()} unavailable="Reset waits: Ligandry has not sent its defaults yet." />);
    expect(screen.getByText('Reset waits: Ligandry has not sent its defaults yet.')).not.toBeNull();
  });
});

describe('CheckedNumberSetting', () => {
  const setup = (onSave = vi.fn()) => {
    render(
      <TooltipProvider>
        <CheckedNumberSetting id="threads" label="CPU threads" value={8} min={1} max={24} step={1} unit="threads" onSave={onSave} />
      </TooltipProvider>,
    );
    return { onSave, input: screen.getByRole('textbox', { name: /CPU threads/ }) as HTMLInputElement };
  };

  it('writes a value that passes', () => {
    const { onSave, input } = setup();
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledWith(12);
  });

  it('holds a value above the range, says so beside the field, writes nothing, and offers the maximum', () => {
    const { onSave, input } = setup();
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
    expect((screen.getByRole('alert').textContent ?? '').replace(/\s/g, ' ')).toBe('CPU threads must be at most 24 threads.');
    fireEvent.click(screen.getByRole('button', { name: /^Use 24/ }));
    expect(onSave).toHaveBeenCalledWith(24);
  });

  it('offers the way back to the value the server holds', () => {
    const { onSave, input } = setup();
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    act(() => screen.getByRole('button', { name: /^Restore 8/ }).click());
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('SavedTextField', () => {
  it('saves when the field loses focus with a changed text, and only then', async () => {
    const onSave = vi.fn();
    render(
      <TooltipProvider>
        <SavedTextField label="Proxy" value="" onSave={onSave} />
      </TooltipProvider>,
    );
    const input = screen.getByRole('textbox', { name: 'Proxy' });
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'http://proxy:3128' } });
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledWith('http://proxy:3128');
  });
});
