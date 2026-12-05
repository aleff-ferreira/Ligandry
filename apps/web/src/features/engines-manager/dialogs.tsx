// The previews before anything changes (UX_SPEC 7.1, 3.10.3, 3.14): Remove lists what goes, what stays and who needs it;
// Repair lists the steps that run again and says when "reinstalling will not fix this"; the plan preview lists what an
// install of one part would do. The primary button names the consequence, and none of these ever touches the data folder.
import { useEffect, useRef, useState } from 'react';
import { api, asAppError, unwrap, type AppError, type ComponentDoc } from '../../shared/api';
import { formatBytes, formatDurationRange } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { Measure, SystemStepCard, jobFailure, useJobRun, type InstallPlan, type RemovePreview, type RepairPreview } from '../../shared/system';
import { Button, Checkbox, Dialog, ErrorPanel, EvidenceChip, Skeleton } from '../../shared/ui';
import { titleOf } from './model';

interface DialogBase {
  component: ComponentDoc;
  onClose: () => void;
  /** Called once the job behind the confirmed action finished. */
  onDone: () => void;
}

function useStatic<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: AppError | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    load()
      .then((d) => alive && setData(d))
      .catch((e: unknown) => alive && setError(asAppError(e)));
    return () => {
      alive = false;
    };
    // The preview is for exactly this part; a different part is a new preview.
  }, deps);
  return { data, error };
}

