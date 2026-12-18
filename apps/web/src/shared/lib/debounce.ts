// A value that follows another one after it has stopped changing for a while: what a form asks the server about (an estimate) while a person is still typing.
import { useEffect, useState } from 'react';

/** `value` as it was `delayMs` ago, as long as it has not changed since; the first value is returned at once. */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (delayMs <= 0) {
      setSettled(value);
      return undefined;
    }
    const timer = window.setTimeout(() => setSettled(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}
