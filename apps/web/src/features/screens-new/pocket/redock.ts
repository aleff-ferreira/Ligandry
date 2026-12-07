// The cognate redock result as the Pocket step reads it (UX_SPEC 4.2; API_CONTRACT 5.9; ligandry/redock.py). The server writes one RMSD and a verdict,
// and beside them the evidence the verdict rests on: the top-ranked pose and the best-sampled pose side by side, how many poses of the pool recover the
// reference, the metal criterion, the AutoDock4Zn NA-TZ reading and, for a check that failed, the cause the numbers show. A result stored before those
// existed carries only the first two; every part is optional here, so such a result reads as it always did.
import type { FigureProps } from '../../../shared/ui';

type FigureDoc = FigureProps['figure'];

export type RedockCause = 'na_tz_capture' | 'no_metal_coordination' | 'scoring' | 'sampling';
const CAUSES: readonly string[] = ['na_tz_capture', 'no_metal_coordination', 'scoring', 'sampling'];

export interface RedockPose {
  run: number | null;
  energy: number | null;
  /** 1 for the pose the engine ranks first. */
  rank: number | null;
  rmsd: FigureDoc | null;
  withinGate: boolean | null;
  /** The pose recovers the reference: within the gate and, when a metal applies, coordinating it. */
  passes: boolean | null;
  metal: { coordinated: boolean; closest: number[] } | null;
}

export interface RedockView {
  rmsd: FigureDoc;
  threshold: { value: number; source: string };
  /** The verdict of the top-ranked pose, metal criterion included. */
  pass: boolean | null;
  sentence: string;
  top: RedockPose | null;
  best: RedockPose | null;
  first: { rank: number; run: number | null; gap: number | null } | null;
  pool: { poses: number; within: number; metalCoordinated: number | null; naTzNear: number | null; naTzCaptured: number | null } | null;
  metal: { applicable: boolean; criterion: string } | null;
  naTz: { near: number; capture: number } | null;
  cause: RedockCause | null;
  retyped: boolean;
  /** Whether any of the structured parts came with the result. */
  detailed: boolean;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/** A number from the server, or a Figure: the top-ranked and best-sampled RMSD leave as Figures, the first pose's as a plain number. */
function asFigure(raw: unknown, basis: string): FigureDoc | null {
  const o = obj(raw);
  if (o && typeof o.state === 'string') return o as unknown as FigureDoc;
  const value = num(raw);
  return value === null ? null : ({ state: 'value', value, unit: 'Å', basis } as unknown as FigureDoc);
}

function readPose(raw: unknown, basis: string): RedockPose | null {
  const o = obj(raw);
  if (!o) return null;
  const metal = obj(o.metal);
  return {
    run: num(o.run),
    energy: num(o.energy_kcal_mol),
    rank: num(o.energy_rank),
    rmsd: asFigure(o.rmsd_A, basis),
    withinGate: flag(o.pass_rmsd),
    passes: flag(o.pass),
    metal: metal ? { coordinated: metal.coordinated === true, closest: Array.isArray(metal.closest_A) ? metal.closest_A.filter((d): d is number => typeof d === 'number') : [] } : null,
  };
}

export function readRedock(doc: unknown): RedockView | null {
  const o = obj(doc);
  const threshold = obj(o?.threshold_A);
  const rmsd = asFigure(o?.rmsd_A, 'redock:symmetry_rmsd');
  if (!o || !threshold || !rmsd) return null;
  const pool = obj(o.pool);
  const first = obj(o.first_pass);
  const metal = obj(o.metal);
  const naTz = obj(o.na_tz);
  const top = readPose(o.top_ranked, 'redock:symmetry_rmsd');
  const best = readPose(o.best_sampled, 'redock:symmetry_rmsd');
  const cause = typeof o.cause === 'string' && CAUSES.includes(o.cause) ? (o.cause as RedockCause) : null;
  const view: RedockView = {
    rmsd,
    threshold: { value: num(threshold.value) ?? 0, source: String(threshold.source ?? '') },
    pass: flag(o.pass),
    sentence: String(o.sentence ?? ''),
    top,
    best,
    first: first && num(first.rank) !== null ? { rank: num(first.rank) ?? 0, run: num(first.run), gap: num(first.gap_kcal_mol) } : null,
    pool: pool && num(pool.poses) !== null
      ? { poses: num(pool.poses) ?? 0, within: num(pool.within_gate) ?? 0, metalCoordinated: num(pool.metal_coordinated), naTzNear: num(pool.na_tz_near), naTzCaptured: num(pool.na_tz_captured) }
      : null,
    metal: metal && typeof metal.criterion === 'string' ? { applicable: metal.applicable === true, criterion: metal.criterion } : null,
    naTz: naTz ? { near: num(naTz.near_A) ?? 0, capture: num(naTz.capture_A) ?? 0 } : null,
    cause,
    retyped: o.retyped === true,
    detailed: false,
  };
  view.detailed = Boolean(top || best || view.first || view.pool || view.metal);
  return view;
}

/** Whether the box a check ran with is the box now in the draft (a check is for one box). */
export function sameBox(a: { center: readonly number[]; size: readonly number[] }, b: { center: readonly number[]; size: readonly number[] }): boolean {
  return a.center.length === b.center.length && a.size.length === b.size.length && a.center.every((v, i) => v === b.center[i]) && a.size.every((v, i) => v === b.size[i]);
}
