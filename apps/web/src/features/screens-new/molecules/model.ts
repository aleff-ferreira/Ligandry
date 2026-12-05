// Tolerant readers for NEW.MOLECULES (UX_SPEC 4.3, owner W5).
// Normalises both the full FastAPI LibrarySummary / LibraryEnvelope / Page<LigandRow> and simplified fake-api shapes.
import type { LibrarySummary, LigandPatchIn, LigandRow } from '../../../shared/api';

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
  };
}

export { normalizeLigandPage, type NormalizedLigandPage } from '../../../shared/api';
