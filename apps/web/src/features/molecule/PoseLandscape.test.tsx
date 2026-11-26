import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PoseLandscape } from './PoseLandscape';
import { poseLandscape, type LandscapePoseInput } from './poseLandscape';

const pose = (energy: number, rmsdToBest: number | null = 0): LandscapePoseInput => ({ energy, rmsdToBest });
const view = (poses: LandscapePoseInput[]) => {
  const v = poseLandscape(poses);
  if (!v) throw new Error('no landscape');
  return v;
};

describe('PoseLandscape', () => {
  it('says that rank 1 is one of several, with the numbers, when a different mode scores within the window', () => {
    const poses = Array.from({ length: 40 }, (_, i) => pose(-6.45 + i * 0.02, i === 0 ? 0 : i === 20 ? 7.3 : 1));
    render(<PoseLandscape view={view(poses)} />);
    const region = screen.getByRole('region', { name: 'How decisive is rank 1?' });
    expect(region.getAttribute('data-pose-landscape')).toBe('crowded');
    expect(region.textContent).toContain('Rank 1 is one of several');
    expect(region.textContent).toContain('One pose more than 2.0 Å away from rank 1 scores within 1.0 kcal/mol of it');
    expect(region.textContent).toContain('Poses within 1.0 kcal/mol of rank 1, rank 1 included: 40 of 40');
    expect(region.textContent).toContain('Describe what the close poses have in common');
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('Scores of 40 poses');
  });

  it('is quiet about it when rank 1 stands apart: no advice, no alarm', () => {
    const poses = [pose(-8.5), ...Array.from({ length: 15 }, (_, i) => pose(-6 + i * 0.1, 5))];
    render(<PoseLandscape view={view(poses)} />);
    const region = screen.getByRole('region', { name: 'How decisive is rank 1?' });
    expect(region.getAttribute('data-pose-landscape')).toBe('decisive');
    expect(region.textContent).toContain('Rank 1 stands apart');
    expect(region.textContent).toContain('No pose more than 2.0 Å away from rank 1 scores within 1.0 kcal/mol of it');
    expect(region.textContent).not.toContain('Describe what the close poses have in common');
  });

  it('says that the distances were not measured instead of claiming a count', () => {
    const poses = Array.from({ length: 30 }, (_, i) => pose(-7 + i * 0.02, null));
    render(<PoseLandscape view={view(poses)} />);
    const region = screen.getByRole('region', { name: 'How decisive is rank 1?' });
    expect(region.textContent).toContain('their distances to it were not measured');
  });
});
