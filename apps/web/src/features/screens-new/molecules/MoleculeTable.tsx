// Virtualised molecule table for NEW.MOLECULES (UX_SPEC 4.3, AC-NEW.MOLECULES-06).
// Uses @tanstack/react-virtual so sets of 100,000+ rows render only the visible viewport slice.
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useRef } from 'react';
import type { LigandRow } from '../../../shared/api';
import { formatCount, formatDecimal } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { useSearchFocus } from '../../../shared/shell';
import { Button, Select, TextField } from '../../../shared/ui';
import type { SaltChoice } from './model';
import { PrecheckFlags, SaltChoiceButtons } from './RowFlags';

export interface MoleculeTableProps {
  rows: LigandRow[];
  totalRows: number;
  search: string;
  onSearchChange: (q: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onRoleChange: (name: string, role: 'control_binder' | 'control_nonbinder' | null) => void;
  /** A salt or a mixture: keep its largest piece, or reject the entry. */
  onSaltChoice: (name: string, choice: SaltChoice) => void;
  /** The molecule whose salt choice is being saved. */
  saltBusy?: string | null;
}

const ROW_HEIGHT = 44;
/** One template for the header and every row; the last column holds the pre-check chips and the salt choice. */
const GRID = 'grid grid-cols-[minmax(9rem,1.4fr)_minmax(6rem,0.9fr)_5rem_5rem_5rem_4.5rem_6.5rem_9.5rem_minmax(18rem,1.6fr)] items-center gap-2';

function shapeLabel(row: LigandRow): string {
  const kind = (row as { shape?: { kind?: string } }).shape?.kind;
  if (kind === 'prepared_elsewhere') return copy('plan.molecules.table.shape_prepared');
  if (kind === '3d_from_file' || row.is_3d) return copy('plan.molecules.table.shape_file');
  return copy('plan.molecules.table.shape_built');
}

export function MoleculeTable({
  rows,
  totalRows,
  search,
  onSearchChange,
  hasMore,
  loadingMore,
  onLoadMore,
  onRoleChange,
  onSaltChoice,
  saltBusy = null,
}: MoleculeTableProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });

  const virtualItems = virtualizer.getVirtualItems();
  // In headless jsdom unit tests clientHeight is 0 so virtualItems is empty; render a bounded slice of 20 rows.
  const fallbackSlice = virtualItems.length === 0 && rows.length > 0 ? rows.slice(0, 20).map((_, index) => ({ index, start: index * ROW_HEIGHT, key: index })) : null;
  const visibleItems = fallbackSlice ?? virtualItems;

  return (
    <section className="space-y-3 panel p-5" data-molecule-table="">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-[600] text-ink">
            {copy('plan.molecules.table.title')} <span className="num text-sm font-[400] text-ink-2">({formatCount(totalRows)})</span>
          </h2>
          <p className="text-xs text-ink-3">{copy('plan.molecules.controls.help')}</p>
        </div>
        <TextField
          ref={searchRef}
          label={copy('plan.molecules.table.search')}
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          className="min-w-64"
        />
      </div>

      <div
        ref={parentRef}
        className="max-h-96 overflow-auto rounded-2 border border-line bg-inset"
        role="region"
        aria-label={copy('plan.molecules.table.title')}
        tabIndex={0}
      >
        <div role="table" aria-label={copy('plan.molecules.table.title')}>
          {/* Sticky header */}
          <div role="rowgroup" className="sticky top-0 z-10">
            <div role="row" className={`${GRID} border-b border-line bg-surface-2 px-3 py-2 text-xs font-[600] text-ink-2`}>
              <span role="columnheader">{copy('plan.molecules.table.col.name')}</span>
              <span role="columnheader">{copy('plan.molecules.table.col.source')}</span>
              <span role="columnheader" className="text-right">{copy('plan.molecules.table.col.heavy')}</span>
              <span role="columnheader" className="text-right">{copy('plan.molecules.table.col.mw')}</span>
              <span role="columnheader" className="text-right">{copy('plan.molecules.table.col.rot')}</span>
              <span role="columnheader" className="text-right">{copy('plan.molecules.table.col.charge')}</span>
              <span role="columnheader">{copy('plan.molecules.table.col.shape')}</span>
              <span role="columnheader">{copy('plan.molecules.table.col.control')}</span>
              <span role="columnheader">{copy('plan.molecules.table.col.flags')}</span>
            </div>
          </div>

          {/* Virtualised body */}
          <div
            role="rowgroup"
            style={{
              height: `${virtualizer.getTotalSize() || rows.length * ROW_HEIGHT}px`,
              position: 'relative',
            }}
          >
          {visibleItems.map((vRow) => {
            const row = rows[vRow.index];
            if (!row) return null;
            const desc = row.descriptors;
            const sourceText = row.source?.file
              ? row.source.line != null
                ? `${row.source.file}:${row.source.line}`
                : row.source.file
              : '—';
            return (
              <div
                key={row.name}
                role="row"
                data-molecule-row={row.name}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${ROW_HEIGHT}px`,
                  transform: `translateY(${vRow.start}px)`,
                }}
                className={`${GRID} border-b border-line px-3 text-xs hover:bg-hover`}
              >
                <span role="cell" className="mono truncate font-[500] text-ink" title={row.smiles ?? row.sequence ?? row.name}>
                  {row.name}
                </span>
                <span role="cell" className="truncate text-ink-2" title={sourceText}>
                  {sourceText}
                </span>
                <span role="cell" className="num text-right text-ink">
                  {desc?.heavy_atoms != null ? formatCount(desc.heavy_atoms) : '—'}
                </span>
                <span role="cell" className="num text-right text-ink">
                  {desc?.mw != null ? formatDecimal(desc.mw, 1) : '—'}
                </span>
                <span role="cell" className="num text-right text-ink">
                  {desc?.rotatable_bonds_rdkit != null ? formatCount(desc.rotatable_bonds_rdkit) : '—'}
                </span>
                <span role="cell" className="num text-right text-ink">
                  {desc?.charge != null ? formatCount(desc.charge) : '—'}
                </span>
                <span role="cell" className="truncate text-ink-2">
                  {shapeLabel(row)}
                </span>
                <div role="cell">
                  <Select
                    label={`${copy('plan.molecules.table.col.control')}: ${row.name}`}
                    labelHidden
                    value={row.role ?? 'none'}
                    options={[
                      { value: 'none', label: copy('plan.molecules.controls.none') },
                      { value: 'control_binder', label: copy('plan.molecules.controls.binder') },
                      { value: 'control_nonbinder', label: copy('plan.molecules.controls.nonbinder') },
                    ]}
                    onChange={(v) => onRoleChange(row.name, v === 'none' ? null : (v as 'control_binder' | 'control_nonbinder'))}
                  />
                </div>
                <div role="cell" className="flex min-w-0 items-center gap-2">
                  <PrecheckFlags row={row} />
                  <SaltChoiceButtons row={row} busy={saltBusy} onChoose={onSaltChoice} />
                </div>
              </div>
            );
          })}
          </div>
        </div>
      </div>

      {hasMore ? (
        <div className="flex justify-center pt-1">
          <Button
            size="sm"
            loading={loadingMore}
            disabledReason={loadingMore ? copy('ui.state.loading') : undefined}
            onClick={onLoadMore}
          >
            {copy('plan.molecules.table.load_more')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
