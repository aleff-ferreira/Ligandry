import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { asAppError, campaignsQuery, type CampaignSummary } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, EmptyState, ErrorPanel, Skeleton, StatusPill, Tag } from '../../shared/ui';
import { campaignPollInterval, campaignStatus } from './status';

export function CampaignsListPage() {
  useBreadcrumb([{ label: copy('ui.campaigns_page.title') }]);
  // The list follows a campaign that runs (5 s); a stopped or finished one is not asked for again (F207).
  const campaigns = useQuery({
    ...campaignsQuery(),
    refetchInterval: (query) => campaignPollInterval(((query.state.data as { rows?: CampaignSummary[] } | undefined)?.rows ?? []).map((c) => c.status)),
  });
  const rows: CampaignSummary[] = campaigns.data ?? [];

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-campaigns-page="">
      <span className="sr-only">CAMPAIGNS</span>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{copy('ui.campaigns_page.title')}</h1>
          <p className="mt-1 max-w-[70ch] text-sm text-ink-2">{copy('ui.campaigns_page.subtitle')}</p>
        </div>
        <Link to="/campaigns/new" className="no-underline">
          <Button variant="primary">{copy('ui.campaigns_page.new')}</Button>
        </Link>
      </div>

      {campaigns.isPending ? (
        <Skeleton lines={4} label={copy('ui.state.loading')} />
      ) : campaigns.error ? (
        <ErrorPanel error={asAppError(campaigns.error)} actions={<Button size="sm" onClick={() => void campaigns.refetch()}>{copy('ui.action.try_again')}</Button>} />
      ) : rows.length === 0 ? (
        <EmptyState
          sentence={copy('ui.campaigns_page.empty')}
          action={
            <Link to="/campaigns/new" className="no-underline">
              <Button variant="primary">{copy('ui.campaigns_page.new')}</Button>
            </Link>
          }
        />
      ) : (
        <div className="grid gap-3">
          {rows.map((c) => (
            <Link
              key={c.id}
              to="/campaigns/$id"
              params={{ id: c.id }}
              className="panel flex flex-wrap items-center justify-between gap-4 p-4 no-underline transition-colors hover:bg-hover"
              data-campaign-row={c.id}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-[600] text-ink">{c.name}</span>
                  <StatusPill kind={campaignStatus(c.status).kind} word={campaignStatus(c.status).word} />
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
                  <Tag>{`${formatCount(c.n_treatments)} treatments`}</Tag>
                  <Tag>{`${formatCount(c.n_engines)} engines`}</Tag>
                  <Tag>{`${formatCount(c.replicates)} seeds`}</Tag>
                  <Tag>{`${formatCount(c.n_active_cells)} active / ${formatCount(c.n_deduplicated_cells)} collapsed`}</Tag>
                </div>
              </div>
              <div className="text-right text-xs text-ink-3">
                <div className="num">{`${formatCount(c.n_runs)} runs`}</div>
                <div>{c.created_at}</div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
