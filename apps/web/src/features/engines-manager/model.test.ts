// What a card of Engines and tools shows is worked out from the documents the server sent (UX_SPEC 7.1).
import { describe, expect, it } from 'vitest';
import type { ComponentDoc, EngineDoc } from '../../shared/api';
import { cardState, causeOf, groupOf, selfTestLine, sizeFacts, updateVersion, versionOf } from './model';

const part = (over: Partial<ComponentDoc>): ComponentDoc =>
  ({ id: 'gnina', name: 'GNINA', title: 'GNINA', description: '', group: 'engine', installed: true, reasons: [], remote_possible: false, requires: [], size_mb: 1, status: 'ok', ...over }) as ComponentDoc;

describe('cardState', () => {
  it('reads the component states of the contract and the engine states of the status strip as one chip', () => {
    expect(cardState(part({ state: 'installed_not_working' }))).toBe('installed_not_working');
    expect(cardState(part({ state: 'ready' as never }))).toBe('installed');
    expect(cardState(part({ state: undefined }), { state: 'check_again' } as EngineDoc)).toBe('check_stale');
    expect(cardState(part({ state: undefined, installed: false }))).toBe('not_installed');
    expect(cardState(part({ state: undefined, status: 'unavailable', installed: false }))).toBe('not_available');
  });
});

describe('the facts of a card', () => {
  it('reads the version as a document or as a string, and the update that is offered', () => {
    expect(versionOf(part({ version: { installed: '1.3.3', pinned: '1.3.3', sha256: null, source: null, installed_at: null, update_available: '1.4.0' } }))).toBe('1.3.3');
    expect(versionOf(part({ version: '1.6.0' as never }))).toBe('1.6.0');
    expect(updateVersion(part({ version: { installed: '1.3.3', pinned: null, sha256: null, source: null, installed_at: null, update_available: '1.4.0' } }))).toBe('1.4.0');
  });
  it('decodes a missing library in the catalogue words and names the part that provides it only when the server did', () => {
    const engine = { name: 'GNINA', health: { ok: false, code: 'E_LIB_MISSING', message: 'raw', missing_libs: [], version: null, decoded: { library: 'libcudnn.so.9', need: null, have: null, provided_by: 'cuda-dnn' } } } as unknown as EngineDoc;
    expect(causeOf(part({}), engine, { 'cuda-dnn': 'GPU libraries (cuda-dnn)' })).toEqual({ code: 'E_LIB_MISSING', text: 'It needs libcudnn.so.9, which GPU libraries (cuda-dnn) provides.' });
    const unnamed = { ...engine, health: { ...engine.health, decoded: { library: 'libcudnn.so.9', need: null, have: null, provided_by: null } } } as unknown as EngineDoc;
    expect(causeOf(part({}), unnamed)?.text).toBe('raw');
  });
  it('F254 reads the install time of a card as the {low, high} range the server sends, never as "0 to 0 s"', () => {
    const NBSP = ' ';
    const doc = part({ time: { seconds: { low: 125, high: 1022 }, evidence: 'estimate' } as ComponentDoc['time'] });
    expect(sizeFacts(doc).time).toBe(`2${NBSP}min 5${NBSP}s to 17${NBSP}min`);
    expect(sizeFacts(part({ time: { seconds: null, evidence: 'unverified' } as ComponentDoc['time'] })).time).toBeNull();
  });
  it('words the last self-test, never inventing a duration', () => {
    expect(selfTestLine({ selftest: { status: 'failed', at: null } } as unknown as EngineDoc)).toBe('The last self-test failed');
    expect(selfTestLine({ selftest: null } as unknown as EngineDoc)).toBe('Not tested on this computer yet');
    expect(selfTestLine(null)).toBeNull();
  });
  it('groups the parts as the page names them', () => {
    expect(groupOf(part({ group: 'runtime' }))).toBe('core');
    expect(groupOf(part({ group: 'backend' }))).toBe('compute');
    expect(groupOf(part({ group: 'extra' }))).toBe('extra');
    expect(groupOf(part({ group: 'prep' }))).toBe('prep');
  });
});