// ---- Remove ------------------------------------------------------------------------------------------------------------------------
export function RemoveDialog({ component, onClose, onDone }: DialogBase) {
  const title = titleOf(component);
  const [withDependants, setWithDependants] = useState(false);
  const [alsoOffer, setAlsoOffer] = useState(false);
  const preview = useStatic<RemovePreview>(async () => unwrap(await api.DELETE('/api/components/{id}', { params: { path: { id: component.id }, query: { preview: 1 } } })) as unknown as RemovePreview, [component.id]);
  // The dialog closes when its job finished, and only then (N061): a removal that failed, was stopped, could not be started or could not be followed any more stays here with
  // its error, so that nobody takes a removal that did not happen for done. When the first part is gone and the offered one is not, the list still has to learn of the first.
  const firstRemoved = useRef(false);
  const second = useJobRun((finished, failed) => {
    if (!failed && finished?.status === 'finished') onDone();
  });
  const job = useJobRun((finished, failed) => {
    if (failed || finished?.status !== 'finished') return;
    firstRemoved.current = true;
    if (alsoOffer && preview.data?.also_remove_offer) {
      const offer = preview.data.also_remove_offer.id;
      second.start(async () => unwrap(await api.DELETE('/api/components/{id}', { params: { path: { id: offer }, query: { preview: 0 } } })) as never);
    } else onDone();
  });
  const data = preview.data;
  const installedDependants = (data?.dependants ?? []).filter((d) => d.installed);
  const needsTick = installedDependants.length > 0 && !withDependants;
  const busy = job.status === 'starting' || job.status === 'running' || second.status === 'starting' || second.status === 'running';
  const error = preview.error ?? jobFailure(job, copy('engines.manage.remove.job', { title })) ?? jobFailure(second, copy('engines.manage.remove.job', { title: preview.data?.also_remove_offer?.id ?? title }));
  const close = () => (firstRemoved.current ? onDone() : onClose());
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={copy('engines.manage.remove.title', { title })}
      actions={
        <>
          <Button onClick={close}>{copy('engines.manage.remove.keep')}</Button>
          <Button
            variant="danger"
            loading={busy}
            disabledReason={!data ? copy('engines.manage.remove.wait') : needsTick ? copy('engines.manage.remove.tick_first') : undefined}
            onClick={() =>
              job.start(async () => unwrap(await api.DELETE('/api/components/{id}', { params: { path: { id: component.id }, query: { preview: 0, ...(withDependants ? { with_dependants: 1 } : {}) } } })) as never)
            }
          >
            {data ? copy('engines.manage.remove.confirm', { title, size: formatBytes(data.frees_bytes) }) : copy('engines.manage.remove.confirm_plain', { title })}
          </Button>
        </>
      }
    >
      {error ? <ErrorPanel className="mb-3" error={error} alert /> : null}
      {!data && !error ? <Skeleton lines={4} label={copy('ui.state.loading')} /> : null}
      {data ? (
        <div className="space-y-3 text-sm" data-remove-preview="">
          <section aria-label={copy('engines.manage.remove.removes')}>
            <h3 className="font-[600] text-ink">{copy('engines.manage.remove.removes')}</h3>
            <ul className="mt-1 space-y-0.5 text-ink-2">
              {data.removes.map((r) => (
                <li key={r.path} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="mono break-all text-xs">{r.path}</span>
                  <span className="num">{formatBytes(r.bytes)}</span>
                </li>
              ))}
            </ul>
          </section>
          <section aria-label={copy('engines.manage.remove.stays')}>
            <h3 className="font-[600] text-ink">{copy('engines.manage.remove.stays')}</h3>
            <ul className="mt-1 list-inside list-disc space-y-0.5 text-ink-2">
              <li data-data-untouched="">{copy('engines.manage.remove.data_kept')}</li>
              {data.keeps.map((k) => (
                <li key={k}>{k}</li>
              ))}
            </ul>
          </section>
          {installedDependants.length > 0 ? (
            <div className="space-y-1" data-dependants="">
              <p className="text-ink">{copy('engines.manage.remove.dependants', { list: installedDependants.map((d) => d.id).join(', ') })}</p>
              <Checkbox label={copy('engines.manage.remove.also_dependants', { list: installedDependants.map((d) => d.id).join(', ') })} checked={withDependants} onChange={setWithDependants} />
            </div>
          ) : null}
          {data.also_remove_offer ? (
            <div className="space-y-1" data-offer={data.also_remove_offer.id}>
              <p className="text-ink">{data.also_remove_offer.text}</p>
              <Checkbox label={copy('engines.manage.remove.also_offer', { id: data.also_remove_offer.id })} checked={alsoOffer} onChange={setAlsoOffer} />
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

// ---- Repair and rebuild ---------------------------------------------------------------------------------------------------------
export function RepairDialog({ component, mode, onClose, onDone }: DialogBase & { mode: 'repair' | 'rebuild' }) {
  const title = titleOf(component);
  const preview = useStatic<RepairPreview>(async () => unwrap(await api.POST('/api/components/{id}/repair', { params: { path: { id: component.id } }, body: { mode, preview: true } })) as unknown as RepairPreview, [component.id, mode]);
  // Closes when the repair finished and only then (N061), as the Remove dialog does: a failure stays on screen with its error.
  const job = useJobRun((finished, failed) => {
    if (!failed && finished?.status === 'finished') onDone();
  });
  const data = preview.data;
  const [stillMissing, setStillMissing] = useState<string[]>([]);
  const busy = job.status === 'starting' || job.status === 'running';
  const failure = preview.error ?? jobFailure(job, mode === 'rebuild' ? copy('engines.manage.repair.rebuild_job', { title }) : copy('engines.manage.repair.job', { title }));
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={mode === 'rebuild' ? copy('engines.manage.repair.rebuild_title', { title }) : copy('engines.manage.repair.title', { title })}
      actions={
        <>
          <Button onClick={onClose}>{copy('engines.manage.repair.cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabledReason={!data ? copy('engines.manage.remove.wait') : data.needs_root ? copy('engines.manage.repair.needs_root') : data.environment_cause ? copy('engines.manage.repair.no_use') : undefined}
            onClick={() => job.start(async () => unwrap(await api.POST('/api/components/{id}/repair', { params: { path: { id: component.id } }, body: { mode } })) as never)}
          >
            {mode === 'rebuild' ? copy('engines.manage.repair.rebuild_confirm', { title }) : copy('engines.manage.repair.confirm', { title })}
          </Button>
        </>
      }
    >
      {failure ? <ErrorPanel className="mb-3" error={failure} alert /> : null}
      {!data && !preview.error ? <Skeleton lines={3} label={copy('ui.state.loading')} /> : null}
      {data ? (
        <div className="space-y-3 text-sm" data-repair-preview="">
          {data.environment_cause ? (
            <p className="font-[500] text-ink" data-environment-cause="">
              {copy('engines.manage.repair.environment')} <span className="font-[400] text-ink-2">{data.environment_cause}</span>
            </p>
          ) : null}
          {data.steps.length > 0 ? (
            <section aria-label={copy('engines.manage.repair.steps')}>
              <h3 className="font-[600] text-ink">{copy('engines.manage.repair.steps')}</h3>
              <ol className="mt-1 space-y-0.5 text-ink-2">
                {data.steps.map((s) => (
                  <li key={s.index} className="flex flex-wrap items-baseline justify-between gap-2">
                    <span>
                      {s.title} <span className="text-ink-3">{s.why}</span>
                    </span>
                    <span className="num flex items-center gap-2 text-xs text-ink-3">
                      {s.seconds ? formatDurationRange(s.seconds) : null}
                      <EvidenceChip evidence={s.evidence} />
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          <p className="text-ink-2">{copy('engines.manage.repair.data_kept')}</p>
          {data.needs_root ? (
            <SystemStepCard
              step={data.needs_root}
              headingLevel={3}
              stillMissing={stillMissing}
              onRecheck={() => {
                void api.POST('/api/preflight/recheck', { body: { check_ids: data.needs_root?.check_ids ?? [] } }).then((r) => setStillMissing(unwrap(r).system_step?.lines.map((l) => l.package) ?? []));
              }}
            />
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

// ---- See the plan (read only) -----------------------------------------------------------------------------------------------------
export function PlanDialog({ component, onClose }: { component: ComponentDoc; onClose: () => void }) {
  const title = titleOf(component);
  const plan = useStatic<InstallPlan>(
    async () => unwrap(await api.POST('/api/install/plan', { body: { profile: null, with: [component.id], without: [], defer: [], prefix: null, options: { link_command: true, app_menu: false, use_own_micromamba: true } } })),
    [component.id],
  );
  const data = plan.data;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={copy('engines.manage.plan.title', { title })} description={copy('engines.manage.plan.body')} actions={<Button onClick={onClose}>{copy('ui.action.close')}</Button>}>
      {plan.error ? <p className="text-sm text-crit-text" role="alert">{plan.error.title}</p> : null}
      {!data && !plan.error ? <Skeleton lines={3} label={copy('ui.state.loading')} /> : null}
      {data ? (
        <div className="space-y-3 text-sm" data-plan-preview="">
          <ul className="space-y-1 text-ink-2">
            {data.components.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-2" data-plan-part={c.id}>
                <span>
                  <span className="font-[500] text-ink">{c.title}</span> {c.why}
                </span>
                <Measure kind="download" text={formatBytes(c.download_bytes)} basis={`plan:${data.plan_hash}:${c.id}`} evidence={c.evidence} />
              </li>
            ))}
          </ul>
          <p className="text-ink-2">
            {copy('engines.manage.plan.sites', { list: data.sites_offline || data.hosts.length === 0 ? copy('ui.setup.review.sites_none') : data.hosts.map((h) => h.host).join(', ') })}
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
