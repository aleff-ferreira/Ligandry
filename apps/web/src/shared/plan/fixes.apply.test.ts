// Applying a Plan's `apply` fix is an edit of the draft (UX_SPEC 4.4): the change is a merge patch of the draft, recorded with the fix's own words so that Ctrl+Z takes it back.
// N038: a fix written as an RFC 6902 `remove` of a key inside an object did nothing, because the change was the whole object with the key gone and a merge patch merges objects:
// the key stayed on the server and, as the store applies the same patch to its own copy, in the page too. N039 (the recording) was done with F159's web half and is pinned here.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Draft, Fix } from '../api';
import { fixChange, fixMeta } from './hooks';
import { planFixtures as f } from './index';
import { applyMergePatch, type Plain } from './patch';
import { wizard, type DraftTransport } from './store';

const FIX = (patch: unknown[], over: Partial<Fix> = {}): Fix => ({ id: 'take_out', label: 'Take the answer for one molecule out', kind: 'apply', patch, ...over }) as unknown as Fix;

/** A server that keeps the draft and merges patches the way the real one does (RFC 7396). */
function server(initial: Draft) {
  let doc = initial;
  let n = 1;
  const patched: Plain[] = [];
  const transport: DraftTransport = {
    listDrafts: async () => [doc],
    createDraft: async () => doc,
    patchDraft: async (_id, _etag, body) => {
      patched.push(body);
      n += 1;
      doc = { ...applyMergePatch(doc, body), etag: `"v${n}"`, draft_hash: `hash-${n}` } as Draft;
      return doc;
    },
    computePlan: async (id, hash) => f.planDoc({ draft_id: id, draft_hash: hash }),
    getPlan: async () => f.planDoc(),
  };
  return { transport, patched, current: () => doc };
}

describe('applying a fix to the draft in the wizard store', () => {
  const answered = () =>
    f.draftDoc({
      target: { receptor_id: 'r1', hetero: { ZN: 'keep', FAD: 'remove' } } as never,
      molecules: { library_id: 'l1', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 1, retype: { a: [1, 2], b: [3] }, retype_rule: 'recommended' } as never,
    });
  const molecules = (d: Draft) => d.molecules as unknown as { retype?: Record<string, number[]>; retype_rule?: string };

  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => wizard.reset());

  async function open() {
    const s = server(answered());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await wizard.resolveActive({ force: true });
    return s;
  }
  const apply = async (fix: Fix) => {
    wizard.patch((draft) => fixChange(draft, fix), fixMeta(fix));
    await wizard.saveNow();
  };

  it('a fix that removes a key inside an object deletes it on the server and in the page, and the siblings stay', async () => {
    const s = await open();
    await apply(FIX([{ op: 'remove', path: '/molecules/retype/a' }]));
    expect(s.patched.at(-1)).toEqual({ molecules: { retype: { a: null } } });
    expect(molecules(s.current()).retype).toEqual({ b: [3] });
    expect(molecules(s.current()).retype_rule).toBe('recommended');
    expect(molecules(wizard.getState().effective as Draft).retype).toEqual({ b: [3] });
  });

  it('a fix that takes several keys out, at different depths, does it in one edit', async () => {
    const s = await open();
    await apply(FIX([{ op: 'remove', path: '/molecules/retype' }, { op: 'remove', path: '/molecules/retype_rule' }, { op: 'remove', path: '/target/hetero/ZN' }]));
    expect(s.patched).toHaveLength(1);
    expect(s.patched[0]).toEqual({ molecules: { retype: null, retype_rule: null }, target: { hetero: { ZN: null } } });
    expect(molecules(s.current()).retype).toBeUndefined();
    expect(molecules(s.current()).retype_rule).toBeUndefined();
    expect((s.current().target as unknown as { hetero: object }).hetero).toEqual({ FAD: 'remove' });
  });

  it('is recorded with the fix\'s own words and its step, so that Ctrl+Z puts the removed key back (and Ctrl+Y takes it out again)', async () => {
    const s = await open();
    await apply(FIX([{ op: 'remove', path: '/molecules/retype/a' }]));
    expect(wizard.getState().history.undoEntry).toMatchObject({ label: 'Take the answer for one molecule out', step: 'molecules' });
    wizard.undo();
    await wizard.saveNow();
    expect(molecules(s.current()).retype).toEqual({ a: [1, 2], b: [3] });
    wizard.redo();
    await wizard.saveNow();
    expect(molecules(s.current()).retype).toEqual({ b: [3] });
  });

  it('a fix that changes nothing sends nothing and records nothing', async () => {
    const s = await open();
    await apply(FIX([{ op: 'remove', path: '/molecules/retype/zzz' }, { op: 'replace', path: '/target/hetero/ZN', value: 'keep' }]));
    expect(s.patched).toHaveLength(0);
    expect(wizard.getState().history.undoEntry).toBeNull();
  });
});
