// RECEIPTS (UX_SPEC 6.7, route /screens/$id/receipts): Plan claims checked against observed engine outputs, with
// verdict filtering (AC-RECEIPTS-01, AC-RECEIPTS-02) and source basis tags. Owner: W7, milestone M2.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { asAppError, capNote, receiptsQuery, runQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { ScreenRoute } from '../../shared/run-state';
import { useBreadcrumb } from '../../shared/shell';
import {
  Button,
  EmptyState,
  EngineChip,
  ErrorPanel,
  Figure,
  SegmentedControl,
  Skeleton,
  StatusPill,
  Tag,
  type FigureProps,
  type StateKind,
} from '../../shared/ui';

const VERDICT_STATE: Record<string, StateKind> = {
  matched: 'ok',
  confirmed: 'ok',
  differs: 'invalid',
  not_verifiable: 'info',
};

type VerdictFilter = 'all' | 'confirmed' | 'differs' | 'not_verifiable';

interface ReceiptItem {
  id: string;
  claim: string;
  planned?: unknown;
  reason?: string | null;
  observed: unknown;
  verdict: string;
  engine?: string | null;
  basis?: string | null;
  subject?: { engine?: string | null; ligand?: string | null };
  source?: { file?: string | null; line?: number | null };
}

function isFigureObject(val: unknown): val is FigureProps['figure'] {
  return Boolean(val && typeof val === 'object' && 'state' in val);
}

/** Keyed by the screen: the verdict filter of one screen's receipts does not carry over to another's (N088). */
export function ReceiptsPage() {
  return <ScreenRoute>{(id) => <Receipts key={id} id={id} />}</ScreenRoute>;
}

function Receipts({ id }: { id: string }) {
  const [filter, setFilter] = useState<VerdictFilter>('all');
  const run = useQuery(runQuery(id));
  const receipts = useQuery(receiptsQuery(id));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.receipts_page.title') },
  ]);

  const rawDoc = receipts.data as
    | (NonNullable<typeof receipts.data> & {
        receipts?: ReceiptItem[];
        summary: NonNullable<typeof receipts.data>['summary'] & { matched?: number; claims?: number };
      })
    | undefined;
  const rows: ReceiptItem[] = useMemo(
    () => rawDoc?.receipts ?? (rawDoc?.rows as ReceiptItem[] | undefined) ?? [],
    [rawDoc],
  );
  const summary = rawDoc?.summary;
  // The summary counts every receipt; the table holds them up to the cap (F202), and says so when the screen has more.
  const cappedRows = capNote(rawDoc, 'controls');
  const matched = summary?.matched ?? summary?.confirmed ?? 0;
  const claims = summary?.claims ?? matched + (summary?.differs ?? 0) + (summary?.not_verifiable ?? 0)
    + (summary?.pending ?? 0) + (summary?.not_applicable ?? 0);

  const filteredRows = useMemo(() => {
    if (filter === 'all') return rows;
    if (filter === 'confirmed') return rows.filter((r) => r.verdict === 'confirmed' || r.verdict === 'matched');
    return rows.filter((r) => r.verdict === filter);
  }, [rows, filter]);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-receipts-page={id}>
      <span className="sr-only">RECEIPTS</span>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{copy('ui.receipts_page.title')}</h1>
          {summary ? (
            <p className="mt-1 text-sm text-ink-2">
              {copy('ui.receipts_page.summary', {
                matched: formatCount(matched),
                claims: formatCount(claims),
                differs: formatCount(summary.differs),
                not_verifiable: formatCount(summary.not_verifiable),
              })}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            label={copy('results.receipts.filter_label')}
            value={filter}
            onChange={(v) => setFilter(v as VerdictFilter)}
            options={[
              { value: 'all', label: copy('results.receipts.filter_all') },
              { value: 'confirmed', label: copy('results.receipts.filter_confirmed') },
              { value: 'differs', label: copy('results.receipts.filter_differs') },
              { value: 'not_verifiable', label: copy('results.receipts.filter_not_verifiable') },
            ]}
          />
          <Link to="/screens/$id/record" params={{ id }} className="no-underline">
            <Button size="sm">{copy('ui.run.live.open_record')}</Button>
          </Link>
        </div>
      </div>

      {receipts.isPending ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : receipts.error || !receipts.data ? (
        <ErrorPanel
          error={asAppError(receipts.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void receipts.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          illustration="no-results"
          sentence={copy('ui.list.no_matches')}
          action={
            <Button variant="primary" onClick={() => setFilter('all')}>
              {copy('ui.list.clear_filters')}
            </Button>
          }
        />
      ) : (
        <div className="panel-scroll">
          {cappedRows ? (
            <p className="pb-2 text-sm text-ink-3" data-list-capped="">
              {cappedRows}
            </p>
          ) : null}
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{copy('ui.receipts_page.title')}</caption>
            <thead>
              <tr className="border-b border-line-2 text-left legend">
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.verdict')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.claim')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.observed')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.engine')}</th>
                <th scope="col" className="py-2">{copy('ui.receipts_page.col.basis')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((r: ReceiptItem) => {
                const eng = r.engine ?? r.subject?.engine ?? null;
                const sourceLoc = r.source?.file ? `${r.source.file}${r.source.line ? `:${formatCount(r.source.line)}` : ''}` : null;
                const basis = r.basis ?? sourceLoc ?? r.id;
                const readableClaim = r.claim.replaceAll('_', ' ');
                const claimName = readableClaim.charAt(0).toUpperCase() + readableClaim.slice(1);
                const claimLabel = r.subject?.ligand ? `${claimName} (${r.subject.ligand})` : claimName;
                return (
                  <tr key={r.id} className="border-b border-line last:border-0" data-receipt={r.id}>
                    <td className="py-2 pr-3">
                      <StatusPill kind={VERDICT_STATE[r.verdict] ?? 'info'} word={r.verdict.replaceAll('_', ' ')} />
                    </td>
                    <th scope="row" className="py-2 pr-3 text-left font-[500] text-ink">
                      {claimLabel}
                      {r.reason ? <p className="mt-1 text-xs font-normal text-ink-2">{r.reason}</p> : null}
                    </th>
                    <td className="py-2 pr-3 text-ink-2">
                      {isFigureObject(r.observed) ? (
                        <Figure figure={r.observed} basis={r.observed.basis ?? basis} />
                      ) : typeof r.observed === 'string' ? (
                        r.observed
                      ) : (
                        Array.isArray(r.observed) && r.observed.every((v) => typeof v === 'string')
                          ? r.observed.join(', ')
                          : JSON.stringify(r.observed ?? '')
                      )}
                    </td>
                    <td className="py-2 pr-3">{eng ? <EngineChip engine={eng} /> : null}</td>
                    <td className="py-2">
                      <Tag>
                        <span className="mono">{basis}</span>
                      </Tag>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
