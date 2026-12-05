// Tolerant readers for NEW.MOLECULES (UX_SPEC 4.3, owner W5).
// Normalises both the full FastAPI LibrarySummary / LibraryEnvelope / Page<LigandRow> and simplified fake-api shapes.
import type { Draft, LibrarySummary, LigandPatchIn, LigandRow, SelectionIn } from '../../../shared/api';

/** The selection a draft records (`SelectionDoc` of the contract): what `POST /api/libraries/{id}/selection` answers. */
export type SelectionDoc = NonNullable<Draft['molecules']['selection']>;

export type MoleculeSourceKind = 'upload' | 'paste' | 'kmers' | 'example' | 'saved' | 'picker';

/**
 * The body of `PATCH /api/libraries/{id}/ligands/{name}`. The server reads `role: null` as "not given": a control mark comes off with
 * `clear_role: true`, which the generated schema does not list yet (F154).
 */
export type LigandPatch = LigandPatchIn & { clear_role?: boolean };

/** The request that sets a molecule's control mark to `role`, or takes it off (`null`). */
export function rolePatch(role: 'control_binder' | 'control_nonbinder' | null): LigandPatch {
  return role === null ? { clear_role: true } : { role };
}

export type SaltChoice = 'largest' | 'reject';

/** A row that is a salt or a mixture: it has the `SALT` pre-check, and the choice made for it so far (the row carries `salt_choice`, which the generated type lacks). */
export function saltOf(row: LigandRow & { salt_choice?: unknown }): { choice: SaltChoice | null } | null {
  if (!(row.prechecks ?? []).some((p) => p.code === 'SALT')) return null;
  const choice = row.salt_choice;
  return { choice: choice === 'largest' || choice === 'reject' ? choice : null };
}

// ---- what is selected: the draft's choice, and what the saved set holds (F158) ---------------------------------------------------------
//
// The selection belongs to the draft (UX_SPEC 4.3: `Use: all, selected, or a random sample of N with a seed shown and recorded`; API_CONTRACT 7.1:
// `Draft.molecules.selection`). The saved set is shared by every screen that uses it, and the Plan reads its selected molecules, so what the set
// holds must say the same as the draft that is on screen, or that screen would dock a subset another screen chose. A random sample is the draft's own
// (the Plan draws it from `n` and the seed over whatever the set offers), so for it the set offers all of its molecules; only a filter, which the Plan
// cannot evaluate, has to be held by the set.

export type SelectionKind = 'all' | 'names' | 'query' | 'random';

export interface NormalizedSelection {
  kind: SelectionKind;
  count: number | null;
  total: number | null;
  n: number | null;
  seed: number | null;
  filter: string | null;
  q: string | null;
  /** The molecules a `names` selection lists (a follow-up screen names the ones to dock again). */
  names: string[] | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A SelectionDoc as the server or a draft carries it (a follow-up draft names molecules without a `kind`); `null` when there is none. */
export function readSelection(raw: unknown): NormalizedSelection | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const kind: SelectionKind =
    s.kind === 'all' || s.kind === 'names' || s.kind === 'query' || s.kind === 'random'
      ? s.kind
      : Array.isArray(s.names)
        ? 'names'
        : text(s.filter)
          ? 'query'
          : 'all';
  const names = Array.isArray(s.names) ? s.names.filter((n): n is string => typeof n === 'string') : null;
  return { kind, count: whole(s.count), total: whole(s.total), n: whole(s.n), seed: whole(s.seed), filter: text(s.filter), q: text(s.q), names };
}

/**
 * How many molecules the draft's choice leaves of a set that offers `offered`: a sample is at most its size, a list at most its length; all and a
 * filter are what the set holds (it holds the filter when it is in step with the draft). Counted from the set's live number, never from the number
 * the selection carried when it was made.
 */
export function selectedOf(selection: NormalizedSelection | null, offered: number): number {
  if (selection?.kind === 'random' && selection.n !== null) return Math.min(selection.n, offered);
  if (selection?.kind === 'names' && selection.names) return Math.min(selection.names.length, offered);
  return offered;
}

