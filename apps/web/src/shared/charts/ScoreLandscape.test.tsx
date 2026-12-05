// @vitest-environment jsdom
// The score landscape: lanes, the live count, the typed range and its validation, the keyboard handles, reset, the table twin.
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unexplainedDisabledControls } from '../plan';
import { ScoreLandscape, type LandscapeSeries } from './ScoreLandscape';

const AD: LandscapeSeries = { engine: 'autodock-gpu', scoreName: 'Estimated free energy of binding', edges: [-9, -8, -7, -6], counts: [1, 3, 2], unit: 'kcal/mol', direction: 'lower_better', control: -7.5, controlBand: { low: -8, high: -7 } };
const GN: LandscapeSeries = { engine: 'gnina', scoreName: 'CNNaffinity', edges: [3, 4, 5], counts: [4, 4], unit: '', direction: 'higher_better', control: 9 };

/** A page that holds the applied range, as the Results page does. */
function Harness({ start, onApply }: { start: { min: number | null; max: number | null }; onApply: (min: number | null, max: number | null) => void }) {
  const [range, setRange] = useState(start);
  return (
    <ScoreLandscape
      series={[AD]}
      range={range}
      onApplyRange={(min, max) => {
        setRange({ min, max });
        onApply(min, max);
      }}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ScoreLandscape', () => {
  it('draws one lane per engine, the first one filters, units and direction are on every lane', () => {
    const { container } = render(<ScoreLandscape series={[AD, GN]} onApplyRange={vi.fn()} />);
    const lanes = container.querySelectorAll('[data-landscape-lane]');
    expect(lanes).toHaveLength(2);
    expect(lanes[0]!.getAttribute('data-landscape-lane')).toBe('ad');
    expect(lanes[0]!.hasAttribute('data-lane-primary')).toBe(true);
    expect(lanes[1]!.hasAttribute('data-lane-primary')).toBe(false);
    expect(screen.getByText(/kcal\/mol · lower is better/i)).toBeDefined();
    expect(screen.getByText(/higher is better/i)).toBeDefined();
    // A control outside the data is said to be, not clamped silently.
    expect(screen.getByText('Control (9.0) is off this scale')).toBeDefined();
    expect(screen.getByText('Control (−7.5)')).toBeDefined();
    expect(container.querySelector('[data-control-band]')).not.toBeNull();
    expect(screen.getByText(/2 engines, each in its own lane/)).toBeDefined();
  });

  it('shows the live count for a typed range, exact when the page can count, and applies it on Filter range', () => {
    const onApply = vi.fn();
    const countInRange = vi.fn(() => ({ count: 5, total: 8 }));
    const { container } = render(<ScoreLandscape series={[AD]} onApplyRange={onApply} countInRange={countInRange} />);
    expect(container.querySelector('[data-live-count]')!.textContent).toMatch(/All 6 scored molecules/);
    fireEvent.change(screen.getByLabelText('Min score'), { target: { value: '-8.5' } });
    fireEvent.change(screen.getByLabelText('Max score'), { target: { value: '-6.5' } });
    expect(container.querySelector('[data-live-count]')!.textContent).toBe('5 of 8 molecules · −8.5 to −6.5 kcal/mol');
    fireEvent.click(screen.getByRole('button', { name: 'Filter range' }));
    expect(onApply).toHaveBeenCalledWith(-8.5, -6.5);
  });

  it('says "about" when the range does not sit on bin edges and the page cannot count', () => {
    const { container } = render(<ScoreLandscape series={[AD]} onApplyRange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Min score'), { target: { value: '-8.4' } });
    expect(container.querySelector('[data-live-count]')!.textContent).toMatch(/^About \d+ of 6 molecules/);
    fireEvent.change(screen.getByLabelText('Min score'), { target: { value: '-8' } });
    fireEvent.change(screen.getByLabelText('Max score'), { target: { value: '-7' } });
    expect(container.querySelector('[data-live-count]')!.textContent).toBe('3 of 6 molecules · −8.0 to −7.0 kcal/mol');
  });

  it('warns when nothing is in range, in words', () => {
    const { container } = render(<ScoreLandscape series={[AD]} onApplyRange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Min score'), { target: { value: '-20' } });
    fireEvent.change(screen.getByLabelText('Max score'), { target: { value: '-15' } });
    expect(container.querySelector('[data-live-count]')!.getAttribute('data-live-count')).toBe('empty');
    expect(container.querySelector('[data-live-count]')!.textContent).toMatch(/No molecule scores in −20.0 to −15.0 kcal\/mol/);
  });

  it('catches Min above Max, explains why Filter range waits, and fixes it with one click', () => {
    const onApply = vi.fn();
    const { container } = render(<ScoreLandscape series={[AD]} onApplyRange={onApply} />);
    fireEvent.change(screen.getByLabelText('Min score'), { target: { value: '-6.5' } });
    fireEvent.change(screen.getByLabelText('Max score'), { target: { value: '-8.5' } });
    expect(screen.getByText('Min is above Max.')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Filter range' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/Fix the range first/)).toBeDefined();
    expect(unexplainedDisabledControls(container)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Swap them' }));
    expect(screen.queryByText('Min is above Max.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Filter range' }));
    expect(onApply).toHaveBeenCalledWith(-8.5, -6.5);
  });

  it('starts an empty Min or Max field at that end of the data, not at zero (scores sit around -8, and zero is nowhere near)', () => {
    render(<ScoreLandscape series={[AD]} onApplyRange={vi.fn()} />);
    const min = screen.getByLabelText('Min score') as HTMLInputElement;
    const max = screen.getByLabelText('Max score') as HTMLInputElement;
    // The Min field steps up from the lowest edge (-9) by one bin, the Max field steps down from the highest (-6).
    fireEvent.click(screen.getAllByRole('button', { name: 'Increase' })[0]!);
    expect(min.value).toBe('−8.0');
    fireEvent.click(screen.getAllByRole('button', { name: 'Decrease' })[1]!);
    expect(max.value).toBe('−7.0');
  });

  it('moves a handle one bin per arrow key (five with Shift) and applies after a pause', () => {
    const onApply = vi.fn();
    render(<ScoreLandscape series={[AD]} onApplyRange={onApply} />);
    const min = screen.getByRole('slider', { name: 'Range start' });
    const max = screen.getByRole('slider', { name: 'Range end' });
    expect(min.getAttribute('aria-valuenow')).toBe('-9');
    expect(max.getAttribute('aria-valuenow')).toBe('-6');
    fireEvent.keyDown(min, { key: 'ArrowRight' });
    expect(min.getAttribute('aria-valuenow')).toBe('-8');
    expect(min.getAttribute('aria-valuetext')).toBe('−8.0 kcal/mol');
    expect(onApply).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenLastCalledWith(-8, null);
    // The handles never cross.
    fireEvent.keyDown(max, { key: 'ArrowLeft', shiftKey: true });
    expect(Number(max.getAttribute('aria-valuenow'))).toBeGreaterThan(Number(min.getAttribute('aria-valuenow')));
  });

  it('offers a reset only when there is a range, and reset clears both the fields and the filter', () => {
    const onApply = vi.fn();
    render(<Harness start={{ min: -8, max: -7 }} onApply={onApply} />);
    expect((screen.getByLabelText('Min score') as HTMLInputElement).value).toBe('−8.0');
    fireEvent.click(screen.getByRole('button', { name: 'Show the full range' }));
    expect(onApply).toHaveBeenCalledWith(null, null);
    expect((screen.getByLabelText('Min score') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('button', { name: 'Show the full range' })).toBeNull();
  });

  it('follows a range the page changes from outside (Clear filters)', () => {
    const { rerender } = render(<ScoreLandscape series={[AD]} range={{ min: -8, max: -7 }} onApplyRange={vi.fn()} />);
    rerender(<ScoreLandscape series={[AD]} range={{ min: null, max: null }} onApplyRange={vi.fn()} />);
    expect((screen.getByLabelText('Min score') as HTMLInputElement).value).toBe('');
  });

  it('lists every lane in the table twin, with the unit in each bin', () => {
    render(<ScoreLandscape series={[AD, GN]} onApplyRange={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    const ad = screen.getByRole('table', { name: 'Score distribution: AutoDock-GPU' });
    expect(within(ad).getByText('−9.0 to −8.0 kcal/mol')).toBeDefined();
    expect(screen.getByRole('table', { name: 'Score distribution: GNINA' })).toBeDefined();
  });

  it('shows an empty state instead of an empty chart', () => {
    const { container } = render(<ScoreLandscape series={[{ ...AD, counts: [0, 0, 0] }]} />);
    expect(container.querySelector('[data-score-histogram="empty"]')).not.toBeNull();
    expect(screen.getByText('No numeric scores to plot yet.')).toBeDefined();
  });

  it('leaves no unexplained disabled control and gives the filter lane a group role with the other lanes as images', () => {
    const { container } = render(<ScoreLandscape series={[AD, GN]} onApplyRange={vi.fn()} />);
    expect(unexplainedDisabledControls(container)).toEqual([]);
    expect(container.querySelector('svg[role="group"]')).not.toBeNull();
    expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(1);
  });
});
