// What the Record page says about its inputs: the verdict of "Verify input hashes" for each input, and the seeds of each engine.
// `POST /api/runs/{id}/record/verify` answers `{ receptor: { matches, sha256_now }, library: { matches } }`; `matches` of the
// library is null when the Record holds no library to compare (molecules typed in), which is "not recorded", not a failure.
import { formatSeed } from '../../shared/lib';

export type Verdict = 'matches' | 'differs' | 'missing' | 'not_recorded';

export interface VerifyDocLike {
  receptor?: { matches?: boolean | null; sha256_now?: string | null } | null;
  library?: { matches?: boolean | null } | null;
}

export interface VerifyRow {
  id: 'target' | 'library';
  /** The file or set the Record names. */
  name: string;
  recorded: string;
  /** The hash of the file now; null when it is not there, or when the server does not measure it (the molecule set). */
  now: string | null;
  verdict: Verdict;
}

export interface RecordedInputs {
  targetName: string;
  targetSha: string;
  libraryName: string | null | undefined;
  librarySha: string | null | undefined;
}

export function verifyRowsOf(inputs: RecordedInputs, verify: VerifyDocLike): VerifyRow[] {
  const receptor = verify.receptor ?? {};
  const library = verify.library ?? {};
  const targetVerdict: Verdict = !inputs.targetSha ? 'not_recorded' : !receptor.sha256_now ? 'missing' : receptor.matches ? 'matches' : 'differs';
  const libraryVerdict: Verdict = library.matches === true ? 'matches' : library.matches === false ? 'differs' : 'not_recorded';
  return [
    { id: 'target', name: inputs.targetName, recorded: inputs.targetSha, now: receptor.sha256_now ?? null, verdict: targetVerdict },
    { id: 'library', name: inputs.libraryName ?? '', recorded: inputs.librarySha ?? '', now: null, verdict: libraryVerdict },
  ];
}

/** `differs` when any input no longer matches, `ok` when something was compared and all of it matched, `nothing` otherwise. */
export function verifyOutcome(rows: VerifyRow[]): 'ok' | 'differs' | 'nothing' {
  if (rows.some((r) => r.verdict === 'differs' || r.verdict === 'missing')) return 'differs';
  return rows.some((r) => r.verdict === 'matches') ? 'ok' : 'nothing';
}

export interface SeedRow {
  engine: string;
  planned: number[];
  reported: number[];
}

const ints = (value: unknown): number[] => (Array.isArray(value) ? value.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)) : []);
const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/**
 * One row per engine with the seeds the plan set (`seeds`) and the seeds the engine reported (`effective_seeds`), each a list.
 * An engine with no seed parameter has two empty lists; it is "no seed recorded", never seed 0. The demo server sends `seeds` as
 * a list of `{ engine, value, planned }` rows: read too.
 */
export function seedRowsOf(seeds: unknown, effective: unknown): SeedRow[] {
  const reported = asRecord(effective);
  if (Array.isArray(seeds)) {
    return seeds.flatMap((item): SeedRow[] => {
      const row = asRecord(item);
      if (typeof row.engine !== 'string') return [];
      const planned = ints(row.planned);
      return [{ engine: row.engine, planned: planned.length > 0 ? planned : ints([row.value]), reported: ints(reported[row.engine]) }];
    });
  }
  const planned = asRecord(seeds);
  return [...new Set([...Object.keys(planned), ...Object.keys(reported)])].map((engine) => ({
    engine,
    planned: ints(planned[engine]),
    reported: ints(reported[engine]),
  }));
}

export const seedList = (seeds: number[]): string => seeds.map(formatSeed).join(', ');