/** What the saved set itself has to hold for a draft that chose `selection` (`null` is all). */
export type SetSelection = { kind: 'all' } | { kind: 'query'; filter: string; q: string | null };

export function selectionTheSetMustHold(selection: NormalizedSelection | null): SetSelection {
  return selection?.kind === 'query' && selection.filter ? { kind: 'query', filter: selection.filter, q: selection.q } : { kind: 'all' };
}

/** Whether the set holds `need`. A set that does not say what it holds (an older server) is taken to agree: there is nothing to compare. */
export function setHolds(have: NormalizedSelection | null, need: SetSelection): boolean {
  if (!have) return true;
  if (need.kind === 'all') return have.kind === 'all';
  return have.kind === 'query' && (have.filter ?? '') === need.filter && (have.q ?? '') === (need.q ?? '');
}

/** The `POST /api/libraries/{id}/selection` body that makes the set hold `need`. */
export function setSelectionRequest(need: SetSelection): SelectionIn {
  return need.kind === 'all' ? { kind: 'all' } : { kind: 'query', filter: need.filter, ...(need.q ? { q: need.q } : {}) };
}

/** Names "this set has to hold this", so that the set is asked once for each difference and not again while it answers. */
export function keyOfSetSelection(libraryId: string | null, need: SetSelection): string {
  return `${libraryId ?? ''}|${need.kind === 'all' ? 'all' : `query:${need.filter}:${need.q ?? ''}`}`;
}

/** A random sample as the draft records it: its size and seed; the Plan draws the molecules. `pool` is how many molecules the set offers. */
export function randomSelection(n: number, seed: number, pool: { count: number; total: number }): SelectionDoc {
  return { kind: 'random', count: Math.min(n, pool.count), total: pool.total, names: null, filter: null, q: null, n, seed, recorded: true };
}

export interface NormalizedMappingNeed {
  file: string;
  columns: string[];
  suggestedSmiles: string;
  suggestedName: string;
}

export interface NormalizedCollision {
  safe: string;
  names: string[];
}

export interface NormalizedLibrarySummary {
  id: string;
  name: string;
  moleculeClass: string;
  read: number;
  valid: number;
  unique: number;
  selected: number;
  problems: number;
  duplicates: number;
  /** Entries with more than one piece (a salt or a mixture): the funnel's `salts`, whatever was chosen for them. */
  salts: number;
  suppliedPdbqtCount: number;
  suppliedZeroFreeBonds: number;
  needsMapping: NormalizedMappingNeed[];
  collisions: NormalizedCollision[];
  isExample: boolean;
  /** Whether the molecules' properties (weight, atoms, charge ...) are all calculated; a filter on them cannot be judged before (F155). A summary that does not say is taken as ready. */
  descriptorsReady: boolean;
  /** What checked the structures: `pending` while the job runs, `syntax` when the chemistry worker is missing (the properties then never come). */
  validator: 'rdkit' | 'syntax' | 'pending' | null;
  /** What the set itself holds as its selection; `null` when the server did not say. */
  selection: NormalizedSelection | null;
}

/** The properties are on their way (a job runs): worth asking again. A `syntax` set never gets them. */
export const descriptorsPending = (summary: NormalizedLibrarySummary): boolean => !summary.descriptorsReady && summary.validator !== 'syntax';

export type FilterBlock = 'pending' | 'unavailable' | 'syncing' | 'on';

/**
 * Why an optional filter cannot be checked or turned on now, if it cannot (`null`: it can). While the properties are not calculated every molecule fails
 * a filter on them; while the set holds another selection than the draft's, or a filter is already on, the molecules the preview counts are not the
 * molecules the filter would choose from (it always chooses from the whole set).
 */
