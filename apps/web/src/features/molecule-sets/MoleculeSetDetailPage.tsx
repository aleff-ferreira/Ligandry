// MOLECULES detail (UX_SPEC 4.3, route /molecules/$id): tolerant intake funnel, supplied-PDBQT warning, virtualised
// molecule preview/rows, problems toggle, and safe deletion handling 409 REFERENCED. Owner: W4, milestone M3.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, asAppError, draftsQuery, keys, libraryProblemsQuery, libraryQuery, normalizeLigandPage, unwrap, type LigandRow } from '../../shared/api';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { apiTransport } from '../../shared/plan';
import { useBreadcrumb } from '../../shared/shell';
import { Banner, Button, Dialog, ErrorPanel, Skeleton, Tag, TextField, useToast } from '../../shared/ui';
import { moleculeClassLabel } from './classLabel';

/** How many molecules a search shows (the page's own first look at a set shows the first hundred too). */
const SEARCH_LIMIT = 100;

/** The value once it has stopped changing for `ms`: a search is asked of the server when the typing pauses, not at every key. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** A molecule as the list shows it, from a row of the server's page. */
function itemOf(row: LigandRow) {
  return {
    name: row.name,
    smiles: row.canonical_smiles ?? row.smiles ?? null,
    charge: row.descriptors?.charge ?? null,
    mw: row.descriptors?.mw ?? null,
    heavy: row.descriptors?.heavy_atoms ?? null,
    control: row.role ?? null,
  };
}

