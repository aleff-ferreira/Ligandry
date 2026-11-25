import { describe, expect, it } from 'vitest';
import { MIN_POSES, RIVAL_RMSD_A, WINDOW_KCAL, landscapePlot, poseLandscape, type LandscapePoseInput } from './poseLandscape';

const pose = (energy: number | null, rmsdToBest: number | null = 0): LandscapePoseInput => ({ energy, rmsdToBest });

/** 100 runs spread over `span` kcal/mol, rank 1 at `best`: the shape of a real AutoDock-GPU search of a small flat ligand. */
const spread = (best: number, span: number, n = 100, rmsd = 0.8): LandscapePoseInput[] =>
  Array.from({ length: n }, (_, i) => pose(best + (span * i) / (n - 1), i === 0 ? 0 : rmsd));

describe('poseLandscape', () => {
  it('says nothing for a search with too few scored poses', () => {
    expect(poseLandscape([])).toBeNull();
    expect(poseLandscape(spread(-7, 1, MIN_POSES - 1))).toBeNull();
    // Poses without a finite score do not count toward the minimum.
    expect(poseLandscape([...spread(-7, 1, MIN_POSES - 1), pose(null), pose(Number.NaN)])).toBeNull();
  });

  it('calls rank 1 decisive when no pose far from it scores within the window', () => {
    const view = poseLandscape([pose(-8), ...Array.from({ length: 19 }, (_, i) => pose(-6.4 + i * 0.1, 5))]);
    expect(view).not.toBeNull();
    expect(view?.tone).toBe('decisive');
    expect(view?.rivals).toBe(0);
    expect(view?.withinOne).toBe(1);
    expect(view?.best).toBe(-8);
  });

  it('calls rank 1 crowded when a different binding mode scores within the window (the 3SHI chain M case: pose 83 at 0.38 kcal/mol, 7.3 A away)', () => {
    const poses = spread(-6.45, 1.28, 100, 1.1);
    poses[82] = pose(-6.07, 7.31);
    const view = poseLandscape(poses);
    expect(view?.tone).toBe('crowded');
    expect((view?.rivals ?? 0) >= 1).toBe(true);
    expect(view?.total).toBe(100);
    expect(view?.withinOne).toBeGreaterThan(70);
    expect(view?.worst).toBeCloseTo(-5.17, 2);
  });

  it('does not call a converged search crowded: many poses within the window that are all copies of rank 1', () => {
    const view = poseLandscape(spread(-7.2, 0.4, 100, 0.6));
    expect(view?.withinOne).toBe(100);
    expect(view?.rivals).toBe(0);
    expect(view?.tone).toBe('decisive');
  });

  it('counts a pose exactly on the window edge and one just outside it', () => {
    const edge = poseLandscape([pose(-7), pose(-7 + WINDOW_KCAL, RIVAL_RMSD_A + 0.1), ...Array.from({ length: 10 }, () => pose(-3, 6))]);
    expect(edge?.rivals).toBe(1);
    const outside = poseLandscape([pose(-7), pose(-7 + WINDOW_KCAL + 0.01, 9), ...Array.from({ length: 10 }, () => pose(-3, 6))]);
    expect(outside?.rivals).toBe(0);
  });

  it('does not count a pose exactly at the rival distance as a different mode', () => {
    const view = poseLandscape([pose(-7), pose(-6.8, RIVAL_RMSD_A), ...Array.from({ length: 10 }, () => pose(-3, 6))]);
    expect(view?.rivals).toBe(0);
  });

  it('falls back to the size of the crowd when no distance was measured', () => {
    const crowd = poseLandscape(spread(-7, 0.9, 40).map((p) => ({ ...p, rmsdToBest: null })));
    expect(crowd?.rivals).toBeNull();
    expect(crowd?.tone).toBe('crowded');
    const sparse = poseLandscape([pose(-8, null), ...Array.from({ length: 20 }, (_, i) => pose(-5 + i * 0.1, null))]);
    expect(sparse?.rivals).toBe(0);
    expect(sparse?.tone).toBe('decisive');
  });

  it('counts how many poses sit within 0.5, 1 and 2 kcal/mol of the best', () => {
    const view = poseLandscape(spread(-7, 3, 61));
    expect(view?.withinHalf).toBe(11);
    expect(view?.withinOne).toBe(21);
    expect(view?.withinTwo).toBe(41);
  });
});

describe('landscapePlot', () => {
  it('draws nothing for fewer than two points', () => {
    expect(landscapePlot({ curve: [-7], best: -7 }, 200, 40)).toBeNull();
  });

  it('keeps rank 1 at the top, the worst plotted pose at the bottom, and shades the window below rank 1', () => {
    const view = poseLandscape(spread(-7, 2, 21));
    expect(view).not.toBeNull();
    const plot = landscapePlot(view as NonNullable<typeof view>, 200, 40);
    expect(plot?.line.startsWith('M0 3')).toBe(true);
    expect(plot?.line).toContain('L200 37');
    expect(plot?.band.y).toBe(3);
    expect((plot?.band.height ?? 0) > 0).toBe(true);
  });

  it('does not let a distant outlier flatten the part of the curve that matters', () => {
    const view = poseLandscape([...spread(-7, 0.8, 30), pose(5, 4)]);
    expect(view?.worst).toBe(5);
    expect(Math.max(...(view?.curve ?? []))).toBeLessThanOrEqual(-4 + 1e-9);
  });
});
