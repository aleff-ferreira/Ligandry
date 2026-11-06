// RECEIPTS (UX_SPEC 6.7, route /screens/$id/receipts): Plan claims checked against observed engine outputs.
// Owner: W7, milestone M2.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { asAppError, receiptsQuery, runQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, EngineChip, ErrorPanel, Skeleton, StatusPill, Tag, type StateKind } from '../../shared/ui';

const VERDICT_STATE: Record<string, StateKind> = {
  matched: 'ok',
  confirmed: 'ok',
  differs: 'invalid',
  not_verifiable: 'info',
};

interface ReceiptItem {
  id: string;
  claim: string;
  observed: unknown;
  verdict: string;
  engine?: string | null;
  basis?: string | null;
  subject?: { engine?: string | null };
  source?: { file?: string | null };
}

export function ReceiptsPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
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
  const rows: ReceiptItem[] = rawDoc?.receipts ?? (rawDoc?.rows as ReceiptItem[] | undefined) ?? [];
  const summary = rawDoc?.summary;
  const matched = summary?.matched ?? summary?.confirmed ?? 0;
  const claims = summary?.claims ?? (matched + (summary?.differs ?? 0) + (summary?.not_verifiable ?? 0));

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-receipts-page={id}>
      <span className="sr-only">RECEIPTS</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-[600] text-ink">{copy('ui.receipts_page.title')}</h1>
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
        <Link to="/screens/$id/record" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_record')}</Button>
        </Link>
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
      ) : (
        <div className="panel-scroll">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{copy('ui.receipts_page.title')}</caption>
            <thead>
              <tr className="border-b border-line-2 text-left text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.verdict')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.claim')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.observed')}</th>
                <th scope="col" className="py-2 pr-3">{copy('ui.receipts_page.col.engine')}</th>
                <th scope="col" className="py-2">{copy('ui.receipts_page.col.basis')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r: ReceiptItem) => {
                const eng = r.engine ?? r.subject?.engine ?? null;
                const basis = r.basis ?? r.source?.file ?? r.id;
                const obsText = typeof r.observed === 'string' ? r.observed : JSON.stringify(r.observed ?? '');
                return (
                  <tr key={r.id} className="border-b border-line last:border-0" data-receipt={r.id}>
                    <td className="py-2 pr-3">
                      <StatusPill kind={VERDICT_STATE[r.verdict] ?? 'info'} />
                    </td>
                    <th scope="row" className="py-2 pr-3 text-left font-[500] text-ink">
                      {r.claim}
                    </th>
                    <td className="py-2 pr-3 text-ink-2">{obsText}</td>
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
