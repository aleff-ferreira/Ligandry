// TARGETS detail (UX_SPEC 4.1, route /targets/$id): structure analysis, 3D preview, chains, hetero groups, saved
// pockets, start-screen shortcut, and safe deletion surfacing 409 REFERENCED cleanly. Owner: W4, milestone M3.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { api, asAppError, fetchText, keys, receptorQuery, unwrap } from '../../shared/api';
import { formatCount, formatDecimal, formatHash } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, CopyField, ErrorPanel, Skeleton, Tag, useToast } from '../../shared/ui';
import { ViewerShell } from '../../shared/viewer';

export function TargetDetailPage() {
  const { id = 'tgt-tr' } = useParams({ strict: false }) as { id?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data, error, isPending, refetch } = useQuery(receptorQuery(id));
  const [pdbText, setPdbText] = useState<string | null>(null);
  const [pdbLoading, setPdbLoading] = useState(false);

  useBreadcrumb([{ label: copy('ui.targets.title'), href: '/targets' }, { label: data?.name ?? id }]);

  useEffect(() => {
    if (!data?.id) return;
    let active = true;
    setPdbLoading(true);
    void fetchText(`/api/receptors/${encodeURIComponent(data.id)}/structure?view=cleaned`)
      .then((txt) => {
        if (active) setPdbText(txt);
      })
      .catch(() => {
        if (active) setPdbText(null);
      })
      .finally(() => {
        if (active) setPdbLoading(false);
      });
    return () => {
      active = false;
    };
  }, [data?.id]);

  const remove = useMutation({
    mutationFn: async () => unwrap(await api.DELETE('/api/receptors/{id}', { params: { path: { id } } })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.receptors() });
      toast(copy('plan.target.detail.deleted'));
      void navigate({ to: '/targets' });
    },
  });

  if (isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">TARGETS</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">TARGETS</span>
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

  const usedCount = data.used_by?.length ?? 0;
  const heteroGroups = data.hetero ?? [];
  const rawWaters = data.waters as typeof data.waters | number | undefined;
  const waterCount = typeof rawWaters === 'number' ? rawWaters : (rawWaters?.count ?? 0);
  const preparedActions = data.prepared?.actions ?? [];

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-target-detail={data.id}>
      <span className="sr-only">TARGETS</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-[600] text-ink">{data.name}</h1>
          {data.is_example ? <Tag>{copy('ui.breadcrumb.state.example')}</Tag> : null}
          <span className="num text-sm text-ink-2">{copy('ui.targets.atoms', { count: formatCount(data.atoms) })}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/screens/new/target" className="no-underline">
            <Button variant="primary" size="sm">
              {copy('plan.target.detail.start_screen')}
            </Button>
          </Link>
          <Button
            variant="danger"
            size="sm"
            onClick={() => remove.mutate()}
            loading={remove.isPending}
            disabledReason={usedCount > 0 ? copy('plan.target.detail.in_use_reason', { count: formatCount(usedCount) }) : undefined}
          >
            {remove.isPending ? copy('plan.target.detail.deleting') : copy('plan.target.detail.delete')}
          </Button>
        </div>
      </div>

      {remove.error ? <ErrorPanel error={asAppError(remove.error)} /> : null}

      <ViewerShell structureText={pdbText} loading={pdbLoading} />

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.targets.col.chains')}</h2>
        <ul className="space-y-2 text-sm">
          {(data.chains ?? []).map((chain) => (
            <li key={chain.id} className="flex items-center justify-between border-b border-line pb-2 last:border-0 last:pb-0">
              <span className="font-[500] text-ink">
                {chain.id} <span className="text-ink-3">({chain.kind})</span>
              </span>
              <span className="num text-ink-2">
                {copy('ui.targets.residues', { count: formatCount(chain.residues) })}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {waterCount > 0 || heteroGroups.length > 0 || preparedActions.length > 0 ? (
        <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5 text-sm">
          <h2 className="text-base font-[600] text-ink">{copy('ui.targets.what_changed')}</h2>
          {waterCount > 0 ? (
            <p className="text-ink-2">{copy('plan.target.report.waters_remove', { count: formatCount(waterCount) })}</p>
          ) : null}
          {heteroGroups.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {heteroGroups.map((g, idx) => {
                const code = (g as { code?: string }).code;
                const tagKey = g.key ?? code ?? String(idx);
                const label = g.resname || code || g.key;
                return (
                  <Tag key={tagKey}>
                    <span className="mono">{label}</span>
                  </Tag>
                );
              })}
            </div>
          ) : null}
          {preparedActions.length > 0 ? (
            <p className="text-xs text-ink-3">
              {copy('plan.target.report.prepared_summary', {
                actions: preparedActions.join(', '),
                hash: formatHash(data.prepared?.sha256 ?? data.sha256),
              })}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.targets.pockets')}</h2>
        {(data.pockets ?? []).length === 0 ? (
          <p className="text-sm text-ink-2">{copy('ui.targets.no_pockets')}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {(data.pockets ?? []).map((p) => {
              const rawP = p as typeof p & { pocket_id?: string; center?: number[]; size?: number[] };
              const center = rawP.center ?? rawP.box?.center ?? [];
              const boxDims = rawP.size ?? rawP.box?.size ?? [];
              return (
                <li key={rawP.id ?? rawP.pocket_id ?? rawP.name ?? 'pocket'} className="rounded-2 border border-line p-3">
                  <p className="font-[500] text-ink">{rawP.name}</p>
                  <p className="num text-xs text-ink-2">
                    ({center.map((v: number) => formatDecimal(v, 2)).join(', ')}) · {boxDims.map((v: number) => formatDecimal(v, 2)).join(' × ')} Å
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-sm font-[500] text-ink">{copy('ui.targets.col.hash')}</h2>
        <CopyField what={data.name} value={formatHash(data.sha256)} />
      </section>

      <div>
        <Link to="/targets" className="text-sm">
          {copy('ui.action.back')}
        </Link>
      </div>
    </div>
  );
}
