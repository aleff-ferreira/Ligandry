import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft, Plan } from '../api';
import { api, defaultsQuery, engineSchemaQuery, enginesQuery } from '../api';
import { ChangesTray } from './ChangesTray';
import { planFixtures as f } from './index';
import { LivePreview } from './LivePreview';
import type { Plain } from './patch';
import { wizard, type DraftTransport } from './store';
import { newQueryClient, renderPage } from './test-utils';

// The settings tray and the live cost line (UX_SPEC 4.4, 4.7): what differs from the recommended defaults, reset one or all, Undo, and the
// numbers the Plan carries.

function server(draft: Draft, plan: Plan = f.planDoc()) {
  let doc = draft;
  let n = 1;
  const patched: Plain[] = [];
  const transport: DraftTransport = {
    listDrafts: async () => [doc],
    createDraft: async () => doc,
    patchDraft: async (_id, _etag, body) => {
      patched.push(body);
      n += 1;
      doc = { ...doc, ...(body as Partial<Draft>), etag: `"v${n}"`, draft_hash: `hash-${n}` } as Draft;
      return doc;
    },
    computePlan: async (id, hash) => ({ ...plan, draft_id: id, draft_hash: hash }),
    getPlan: async () => plan,
  };
  return { transport, patched, current: () => doc };
}

function seeded() {
  const client = newQueryClient();
  client.setQueryData(defaultsQuery().queryKey, f.defaultsDoc());
  client.setQueryData(enginesQuery().queryKey, [f.engineDoc('autodock-gpu'), f.engineDoc('gnina')]);
  client.setQueryData(engineSchemaQuery('autodock-gpu').queryKey, f.engineSchema('autodock-gpu') as never);
  client.setQueryData(engineSchemaQuery('gnina').queryKey, f.engineSchema('gnina') as never);
  return client;
}

const changedDraft = () =>
  f.draftDoc({
    engines: [f.draftEngine('autodock-gpu', { params: { nrun: 80 } }), f.draftEngine('gnina')],
    pocket: { ...f.draftDoc().pocket, padding: 12 },
  });

describe('ChangesTray', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => wizard.reset());

  it('says how many settings differ, and lists each with what it was and what it is, grouped by step', async () => {
    const s = server(changedDraft());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<ChangesTray step="engines" />, { client: seeded() });
    const button = await screen.findByRole('button', { name: '2 settings changed' });
    expect(button.textContent).toContain('2 changed');
    await userEvent.click(button);
    const tray = await screen.findByRole('dialog', { name: 'Settings that differ from the recommended defaults' });
    const padding = tray.querySelector('[data-change="pocket:padding"]') as HTMLElement;
    expect(padding.textContent?.replace(/\s/g, ' ')).toContain('4.0 Å');
    expect(padding.textContent?.replace(/\s/g, ' ')).toContain('12.0 Å');
    const nrun = tray.querySelector('[data-change="engines:autodock-gpu:nrun"]') as HTMLElement;
    expect(nrun.textContent?.replace(/\s/g, ' ')).toContain('Search repetitions (runs)');
    expect(nrun.textContent?.replace(/\s/g, ' ')).toContain('50 runs');
    expect(nrun.textContent?.replace(/\s/g, ' ')).toContain('80 runs');
    expect(within(tray).getByRole('region', { name: 'Pocket' })).not.toBeNull();
    expect(within(tray).getByRole('region', { name: 'Engines' })).not.toBeNull();
  });

  it('resets one setting, as a patch of the draft that the autosave sends', async () => {
    const s = server(changedDraft());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<ChangesTray step="engines" />, { client: seeded() });
    await userEvent.click(await screen.findByRole('button', { name: '2 settings changed' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reset Padding' }));
    await waitFor(() => expect(s.patched).toHaveLength(1));
    expect(s.patched[0]).toEqual({ pocket: { padding: 4 } });
    await waitFor(() => expect(screen.getByRole('button', { name: '1 setting changed' })).not.toBeNull());
  });

  it('resets everything at once, as one step, and Undo brings it all back', async () => {
    const s = server(changedDraft());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<ChangesTray step="engines" />, { client: seeded() });
    await userEvent.click(await screen.findByRole('button', { name: '2 settings changed' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reset all to recommended' }));
    await waitFor(() => expect(screen.getByText('Every setting is at its recommended default.')).not.toBeNull());
    const after = s.current();
    expect(after.pocket.padding).toBe(4);
    expect(after.engines.find((e) => e.id === 'autodock-gpu')?.params).toEqual({});
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByText('Every setting is at its recommended default.')).toBeNull());
    await waitFor(() => expect(s.current().pocket.padding).toBe(12));
    expect(s.current().engines.find((e) => e.id === 'autodock-gpu')?.params).toEqual({ nrun: 80 });
    await userEvent.click(screen.getByRole('button', { name: 'Redo' }));
    await waitFor(() => expect(s.current().pocket.padding).toBe(4));
  });

  it('says so when nothing differs, and has nothing to reset', async () => {
    const s = server(f.draftDoc());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<ChangesTray step="engines" />, { client: seeded() });
    await userEvent.click(await screen.findByRole('button', { name: 'No settings changed' }));
    expect(await screen.findByText('Every setting is at its recommended default.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset all to recommended' })).toBeNull();
  });
});

