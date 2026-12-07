// The leading molecules of a running screen (UX_SPEC 6.1, "Leading molecules so far"): the best few of each engine, kept as the
// scores arrive. The panel shows five per engine, so five per engine is all the state there is: a screen of 50,000 molecules
// costs the same per batch as one of 50, instead of re-merging every score so far on every animation frame (F019).
import type { FigureProps } from '../../shared/ui';

export const LIVE_TOP_K = 5;

export interface LiveScoredHit {
  ligand: string;
  engine: string;
  score: number;
  direction?: 'lower_better' | 'higher_better' | null;
  unit?: string | null;
  label?: string | null;
  scoreFigure?: FigureProps['figure'];
}

/** The best hits of each engine, best first. */
export type LiveHitsByEngine = Record<string, LiveScoredHit[]>;

interface ResultRowLike {
  ligand?: unknown;
  engines?: Record<
    string,
    { status?: string; invalid?: unknown; score?: (NonNullable<LiveScoredHit['scoreFigure']> & { value?: unknown; label?: string | null }) | null } | undefined
  > | null;
}

/**
 * The scored molecules of one engine among the rows `GET /api/runs/{id}/results` answers (one row per molecule, a cell per engine),
 * as live hits. After a reload the stream only replays what comes next, so the panel starts from the server's own best rows.
 */
export function hitsFromResultRows(engine: string, rows: unknown): LiveScoredHit[] {
  if (!Array.isArray(rows)) return [];
  const hits: LiveScoredHit[] = [];
  for (const row of rows as ResultRowLike[]) {
    const cell = row?.engines?.[engine];
    const score = cell?.score;
    if (typeof row?.ligand !== 'string' || !cell || cell.status !== 'done' || cell.invalid || !score) continue;
    if (typeof score.value !== 'number' || !Number.isFinite(score.value)) continue;
    hits.push({
      ligand: row.ligand,
      engine,
      score: score.value,
      direction: score.direction ?? null,
      unit: score.unit ?? null,
      label: score.label ?? null,
      scoreFigure: score,
    });
  }
  return hits;
}

function ranked(hits: LiveScoredHit[]): LiveScoredHit[] {
  const higher = (hits.find((h) => h.direction)?.direction ?? 'lower_better') === 'higher_better';
  return [...hits].sort((a, b) => {
    const cmp = higher ? b.score - a.score : a.score - b.score;
    return cmp !== 0 ? cmp : a.ligand < b.ligand ? -1 : a.ligand > b.ligand ? 1 : 0;
  });
}

/**
 * Adds a batch of scores. A later score of a molecule replaces its earlier one (a retried molecule is judged by its new score),
 * and each engine keeps its `k` best. Lists of engines the batch does not touch are returned as they were.
 */
export function addLiveHits(prev: LiveHitsByEngine, incoming: LiveScoredHit[], k = LIVE_TOP_K): LiveHitsByEngine {
  if (incoming.length === 0) return prev;
  const byEngine = new Map<string, Map<string, LiveScoredHit>>();
  for (const hit of incoming) {
    const batch = byEngine.get(hit.engine) ?? new Map<string, LiveScoredHit>();
    batch.set(hit.ligand, hit);
    byEngine.set(hit.engine, batch);
  }
  const next: LiveHitsByEngine = { ...prev };
  for (const [engine, batch] of byEngine) {
    const kept = (prev[engine] ?? []).filter((h) => !batch.has(h.ligand));
    next[engine] = ranked([...kept, ...batch.values()]).slice(0, k);
  }
  return next;
}
