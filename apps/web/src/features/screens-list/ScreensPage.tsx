// SCREENS (UX_SPEC 7.5): a table, drafts first and marked `Draft`, then by last activity. Search is focused by `/`
// (2.7); the status filter and the search text live in the URL so a filtered view is a link (2.4). Every column is
// a fact from `GET /api/runs` and `GET /api/drafts`; the page computes no status and no duration of its own.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { asAppError, capNote, draftsPageQuery, draftsQuery, runsQuery, type Draft, type RunRow } from '../../shared/api';
import { formatCount, formatDuration, formatHash, formatRelative, formatAbsolute } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import { Button, EmptyState, EngineChip, ErrorPanel, Skeleton, StatusPill, Tag, TextField, SegmentedControl, type StateKind } from '../../shared/ui';

const RUN_STATE: Record<string, StateKind> = {
  queued: 'queued',
  running: 'running',
  paused: 'paused',
  done: 'done',
  failed: 'failure',
  stopped: 'stopped',
  interrupted: 'stopped',
};

type Row =
  | { kind: 'draft'; id: string; name: string; updated: string | null; needs_you: number }
  | { kind: 'run'; row: RunRow };

function DraftRow({ row }: { row: Extract<Row, { kind: 'draft' }> }) {
  return (
    <tr className="border-b border-line last:border-0" data-draft={row.id}>
      <th scope="row" className="py-2 pr-3 text-left font-[500]">
        <Link to="/screens/new" search={{ draft: row.id } as never} className="no-underline hover:underline">
          {row.name}
        </Link>{' '}
        <Tag>{copy('ui.screens.draft')}</Tag>
      </th>
      <td className="py-2 pr-3">
        {row.needs_you > 0 ? <StatusPill kind="decision" word={copy('ui.topbar.needs_you', { count: row.needs_you })} /> : <StatusPill kind="queued" />}
      </td>
      <td className="py-2 pr-3 text-ink-3" colSpan={5}>
        {row.updated ? formatRelative(row.updated) : null}
      </td>
      <td className="py-2 text-ink-3">{copy('ui.screens.record_none')}</td>
    </tr>
  );
}

function RunRowCells({ row }: { row: RunRow }) {
  const engines = row.engines ?? [];
  return (
    <tr className="border-b border-line last:border-0" data-run={row.id}>
      <th scope="row" className="py-2 pr-3 text-left font-[500]">
        <Link to="/screens/$id" params={{ id: row.id }} className="no-underline hover:underline">
          {row.name}
        </Link>{' '}
        {row.is_example ? <Tag>{copy('ui.breadcrumb.state.example')}</Tag> : null}
      </th>
      <td className="py-2 pr-3">
        <StatusPill kind={RUN_STATE[row.status] ?? 'info'} />
      </td>
      <td className="py-2 pr-3 text-ink-2">{row.target?.name ?? null}</td>
      <td className="num py-2 pr-3 text-right">{typeof row.molecules === 'number' ? formatCount(row.molecules) : null}</td>
      <td className="py-2 pr-3">
        <span className="inline-flex flex-wrap gap-1">
          {engines.map((id) => (
            <EngineChip key={id} engine={id} />
          ))}
        </span>
      </td>
      <td className="py-2 pr-3 text-ink-3" title={row.created_at ? formatAbsolute(row.created_at) : undefined}>
        {row.created_at ? formatRelative(row.created_at) : null}
      </td>
      <td className="num py-2 pr-3 text-right text-ink-2">{typeof row.duration_s === 'number' ? formatDuration(row.duration_s) : null}</td>
      <td className="num py-2 pr-3 text-right text-ink-2">{typeof row.flags === 'number' ? formatCount(row.flags) : null}</td>
      <td className="mono py-2 text-xs text-ink-3">{row.record_hash ? formatHash(row.record_hash) : copy('ui.screens.record_none')}</td>
    </tr>
  );
}

