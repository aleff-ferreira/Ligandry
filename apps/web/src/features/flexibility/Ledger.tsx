// The ledger of 5.5 (owner W7): every molecule with its audited free bonds, what is frozen and why, its flags and a status
// cell per selected engine. It is server-paged (a 100,000-row set never loads at once), virtualised, searchable, filterable
// and sortable; it follows the ARIA grid pattern (arrows, Home, End, PageUp, PageDown, Space selects, Enter opens the drawer).
// Every number is a Figure; a molecule that is not audited yet is `waiting`, never a zero (L6, U2).
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { formatCount, formatList } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { FlexBadge, FocusSafeFigure as Figure, reasonShort } from '../../shared/chem';
import { planField } from '../../shared/plan';
import { Button, EngineChip, Select, StateGlyph, TextField, cn, type StateKind } from '../../shared/ui';
import { fetchLedgerPage, flattenLedger, ledgerKey, type LedgerQuery, type LedgerRow, type LedgerStatus } from './api';
import type { SelectedEngine } from './model';
import { keysForLigand } from './understood';

const STATUSES: readonly LedgerStatus[] = ['all', 'needs_you', 'rigid', 'frozen_by_you', 'flags', 'failed'];
const ROW_ESTIMATE = 64;
const PREFETCH_ROWS = 20;
const HEADER_HEIGHT = 40;
/** The wide grid: molecule, source, atoms, free, RDKit, frozen, shape, then one cell per engine, then the time. */
const BASE_COLUMNS = 'minmax(11rem,1.5fr) 6rem 4.5rem 5rem 5rem minmax(9rem,1.2fr) minmax(12rem,1.8fr)';

/** Every status the server can send for an engine's cell (`CellStatus`): the contract's nine and the three it also emits, `pending`, `rigid_body` and `supplied` (F266). */
const ENGINE_STATUS: Record<string, StateKind> = {
  ok: 'ok',
  ok_caution: 'heads_up',
  needs_you: 'decision',
  changed: 'heads_up',
  engine_decides: 'info',
  skipped: 'skipped',
  blocked: 'blocker',
  failed: 'failure',
  excluded: 'skipped',
  pending: 'waiting',
  rigid_body: 'info',
  supplied: 'ok',
};

export interface LedgerProps {
  planId: string;
  engines: readonly SelectedEngine[];
  query: LedgerQuery;
  onQuery: (patch: Partial<LedgerQuery>) => void;
  /** The audit is still running: the ledger refreshes while it fills. */
  auditing: boolean;
  onOpen: (name: string) => void;
  selection: ReadonlySet<string>;
  onSelection: (next: ReadonlySet<string>) => void;
  onExport: () => void;
  exporting: { done: number; total: number } | null;
  onCancelExport: () => void;
  searchRef?: RefObject<HTMLInputElement | null>;
  /** Names of the flags the person has read, per molecule (`name|CODE:engine`), shown as read but never hidden (U5). */
  understood?: ReadonlySet<string>;
  /** The molecule whose drawer was just closed: its row takes the focus back as soon as it is drawn (WCAG 2.4.3). */
  restoreFocusTo?: string | null;
  onFocusRestored?: () => void;
}

/** How many animation frames the ledger keeps asking for the focus of a row it was told to restore (about a second). */
const RESTORE_FRAMES = 60;

function SourceWord({ kind }: { kind: LedgerRow['source'] }) {
  return <>{copyCode('flex', 'ledger.source', kind)}</>;
}

function FreeFigure({ row, planId }: { row: LedgerRow; planId: string }) {
  const basis = `audit:${row.safe_name}:branch`;
  if (row.prep.ok === false) return <Figure figure={{ state: 'failed', reason: row.prep.error ?? copy('flex.ledger.prep_failed', { reason: '' }) }} basis={basis} />;
  if (!row.audited) return <Figure figure={{ state: 'pending', reason: copy('flex.ledger.waiting') }} basis={`plan:${planId}:audit`} pendingWhat={copy('flex.ledger.waiting')} />;
  if (row.free === null) return <Figure figure={{ state: 'missing', reason: copy('flex.ledger.not_reported') }} basis={basis} />;
  return <Figure figure={{ state: row.free === 0 ? 'zero' : 'value', value: row.free }} kind="count" basis={basis} />;
}

