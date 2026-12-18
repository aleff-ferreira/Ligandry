// The arithmetic of the docking landscape (no React, no DOM): which snapshots are the lowest in energy, how many of them sit near the top model, and where to
// put the numbered markers of the models so that two models at the same place do not hide each other.
import type { DockingLandscape } from '../api';

/** The indices of the `count` lowest-energy points, in order of energy (lowest first). */
export function lowestEnergy(points: readonly (readonly number[])[], count: number): number[] {
  return points
    .map((p, i) => [p[1] as number, i] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .slice(0, Math.max(0, count))
    .map(([, i]) => i);
}

export interface LandscapeFunnel {
  /** How many snapshots the fractions are taken over (the lowest in energy). */
  lowest: number;
  within3: number;
  within5: number;
}

/** The funnel as counts: of the `lowest` snapshots, how many are within 3 and 5 angstroms of the top model. The server sends fractions; a count is what a person reads. */
export function landscapeFunnel(funnel: DockingLandscape['funnel']): LandscapeFunnel {
  return { lowest: funnel.lowest, within3: Math.round(funnel.within_3A * funnel.lowest), within5: Math.round(funnel.within_5A * funnel.lowest) };
}

/** The largest peptide RMSD on the chart, over the points and the models. */
export function rmsdExtent(landscape: Pick<DockingLandscape, 'points' | 'models' | 'best'>): number {
  return Math.max(0, landscape.best.peptide_rmsd_A, ...landscape.points.map((p) => p[0]), ...landscape.models.map((m) => m.peptide_rmsd_A));
}

export interface Marker {
  n: number;
  x: number;
  y: number;
}

/**
 * Markers that are at, or near, the same place on the chart pushed apart around it, so each can be seen and pressed. A marker keeps its place when nothing is
 * within `minDistance` pixels; the ones that crowd are put on a ring around the first of them, in the order of their numbers.
 */
export function spreadMarkers(markers: readonly Marker[], minDistance: number): Marker[] {
  const placed: Marker[] = [];
  const centres: { x: number; y: number; ring: number }[] = [];
  for (const m of [...markers].sort((a, b) => a.n - b.n)) {
    const near = centres.find((c) => Math.hypot(c.x - m.x, c.y - m.y) < minDistance);
    if (!near) {
      centres.push({ x: m.x, y: m.y, ring: 0 });
      placed.push({ ...m });
      continue;
    }
    const slot = near.ring;
    near.ring += 1;
    const sides = 6;
    const turn = (slot % sides) * ((Math.PI * 2) / sides) + (Math.floor(slot / sides) % 2 ? Math.PI / sides : 0);
    const radius = minDistance * (1 + Math.floor(slot / sides) * 0.9);
    placed.push({ n: m.n, x: near.x + Math.cos(turn) * radius, y: near.y + Math.sin(turn) * radius });
  }
  return placed.sort((a, b) => a.n - b.n);
}

/** The nearest point (by screen distance) to a pixel position, within `reach` pixels; null when none is. */
export function nearestPoint(screen: readonly (readonly [number, number])[], x: number, y: number, reach: number): number | null {
  let best: number | null = null;
  let bestDistance = reach;
  for (let i = 0; i < screen.length; i += 1) {
    const d = Math.hypot(screen[i]![0] - x, screen[i]![1] - y);
    if (d <= bestDistance) {
      best = i;
      bestDistance = d;
    }
  }
  return best;
}
