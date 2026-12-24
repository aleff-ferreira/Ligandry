import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { springAt, useGlide } from './glide';

function Mark({ group }: { group: string }) {
  return <i ref={useGlide(group)} data-mark="" />;
}

/** Three places 100 px apart; the mark stands in the current one. */
function Group({ at, group = 'test' }: { at: number; group?: string }) {
  return (
    <div data-glide="">
      {[0, 1, 2].map((i) => (
        <div key={i} data-place={i}>
          {i === at ? <Mark group={group} /> : null}
        </div>
      ))}
    </div>
  );
}

const animate = vi.fn();

beforeEach(() => {
  document.documentElement.setAttribute('data-motion', 'full');
  animate.mockClear();
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const place = Number(this.parentElement?.getAttribute('data-place') ?? 0);
    return (this.hasAttribute('data-mark') ? new DOMRect(10 + 100 * place, 20, place === 2 ? 160 : 80, 30) : new DOMRect(10, 20, 400, 30)) as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-motion');
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
});

describe('springAt', () => {
  it('begins where and as fast as it was told to', () => {
    expect(springAt(100, 0, 0)).toEqual([100, 0]);
    const [x, v] = springAt(-40, 900, 0);
    expect(x).toBeCloseTo(-40, 9);
    expect(v).toBeCloseTo(900, 9);
  });

  it('is the solution of the spring: its speed is the slope of its path, its acceleration the spring and the damper', () => {
    const h = 1e-5;
    for (const t of [0.01, 0.05, 0.12, 0.3]) {
      const [x, v] = springAt(120, -300, t);
      const [ahead, faster] = springAt(120, -300, t + h);
      const [behind, slower] = springAt(120, -300, t - h);
      expect((ahead - behind) / (2 * h)).toBeCloseTo(v, 3);
      expect((faster - slower) / (2 * h) / (-380 * x - 34 * v)).toBeCloseTo(1, 5);
    }
  });

  it('is within a pixel of its place 0.4 s after it set out 400 px away, and hardly passes it', () => {
    expect(Math.abs(springAt(400, 0, 0.4)[0])).toBeLessThan(1);
    const least = Math.min(...Array.from({ length: 100 }, (_, i) => springAt(400, 0, i / 200)[0]));
    expect(least).toBeGreaterThan(-4);
  });
});

describe('useGlide', () => {
  it('lets the mark set out from where the last one stood, and end in its place', () => {
    const { rerender } = render(<Group at={0} />);
    expect(animate).not.toHaveBeenCalled();
    rerender(<Group at={2} />);
    expect(animate).toHaveBeenCalledTimes(1);
    const [frames, timing] = animate.mock.calls[0] as [Array<{ transform: string }>, { duration: number }];
    expect(frames[0]!.transform).toBe('translate(-200px, 0px) scale(0.5, 1)');
    expect(frames.at(-1)!.transform).toBe('translate(0px, 0px) scale(1, 1)');
    expect(timing.duration).toBeLessThanOrEqual(400);
  });

  it('takes over a flight that is not over with the speed it had', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { rerender } = render(<Group at={0} />);
    rerender(<Group at={1} />);
    clock.mockReturnValue(1060);
    rerender(<Group at={2} />);
    const frames = animate.mock.calls[1]![0] as Array<{ transform: string }>;
    const x = (i: number) => Number(/translate\((-?[\d.e-]+)px/.exec(frames[i]!.transform)![1]);
    // It was moving to the right already, so its first step is longer than that of a mark that starts from rest.
    expect(x(1) - x(0)).toBeGreaterThan(springAt(-100, 0, 0.01)[0] + 100 + 1);
  });

  it('does not move under reduced motion, nor when the last mark is long gone', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    const first = render(<Group at={0} />);
    first.rerender(<Group at={1} />);
    expect(animate).not.toHaveBeenCalled();
    first.unmount();
    document.documentElement.setAttribute('data-motion', 'full');
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const second = render(<Group at={0} group="late" />);
    act(() => second.unmount());
    clock.mockReturnValue(9000);
    render(<Group at={1} group="late" />);
    expect(animate).not.toHaveBeenCalled();
  });
});
