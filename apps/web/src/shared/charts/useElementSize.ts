// Measures an element so a chart can lay itself out at its real width (responsive without a fixed viewBox).
// jsdom has no layout, so a fallback width keeps the markup testable.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export interface Size {
  width: number;
  height: number;
}

/** A callback ref and the element's current content size; updates through a ResizeObserver, at most once per frame. */
export function useElementSize<T extends HTMLElement>(fallback: Size = { width: 640, height: 320 }): [(node: T | null) => void, Size] {
  const [size, setSize] = useState<Size>(fallback);
  const observer = useRef<ResizeObserver | null>(null);
  const frame = useRef(0);
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;

  const measure = useCallback((node: T) => {
    const rect = node.getBoundingClientRect();
    const next = { width: Math.round(rect.width) || fallbackRef.current.width, height: Math.round(rect.height) || fallbackRef.current.height };
    setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
  }, []);

  const ref = useCallback(
    (node: T | null) => {
      observer.current?.disconnect();
      observer.current = null;
      cancelAnimationFrame(frame.current);
      if (!node) return;
      measure(node);
      if (typeof ResizeObserver === 'undefined') return;
      observer.current = new ResizeObserver(() => {
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => measure(node));
      });
      observer.current.observe(node);
    },
    [measure],
  );

  useLayoutEffect(
    () => () => {
      observer.current?.disconnect();
      cancelAnimationFrame(frame.current);
    },
    [],
  );
  return [ref, size];
}
