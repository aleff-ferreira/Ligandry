import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { asAppError, campaignQuery } from '../../shared/api';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Banner, Button, ErrorPanel, Skeleton, StatusPill, Tag } from '../../shared/ui';
import { campaignPollInterval, campaignStatus } from './status';

interface MatrixEngineStats {
  median?: number | null;
  mean?: number | null;
  sd?: number | null;
  convergence_rate?: number | null;
  pose_stability_rate?: number | null;
  median_pairwise_rmsd_A?: number | null;
}

interface MatrixEngineCell {
  cell_id: string;
  active: boolean;
  deduplicated_to?: string | null;
  status: string;
  unit?: string;
  stats?: MatrixEngineStats | null;
}

interface MatrixRow {
  treatment_id: string;
  treatment_label: string;
  waters?: string;
  ligand: string;
  engines: Record<string, MatrixEngineCell>;
}

interface CampaignCellDoc {
  cell_id: string;
  treatment_label: string;
  engine_id: string;
  active: boolean;
  deduplicated_to?: string | null;
  rationale: string;
  status: string;
  run_ids: string[];
  summary?: {
    mean_convergence_rate?: number | null;
    mean_pose_stability_rate?: number | null;
    median_pairwise_rmsd_A?: number | null;
  };
}

export function CampaignDetailPage() {
  const { id = '' } = useParams({ strict: false }) as { id?: string };
  // A running campaign is read every 5 s; a stopped or finished one is not (F207).
  const detail = useQuery({
    ...campaignQuery(id),
    enabled: Boolean(id),
    refetchInterval: (query) => campaignPollInterval([query.state.data?.status]),
  });

  useBreadcrumb([
    { label: copy('ui.campaigns_page.title'), href: '/campaigns' },
    { label: detail.data?.name ?? id },
  ]);

  const doc = detail.data;
  const cells = (doc?.cells ?? []) as unknown as CampaignCellDoc[];
  const matrixRows = (doc?.matrix_rows ?? []) as unknown as MatrixRow[];
  const engines = (doc?.engines ?? []) as Array<{ engine: string; label?: string; unit?: string; direction?: string }>;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-campaign-detail={id}>
      <span className="sr-only">CAMPAIGN DETAIL</span>

      {detail.isPending ? (
        <Skeleton lines={4} label={copy('ui.state.loading')} />
      ) : detail.error ? (
        <ErrorPanel error={asAppError(detail.error)} actions={<Button size="sm" onClick={() => void detail.refetch()}>{copy('ui.action.try_again')}</Button>} />
      ) : !doc ? null : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="page-title">{doc.name}</h1>
                <StatusPill kind={campaignStatus(doc.status).kind} word={campaignStatus(doc.status).word} />
                <Tag>{`${formatCount(doc.replicates)} seeds`}</Tag>
              </div>
              <p className="text-xs text-ink-3">{`${doc.id} · ${doc.created_at ?? ''}`}</p>
            </div>
          </div>

          <Banner kind="info" title={copy('ui.campaign_detail.scale_warning')} />

          <section className="panel space-y-3 p-5" data-campaign-matrix="">
            <h2 className="text-base font-[600] text-ink">{copy('ui.campaign_detail.matrix_title')}</h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-ink-3">
                    <th className="py-2 pr-3">Treatment</th>
                    <th className="py-2 pr-3">Ligand</th>
                    {engines.map((e) => (
                      <th key={e.engine} className="py-2 pr-3">
                        <span>{e.engine}</span>
                        {e.unit ? <span className="ml-1 text-ink-3">({e.unit})</span> : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {matrixRows.map((row) => (
                    <tr key={`${row.treatment_id}:${row.ligand}`}>
                      <td className="py-2 pr-3 font-[500] text-ink">{row.treatment_label}</td>
                      <td className="py-2 pr-3 mono text-ink">{row.ligand}</td>
                      {engines.map((e) => {
                        const cell = row.engines[e.engine];
                        const st = cell?.stats;
                        if (!cell) return <td key={e.engine} className="py-2 pr-3 text-ink-3">—</td>;
                        return (
                          <td key={e.engine} className="py-2 pr-3 text-xs">
                            {typeof st?.median === 'number' ? (
                              <div className="space-y-0.5">
                                <div className="num font-[600] text-ink">
                                  {`${formatDecimal(st.median, 2)} (${formatDecimal(st.mean ?? st.median, 2)} ± ${formatDecimal(st.sd ?? 0, 2)})`}
                                </div>
                                <div className="num text-ink-3">
                                  {typeof st.convergence_rate === 'number' ? `conv ${formatDecimal(st.convergence_rate * 100, 0)}%` : ''}
                                  {typeof st.pose_stability_rate === 'number' ? ` · stab ${formatDecimal(st.pose_stability_rate * 100, 0)}%` : ''}
                                </div>
                              </div>
                            ) : (
                              <span className="text-ink-3">{campaignStatus(cell.status).word}</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel space-y-3 p-5" data-campaign-cells="">
            <h2 className="text-base font-[600] text-ink">{copy('ui.campaign_detail.cells_title')}</h2>
            <div className="grid gap-3 md:grid-cols-2">
              {cells.map((c) => {
                const runA = c.run_ids[0];
                const runB = c.run_ids[1] ?? c.run_ids[0];
                return (
                  <div key={c.cell_id} className="rounded-2 border border-line bg-surface-2 p-3 text-xs space-y-2" data-campaign-cell={c.cell_id}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-[600] text-ink">{`${c.treatment_label} · ${c.engine_id}`}</span>
                      <Tag tone={c.active ? 'strong' : 'neutral'}>{campaignStatus(c.status).word}</Tag>
                    </div>
                    <p className="text-ink-2">{c.rationale}</p>
                    {c.active && c.run_ids.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {c.run_ids.map((rid, idx) => (
                          <Link key={rid} to="/screens/$id" params={{ id: rid }} className="no-underline">
                            <Button size="sm" variant="secondary">{`Seed ${formatCount(idx + 1)}`}</Button>
                          </Link>
                        ))}
                        {runA && runB ? (
                          <Link
                            to="/compare"
                            search={{ a: runA, b: runB, mode: 'replicates' } as never}
                            className="no-underline"
                          >
                            <Button size="sm" variant="primary">{copy('ui.campaign_detail.open_replicates')}</Button>
                          </Link>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
