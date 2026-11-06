// EXPORT (UX_SPEC 6.9, route /screens/$id/export): export bundle builder and direct CSV download link.
// Owner: W7, milestone M2.
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, asAppError, runQuery, unwrap } from '../../shared/api';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, ErrorPanel, StatusPill, Tag } from '../../shared/ui';

export function ExportPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const run = useQuery(runQuery(id));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.export_page.title') },
  ]);

  const createExport = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST('/api/runs/{id}/exports', {
          params: { path: { id } },
          body: {} as never,
        }),
      ),
  });

  const exportRes = createExport.data as (typeof createExport.data & { includes?: string[]; job_id?: string }) | undefined;
  const includes: string[] = exportRes?.includes ?? ['results.csv', 'poses.sdf', 'record.json', 'methods.txt'];
  const jobId = exportRes?.job_id ?? exportRes?.job?.job_id ?? exportRes?.export_id;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-export-page={id}>
      <span className="sr-only">EXPORT</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-[600] text-ink">{copy('ui.export_page.title')}</h1>
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_results')}</Button>
        </Link>
      </div>

      <section className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.export_page.includes')}</h2>
        <div className="flex flex-wrap gap-2">
          {includes.map((f: string) => (
            <Tag key={f}>
              <span className="mono">{f}</span>
            </Tag>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button variant="primary" onClick={() => createExport.mutate()} loading={createExport.isPending}>
            {copy('ui.export_page.create')}
          </Button>
          <a href={`/api/runs/${id}/results.csv`} download className="no-underline">
            <Button>{copy('ui.export_page.download')}</Button>
          </a>
        </div>
        {jobId ? (
          <div className="flex items-center gap-2 pt-2 text-sm text-ink-2">
            <StatusPill kind="running" />
            <span className="mono">{jobId}</span>
          </div>
        ) : null}
        {createExport.error ? <ErrorPanel error={asAppError(createExport.error)} /> : null}
      </section>
    </div>
  );
}
