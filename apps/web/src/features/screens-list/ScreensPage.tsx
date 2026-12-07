// SCREENS (UX_SPEC 7.5): a table, drafts first and marked `Draft`, then by last activity. Search is focused by `/`
// (2.7). The status filter and the search text are the page's own state: 7.5 asks for them without an address, and the
// URL conventions of 2.4 give a filtered view as a link to the results table only. Every column is a fact from
// `GET /api/runs` and `GET /api/drafts`; the page computes no status and no duration of its own.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { api, asAppError, capNote, draftsPageQuery, draftsQuery, keys, runsQuery, unwrap, type Draft, type RunRow } from '../../shared/api';
import { formatBytes, formatCount, formatDuration, formatHash, formatRelative, formatAbsolute } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useSearchFocus } from '../../shared/shell';
import { Button, Dialog, EmptyState, EngineChip, ErrorPanel, Skeleton, StatusPill, Tag, TextField, SegmentedControl, useToast, type StateKind } from '../../shared/ui';

const RUN_STATE: Record<string, StateKind> = {
  queued: 'queued',
  running: 'running',
  paused: 'paused',
  done: 'done',
  failed: 'failure',
  stopped: 'stopped',
  interrupted: 'stopped',
};

/** A screen in one of these states has a campaign that holds its files: the server refuses to delete it (409 RUN_ACTIVE) until it is stopped. */
const ACTIVE_STATUS = new Set(['queued', 'running', 'paused']);

type Row =
  | { kind: 'draft'; id: string; name: string; updated: string | null; needs_you: number }
  | { kind: 'run'; row: RunRow };

/** What the dialog is about: one screen (deleted, after a preview of what that frees) or one draft (discarded). */
type Pending = { kind: 'run' | 'draft'; id: string; name: string };

function DraftRow({ row, onDiscard }: { row: Extract<Row, { kind: 'draft' }>; onDiscard: () => void }) {
  return (
    <tr className="border-b border-line last:border-0" data-draft={row.id}>
      <th scope="row" className="py-2 pr-3 text-left font-[500]">
        <Link to="/screens/new" search={{ draft: row.id } as never} className="no-underline hover:underline">
          {row.name}
        </Link>
      </th>
      <td className="py-2 pr-3">
        {/* A draft is not queued: nothing waits for an engine. Its status is Draft, said once here (not also as a tag beside the name), with how many Decisions wait for the person. */}
        <span className="inline-flex flex-wrap items-center gap-1">
          <StatusPill kind="info" word={copy('ui.screens.draft')} />
          {row.needs_you > 0 ? <StatusPill kind="decision" word={copy('ui.topbar.needs_you', { count: row.needs_you })} /> : null}
        </span>
      </td>
      <td className="py-2 pr-3 text-ink-3" colSpan={6}>
        {row.updated ? formatRelative(row.updated) : null}
      </td>
      <td className="py-2 pr-3 text-ink-3">{copy('ui.screens.record_none')}</td>
      <td className="py-2 text-right">
        <Button size="sm" variant="ghost" aria-label={copy('ui.screens.discard_row', { name: row.name })} onClick={onDiscard}>
          {copy('ui.screens.discard_button')}
        </Button>
      </td>
    </tr>
  );
}

function RunRowCells({ row, onDelete }: { row: RunRow; onDelete: () => void }) {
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
      <td className="mono py-2 pr-3 text-xs text-ink-3">{row.record_hash ? formatHash(row.record_hash) : copy('ui.screens.record_none')}</td>
      <td className="py-2 text-right">
        <Button
          size="sm"
          variant="ghost"
          aria-label={copy('ui.screens.delete_row', { name: row.name })}
          onClick={onDelete}
          disabledReason={ACTIVE_STATUS.has(row.status) ? copy('ui.screens.delete_active') : undefined}
        >
          {copy('ui.screens.delete_button')}
        </Button>
      </td>
    </tr>
  );
}

/** What `DELETE /api/runs/{id}?preview=1` says deleting would free (the contract's `frees_bytes`); nothing is deleted by asking. */
function freesBytes(preview: unknown): number {
  const value = (preview as { frees_bytes?: unknown } | undefined)?.frees_bytes;
  return typeof value === 'number' ? value : 0;
}

