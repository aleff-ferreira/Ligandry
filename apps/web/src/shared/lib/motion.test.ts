import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { easeOutExpo, motionReduced, tweenValue, useChangeFlash, useTween } from './motion';

describe('easing', () => {
  it('is 0 at the start, 1 at the end and never decreases', () => {
    expect(easeOutExpo(0)).toBe(0);
    expect(easeOutExpo(1)).toBe(1);
    expect(easeOutExpo(-3)).toBe(0);
    expect(easeOutExpo(7)).toBe(1);
    let last = 0;
    for (let t = 0; t <= 1; t += 0.05) {
      const v = easeOutExpo(t);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });
  it('tweens between two numbers and reaches the end value', () => {
    expect(tweenValue(10, 20, 0, 400)).toBe(10);
    expect(tweenValue(10, 20, 400, 400)).toBe(20);
    expect(tweenValue(10, 20, 100, 400)).toBeGreaterThan(10);
    expect(tweenValue(10, 20, 100, 400)).toBeLessThan(20);
    expect(tweenValue(10, 20, 100, 0)).toBe(20);
  });
});

describe('motionReduced', () => {
  afterEach(() => document.documentElement.removeAttribute('data-motion'));
  it('follows the Settings choice over the system in either direction (8.8)', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    expect(motionReduced()).toBe(true);
    document.documentElement.setAttribute('data-motion', 'full');
    expect(motionReduced()).toBe(false);
  });
});

describe('useTween', () => {
  afterEach(() => document.documentElement.removeAttribute('data-motion'));
  it('shows the target on the first render and jumps to a new target under reduced motion', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    const { result, rerender } = renderHook(({ v }) => useTween(v), { initialProps: { v: 5 } });
    expect(result.current).toBe(5);
    rerender({ v: 42 });
    expect(result.current).toBe(42);
  });
  it('glides to the new value when motion is allowed and ends exactly on it', async () => {
    document.documentElement.setAttribute('data-motion', 'full');
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    try {
      const { result, rerender } = renderHook(({ v }) => useTween(v, 200), { initialProps: { v: 0 } });
      expect(result.current).toBe(0);
      rerender({ v: 100 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60);
      });
      expect(result.current).toBeGreaterThan(0);
      expect(result.current).toBeLessThan(100);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(result.current).toBe(100);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useChangeFlash', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('stays quiet on the first render, flags a change for 3 s, then clears', () => {
    const { result, rerender } = renderHook(({ v }) => useChangeFlash(v), { initialProps: { v: 1 } });
    expect(result.current.className).toBeUndefined();
    const key0 = result.current.key;
    rerender({ v: 2 });
    expect(result.current.className).toBe('changed');
    expect(result.current.key).toBe(key0 + 1);
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(result.current.className).toBeUndefined();
  });
  it('does not flag a re-render with the same value', () => {
    const { result, rerender } = renderHook(({ v }) => useChangeFlash(v), { initialProps: { v: 'a' } });
    rerender({ v: 'a' });
    expect(result.current.className).toBeUndefined();
  });
});
