// N015: LazyMotion fetches the animation features after the first paint and does not catch what its `features` function rejects with, so a file that
// cannot be fetched (the app was upgraded under an open tab, a lost connection) was an unhandled rejection on every page load. The features are a
// nicety: a failed fetch is silent.
import { render, screen } from '@testing-library/react';
import { LazyMotion } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 40));

describe('the motion features', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
    vi.resetModules();
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    vi.doUnmock('./motionFeatures');
  });

  it('arrive when the file can be fetched', async () => {
    const { loadMotionFeatures } = await import('./providers');
    const features = await loadMotionFeatures();
    expect(features).toBeTypeOf('object');
    expect(features).toHaveProperty('renderer');
  });

  it('are silently left out when the file cannot be fetched: no rejection, the page renders as it is, and the promise stays pending', async () => {
    vi.doMock('./motionFeatures', () => {
      throw new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:8000/assets/motionFeatures-Bq3x9d.js');
    });
    const { loadMotionFeatures } = await import('./providers');
    const outcome = await Promise.race([loadMotionFeatures().then(() => 'settled', () => 'rejected'), settle().then(() => 'pending')]);
    expect(outcome).toBe('pending');

    render(
      <LazyMotion features={loadMotionFeatures} strict>
        <p>the page</p>
      </LazyMotion>,
    );
    await settle();
    expect(screen.getByText('the page')).not.toBeNull();
    expect(unhandled).toEqual([]);
  });
});
