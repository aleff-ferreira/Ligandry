// Following a list to its end (API_CONTRACT 1.4). Every list route answers a page: `rows`, `next_cursor` (null on the last page) and `total`. A screen that
// reads one page of a longer list shows a part as if it were the whole, and its counts, its sort and its search then describe the part (F202, F188).
// `followCursor` reads on until the list ends or a cap is reached; `capNote` says in words how much of the list is on screen when it stopped short.
import { formatCount } from '../lib';
import { copy } from '../messages';

export interface PageLike<Row = unknown> {
  rows: Row[];
  next_cursor?: string | null;
  total?: number | null;
}

/** The most rows the server sends in one page (`limit` is at most 1000 on every list route). */
export const PAGE_SIZE = 1_000;

/**
 * The most rows a screen holds when it follows `next_cursor` for itself. A longer list is cut there and the screen says how many it shows of how
 * many. Multiples of the page size, so that the cap falls on a page.
 */
export const ROW_CAP = {
  /** Lists of small rows that a person searches (drafts, targets). */
  lists: 5_000,
  /** Tables drawn row by row, without a virtual scroll (Compare, Receipts, Problems). */
  tables: 2_000,
  /** The Results grid is virtualised, but its rows are the heaviest and the browser sorts and filters them. */
  results: 5_000,
} as const;

/** The requests one list may cost before it is given up on: a server that keeps handing out the same cursor must not hold the page for ever. */
const MAX_REQUESTS = 50;

/**
 * `first` followed through `next_cursor`: the rows of every page in order, and the cursor that is left (null when the list ended, so a non-null one
 * means the cap was reached). Everything else of the first page (`total`, `applied`, `columns`, `summary`) stays as the server sent it.
 */
export async function followCursor<P extends PageLike>(first: P, more: (cursor: string) => Promise<P>, cap: number): Promise<P> {
  const rows: P['rows'] = [...first.rows];
  let cursor = first.next_cursor ?? null;
  for (let requests = 0; cursor && rows.length < cap && requests < MAX_REQUESTS; requests += 1) {
    const page = await more(cursor);
    rows.push(...page.rows);
    const next = page.next_cursor ?? null;
    if (next === cursor) break;
    cursor = next;
  }
  return { ...first, rows, next_cursor: cursor };
}

export interface Coverage {
  /** How many rows are held. */
  shown: number;
  /** How many the list has (the server's count). */
  total: number;
  /** The list is longer than what is held. */
  capped: boolean;
}

/**
 * How much of a list a page holds, or null while there is none (or what was given is no page). A list is capped when the server says more is left and
 * counts more than is held. It takes what the cache holds, which a page casts to a shape of its own: anything with `rows` is read, nothing else.
 */
export function coverage(page: unknown): Coverage | null {
  if (!page || typeof page !== 'object') return null;
  const { rows, next_cursor: cursor, total: counted } = page as { rows?: unknown; next_cursor?: unknown; total?: unknown };
  if (!Array.isArray(rows)) return null;
  const shown = rows.length;
  const total = typeof counted === 'number' ? Math.max(counted, shown) : shown;
  return { shown, total, capped: Boolean(cursor) && total > shown };
}

/**
 * The sentence for a list that is longer than the screen holds, or null when it holds all of it. `controls` is for a table whose own sort, filters and
 * counts work in the browser on what is held: they describe the held rows only, and the sentence says so.
 */
export function capNote(page: unknown, kind: 'list' | 'controls' = 'list'): string | null {
  const c = coverage(page);
  if (!c || !c.capped) return null;
  const params = { shown: formatCount(c.shown), total: formatCount(c.total) };
  return kind === 'controls' ? copy('ui.list.capped_controls', params) : copy('ui.list.capped', params);
}