export function filterBlock(summary: NormalizedLibrarySummary, selection: NormalizedSelection | null, synced: boolean): FilterBlock | null {
  if (!summary.descriptorsReady) return summary.validator === 'syntax' ? 'unavailable' : 'pending';
  if (!synced) return 'syncing';
  if (selection?.kind === 'query') return 'on';
  return null;
}

export function normalizeLibrarySummary(rawLib: LibrarySummary | Record<string, unknown> | null | undefined): NormalizedLibrarySummary | null {
  if (!rawLib) return null;
  const raw = rawLib as Record<string, unknown>;
  const id = String(raw.id ?? '');
  if (!id) return null;
  const name = String(raw.name ?? id);
  const moleculeClass = String(raw.molecule_class ?? '');
  const fallbackTotal = typeof raw.total === 'number' ? raw.total : 0;
  const funnel = raw.funnel && typeof raw.funnel === 'object' ? (raw.funnel as Record<string, unknown>) : null;
  const read = typeof funnel?.read === 'number' ? funnel.read : fallbackTotal;
  const valid = typeof funnel?.valid === 'number' ? funnel.valid : fallbackTotal;
  const unique = typeof funnel?.unique === 'number' ? funnel.unique : valid;
  const selected = typeof funnel?.selected === 'number' ? funnel.selected : unique;
  const problems = typeof funnel?.problems === 'number' ? funnel.problems : typeof raw.n_errors === 'number' ? raw.n_errors : 0;
  const duplicates = typeof funnel?.duplicates === 'number' ? funnel.duplicates : 0;
  const salts = typeof funnel?.salts === 'number' ? funnel.salts : 0;

  let suppliedPdbqtCount = 0;
  let suppliedZeroFreeBonds = 0;
  if (typeof raw.supplied_pdbqt === 'number') {
    suppliedPdbqtCount = raw.supplied_pdbqt;
  } else if (raw.supplied_pdbqt && typeof raw.supplied_pdbqt === 'object') {
    const sp = raw.supplied_pdbqt as Record<string, unknown>;
    suppliedPdbqtCount = typeof sp.count === 'number' ? sp.count : 0;
    suppliedZeroFreeBonds = typeof sp.zero_free_bonds === 'number' ? sp.zero_free_bonds : 0;
  }

  const needsMapping: NormalizedMappingNeed[] = [];
  if (Array.isArray(raw.needs_mapping)) {
    for (const item of raw.needs_mapping as Record<string, unknown>[]) {
      const cols = Array.isArray(item.columns) ? item.columns.map(String) : [];
      const sug = item.suggested && typeof item.suggested === 'object' ? (item.suggested as Record<string, unknown>) : null;
      needsMapping.push({
        file: String(item.file ?? ''),
        columns: cols,
        suggestedSmiles: typeof sug?.smiles === 'string' && sug.smiles ? sug.smiles : (cols[0] ?? ''),
        suggestedName: typeof sug?.name === 'string' && sug.name ? sug.name : '',
      });
    }
  }

  const collisions: NormalizedCollision[] = [];
  if (Array.isArray(raw.name_collisions)) {
    for (const c of raw.name_collisions as Record<string, unknown>[]) {
      collisions.push({
        safe: String(c.safe ?? ''),
        names: Array.isArray(c.names) ? c.names.map(String) : [],
      });
    }
  }

  const isExample = Boolean(raw.is_example) || id === 'lib-example';
  const descriptorsReady = typeof raw.descriptors_ready === 'boolean' ? raw.descriptors_ready : true;
  const validator = raw.validator === 'rdkit' || raw.validator === 'syntax' || raw.validator === 'pending' ? raw.validator : null;

  return {
    id,
    name,
    moleculeClass,
    read,
    valid,
    unique,
    selected,
    problems,
    duplicates,
    salts,
    suppliedPdbqtCount,
    suppliedZeroFreeBonds,
    needsMapping,
    collisions,
    isExample,
    descriptorsReady,
    validator,
    selection: readSelection(raw.selection),
  };
}

export { normalizeLigandPage, type NormalizedLigandPage } from '../../../shared/api';