function EngineCell({ row, engine }: { row: LedgerRow; engine: SelectedEngine }) {
  const cell = row.engines?.[engine.id];
  if (!cell) return <span className="text-sm text-ink-3">{copy('flex.engines.summary.none')}</span>;
  const kind = ENGINE_STATUS[cell.status] ?? 'info';
  const word = copyCode('flex', 'engines.status', cell.status, { engine: engine.name });
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5" data-engine-status={`${engine.id}:${cell.status}`} title={cell.text || undefined}>
      <span className="state-mark" data-filled={kind === 'ok' || kind === 'heads_up' || kind === 'blocker' || kind === 'failure' ? 'true' : 'false'}>
        <StateGlyph kind={kind} />
      </span>
      <span className="text-sm text-ink">{word}</span>
      {cell.estimated ? <span className="text-xs text-ink-3">({copy('flex.badge.estimated')})</span> : null}
    </span>
  );
}

function FrozenCell({ row }: { row: LedgerRow }) {
  if (!row.frozen) return <span className="text-sm text-ink-3">{copy('flex.ledger.frozen_none')}</span>;
  const parts = row.frozen.top_reasons.map((r) => copy('flex.ledger.frozen_part', { count: formatCount(r.n), reason: reasonShort(r.code) }));
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 text-sm">
      <Figure figure={{ state: row.frozen.count === 0 ? 'zero' : 'value', value: row.frozen.count }} kind="count" basis={`audit:${row.safe_name}:frozen`} />
      {parts.length > 0 ? <span className="text-ink-2">({formatList(parts)})</span> : null}
    </span>
  );
}

