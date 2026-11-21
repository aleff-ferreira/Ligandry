// ScoreHistogram (UX_SPEC 6.3, AC-RESULTS-06): the one-series form of the score landscape, kept for callers that hold a
// single histogram in the summary's `bins` (start of each bin) and `counts` form. The landscape does the drawing.
import { useMemo } from 'react';
import { ScoreLandscape } from './ScoreLandscape';
import { type Direction, type Range, seriesFromStarts } from './landscapeModel';

export interface ScoreHistogramProps {
  /** The start of each bin; the last bin is as wide as the one before it. */
  bins: number[];
  counts: number[];
  unit?: string;
  engineTone?: 'ad' | 'gn' | 'vg' | 'b2' | 'db';
  direction?: Direction;
  controlScore?: number | null;
  /** The range the page has applied. */
  range?: Range;
  onApplyRange?: (min: number | null, max: number | null) => void;
  countInRange?: (min: number | null, max: number | null) => { count: number; total: number } | null;
}

export function ScoreHistogram({ bins, counts, unit = 'kcal/mol', engineTone = 'ad', direction = 'lower_better', controlScore = null, range, onApplyRange, countInRange }: ScoreHistogramProps) {
  const series = useMemo(() => {
    const one = seriesFromStarts({ engine: engineTone, unit, direction, control: controlScore }, bins, counts);
    return one ? [one] : [];
  }, [bins, counts, unit, engineTone, direction, controlScore]);
  return <ScoreLandscape series={series} range={range} onApplyRange={onApplyRange} countInRange={countInRange} />;
}
