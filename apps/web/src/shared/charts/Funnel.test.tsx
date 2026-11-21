// @vitest-environment jsdom
// The funnel and the sparkline: the numbers each one draws and the honesty around them.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Funnel, funnelLayers } from './Funnel';
import { Sparkline, sparkPath } from './Sparkline';

afterEach(cleanup);

describe('funnelLayers', () => {
  it('stacks docked, failed and skipped as fractions of the input', () => {
    expect(funnelLayers({ input: 12, prepared: 11, docked: 6, failed: 3, skipped: 3 })).toEqual({ docked: 0.5, failed: 0.75, skipped: 1 });
    expect(funnelLayers({ input: 0, prepared: 0, docked: 0, failed: 0, skipped: 0 })).toEqual({ docked: 0, failed: 0, skipped: 0 });
    // Never beyond the whole bar, whatever the server sent.
    expect(funnelLayers({ input: 4, prepared: 4, docked: 9, failed: 0, skipped: 0 }).docked).toBe(1);
  });
});

describe('Funnel', () => {
  it('prints every count as a tile and a word, and keeps the server sentence for screen readers', () => {
    const { container } = render(<Funnel counts={{ input: 12, prepared: 11, docked: 10, failed: 1, skipped: 1 }} />);
    expect(screen.getByText('Input 12 · Prepared 11 · Docked 10 · Failed 1 · Skipped 1')).toBeDefined();
    for (const legend of ['Input', 'Prepared', 'Docked', 'Failed', 'Skipped']) expect(screen.getAllByText(legend).length).toBeGreaterThan(0);
    expect(screen.getByText(/Waiting 0/)).toBeDefined();
    const docked = container.querySelector('[data-funnel-layer="docked"]') as HTMLElement;
    expect(docked.style.transform).toBe(`scaleX(${10 / 12})`);
  });

  it('says what is still waiting', () => {
    render(<Funnel counts={{ input: 12, prepared: 11, docked: 4, failed: 1, skipped: 1 }} />);
    expect(screen.getByText(/Waiting 6/)).toBeDefined();
  });
});

describe('sparkPath', () => {
  it('draws nothing for fewer than two samples: a history is not invented', () => {
    expect(sparkPath([], 60, 100, 30, 3)).toBeNull();
    expect(sparkPath([4], 60, 100, 30, 3)).toBeNull();
  });
  it('puts the newest sample last and the largest value highest', () => {
    const p = sparkPath([1, 4, 2], 3, 100, 30, 3)!;
    expect(p.line.startsWith('M0 ')).toBe(true);
    expect(p.last.x).toBe(100);
    const ys = p.line.match(/[ML][\d.]+ ([\d.]+)/g)!.map((m) => Number(m.split(' ')[1]));
    expect(Math.min(...ys)).toBe(ys[1]);
  });
});

describe('Sparkline', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-motion');
  });
  it('is named for a screen reader with its newest number and unit', () => {
    render(<Sparkline values={[0.2, 0.4]} label="AutoDock-GPU speed" unit="molecules per second" />);
    expect(screen.getByRole('img', { name: 'AutoDock-GPU speed: 0.4 molecules per second' })).toBeDefined();
  });
  it('draws nothing with one sample', () => {
    const { container } = render(<Sparkline values={[0.4]} label="x" />);
    expect(container.querySelector('svg')).toBeNull();
  });
  it('glides one step per new sample once full, and not at all under reduced motion', () => {
    const animate = vi.fn();
    (SVGElement.prototype as unknown as { animate: unknown }).animate = animate;
    const { rerender } = render(<Sparkline values={[1, 2, 3]} capacity={3} label="x" />);
    animate.mockClear();
    act(() => rerender(<Sparkline values={[2, 3, 4]} capacity={3} label="x" />));
    expect(animate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(animate.mock.calls[0]![0])).toContain('translateX');
    document.documentElement.setAttribute('data-motion', 'reduce');
    animate.mockClear();
    act(() => rerender(<Sparkline values={[3, 4, 5]} capacity={3} label="x" />));
    expect(animate).not.toHaveBeenCalled();
    delete (SVGElement.prototype as unknown as { animate?: unknown }).animate;
  });
});
