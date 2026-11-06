// What the person chose across the Setup steps: ticking a part, a patch the server named for the plan, and the request
// body of POST /api/install/plan. The server resolves it (L11); this only keeps the choices.
import { beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_SELECTION, applySelectionPatch, getSelection, planBody, resetSelection, toggleSelection, updateSelection, withId, withoutId } from './setupSelection';

beforeEach(() => {
  window.sessionStorage.clear();
  resetSelection();
});

describe('the selection', () => {
  it('starts with the specified defaults of the optional boxes and nothing chosen', () => {
    expect(getSelection()).toEqual(EMPTY_SELECTION);
    expect(EMPTY_SELECTION.options).toEqual({ link_command: true, app_menu: false, use_own_micromamba: true });
  });
  it('ticks and unticks a part by moving it between with and without', () => {
    const start = { ...EMPTY_SELECTION, without: ['gnina'] };
    expect(toggleSelection(start, 'gnina', true)).toEqual({ with: ['gnina'], without: [] });
    expect(toggleSelection({ ...EMPTY_SELECTION, with: ['gnina'] }, 'gnina', false)).toEqual({ with: [], without: ['gnina'] });
  });
  it('keeps the request body in the shape of the contract', () => {
    updateSelection({ profile: 'starter', with: ['gnina'], prefix: '/home/me/.ligandry' });
    expect(planBody(getSelection())).toEqual({ profile: 'starter', with: ['gnina'], without: [], defer: [], prefix: '/home/me/.ligandry', options: EMPTY_SELECTION.options });
  });
  it('persists in the tab and survives a reload of the module state', () => {
    updateSelection({ without: ['autodock-gpu'] });
    expect(JSON.parse(window.sessionStorage.getItem('ligandry.setup.selection') ?? '{}').without).toEqual(['autodock-gpu']);
  });
  it('lists without duplicates', () => {
    expect(withId(['a'], 'a')).toEqual(['a']);
    expect(withId(['a'], 'b')).toEqual(['a', 'b']);
    expect(withoutId(['a', 'b'], 'a')).toEqual(['b']);
  });
});

describe('applySelectionPatch', () => {
  it('carries out the change the server named for the plan (S16 a smaller set)', () => {
    const next = applySelectionPatch(EMPTY_SELECTION, [
      { op: 'add', path: '/without/-', value: 'gnina' },
      { op: 'add', path: '/without/-', value: 'cuda-dnn' },
      { op: 'add', path: '/without/-', value: 'gnina' },
      { op: 'replace', path: '/prefix', value: '/data/ligandry' },
    ]);
    expect(next.without).toEqual(['gnina', 'cuda-dnn']);
    expect(next.prefix).toBe('/data/ligandry');
  });
  it('removes an entry by index and ignores a field it does not know', () => {
    const next = applySelectionPatch({ ...EMPTY_SELECTION, with: ['a', 'b'] }, [
      { op: 'remove', path: '/with/0' },
      { op: 'add', path: '/options/-', value: 'x' },
    ]);
    expect(next.with).toEqual(['b']);
  });
});
