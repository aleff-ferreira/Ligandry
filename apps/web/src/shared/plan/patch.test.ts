import { describe, expect, it } from 'vitest';
import { applyJsonPatch, applyMergePatch, composePatches, deepEqual, diffLeaves, isEmptyPatch, jsonPatchAsChange } from './patch';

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
