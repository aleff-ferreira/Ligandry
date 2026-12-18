// TARGETS detail (UX_SPEC 4.1, route /targets/$id): structure analysis, 3D preview, chains, hetero groups, saved
// pockets, start-screen shortcut, and safe deletion surfacing 409 REFERENCED cleanly. Owner: W4, milestone M3.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { api, asAppError, draftsQuery, fetchText, keys, receptorQuery, unwrap } from '../../shared/api';
import { formatBytes, formatCount, formatDecimal, formatHash } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, CopyField, Dialog, ErrorPanel, Skeleton, Tag, useToast } from '../../shared/ui';
import { ViewerShell } from '../../shared/viewer';
import { MotionCard } from './MotionCard';

export function TargetDetailPage() {
  const { id = 'tgt-tr' } = useParams({ strict: false }) as { id?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data, error, isPending, refetch } = useQuery(receptorQuery(id));
  // The drafts that use this target, for the confirmation: a delete leaves them pointing at nothing, and the dialog says so.
  const drafts = useQuery(draftsQuery());
  const [confirming, setConfirming] = useState(false);
  const [pdbText, setPdbText] = useState<string | null>(null);
  const [pdbLoading, setPdbLoading] = useState(false);
  const [selectedPocketIdx, setSelectedPocketIdx] = useState(0);

  useBreadcrumb([{ label: copy('ui.targets.title'), href: '/targets' }, { label: data?.name ?? id }]);

  useEffect(() => {
    setSelectedPocketIdx(0);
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
    // A refusal (a screen started with this target meanwhile) is shown on the page, not behind the dialog.
    onError: () => setConfirming(false),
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
  const draftsUsing = (drafts.data ?? []).filter((d) => d.status === 'draft' && d.target?.receptor_id === data.id);
  const heteroGroups = data.hetero ?? [];
  const rawWaters = data.waters as (Omit<typeof data.waters, 'choice'> & { choice?: 'remove' | 'keep' | 'selected' }) | number | undefined;
  const waterCount = typeof rawWaters === 'number' ? rawWaters : (rawWaters?.count ?? 0);
  // What was done to the waters is the saved choice (the server also says `selected`, which the committed contract does not list yet); a document that gives only a count reads as removed, as it always did.
  const waterChoice = typeof rawWaters === 'object' && rawWaters !== null ? (rawWaters.choice ?? 'remove') : 'remove';
  const preparedActions = data.prepared?.actions ?? [];
  const pockets = data.pockets ?? [];
  const activePocket = pockets[selectedPocketIdx] ?? pockets[0];
  const rawActive = activePocket as (typeof activePocket & { center?: number[]; size?: number[] }) | undefined;
  const activeCenter = rawActive?.center ?? rawActive?.box?.center;
  const activeSize = rawActive?.size ?? rawActive?.box?.size;
  const selectedBox =
    activeCenter && activeSize && activeCenter.length >= 3 && activeSize.length >= 3
      ? {
          center: [activeCenter[0]!, activeCenter[1]!, activeCenter[2]!] as [number, number, number],
          size: [activeSize[0]!, activeSize[1]!, activeSize[2]!] as [number, number, number],
        }
      : null;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-target-detail={data.id}>
      <span className="sr-only">TARGETS</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="page-title">{data.name}</h1>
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
            onClick={() => setConfirming(true)}
            disabledReason={usedCount > 0 ? copy('plan.target.detail.in_use_reason', { count: formatCount(usedCount) }) : undefined}
            disabledFix={usedCount > 0 ? { label: copy('plan.target.detail.open_screens'), onClick: () => void navigate({ to: '/screens' }) } : undefined}
          >
            {copy('plan.target.detail.delete')}
          </Button>
        </div>
      </div>

      {remove.error ? <ErrorPanel error={asAppError(remove.error)} /> : null}

      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!remove.isPending) setConfirming(open);
        }}
        title={copy('plan.target.detail.delete_title', { name: data.name })}
        description={copy('plan.target.detail.delete_body', { size: formatBytes(data.size_bytes) })}
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>{copy('ui.action.cancel')}</Button>
            <Button variant="danger" onClick={() => remove.mutate()} loading={remove.isPending}>
              {remove.isPending ? copy('plan.target.detail.deleting') : copy('plan.target.detail.delete_confirm')}
            </Button>
          </>
        }
      >
        {pockets.length > 0 || draftsUsing.length > 0 ? (
          <div className="space-y-2 text-sm text-ink-2">
            {pockets.length > 0 ? <p>{copy('plan.target.detail.delete_pockets', { count: pockets.length })}</p> : null}
            {draftsUsing.length > 0 ? (
              <div className="space-y-1">
                <p>{copy('plan.target.detail.delete_drafts', { count: draftsUsing.length })}</p>
                <ul className="max-h-32 list-inside list-disc overflow-auto">
                  {draftsUsing.map((d) => (
                    <li key={d.id}>{d.name}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <ViewerShell structureText={pdbText} loading={pdbLoading} box={selectedBox} />

      <section className="space-y-3 panel p-5">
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

      <MotionCard target={data} structureText={pdbText} box={selectedBox} />

      {waterCount > 0 || heteroGroups.length > 0 || preparedActions.length > 0 ? (
        <section className="space-y-2 panel p-5 text-sm">
          <h2 className="text-base font-[600] text-ink">{copy('ui.targets.what_changed')}</h2>
          {waterCount > 0 ? (
            <p className="text-ink-2">
              {waterChoice === 'keep'
                ? copy('plan.target.report.waters_keep', { count: waterCount, n: formatCount(waterCount) })
                : waterChoice === 'selected'
                  ? copy('plan.target.detail.waters_selected')
                  : copy('plan.target.report.waters_remove', { count: waterCount, n: formatCount(waterCount) })}
            </p>
          ) : null}
          {heteroGroups.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5 pt-1">
              {heteroGroups.map((g, idx) => {
                const code = (g as { code?: string }).code;
                const tagKey = g.key ?? code ?? String(idx);
                const label = g.resname || code || g.key;
                // What was decided for the group: kept as part of the protein, removed, or not decided yet (`null`); a server that sends no decision gets no verb rather than a wrong one.
                const decision = g.choice === 'keep' ? copy('plan.target.detail.hetero_kept') : g.choice === 'remove' ? copy('plan.target.detail.hetero_removed') : g.choice === null ? copy('plan.target.detail.hetero_open') : null;
                return (
                  <li key={tagKey} data-hetero={tagKey}>
                    <Tag>
                      <span className="mono">{label}</span>
                      {decision ? (
                        <>
                          {' '}
                          <span className="ml-1">{decision}</span>
                        </>
                      ) : null}
                    </Tag>
                  </li>
                );
              })}
            </ul>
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

      <section className="space-y-3 panel p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.targets.pockets')}</h2>
        {pockets.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('ui.targets.no_pockets')}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {pockets.map((p, idx) => {
              const rawP = p as typeof p & { pocket_id?: string; center?: number[]; size?: number[] };
              const center = rawP.center ?? rawP.box?.center ?? [];
              const boxDims = rawP.size ?? rawP.box?.size ?? [];
              const active = idx === selectedPocketIdx;
              return (
                <li
                  key={rawP.id ?? rawP.pocket_id ?? rawP.name ?? String(idx)}
                  className={active ? 'rounded-2 border border-line-2 bg-surface-2 p-3' : 'rounded-2 border border-line p-3'}
                >
                  <button
                    type="button"
                    className="w-full text-left"
                    aria-pressed={active}
                    onClick={() => setSelectedPocketIdx(idx)}
                  >
                    <p className="font-[500] text-ink">{rawP.name}</p>
                    <p className="num text-xs text-ink-2">
                      ({center.map((v: number) => formatDecimal(v, 2)).join(', ')}) · {boxDims.map((v: number) => formatDecimal(v, 2)).join(' × ')} Å
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-2 panel p-5">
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