export function ScreensPage() {
  useBreadcrumb([{ label: copy('ui.screens.title') }]);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [pending, setPending] = useState<Pending | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const runs = useQuery(runsQuery());
  // Only the drafts that are not started: a started draft is kept read-only beside its screen, and the screen is its row (F185, F262).
  const drafts = useQuery(draftsQuery());
  const draftPage = useQuery(draftsPageQuery());
  const cappedDrafts = capNote(draftPage.data);

  // Asking what deleting a screen frees changes nothing on the server (`preview=1`); the dialog is not confirmable before it has the answer.
  const preview = useMutation({
    mutationFn: async (id: string) => unwrap(await api.DELETE('/api/runs/{id}', { params: { path: { id }, query: { preview: 1 } } })),
  });
  const remove = useMutation({
    mutationFn: async (target: Pending) =>
      target.kind === 'run'
        ? unwrap(await api.DELETE('/api/runs/{id}', { params: { path: { id: target.id } } }))
        : unwrap(await api.DELETE('/api/drafts/{id}', { params: { path: { id: target.id } } })),
    onSuccess: (_answer, target) => {
      setPending(null);
      preview.reset();
      toast(target.kind === 'run' ? copy('ui.screens.deleted') : copy('ui.screens.discarded'));
      // What the screen used is no longer "used by" it: the target and set pages (and Home) must not keep saying so.
      for (const queryKey of [keys.runs(), keys.drafts(), keys.receptors(), keys.libraries(), keys.home()]) void queryClient.invalidateQueries({ queryKey });
    },
  });
  const closeDialog = () => {
    setPending(null);
    preview.reset();
    remove.reset();
  };
  const askDelete = (row: RunRow) => {
    remove.reset();
    setPending({ kind: 'run', id: row.id, name: row.name });
    preview.mutate(row.id);
  };
  const askDiscard = (row: Extract<Row, { kind: 'draft' }>) => {
    remove.reset();
    preview.reset();
    setPending({ kind: 'draft', id: row.id, name: row.name });
  };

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
  // "No screens yet" is a statement about the server's answer: it needs both answers. After a failure the page says it could not load, and Try again asks again for what failed.
  const loaded = runs.data !== undefined && drafts.data !== undefined;
  const retry = () => {
    if (runs.error) void runs.refetch();
    if (drafts.error) void drafts.refetch();
  };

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

      {error ? <ErrorPanel error={asAppError(error)} actions={<Button size="sm" onClick={retry}>{copy('ui.action.try_again')}</Button>} /> : null}

      {runs.isPending || drafts.isPending ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : total === 0 ? (
        loaded ? (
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
        ) : null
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
                  <th scope="col" className="py-2 pr-3">{copy('ui.screens.col.record')}</th>
                  <th scope="col" className="py-2">
                    <span className="sr-only">{copy('ui.screens.col.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) =>
                  r.kind === 'draft' ? (
                    <DraftRow key={`d-${r.id}`} row={r} onDiscard={() => askDiscard(r)} />
                  ) : (
                    <RunRowCells key={`r-${r.row.id}`} row={r.row} onDelete={() => askDelete(r.row)} />
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {pending ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !remove.isPending) closeDialog();
          }}
          title={pending.kind === 'run' ? copy('ui.screens.delete_title', { name: pending.name }) : copy('ui.screens.discard_title', { name: pending.name })}
          description={
            pending.kind === 'draft'
              ? copy('ui.screens.discard_body')
              : preview.data
                ? copy('ui.screens.delete_question', { count: 1, size: formatBytes(freesBytes(preview.data)) })
                : preview.isPending
                  ? copy('ui.screens.delete_checking')
                  : undefined
          }
          actions={
            <>
              <Button onClick={closeDialog}>{copy('ui.action.cancel')}</Button>
              {pending.kind === 'run' && preview.error ? null : (
                <Button variant="danger" onClick={() => remove.mutate(pending)} loading={remove.isPending || (pending.kind === 'run' && preview.isPending)}>
                  {pending.kind === 'run' ? copy('ui.screens.delete_confirm') : copy('ui.screens.discard_confirm')}
                </Button>
              )}
            </>
          }
        >
          {(pending.kind === 'run' && preview.data) || preview.error || remove.error ? (
            <div className="space-y-3">
              {pending.kind === 'run' && preview.data ? <p className="text-sm text-ink-2">{copy('ui.screens.delete_note')}</p> : null}
              {preview.error ? <ErrorPanel error={asAppError(preview.error)} /> : null}
              {remove.error ? <ErrorPanel error={asAppError(remove.error)} /> : null}
            </div>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}
