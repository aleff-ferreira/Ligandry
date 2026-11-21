// Motion helpers (UX_SPEC 8.8). Motion explains change: a number glides to its new value, a value that just changed
// is washed once. Under reduced motion (the system setting, or Settings, Motion, Reduce) every helper jumps to the end
// state and the wash becomes a static underline. Nothing here loops.
import { useEffect, useRef, useState } from 'react';

/** True when motion must be cut: the Settings choice wins over the system in either direction (8.8). */
export function motionReduced(): boolean {
  if (typeof document === 'undefined') return true;
  const attr = document.documentElement.getAttribute('data-motion');
  if (attr === 'reduce') return true;
  if (attr === 'full') return false;
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Reactive form of `motionReduced`. */
export function useMotionReduced(): boolean {
  const [reduced, setReduced] = useState(motionReduced);
  useEffect(() => {
    const update = () => setReduced(motionReduced());
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    mq?.addEventListener('change', update);
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    update();
    return () => {
      mq?.removeEventListener('change', update);
      mo.disconnect();
    };
  }, []);
  return reduced;
}

/** Ease-out expo: fast start, long settle. Pure so it can be tested. */
export function easeOutExpo(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 1 - 2 ** (-10 * t);
}

/** One step of a tween from `from` to `to` at elapsed time `t` of `duration` ms. */
export function tweenValue(from: number, to: number, t: number, duration: number): number {
  if (duration <= 0) return to;
  return from + (to - from) * easeOutExpo(t / duration);
}

/**
 * A number that glides to `target` in `duration` ms (at most 400, 8.8) and shows the final value at once under reduced
 * motion. The first render shows the target (no count-up from zero on arrival: a page that has just opened is not news).
 */
export function useTween(target: number, duration = 400): number {
  const reduced = useMotionReduced();
  const [value, setValue] = useState(target);
  const from = useRef(target);
  const raf = useRef(0);
  useEffect(() => {
    if (reduced || !Number.isFinite(target) || !Number.isFinite(from.current) || from.current === target) {
      from.current = target;
      setValue(target);
      return;
    }
    const start = performance.now();
    const origin = from.current;
    const tick = (now: number) => {
      const t = now - start;
      const v = tweenValue(origin, target, t, Math.min(duration, 400));
      from.current = v;
      setValue(v);
      if (t < duration) raf.current = requestAnimationFrame(tick);
      else {
        from.current = target;
        setValue(target);
      }
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [target, duration, reduced]);
  return value;
}

/**
 * `key` and `className` for an element whose content is `value`: when the value changes (not on first render) the
 * element is re-keyed so the one-shot wash restarts, and the `changed` class stays for 3 s (the static twin under
 * reduced motion is an underline for the same 3 s).
 */
export function useChangeFlash(value: unknown): { key: number; className: string | undefined } {
  const [flash, setFlash] = useState({ n: 0, active: false });
  const first = useRef(true);
  const last = useRef(value);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (Object.is(last.current, value)) return;
    last.current = value;
    setFlash((f) => ({ n: f.n + 1, active: true }));
    const timer = window.setTimeout(() => setFlash((f) => ({ ...f, active: false })), 3000);
    return () => window.clearTimeout(timer);
  }, [value]);
  return { key: flash.n, className: flash.active ? 'changed' : undefined };
}
