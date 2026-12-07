// N118: the fake API (apps/web/fake-api, which the Playwright specs run against) answered Home with shapes the real server does not send: `bridge: null` even in Bridge mode, and
// Needs-attention ids such as `att-gpu`, so a page tested against it could not meet the document it gets from the server. These are the shapes HOME merged (API_CONTRACT 7.10,
// ligandry/api/home.py): the id of an item is `<code>:<subject>` (the snooze route takes it), a fix is a `navigate` to a route, and `bridge` is a document when Settings, Appearance
// says `Home shows` Bridge, `null` otherwise. The status strip says which engines have a self-test (N117).
import { describe, expect, it } from 'vitest';
// @ts-expect-error the fake API is plain JavaScript with no declarations
import { scenario } from '../fake-api/data/scenarios.mjs';
// @ts-expect-error the fake API is plain JavaScript with no declarations
import { homeDoc, settingsDoc } from '../fake-api/data/screens.mjs';
// @ts-expect-error the fake API is plain JavaScript with no declarations
import { statusDoc } from '../fake-api/data/system.mjs';

type Item = { id: string; code: string; text: string; blocking: boolean; snoozed_until: string | null; fix: { id: string; label: string; kind: string; to: string | null } };
const sc = (state: string) => scenario({ state, host: 'HF01', faults: [] });

describe('the fake API\'s Home document', () => {
  it('names a Needs-attention item `<code>:<subject>`, as the server does, with a navigate fix to a route of the interface', () => {
    const items = (homeDoc(sc('attention'), 'fake-ids') as { attention: Item[] }).attention;
    expect(items.map((i) => i.id)).toEqual(['S42:machine', 'ENG-STALE:gnina']);
    for (const item of items) {
      expect(item.id.startsWith(`${item.code}:`), item.id).toBe(true);
      expect(item.fix.kind).toBe('navigate');
      expect(item.fix.to, item.id).toMatch(/^\//);
    }
    expect(items[0]?.fix).toMatchObject({ id: 'rebuild', to: '/engines' });
    expect(items[1]?.fix).toMatchObject({ id: 'selftest', to: '/engines/gnina' });
    expect(items.map((i) => i.blocking)).toEqual([true, false]);
  });

  it('sends `bridge: null` until Settings, Appearance says Bridge, for this session only', () => {
    const scenario = sc('running');
    expect((homeDoc(scenario, 'fake-bridge-a') as { bridge: unknown }).bridge).toBeNull();
    settingsDoc(scenario, { appearance: { home: 'bridge' } }, 'fake-bridge-a');
    expect((homeDoc(scenario, 'fake-bridge-a') as { bridge: unknown }).bridge).not.toBeNull();
    expect((homeDoc(scenario, 'fake-bridge-b') as { bridge: unknown }).bridge).toBeNull();
    settingsDoc(scenario, { appearance: { home: null } }, 'fake-bridge-a');                // Reset: `null` removes it, the default applies again
    expect((homeDoc(scenario, 'fake-bridge-a') as { bridge: unknown }).bridge).toBeNull();
  });

  it('gives the Bridge the panels of the real document: Decisions, running screens, devices, storage and the install', () => {
    const running = sc('running');
    settingsDoc(running, { appearance: { home: 'bridge' } }, 'fake-panels');
    const bridge = (homeDoc(running, 'fake-panels') as { bridge: Record<string, unknown> }).bridge;
    expect(Object.keys(bridge).sort()).toEqual(['devices', 'install', 'needs_you', 'running', 'storage']);
    expect(bridge.running).toEqual([{ id: 'run-running', name: 'Example: TR vs 6 molecules', status: 'running', paused: false, engine: 'autodock-gpu', done: 412, total: 1204 }]);
    expect(Object.keys(bridge.storage as object).sort()).toEqual(['data_free_bytes', 'data_total_bytes', 'path', 'prefix_free_bytes', 'warning']);
    expect((bridge.devices as Array<{ name: string }>).length).toBeGreaterThan(0);
    expect(bridge.install).toBeNull();

    const draft = sc('draft_decisions');
    settingsDoc(draft, { appearance: { home: 'bridge' } }, 'fake-decisions');
    expect(((homeDoc(draft, 'fake-decisions') as { bridge: { needs_you: unknown[] } }).bridge.needs_you).length).toBeGreaterThan(0);

    const installing = sc('installing');
    settingsDoc(installing, { appearance: { home: 'bridge' } }, 'fake-install');
    const install = (homeDoc(installing, 'fake-install') as { bridge: { install: { id: string; progress: { label: string } } } }).bridge.install;
    expect(install.id).toBe('inst01');
    expect(install.progress.label).toMatch(/^Installing /);
  });
});

describe('the fake API\'s status strip', () => {
  it('says which engines have a self-test: every one but Vina-GPU', () => {
    const engines = (statusDoc(sc('ready')) as { engines: Array<{ id: string; has_selftest: boolean }> }).engines;
    expect(Object.fromEntries(engines.map((e) => [e.id, e.has_selftest]))).toEqual({ 'autodock-gpu': true, gnina: true, 'vina-gpu': false, boltz2: true, dynamicbind: true });
  });
});