export function Ledger({ planId, engines, query, onQuery, auditing, onOpen, selection, onSelection, onExport, exporting, onCancelExport, searchRef, understood, restoreFocusTo = null, onFocusRestored }: LedgerProps) {
  const uid = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [searchText, setSearchText] = useState(query.q);
  const columns = `${BASE_COLUMNS} ${engines.map(() => 'minmax(9rem,1fr)').join(' ')} 5.5rem`;

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (searchText !== query.q) onQuery({ q: searchText });
    }, 300);
    return () => window.clearTimeout(t);
  }, [searchText, query.q, onQuery]);

  const result = useInfiniteQuery({
    queryKey: ledgerKey(planId, query),
    queryFn: ({ pageParam, signal }) => fetchLedgerPage(planId, query, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: auditing ? 2_000 : false,
    retry: false,
  });
  const rows = useMemo(() => flattenLedger(result.data), [result.data]);
  const first = result.data?.pages[0];
  const total = Math.max(first?.total ?? 0, rows.length);

  const rangeExtractor = useCallback((range: Range) => [...new Set([...defaultRangeExtractor(range), Math.min(active, Math.max(0, total - 1))])].sort((a, b) => a - b), [active, total]);
  const virtualizer = useVirtualizer({
    count: total,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE,
    overscan: 6,
    scrollMargin: HEADER_HEIGHT,
    initialRect: { width: 1200, height: 520 },
    rangeExtractor,
    measureElement: (el) => {
      const h = el.getBoundingClientRect().height;
      return h > 0 ? h : ROW_ESTIMATE;
    },
  });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items[items.length - 1]?.index ?? 0;
  useEffect(() => {
    if (result.hasNextPage && !result.isFetchingNextPage && lastIndex >= rows.length - PREFETCH_ROWS) void result.fetchNextPage();
  }, [lastIndex, rows.length, result]);

  // One tab stop for the whole grid, the row of the grid pattern: the buttons and figures inside the other rows are reached
  // from the keyboard through the drawer, so they leave the tab order (the figures still open on a click).
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll<HTMLElement>('[role="gridcell"] button, [role="gridcell"] a')) el.setAttribute('tabindex', '-1');
  });

  const focusRow = (index: number) => {
    const clamped = Math.max(0, Math.min(total - 1, index));
    setActive(clamped);
    virtualizer.scrollToIndex(clamped, { align: 'auto' });
    window.requestAnimationFrame(() => document.getElementById(`${uid}-row-${clamped}`)?.focus({ preventScroll: true }));
  };
  // A drawer opened from a row closes onto that row, not onto the top of the page. The row may be drawn again at that moment (the
  // plan changed under it), so the focus is asked for on every frame until it lands; a row that is not in this view, or never
  // comes back, is given up after a second so the focus never jumps later.
  const hasRestoreRow = restoreFocusTo !== null && rows.some((r) => r.name === restoreFocusTo);
  useEffect(() => {
    if (!restoreFocusTo || !hasRestoreRow) return;
    const index = rows.findIndex((r) => r.name === restoreFocusTo);
    setActive(index);
    virtualizer.scrollToIndex(index, { align: 'auto' });
    let frames = 0;
    let raf = 0;
    const attempt = () => {
      const el = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-ledger-row]') ?? []).find((n) => n.getAttribute('data-ledger-row') === restoreFocusTo);
      if (el) {
        el.focus({ preventScroll: true });
        if (document.activeElement === el) return onFocusRestored?.();
      }
      frames += 1;
      if (frames >= RESTORE_FRAMES) return onFocusRestored?.();
      raf = window.requestAnimationFrame(attempt);
    };
    raf = window.requestAnimationFrame(attempt);
    return () => window.cancelAnimationFrame(raf);
  }, [restoreFocusTo, hasRestoreRow]);

  const onRowKey = (event: KeyboardEvent<HTMLDivElement>, index: number, row: LedgerRow | undefined) => {
    const page = Math.max(1, Math.floor(520 / ROW_ESTIMATE) - 1);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        return focusRow(index + 1);
      case 'ArrowUp':
        event.preventDefault();
        return focusRow(index - 1);
      case 'Home':
        event.preventDefault();
        return focusRow(0);
      case 'End':
        event.preventDefault();
        return focusRow(total - 1);
      case 'PageDown':
        event.preventDefault();
        return focusRow(index + page);
      case 'PageUp':
        event.preventDefault();
        return focusRow(index - page);
      case 'Enter':
        if (row && event.target === event.currentTarget) {
          event.preventDefault();
          onOpen(row.name);
        }
        return;
      case ' ':
        if (row && event.target === event.currentTarget) {
          event.preventDefault();
          const next = new Set(selection);
          if (next.has(row.name)) next.delete(row.name);
          else next.add(row.name);
          onSelection(next);
        }
        return;
      default:
    }
  };

  const filtered = query.status !== 'all' || query.q !== '' || query.filter !== '';
  // The server says which view it served (`applied.filter`); a range it did not apply is never left standing over a list it did not narrow (F166).
  // The previous view stays on screen while the next one loads, so only an answer to this very request is held against the filter.
  const rangeIgnored = query.filter !== '' && first !== undefined && !result.isPlaceholderData && !(first.applied?.filter ?? '').includes(query.filter);
  return (
    <section className="@container space-y-3 panel p-5" data-ledger="" aria-busy={result.isFetching || undefined} {...planField('flexibility', 'ledger')}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-md font-[600] text-ink">
          {copy('flex.ledger.title')} <span className="num font-[400] text-ink-2" data-ledger-count="">({first ? copy('flex.ledger.count', { count: total }) : '…'})</span>
        </h2>
        <span className="flex flex-wrap items-center gap-2">
          {selection.size > 0 ? (
            <span className="inline-flex items-center gap-2 text-sm text-ink-2" role="status">
              {copy('flex.ledger.selected', { count: selection.size })}
              <Button size="sm" onClick={() => onSelection(new Set())}>
                {copy('flex.ledger.deselect')}
              </Button>
            </span>
          ) : null}
          {exporting ? (
            <span className="inline-flex items-center gap-2 text-sm text-ink-2" role="status" data-exporting="">
              {copy('flex.export.working', { done: formatCount(exporting.done), total: formatCount(exporting.total) })}
              <Button size="sm" onClick={onCancelExport}>
                {copy('flex.export.cancel')}
              </Button>
            </span>
          ) : (
            <Button onClick={onExport} data-export-audit="">
              {selection.size > 0 ? copy('flex.export.selection', { count: selection.size }) : copy('flex.export.button')}
            </Button>
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <TextField
          ref={searchRef as RefObject<HTMLInputElement>}
          type="search"
          label={copy('flex.ledger.search')}
          labelHidden
          placeholder={copy('flex.ledger.search')}
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          className="w-64 max-w-full"
        />
        <div role="group" aria-label={copy('flex.ledger.filter')} className="flex flex-wrap gap-2">
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={query.status === s}
              onClick={() => onQuery({ status: s })}
              data-ledger-filter={s}
              className={cn('inline-flex h-8 items-center rounded-pill border px-3 text-sm font-[500]', query.status === s ? 'border-ink bg-surface-3 text-ink' : 'border-line-2 text-ink-2 hover:bg-hover')}
            >
              {copyCode('flex', 'ledger.filter', s)}
            </button>
          ))}
        </div>
        <Select
          label={copy('flex.ledger.sort')}
          value={query.sort || 'name'}
          onChange={(v) => onQuery({ sort: v === 'name' ? '' : v })}
          options={[
            { value: 'name', label: copy('flex.ledger.sort.name') },
            { value: '-free', label: copy('flex.ledger.sort.free_desc') },
            { value: 'free', label: copy('flex.ledger.sort.free_asc') },
          ]}
          className="w-56 max-w-full"
        />
        {filtered ? (
          <Button size="sm" onClick={() => { setSearchText(''); onQuery({ status: 'all', q: '', filter: '' }); }}>
            {copy('flex.ledger.clear')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-ink-3">{copy('flex.ledger.keyboard')}</p>
      {rangeIgnored ? (
        <p className="rounded-2 border border-line-2 p-3 text-sm text-ink" role="alert" data-ledger-filter-ignored="">
          {copy('flex.ledger.filter_ignored')}
        </p>
      ) : null}

      {result.error && rows.length === 0 ? (
        <p className="rounded-2 border border-line-2 p-3 text-sm text-ink" role="alert">
          {copy('flex.ledger.error')} {result.error instanceof Error ? result.error.message : ''}{' '}
          <Button size="sm" onClick={() => void result.refetch()}>
            {copy('ui.action.try_again')}
          </Button>
        </p>
      ) : first && total === 0 ? (
        <p className="rounded-2 border border-dashed border-line-2 p-4 text-sm text-ink-2">{copy('flex.ledger.empty')}</p>
      ) : (
        <div ref={scrollRef} className="panel-scroll max-h-[34rem] rounded-2 border border-line" data-ledger-scroll="">
          <div role="grid" aria-label={copy('flex.ledger.label')} aria-rowcount={total + 1} aria-colcount={engines.length + 8} className="relative min-w-0 @xl:min-w-[78rem]">
            <div role="rowgroup" className="sticky top-0 z-[1] bg-surface-2">
              <div
                role="row"
                aria-rowindex={1}
                className="hidden items-center gap-x-3 border-b border-line-2 px-3 legend @xl:grid"
                style={{ gridTemplateColumns: columns, height: HEADER_HEIGHT }}
              >
                <div role="columnheader">{copy('flex.ledger.col.molecule')}</div>
                <div role="columnheader">{copy('flex.ledger.col.source')}</div>
                <div role="columnheader">{copy('flex.ledger.col.atoms')}</div>
                <div role="columnheader">{copy('flex.ledger.col.free')}</div>
                <div role="columnheader">{copy('flex.ledger.col.rdkit')}</div>
                <div role="columnheader">{copy('flex.ledger.col.frozen')}</div>
                <div role="columnheader">{copy('flex.ledger.col.shape')}</div>
                {engines.map((e) => (
                  <div role="columnheader" key={e.id}>
                    <EngineChip engine={e.id} />
                  </div>
                ))}
                <div role="columnheader">{copy('flex.ledger.col.prep')}</div>
              </div>
            </div>
            <div role="rowgroup" style={{ height: virtualizer.getTotalSize() - HEADER_HEIGHT, position: 'relative' }}>
              {items.map((item) => {
                const row = rows[item.index];
                const isActive = item.index === active;
                const selected = row ? selection.has(row.name) : false;
                const rowStyle = { position: 'absolute' as const, top: 0, left: 0, width: '100%', transform: `translateY(${item.start - HEADER_HEIGHT}px)`, ['--ledger-cols' as string]: columns };
                if (!row) {
                  return (
                    <div key={`s-${item.index}`} ref={virtualizer.measureElement} data-index={item.index} role="row" aria-rowindex={item.index + 2} aria-busy="true" style={rowStyle} className="border-b border-line px-3 py-3">
                      <span className="skeleton block h-4 w-1/3" aria-hidden="true" />
                      <span className="sr-only">{copy('flex.ledger.loading_more')}</span>
                    </div>
                  );
                }
                const understoodHere = keysForLigand(understood ?? new Set(), row.name);
                return (
                  <div
                    key={row.name}
                    id={`${uid}-row-${item.index}`}
                    ref={virtualizer.measureElement}
                    data-index={item.index}
                    data-ledger-row={row.name}
                    data-prep-failed={row.prep.ok === false || undefined}
                    data-audited={row.audited}
                    role="row"
                    aria-rowindex={item.index + 2}
                    aria-selected={selected}
                    tabIndex={isActive ? 0 : -1}
                    style={rowStyle}
                    className={cn('grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 border-b border-line px-3 py-3 outline-offset-[-2px] hover:bg-hover @xl:items-center @xl:[grid-template-columns:var(--ledger-cols)]', selected && 'row-selected')}
                    onFocus={() => setActive(item.index)}
                    onKeyDown={(e) => onRowKey(e, item.index, row)}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('button, a, input, summary')) return;
                      setActive(item.index);
                      onOpen(row.name);
                    }}
                  >
                    <div role="gridcell" data-col="molecule" className="min-w-0">
                      <button type="button" className="mono max-w-full truncate rounded-1 text-left font-[500] text-ink hover:underline" onClick={() => onOpen(row.name)} aria-label={copy('flex.ledger.open', { name: row.name })} data-open-audit={row.name}>
                        {row.name}
                      </button>
                      {!row.audited ? <span className="block text-xs text-ink-3">{copy('flex.ledger.outside_sample')}</span> : null}
                    </div>
                    <div role="gridcell" data-col="source" className="hidden text-sm text-ink-2 @xl:block">
                      <SourceWord kind={row.source} />
                    </div>
                    <div role="gridcell" data-col="atoms" className="hidden @xl:block">
                      {row.atoms === null ? <Figure figure={{ state: 'missing', reason: copy('flex.ledger.not_reported') }} basis={`audit:${row.safe_name}:atoms`} /> : <Figure figure={{ state: 'value', value: row.atoms }} kind="count" basis={`audit:${row.safe_name}:atoms`} provenance={row.heavy_atoms === null ? undefined : { how: copy('flex.counts.atoms') }} />}
                    </div>
                    <div role="gridcell" data-col="free" className="col-start-2 row-start-1 text-right @xl:col-auto @xl:row-auto @xl:text-left">
                      <FreeFigure row={row} planId={planId} />
                    </div>
                    <div role="gridcell" data-col="rdkit" className="hidden @xl:block">
                      {row.rdkit_strict === null ? <Figure figure={{ state: row.source === 'supplied_pdbqt' ? 'not_applicable' : 'missing', reason: row.source === 'supplied_pdbqt' ? copy('flex.audit.rdkit_none') : copy('flex.ledger.not_reported') }} basis={`audit:${row.safe_name}:rdkit_strict`} /> : <Figure figure={{ state: row.rdkit_strict === 0 ? 'zero' : 'value', value: row.rdkit_strict }} kind="count" basis={`audit:${row.safe_name}:rdkit_strict`} />}
                    </div>
                    <div role="gridcell" data-col="frozen" className="hidden @xl:block">
                      <FrozenCell row={row} />
                    </div>
                    <div role="gridcell" data-col="shape" className="col-span-2 min-w-0 @xl:col-span-1" data-shape-cell="">
                      {row.prep.ok === false ? (
                        <span className="text-sm text-ink" data-prep-error="">
                          {copy('flex.ledger.prep_failed', { reason: row.prep.error ?? '' })}
                        </span>
                      ) : row.flex ? (
                        <FlexBadge summary={row.flex} ringFixedIn={engines.filter((e) => row.engines?.[e.id]?.status === 'changed').map((e) => e.name)} qualifier={false} />
                      ) : row.flags.length > 0 ? (
                        <span className="inline-flex flex-wrap gap-1">
                          {row.flags.map((f) => (
                            <span key={f} className="mono rounded-1 border border-line-2 px-1 text-xs text-ink-2" data-flag={f}>
                              {f}
                            </span>
                          ))}
                        </span>
                      ) : null}
                      {understoodHere.length > 0 ? <span className="sr-only" data-understood-flags="">{understoodHere.join(' ')}</span> : null}
                    </div>
                    {engines.map((e) => (
                      <div role="gridcell" key={e.id} data-col={`engine:${e.id}`} className="col-span-2 @xl:col-span-1">
                        <span className="mr-2 text-xs text-ink-3 @xl:hidden">{e.name}</span>
                        <EngineCell row={row} engine={e} />
                      </div>
                    ))}
                    <div role="gridcell" data-col="prep" className="hidden text-sm text-ink-2 @xl:block">
                      {row.prep.seconds === null ? null : <Figure figure={{ state: 'value', value: row.prep.seconds, unit: 's' }} kind="duration" basis={`audit:${row.safe_name}:prep`} />}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      <p className="text-xs text-ink-3">{copy('flex.ledger.prep_note')}</p>
    </section>
  );
}