export function ScreensPage() {
  useBreadcrumb([{ label: copy('ui.screens.title') }]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const runs = useQuery(runsQuery());
  // Only the drafts that are not started: a started draft is kept read-only beside its screen, and the screen is its row (F185, F262).
  const drafts = useQuery(draftsQuery());
  const draftPage = useQuery(draftsPageQuery());
  const cappedDrafts = capNote(draftPage.data);

  const rows = useMemo<Row[]>(() => {
    const draftRows: Row[] = (drafts.data ?? []).map((d: Draft) => ({
      kind: 'draft',
      id: d.id,
      name: d.name,
      updated: d.updated_at ?? null,
      needs_you: d.needs_you ?? 0,
    }));
    const runRows: Row[] = (runs.data ?? []).map((row) => ({ kind: 'run', row }));
    const all = [...draftRows, ...runRows];
    const needle = query.trim().toLowerCase();
    return all.filter((r) => {
      const name = r.kind === 'draft' ? r.name : r.row.name;
      if (needle && !name.toLowerCase().includes(needle)) return false;
      if (status === 'all') return true;
      if (status === 'drafts') return r.kind === 'draft';
      if (status === 'running') return r.kind === 'run' && (r.row.status === 'running' || r.row.status === 'queued');
      return r.kind === 'run' && r.row.status === 'done';
    });
  }, [drafts.data, runs.data, query, status]);

  const total = (drafts.data?.length ?? 0) + (runs.data?.length ?? 0);
  const error = runs.error ?? drafts.error;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="page-title">{copy('ui.screens.title')}</h1>
        <div className="flex flex-wrap items-end gap-3">
          <TextField
            ref={searchRef}
            label={copy('ui.screens.search')}
            labelHidden
            placeholder={copy('ui.list.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
          />
          <SegmentedControl
            label={copy('ui.screens.col.status')}
            value={status}
            onChange={setStatus}
            size="sm"
            options={[
              { value: 'all', label: copy('ui.screens.filter.all') },
              { value: 'drafts', label: copy('ui.screens.filter.drafts') },
              { value: 'running', label: copy('ui.screens.filter.running') },
              { value: 'finished', label: copy('ui.screens.filter.finished') },
            ]}
          />
          <Link to="/screens/new" className="no-underline">
            <Button variant="primary">{copy('ui.screens.new')}</Button>
          </Link>
        </div>
      </div>

      {error ? <ErrorPanel error={asAppError(error)} actions={<Button size="sm" onClick={() => void runs.refetch()}>{copy('ui.action.try_again')}</Button>} /> : null}

      {runs.isPending || drafts.isPending ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : total === 0 ? (
        <EmptyState
          illustration="no-results"
          sentence={copy('ui.screens.empty')}
          action={
            <Link to="/examples" className="no-underline">
              <Button variant="primary">{copy('ui.screens.example')}</Button>
            </Link>
          }
          secondary={
            <Link to="/screens/new" className="no-underline">
              <Button>{copy('ui.screens.new')}</Button>
            </Link>
          }
        />
      ) : rows.length === 0 ? (
        <div className="space-y-3 rounded-2 border border-dashed border-line-2 p-6 text-center">
          <p className="text-ink-2">{copy('ui.list.no_matches')}</p>
          <Button
            onClick={() => {
              setQuery('');
              setStatus('all');
            }}
          >
            {copy('ui.list.clear_filters')}
          </Button>
        </div>
      ) : (
        <>
          <p className="text-sm text-ink-3">{copy('ui.list.showing', { shown: formatCount(rows.length), total: formatCount(total) })}</p>
          {cappedDrafts ? <p className="text-sm text-ink-3" data-list-capped="">{cappedDrafts}</p> : null}
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.screens.title')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left legend">
                  <th scope="col" className="py-2 pr-3">{copy('ui.screens.col.name')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.screens.col.status')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.screens.col.target')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.screens.col.molecules')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.screens.col.engines')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.screens.col.started')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.screens.col.duration')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.screens.col.flags')}</th>
                  <th scope="col" className="py-2">{copy('ui.screens.col.record')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (r.kind === 'draft' ? <DraftRow key={`d-${r.id}`} row={r} /> : <RunRowCells key={`r-${r.row.id}`} row={r.row} />))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
