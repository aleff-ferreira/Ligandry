// The rank-concordance chart of the compare page: each dot has a ring in the page background, so dots that touch stay apart. The ring used a custom
// property that does not exist (--surface-1; the token is --bg-1), which drew it black in the SVG a person downloads (F240).
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RankComparisonChart } from './RankComparisonChart';

describe('RankComparisonChart', () => {
  it('rings each dot with the page background token, which exists', () => {
    render(
      <RankComparisonChart
        nameA="Run A"
        nameB="Run B"
        points={[
          { ligand: 'L1', rankA: 1, rankB: 3 },
          { ligand: 'L2', rankA: 2, rankB: 1 },
        ]}
      />,
    );
    const dots = document.querySelectorAll('[data-rank-comparison-chart] [data-point]');
    expect(dots).toHaveLength(2);
    // The ring is the colour of the plot's own ground (the well it lies in), a token that exists.
    for (const dot of dots) expect(dot.getAttribute('stroke')).toBe('var(--bg-inset)');
  });
});

// N108: the dots are the molecules of two runs, not an engine, and an engine colour (`--eng-ad`, the AutoDock-GPU blue) means that engine wherever it is drawn (8.1: colour is
// reserved for engine identity, status, selection, data encodings that are labelled, and the brand). The funnel had the same fault and was fixed in F7: a neutral ink token here.
describe('RankComparisonChart colour', () => {
  const points = [
    { ligand: 'L1', rankA: 1, rankB: 3 },
    { ligand: 'L2', rankA: 2, rankB: 1 },
    { ligand: 'L3', rankA: 3, rankB: 2 },
  ];

  it('fills its dots with a neutral ink token, not the colour of an engine', () => {
    render(<RankComparisonChart nameA="Run A" nameB="Run B" points={points} />);
    const dots = [...document.querySelectorAll('[data-rank-comparison-chart] [data-point]')];
    expect(dots).toHaveLength(3);
    for (const dot of dots) expect(dot.getAttribute('fill')).toBe('var(--ink-1)');
  });

  it('draws no engine colour anywhere, in the chart, its hover state or the table behind it', () => {
    const { container } = render(<RankComparisonChart nameA="Run A" nameB="Run B" points={points} />);
    expect(container.innerHTML).not.toMatch(/--eng-|--color-(ad|gn|vg|b2|db)/);
  });
});