describe('ChangesTray, the Flexibility options', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  const flexPlan = (options: Record<string, unknown>, changed: string[]) => {
    const plan = f.planDoc();
    return f.planDoc({ flexibility: { ...plan.flexibility, options: { ...plan.flexibility.options, ...options }, changed_from_defaults: changed } });
  };

  it('lists a rule the Plan says differs with the default it left, and resets it by removing it from the draft', async () => {
    const post = vi.spyOn(api, 'POST');
    const s = server(f.draftDoc({ flexibility: { amides: 'flexible', mode: 'custom' } as never }), flexPlan({ amides: 'flexible' }, ['amides']));
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<ChangesTray step="flexibility" />, { client: seeded() });
    await userEvent.click(await screen.findByRole('button', { name: '1 setting changed' }));
    const tray = await screen.findByRole('dialog', { name: 'Settings that differ from the recommended defaults' });
    const row = tray.querySelector('[data-change="flexibility:amides"]') as HTMLElement;
    expect(row.textContent).toContain('Amide bonds');
    expect(row.textContent).toContain('Frozen');
    expect(row.textContent).toContain('Rotate');
    expect(within(tray).getByRole('region', { name: 'Flexibility' })).not.toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: 'Reset Amide bonds' }));
    await waitFor(() => expect(s.patched).toHaveLength(1));
    expect(s.patched[0]).toEqual({ flexibility: { amides: null } });
    // The Plan itself named the default: the server was not asked a thing.
    expect(post).not.toHaveBeenCalled();
  });

  it('lists the mode with no Reset (the rigid choice is the acknowledgement\'s), and asks the server for what the Plan cannot name only once the tray is open', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue({ data: { flexibility: { options: { mode: 'flexible', ring_opening: null, freeze: [] } } }, error: undefined, response: new Response(null, { status: 200 }) } as never);
    const s = server(f.draftDoc({ flexibility: { mode: 'custom', ring_opening: { min_ring_size: 6 } } as never }), flexPlan({ mode: 'custom', ring_opening: { min_ring_size: 6 } }, ['mode', 'ring_opening']));
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<ChangesTray step="flexibility" />, { client: seeded() });
    const button = await screen.findByRole('button', { name: '2 settings changed' });
    expect(post).not.toHaveBeenCalled();
    await userEvent.click(button);
    const tray = await screen.findByRole('dialog', { name: 'Settings that differ from the recommended defaults' });
    const mode = tray.querySelector('[data-change="flexibility:mode"]') as HTMLElement;
    expect(within(mode).queryByRole('button', { name: /^Reset/ })).toBeNull();
    // One question to the server: this draft with its flexibility choices cleared. It names what the Plan could not.
    await waitFor(() => expect(tray.querySelector('[data-change="flexibility:ring_opening"]')?.textContent).toContain('Off'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]).toMatchObject({ body: { draft: { flexibility: {} } } });
    expect(mode.textContent).toContain('Let every free bond move');
    expect(mode.textContent).toContain('Keep some bonds fixed');
    expect(tray.querySelector('[data-change="flexibility:ring_opening"]')?.textContent).toContain('From 6 atoms');
  });

  it('resets every changed rule in one step with the rest, leaving the mode where it is', async () => {
    const s = server(f.draftDoc({ flexibility: { amides: 'flexible', esters: 'frozen', mode: 'custom' } as never }), flexPlan({ amides: 'flexible', esters: 'frozen', mode: 'custom' }, ['amides', 'esters', 'mode']));
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<ChangesTray step="flexibility" />, { client: seeded() });
    await userEvent.click(await screen.findByRole('button', { name: '3 settings changed' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reset all to recommended' }));
    await waitFor(() => expect(s.patched).toHaveLength(1));
    expect(s.patched[0]).toEqual({ flexibility: { amides: null, esters: null } });
  });
});

describe('LivePreview', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
  });
  afterEach(() => wizard.reset());

  it('prints the time, the GPU memory, the disk and the molecule count the Plan carries, with their units and the evidence chip', async () => {
    const s = server(f.draftDoc());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<LivePreview />);
    const strip = await screen.findByRole('region', { name: 'What these settings cost' });
    await waitFor(() => expect(strip.querySelector('[data-preview="time"]')).not.toBeNull());
    expect(strip.querySelector('[data-preview="time"]')?.textContent?.replace(/\s/g, ' ')).toMatch(/^Time\s*about 3 h 20 min to 3 h 53 min/);
    expect(strip.querySelector('[data-preview="vram"]')?.textContent?.replace(/\s/g, ' ')).toContain('2.0 GB');
    expect(strip.querySelector('[data-preview="disk"]')?.textContent?.replace(/\s/g, ' ')).toContain('1.2 GB');
    expect(within(strip).getByText('Estimate')).not.toBeNull();
    // The first estimate of a visit is read with the page, not announced as news.
    expect(strip.querySelector('[data-preview-announce]')?.textContent).toBe('');
  });

  it('says what to do when there is no plan yet, instead of printing nothing', async () => {
    wizard.bind({ transport: { ...server(f.draftDoc()).transport, listDrafts: async () => [] } });
    await renderPage(<LivePreview />);
    expect(await screen.findByText('Choose molecules and an engine to see what this will cost.')).not.toBeNull();
  });
});
