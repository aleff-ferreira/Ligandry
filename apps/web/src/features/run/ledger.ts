// The Problems page's reading of `GET /api/runs/{id}/ledger` (API_CONTRACT 8.7): one row per molecule and engine that did not
// produce a valid score (plus the pairs a screen that ended never reached), paged by cursor, and its CSV.
import type { FigureProps } from '../../shared/ui';

export interface LedgerRowItem {
  ligand: string;
  engine?: string | null;
  status: string;
  scope?: string | null;
  code?: string | null;
  free_bonds?: FigureProps['figure'];
  engine_confirmed?: number | null;
  flags?: string[];
  flag?: string | null;
  reason?: string | null;
  message?: string | null;
  raw?: string | null;
  retryable?: boolean;
}

export interface LedgerPage {
  rows: LedgerRowItem[];
  /** The cursor of the next page; null on the last one. */
  next: string | null;
  /** The rows the ledger holds, with the current filter. */
  total: number | null;
}

export interface LedgerDocLike {
  /** The real document also carries `counts` and the grouped view (`groups`); the page reads only the rows. */
  counts?: unknown;
  groups?: unknown;
  rows?: LedgerRowItem[] | { rows?: LedgerRowItem[]; next_cursor?: string | null; total?: number | null };
  next_cursor?: string | null;
  total?: number | null;
}

/** The server nests its Page in the document (`rows.rows`); the demo server sends the page flat. Both are read. */
export function ledgerPageOf(doc: LedgerDocLike | null | undefined): LedgerPage {
  const rows = doc?.rows;
  if (Array.isArray(rows)) return { rows, next: doc?.next_cursor ?? null, total: doc?.total ?? rows.length };
  return { rows: rows?.rows ?? [], next: rows?.next_cursor ?? null, total: rows?.total ?? null };
}

/** A ledger row is one molecule in one engine: the molecule's name alone repeats as soon as two engines fail it. */
export function ledgerRowKey(row: LedgerRowItem): string {
  return `${row.ligand}|${row.engine ?? ''}`;
}

/** What "Retry failed molecules" would take up again: the server's `retryable`, else the states it redoes. */
export function rowIsRetryable(row: LedgerRowItem): boolean {
  return row.retryable ?? ['failed', 'invalid', 'not_attempted'].includes(row.status);
}

const COLUMNS = ['ligand', 'engine', 'status', 'scope', 'code', 'message', 'raw', 'flags', 'retryable'] as const;

function cell(value: unknown): string {
  const text = value === null || value === undefined ? '' : Array.isArray(value) ? value.join('|') : typeof value === 'boolean' ? String(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The ledger as CSV (the server's own CSVs: a header, `\n`, quoted only where needed, lists joined by `|`). */
export function ledgerCsv(rows: readonly LedgerRowItem[]): string {
  const lines = [COLUMNS.join(',')];
  for (const row of rows) {
    const record = { ...row, message: row.message ?? row.reason } as Record<string, unknown>;
    lines.push(COLUMNS.map((column) => cell(record[column])).join(','));
  }
  return `${lines.join('\n')}\n`;
}
