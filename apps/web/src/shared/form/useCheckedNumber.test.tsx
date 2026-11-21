import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearFieldErrors, useFieldErrors } from '../ui';
import { rangeField, useCheckedNumber } from './useCheckedNumber';

// The number fields of the wizard (UX_SPEC 4.8): a typed value is checked at once, goes on only when it passes, and otherwise waits with its message,
// its fixes and the way back to the last good value; the same message reaches the step's error summary.

afterEach(() => clearFieldErrors());

const field = rangeField({ label: 'Padding', unit: 'Å', minimum: 0, maximum: 20, multipleOf: 0.5 });
const text = (s: string | undefined) => (s ?? '').replace(/\s/g, ' ');

function setup(lastValid: number | null = 4) {
  const onValid = vi.fn();
  const hook = renderHook(() => ({ checked: useCheckedNumber(field, 'pocket-padding', onValid, lastValid), errors: useFieldErrors() }));
  return { onValid, hook };
}

describe('useCheckedNumber', () => {
  it('passes a value that is fine on to the draft and reports no error', () => {
    const { onValid, hook } = setup();
    act(() => hook.result.current.checked.commit(6));
    expect(onValid).toHaveBeenCalledWith(6);
    expect(hook.result.current.checked.error).toBeUndefined();
    expect(hook.result.current.errors).toEqual([]);
  });

  it('passes an emptied field on as null, which is the person clearing it', () => {
    const { onValid, hook } = setup();
    act(() => hook.result.current.checked.commit(null));
    expect(onValid).toHaveBeenCalledWith(null);
  });

  it('holds a value that fails, with its message, never sending it, and lists it in the error summary', () => {
    const { onValid, hook } = setup();
    act(() => hook.result.current.checked.commit(25));
    expect(onValid).not.toHaveBeenCalled();
    expect(text(hook.result.current.checked.error)).toBe('Padding must be at most 20.0 Å.');
    expect(hook.result.current.errors).toEqual([expect.objectContaining({ id: 'pocket-padding', label: 'Padding', fieldId: 'pocket-padding' })]);
  });

  it('offers the value that would pass and the way back to the last good one', () => {
    const { hook } = setup(4);
    act(() => hook.result.current.checked.commit(25));
    expect(hook.result.current.checked.fixes.map((f) => text(f.label))).toEqual(['Use 20.0 Å', 'Restore 4.0 Å']);
  });

  it('a fix writes its value, settles the field and clears the message', () => {
    const { onValid, hook } = setup(4);
    const nonce = hook.result.current.checked.nonce;
    act(() => hook.result.current.checked.commit(25));
    act(() => hook.result.current.checked.fixes[0]?.onClick());
    expect(onValid).toHaveBeenCalledWith(20);
    expect(hook.result.current.checked.error).toBeUndefined();
    expect(hook.result.current.checked.nonce).toBe(nonce + 1);
    expect(hook.result.current.errors).toEqual([]);
  });

  it('restoring the last good value sends nothing and clears the message', () => {
    const { onValid, hook } = setup(4);
    act(() => hook.result.current.checked.commit(25));
    act(() => hook.result.current.checked.fixes[1]?.onClick());
    expect(onValid).not.toHaveBeenCalled();
    expect(hook.result.current.checked.error).toBeUndefined();
  });

  it('offers no way back when there is no last good value', () => {
    const { hook } = setup(null);
    act(() => hook.result.current.checked.commit(25));
    expect(hook.result.current.checked.fixes.map((f) => text(f.label))).toEqual(['Use 20.0 Å']);
  });

  it('settle drops what was typed, as a Reset does', () => {
    const { hook } = setup();
    act(() => hook.result.current.checked.commit(25));
    act(() => hook.result.current.checked.settle());
    expect(hook.result.current.checked.error).toBeUndefined();
    expect(hook.result.current.checked.fixes).toEqual([]);
  });
});

describe('rangeField', () => {
  it('describes only what the check needs, and an exclusive minimum when asked', () => {
    const f = rangeField({ label: 'Spacing', unit: 'Å', minimum: 0.05, exclusiveMinimum: true });
    expect(f).toMatchObject({ label: 'Spacing', unit: 'Å', minimum: 0.05, maximum: null, multipleOf: null, exclusiveMinimum: true, type: 'number' });
    expect(rangeField({ label: 'Runs', type: 'integer' })).toMatchObject({ type: 'integer', exclusiveMinimum: false, minimum: null });
  });
});
