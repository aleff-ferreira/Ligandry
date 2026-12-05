import { describe, expect, it } from 'vitest';
import { applyJsonPatch, applyMergePatch, composePatches, deepEqual, diffLeaves, isEmptyPatch, jsonPatchAsChange, type PatchOp } from './patch';

describe('JSON merge patch (RFC 7396), the draft autosave of UX_SPEC 2.8', () => {
  it('replaces scalars, merges objects and deletes with null (the RFC examples)', () => {
    const doc = { a: 'b', c: { d: 'e', f: 'g' } };
    expect(applyMergePatch(doc, { a: 'z', c: { f: null } })).toEqual({ a: 'z', c: { d: 'e' } });
    expect(applyMergePatch({ a: 'b' }, { a: { b: 'c' } })).toEqual({ a: { b: 'c' } });
    expect(applyMergePatch({ a: [{ b: 'c' }] }, { a: [1] })).toEqual({ a: [1] });
  });

  it('does not touch the document it was given', () => {
    const doc = { engines: [{ id: 'gnina', params: { nrun: 1 } }] };
    const next = applyMergePatch(doc, { engines: [{ id: 'gnina', params: { nrun: 2 } }] });
    expect(doc.engines[0]?.params.nrun).toBe(1);
    expect(next.engines[0]?.params.nrun).toBe(2);
  });

  it('composes two patches into one that has the effect of both, keeping a null that must still delete', () => {
    const first = { name: 'a', pocket: { spacing: 0.4 } };
    const second = { name: 'b', pocket: { padding: null } };
    const both = composePatches(first, second);
    expect(both).toEqual({ name: 'b', pocket: { spacing: 0.4, padding: null } });
    const doc = { name: 'x', pocket: { spacing: 0.375, padding: 4 } };
    expect(applyMergePatch(applyMergePatch(doc, first), second)).toEqual(applyMergePatch(doc, both));
  });

  it('knows an empty patch', () => {
    expect(isEmptyPatch({})).toBe(true);
    expect(isEmptyPatch({ a: null })).toBe(false);
  });
});

describe('JSON Patch (RFC 6902): the fixes a Plan carries', () => {
  const draft = { engines: [{ id: 'autodock-gpu', params: { heuristics: true } }, { id: 'gnina', params: {} }], name: 'x' };

  it('applies add, replace and remove at a pointer, by array index', () => {
    const next = applyJsonPatch(draft, [
      { op: 'replace', path: '/engines/0/params/heuristics', value: false },
      { op: 'add', path: '/engines/0/params/nev', value: 2500000 },
      { op: 'remove', path: '/engines/1' },
    ]);
    expect(next.engines).toEqual([{ id: 'autodock-gpu', params: { heuristics: false, nev: 2500000 } }]);
    expect(draft.engines).toHaveLength(2);
  });

  it('skips an operation whose path does not exist instead of guessing', () => {
    expect(applyJsonPatch(draft, [{ op: 'replace', path: '/nope/deep/er', value: 1 }])).toEqual(draft);
  });

  it('turns a JSON Patch into a merge patch of whole top-level parts (a merge patch cannot address one array element)', () => {
    const change = jsonPatchAsChange(draft, [
      { op: 'replace', path: '/engines/0/params/heuristics', value: false },
      { op: 'add', path: '/engines/0/params/nev', value: 2500000 },
    ]);
    expect(Object.keys(change)).toEqual(['engines']);
    expect(applyMergePatch(draft, change).engines[0]?.params).toEqual({ heuristics: false, nev: 2500000 });
    expect(applyMergePatch(draft, change).engines[1]).toEqual({ id: 'gnina', params: {} });
  });

  it('escapes slashes and tildes in a pointer', () => {
    expect(applyJsonPatch({ 'a/b': { '~': 1 } }, [{ op: 'replace', path: '/a~1b/~0', value: 2 }])).toEqual({ 'a/b': { '~': 2 } });
  });
});