export function MoleculeSetDetailPage() {
  const { id = 'lib-example' } = useParams({ strict: false }) as { id?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [showProblems, setShowProblems] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const parentRef = useRef<HTMLDivElement>(null);

  const { data, error, isPending, refetch } = useQuery(libraryQuery(id));
  const problems = useQuery({ ...libraryProblemsQuery(id), enabled: showProblems, retry: false });
  // The drafts that use this set, for the confirmation: a delete leaves them pointing at nothing, and the dialog says so.
  const drafts = useQuery(draftsQuery());
  // The page's first look is the first hundred molecules of the set; a search is the server's, so it reaches the molecules that are not among them.
  const wanted = search.trim();
  const term = useSettled(wanted, 250);
  const found = useQuery({ ...libraryQuery(id, { q: term, limit: SEARCH_LIMIT }), enabled: term !== '', retry: false });

  const lib = data && 'name' in data ? data : null;
  useBreadcrumb([{ label: copy('ui.molsets.title'), href: '/molecules' }, { label: lib?.name ?? id }]);

  const startScreen = useMutation({
    mutationFn: () => apiTransport.createDraft({ molecules: { library_id: id } }),
    onSuccess: (draft) => void navigate({ to: '/screens/new/molecules', search: { draft: draft.id } as never }),
  });

  const remove = useMutation({
    mutationFn: async () => unwrap(await api.DELETE('/api/libraries/{id}', { params: { path: { id } } })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.libraries() });
      toast(copy('plan.molecules.detail.deleted'));
      void navigate({ to: '/molecules' });
    },
    // A refusal (a screen started with this set meanwhile) is shown on the page, not behind the dialog.
    onError: () => setConfirming(false),
  });

  const allItems = useMemo(() => {
    const { rows: rawRows } = normalizeLigandPage(data);
    if (rawRows.length > 0) return rawRows.map(itemOf);
    return (lib?.preview ?? []).map((item) => {
      if (typeof item === 'string') return { name: item, smiles: null, charge: null, mw: null, heavy: null, control: null };
      const obj = item as { name?: string; smiles?: string | null; descriptors?: { charge?: number | null }; mw?: number | null; heavy_atoms?: number | null; control?: string | null };
      return {
        name: String(obj?.name ?? ''),
        smiles: obj?.smiles ?? null,
        charge: obj.descriptors?.charge ?? null,
        mw: obj?.mw ?? null,
        heavy: obj?.heavy_atoms ?? null,
        control: obj?.control ?? null,
      };
    });
  }, [data, lib?.preview]);

  const foundPage = useMemo(() => normalizeLigandPage(found.data), [found.data]);
  const foundItems = useMemo(() => foundPage.rows.map(itemOf), [foundPage]);
  // While the box is empty the first molecules show at once; with text in it the list is the server's answer for exactly that text (never the first molecules passed off as one).
  const searching = wanted !== '';
  const settled = term === wanted; // the answer in hand is for the text in the box
  const waiting = searching && (!settled || found.isPending);
  const failed = searching && settled && Boolean(found.error);
  const filteredItems = searching ? (waiting || failed ? [] : foundItems) : allItems;

  const rowVirtualizer = useVirtualizer({
    count: filteredItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 36,
    overscan: 8,
  });

  if (isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">MOLECULES</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">MOLECULES</span>
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      </div>
    );
  }

  const funnel = lib?.funnel;
  const usedCount = (lib as { used_by?: string[] } | null)?.used_by?.length ?? 0;
  const draftsUsing = (drafts.data ?? []).filter((d) => d.status === 'draft' && d.molecules?.library_id === id);
  const rawSupplied = (lib as { supplied_pdbqt?: number | { count?: number; rigid?: number } } | null)?.supplied_pdbqt;
  const suppliedCount = typeof rawSupplied === 'number' ? rawSupplied : (rawSupplied?.count ?? 0);
  const suppliedRigid = typeof rawSupplied === 'number' ? rawSupplied : (rawSupplied?.rigid ?? 0);
  const problemCount = funnel?.problems ?? (lib as { n_errors?: number } | null)?.n_errors ?? 0;
  // How many molecules the list is of: the set, or the matches of the search.
  const listTotal = searching ? foundPage.totalRows : data.total;
  const vItems = rowVirtualizer.getVirtualItems();
  const renderedRows =
    vItems.length > 0
      ? vItems.map((vi) => ({ index: vi.index, item: filteredItems[vi.index]!, start: vi.start }))
      : filteredItems.slice(0, 50).map((item, index) => ({ index, item, start: index * 36 }));

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-library-detail={lib?.id ?? id}>
      <span className="sr-only">MOLECULES</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="page-title">{lib?.name ?? id}</h1>
          {lib?.molecule_class ? <Tag>{moleculeClassLabel(lib.molecule_class)}</Tag> : null}
          <span className="num text-sm text-ink-2">{formatCount(data.total)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/protonation" search={{library:id}} className="text-sm underline">{copy('ui.protonation.open_set')}</Link>
          <Button variant="primary" size="sm" loading={startScreen.isPending} onClick={() => startScreen.mutate()}>
            {copy('plan.molecules.detail.start_screen')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => setConfirming(true)}
            disabledReason={usedCount > 0 ? copy('plan.molecules.detail.in_use_reason', { count: formatCount(usedCount) }) : undefined}
            disabledFix={usedCount > 0 ? { label: copy('plan.molecules.detail.open_screens'), onClick: () => void navigate({ to: '/screens' }) } : undefined}
          >
            {copy('plan.molecules.detail.delete')}
          </Button>
        </div>
      </div>

      {startScreen.error ? <ErrorPanel error={asAppError(startScreen.error)} /> : null}
      {remove.error ? <ErrorPanel error={asAppError(remove.error)} /> : null}

      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!remove.isPending) setConfirming(open);
        }}
        title={copy('plan.molecules.detail.delete_title', { name: lib?.name ?? id })}
        description={copy('plan.molecules.detail.delete_body')}
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>{copy('ui.action.cancel')}</Button>
            <Button variant="danger" onClick={() => remove.mutate()} loading={remove.isPending}>
              {remove.isPending ? copy('plan.molecules.detail.deleting') : copy('plan.molecules.detail.delete_confirm')}
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-sm text-ink-2">
          <p>{copy('plan.molecules.detail.delete_count', { count: formatCount(data.total) })}</p>
          {draftsUsing.length > 0 ? (
            <div className="space-y-1">
              <p>{copy('plan.molecules.detail.delete_drafts', { count: draftsUsing.length })}</p>
              <ul className="max-h-32 list-inside list-disc overflow-auto">
                {draftsUsing.map((d) => (
                  <li key={d.id}>{d.name}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </Dialog>

      {suppliedCount > 0 ? (
        <Banner kind="heads_up" title={copy('plan.molecules.pdbqt_banner_title')}>
          {copy('plan.molecules.pdbqt_banner_body', {
            count: formatCount(suppliedCount),
            rigid: formatCount(suppliedRigid),
          })}
        </Banner>
      ) : null}

      {funnel ? (
        <section className="flex flex-wrap items-center justify-between gap-3 panel p-5 text-sm text-ink-2">
          <span>
            {copy('ui.molsets.funnel', {
              read: formatCount(funnel.read),
              valid: formatCount(funnel.valid ?? 0),
              unique: formatCount(funnel.unique ?? 0),
              selected: formatCount(funnel.selected ?? 0),
            })}
          </span>
          {problemCount > 0 ? (
            <Button size="sm" onClick={() => setShowProblems((v) => !v)}>
              {showProblems ? copy('plan.molecules.funnel.hide_problems') : copy('plan.molecules.funnel.show_problems')}
            </Button>
          ) : null}
        </section>
      ) : null}

      {showProblems ? (
        <section className="space-y-3 panel p-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-[600] text-ink">{copy('ui.molsets.col.problems')}</h2>
            <a href={`/api/libraries/${encodeURIComponent(id)}/problems?format=csv`} download className="text-xs">
              {copy('plan.molecules.funnel.download_problems')}
            </a>
          </div>
          {problems.isPending ? (
            <Skeleton lines={2} label={copy('ui.state.loading')} />
          ) : (problems.data?.rows ?? []).length === 0 ? (
            <p className="text-ink-2">{copy('plan.molecules.problems.empty')}</p>
          ) : (
            <ul className="space-y-1 text-xs text-ink-2">
              {(problems.data?.rows ?? []).map((p, idx) => (
                <li key={`${p.line ?? idx}-${p.reason}`} className="mono">
                  {p.line
                    ? copy('plan.molecules.problems.line', { line: formatCount(p.line), reason: p.reason, text: p.text })
                    : copy('plan.molecules.problems.noline', { file: p.file || id, reason: p.reason, text: p.text })}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <section className="space-y-3 panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-[600] text-ink">{copy('ui.molsets.preview')}</h2>
          <div className="w-60">
            <TextField
              label={copy('plan.molecules.table.search')}
              labelHidden
              placeholder={copy('plan.molecules.table.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              type="search"
            />
          </div>
        </div>
        <div ref={parentRef} tabIndex={0} role="region" aria-label={copy('ui.molsets.preview')} className="max-h-72 overflow-auto">
          {waiting ? (
            <Skeleton lines={2} label={copy('ui.state.loading')} />
          ) : failed ? (
            <ErrorPanel
              error={asAppError(found.error)}
              actions={
                <Button size="sm" onClick={() => void found.refetch()}>
                  {copy('ui.action.try_again')}
                </Button>
              }
            />
          ) : searching && filteredItems.length === 0 ? (
            <p className="text-sm text-ink-2">{copy('plan.molecules.detail.no_matches', { text: wanted })}</p>
          ) : vItems.length > 0 ? (
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
              {renderedRows.map(({ item, start }) => (
                <div
                  key={item.name}
                  style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${start}px)` }}
                  className="flex items-center justify-between border-b border-line py-1.5 text-sm"
                >
                  <span className="mono font-[500] text-ink">{item.name}</span>
                  <span className="num flex items-center gap-3 text-xs text-ink-2">
                    {item.charge != null ? <span>{copy('plan.molecules.detail.formal_charge', { charge: item.charge })}</span> : null}
                    {item.control ? <Tag tone="strong">{item.control}</Tag> : null}
                    {typeof item.mw === 'number' ? <span>{formatDecimal(item.mw, 1)}</span> : null}
                    {typeof item.heavy === 'number' ? <span>{formatCount(item.heavy)}</span> : null}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <ul className="mono space-y-1 text-sm text-ink-2">
              {renderedRows.map(({ item }) => (
                <li key={item.name} className="flex items-center justify-between border-b border-line py-1 last:border-0">
                  <span>{item.name}</span>
                  {item.charge != null ? <span>{copy('plan.molecules.detail.formal_charge', { charge: item.charge })}</span> : null}
                  {item.control ? <Tag tone="strong">{item.control}</Tag> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
        {!waiting && !failed && filteredItems.length > 0 && listTotal > filteredItems.length ? (
          <p className="text-xs text-ink-3">{copy('ui.list.showing', { shown: formatCount(filteredItems.length), total: formatCount(listTotal) })}</p>
        ) : null}
      </section>

      <section className="space-y-1 panel p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.molsets.audit')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.molsets.audit_pending')}</p>
      </section>

      <div>
        <Link to="/molecules" className="text-sm">
          {copy('ui.action.back')}
        </Link>
      </div>
    </div>
  );
}
