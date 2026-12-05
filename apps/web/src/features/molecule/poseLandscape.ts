// How decisive is rank 1? The poses of one docking search, read as a landscape (the molecule page, "Saved poses").
//
// A docking score carries a few kcal/mol of error. When many poses score within that error of the best one, "rank 1" is one of a
// crowd and not a finding: the poses are separated by luck of the search more than by the physics the score can see. The one
// number that says so is how many poses sit well away from rank 1 in space (a different binding mode, not a copy of it) yet score
// within the window of it. This module only counts; the page words it (L3: the page never states more than the numbers allow).
import { formatDecimal } from '../../shared/lib';

/** Poses closer than this to rank 1 in score are not told apart by the score. 1 kcal/mol is half the usual docking error. */
export const WINDOW_KCAL = 1;
/** Poses farther than this from rank 1 are a different binding mode, not a copy of it (the usual clustering radius). */
export const RIVAL_RMSD_A = 2;
/** A search with fewer poses than this has no landscape worth drawing. */
export const MIN_POSES = 10;
/** The plot never reaches farther than this below rank 1: a stray outlier must not flatten the part that matters. */
const PLOT_REACH_KCAL = 3;

/** Which distance `rmsdToBest` is: with symmetric atoms matched, or the engine's file order (no symmetry correction, so a flipped group counts as far). */
export type RmsdBasis = "symmetry" | "file_order";

export interface LandscapePoseInput {
  /** The pose's score in kcal/mol, lower is better. */
  energy: number | null | undefined;
  /** Heavy-atom distance to rank 1 in angstrom; absent when the server did not measure it. */
  rmsdToBest: number | null | undefined;
}

export interface PoseLandscapeView {
  /** Which distance the count of rivals was made with, so the page can say it. */
  rmsdBasis: RmsdBasis;
  total: number;
  best: number;
  worst: number;
  withinHalf: number;
  withinOne: number;
  withinTwo: number;
  /** Poses farther than RIVAL_RMSD_A from rank 1 that score within WINDOW_KCAL of it; null when no distance is known for any pose in the window. */
  rivals: number | null;
  /** The energies from best to worst, for the plot, capped at PLOT_REACH_KCAL below rank 1. */
  curve: number[];
  tone: 'decisive' | 'crowded';
}

const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

/** The landscape of one engine's poses, or null when there are too few scored poses to say anything. `rmsdBasis` names the distance the poses carry. */
export function poseLandscape(poses: readonly LandscapePoseInput[], rmsdBasis: RmsdBasis = "file_order"): PoseLandscapeView | null {
  const scored = poses.filter((p): p is LandscapePoseInput & { energy: number } => finite(p.energy));
  if (scored.length < MIN_POSES) return null;
  const sorted = [...scored].sort((a, b) => a.energy - b.energy);
  const best = (sorted[0] as { energy: number }).energy;
  const worst = (sorted[sorted.length - 1] as { energy: number }).energy;
  const within = (kcal: number): number => sorted.filter((p) => p.energy - best <= kcal + 1e-9).length;
  const inWindow = sorted.slice(1).filter((p) => p.energy - best <= WINDOW_KCAL + 1e-9);
  const measured = inWindow.filter((p) => finite(p.rmsdToBest));
  const rivals = measured.length === 0 ? (inWindow.length === 0 ? 0 : null) : measured.filter((p) => (p.rmsdToBest as number) > RIVAL_RMSD_A).length;
  const withinOne = within(WINDOW_KCAL);
  // Without distances, a crowd of five or more inside the window is the most that can honestly be said.
  const crowded = rivals === null ? withinOne >= 5 : rivals > 0;
  return {
    rmsdBasis,
    total: sorted.length,
    best,
    worst,
    withinHalf: within(0.5),
    withinOne,
    withinTwo: within(2),
    rivals,
    curve: sorted.map((p) => p.energy).filter((e) => e - best <= PLOT_REACH_KCAL),
    tone: crowded ? 'crowded' : 'decisive',
  };
}

/** The plot's geometry as pure numbers: the polyline, and the shaded band of WINDOW_KCAL below rank 1. */
export function landscapePlot(view: Pick<PoseLandscapeView, 'curve' | 'best'>, width: number, height: number): { line: string; band: { y: number; height: number } } | null {
  const { curve, best } = view;
  if (curve.length < 2) return null;
  const top = 3;
  const bottom = height - 3;
  const reach = Math.max(WINDOW_KCAL * 1.5, (curve[curve.length - 1] as number) - best);
  const y = (energy: number): number => top + ((energy - best) / reach) * (bottom - top);
  const step = width / (curve.length - 1);
  const r = (n: number): number => Math.round(n * 10) / 10;
  const line = curve.map((e, i) => `${i === 0 ? 'M' : 'L'}${r(i * step)} ${r(y(e))}`).join('');
  const bandBottom = Math.min(bottom, y(best + WINDOW_KCAL));
  return { line, band: { y: top, height: r(Math.max(0, bandBottom - top)) } };
}

/** `-6.45` and `-6.07` read as `−6.45`: the page prints scores with two decimals next to the plot. */
export const formatPoseEnergy = (energy: number): string => formatDecimal(energy, 2);
