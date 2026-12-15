import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ToastProvider, useToast } from './feedback';

function Trigger() {
  const notify = useToast();
  return <button onClick={() => notify('Saved')}>Notify</button>;
}

afterEach(() => {
  vi.useRealTimers();
});

test('only visible notifications keep timers and leaving the page clears all of them', () => {
  vi.useFakeTimers();
  const { unmount } = render(<ToastProvider durationMs={1000}><Trigger /></ToastProvider>);
  const trigger = screen.getByRole('button');
  const count = vi.getTimerCount();
  for (let i = 0; i < 4; i++) {
    fireEvent.click(trigger);
    act(() => vi.advanceTimersByTime(100));
  }
  expect(screen.getAllByText('Saved')).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(count + 3);
  act(() => vi.advanceTimersByTime(700));
  expect(screen.getAllByText('Saved')).toHaveLength(2);
  unmount();
  expect(vi.getTimerCount()).toBe(count);
});