// N038: a fix that removes a key inside an object (`remove /molecules/retype/x`, `remove /target/hetero/ZN`) did nothing. The change was the whole top-level part with the key
// gone, and a merge patch MERGES objects: the server kept the key the patch no longer mentioned. A key that is gone has to be `null` at its own place.
describe('jsonPatchAsChange: what each operation does when the change is applied as a merge patch (the server merges)', () => {
  const draft = {
    name: 'x',
    target: { receptor_id: 'r1', hetero: { ZN: 'keep', FAD: 'remove' } },
    molecules: { library_id: 'l1', retype: { a: [1, 2], b: [3] }, retype_rule: 'recommended' },
    engines: [{ id: 'autodock-gpu', params: { nrun: 20 } }, { id: 'gnina', params: {} }],
  };
  /** The draft after the change, as the server computes it, and as RFC 6902 says it should be. */
  const both = (ops: PatchOp[]) => ({ merged: applyMergePatch(draft, jsonPatchAsChange(draft, ops)), expected: applyJsonPatch(draft, ops) });

  it('deletes a nested key with a null at its place, and leaves its siblings standing', () => {
    const ops: PatchOp[] = [{ op: 'remove', path: '/target/hetero/ZN' }];
    expect(jsonPatchAsChange(draft, ops)).toEqual({ target: { hetero: { ZN: null } } });
    const { merged, expected } = both(ops);
    expect(merged).toEqual(expected);
    expect(merged.target.hetero).toEqual({ FAD: 'remove' });
  });

  it('deletes a key two levels down and several keys at once', () => {
    const ops: PatchOp[] = [
      { op: 'remove', path: '/molecules/retype/a' },
      { op: 'remove', path: '/molecules/retype_rule' },
    ];
    expect(jsonPatchAsChange(draft, ops)).toEqual({ molecules: { retype: { a: null }, retype_rule: null } });
    const { merged, expected } = both(ops);
    expect(merged).toEqual(expected);
    expect(merged.molecules).toEqual({ library_id: 'l1', retype: { b: [3] } });
  });

  it('deletes a whole top-level key with a null, and an object it had held with it', () => {
    const { merged, expected } = both([{ op: 'remove', path: '/molecules' }]);
    expect(jsonPatchAsChange(draft, [{ op: 'remove', path: '/molecules' }])).toEqual({ molecules: null });
    expect(merged).toEqual(expected);
    expect('molecules' in merged).toBe(false);
  });

  it('takes an element out of an array by sending the array whole (a merge patch cannot address one element)', () => {
    const ops: PatchOp[] = [{ op: 'remove', path: '/engines/0' }];
    expect(jsonPatchAsChange(draft, ops)).toEqual({ engines: [{ id: 'gnina', params: {} }] });
    const { merged, expected } = both(ops);
    expect(merged).toEqual(expected);
  });

  it('says exactly what a replace or an add inside an object changes, and nothing beside it (another tab\'s edit of a sibling is not written over)', () => {
    expect(jsonPatchAsChange(draft, [{ op: 'replace', path: '/target/hetero/FAD', value: 'keep' }])).toEqual({ target: { hetero: { FAD: 'keep' } } });
    expect(jsonPatchAsChange(draft, [{ op: 'add', path: '/target/hetero/NDP', value: 'remove' }])).toEqual({ target: { hetero: { NDP: 'remove' } } });
    expect(jsonPatchAsChange(draft, [{ op: 'add', path: '/pocket', value: { spacing: 0.4, padding: 4 } }])).toEqual({ pocket: { spacing: 0.4, padding: 4 } });
  });

  it('gives the same draft as the JSON Patch for a mixed list of operations', () => {
    const ops: PatchOp[] = [
      { op: 'replace', path: '/target/hetero/FAD', value: 'keep' },
      { op: 'remove', path: '/target/hetero/ZN' },
      { op: 'add', path: '/molecules/retype/c', value: [7] },
      { op: 'remove', path: '/molecules/retype/b' },
      { op: 'add', path: '/engines/0/params/nev', value: 2500000 },
      { op: 'replace', path: '/name', value: 'y' },
    ];
    const { merged, expected } = both(ops);
    expect(merged).toEqual(expected);
    expect(merged.molecules.retype).toEqual({ a: [1, 2], c: [7] });
  });

  it('is empty when the operations change nothing, and skips a path that is not there', () => {
    expect(jsonPatchAsChange(draft, [{ op: 'replace', path: '/target/hetero/ZN', value: 'keep' }])).toEqual({});
    expect(jsonPatchAsChange(draft, [{ op: 'remove', path: '/target/hetero/GOL' }])).toEqual({});
    expect(jsonPatchAsChange(draft, [{ op: 'replace', path: '/nope/deep/er', value: 1 }])).toEqual({});
  });

  it('does not touch the document it was given', () => {
    jsonPatchAsChange(draft, [{ op: 'remove', path: '/target/hetero/ZN' }]);
    expect(draft.target.hetero).toEqual({ ZN: 'keep', FAD: 'remove' });
  });
});

describe('diff', () => {
  it('lists the leaves that differ, by dotted path, comparing arrays whole', () => {
    const a = { name: 'a', pocket: { spacing: 0.375 }, engines: [1, 2] };
    const b = { name: 'b', pocket: { spacing: 0.375 }, engines: [1, 3] };
    expect(diffLeaves(a, b)).toEqual([
      { path: 'engines', before: [1, 2], after: [1, 3] },
      { path: 'name', before: 'a', after: 'b' },
    ]);
  });

  it('compares deeply', () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(deepEqual([1], [1, 2])).toBe(false);
  });
});
