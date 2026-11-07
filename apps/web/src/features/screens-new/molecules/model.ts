// Tolerant readers for NEW.MOLECULES (UX_SPEC 4.3, owner W5).
// Normalises both the full FastAPI LibrarySummary / LibraryEnvelope / Page<LigandRow> and simplified fake-api shapes.
import type { LibrarySummary, LigandRow } from '../../../shared/api';

export type MoleculeSourceKind = 'upload' | 'paste' | 'kmers' | 'example' | 'saved' | 'picker';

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
  suppliedPdbqtCount: number;
  suppliedZeroFreeBonds: number;
  needsMapping: NormalizedMappingNeed[];
  collisions: NormalizedCollision[];
  isExample: boolean;
}

export interface NormalizedLigandPage {
  rows: LigandRow[];
  nextCursor: string | null;
  totalRows: number;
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
    suppliedPdbqtCount,
    suppliedZeroFreeBonds,
    needsMapping,
    collisions,
    isExample,
  };
}

export function normalizeLigandPage(rawDoc: unknown): NormalizedLigandPage {
  if (!rawDoc || typeof rawDoc !== 'object') {
    return { rows: [], nextCursor: null, totalRows: 0 };
  }
  const obj = rawDoc as Record<string, unknown>;
  if (Array.isArray(obj.rows)) {
    return {
      rows: obj.rows as LigandRow[],
      nextCursor: typeof obj.next_cursor === 'string' ? obj.next_cursor : null,
      totalRows: typeof obj.total === 'number' ? obj.total : obj.rows.length,
    };
  }
  if (Array.isArray(obj.ligands)) {
    return {
      rows: obj.ligands as LigandRow[],
      nextCursor: null,
      totalRows: typeof obj.total === 'number' ? obj.total : obj.ligands.length,
    };
  }
  return { rows: [], nextCursor: null, totalRows: 0 };
}
