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
    const dots = document.querySelectorAll('[data-rank-comparison-chart] svg circle');
    expect(dots).toHaveLength(2);
    for (const dot of dots) expect(dot.getAttribute('stroke')).toBe('var(--bg-1)');
  });
});
