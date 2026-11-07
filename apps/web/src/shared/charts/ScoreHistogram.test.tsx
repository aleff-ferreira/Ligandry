// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unexplainedDisabledControls } from '../plan';
import { ScoreHistogram } from './ScoreHistogram';

afterEach(cleanup);

describe('ScoreHistogram (AC-RESULTS-06)', () => {
  it('renders an SVG histogram with a one-sentence summary and toggles to its table twin', () => {
    const onApplyRange = vi.fn();
    const { container } = render(
      <ScoreHistogram
        bins={[-9, -8, -7, -6]}
        counts={[1, 3, 4, 2]}
        unit="kcal/mol"
        controlScore={-7.5}
        onApplyRange={onApplyRange}
      />,
    );

    expect(container.querySelector('[data-score-histogram="chart"]')).not.toBeNull();
    expect(container.querySelector('[data-control-line]')).not.toBeNull();
    expect(screen.getByText(/10 scored molecules across 4 bins/)).toBeDefined();
    expect(unexplainedDisabledControls(container)).toEqual([]);

    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    expect(screen.getByRole('table', { name: 'Score distribution' })).toBeDefined();

    fireEvent.change(screen.getByLabelText('Min score'), { target: { value: '-8.5' } });
    fireEvent.change(screen.getByLabelText('Max score'), { target: { value: '-6.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filter range' }));
    expect(onApplyRange).toHaveBeenCalledWith(-8.5, -6.5);
  });
});
