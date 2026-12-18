import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDebouncedValue } from './debounce';

afterEach(() => vi.useRealTimers());

describe('useDebouncedValue', () => {
  it('gives the first value at once and the next one only after it has held still', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ v }) => useDebouncedValue(v, 400), { initialProps: { v: 'a' } });
    expect(result.current).toBe('a');
    rerender({ v: 'b' });
    expect(result.current).toBe('a');
    act(() => void vi.advanceTimersByTime(300));
    rerender({ v: 'c' });
    act(() => void vi.advanceTimersByTime(300));
    expect(result.current).toBe('a');
    act(() => void vi.advanceTimersByTime(150));
    expect(result.current).toBe('c');
  });

  it('follows at once when the delay is zero', () => {
    const { result, rerender } = renderHook(({ v }) => useDebouncedValue(v, 0), { initialProps: { v: 1 } });
    rerender({ v: 2 });
    expect(result.current).toBe(2);
  });
});
