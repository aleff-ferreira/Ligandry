import type { LigandRow } from './queries';

export interface NormalizedLigandPage {
  rows: LigandRow[];
  nextCursor: string | null;
  totalRows: number;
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
      nextCursor: typeof obj.next_cursor === 'string' ? obj.next_cursor : null, // the legacy envelope says where to continue (`?limit=` alone)
      totalRows: typeof obj.total === 'number' ? obj.total : obj.ligands.length,
    };
  }
  return { rows: [], nextCursor: null, totalRows: 0 };
}
