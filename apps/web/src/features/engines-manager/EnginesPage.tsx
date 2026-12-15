// ENGINES AND TOOLS (UX_SPEC 7.1, route /engines): the Component Manager in the person's words. Cards are grouped Core,
// Docking and prediction engines, Preparation tools, Compute locations and Extras; each shows one chip from the state
// table, a primary action and the secondary ones. A part whose self-test failed reads "Needs repair" with the decoded
// cause, never "Installed" (AC-ENGINES-01). The Storage card previews exactly what a clean-up removes and never offers
// a cache Ligandry did not create (AC-ENGINES-04); "Updates and setups" is manual, with no phoning home.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useMemo, useRef, useState } from 'react';
import { api, asAppError, componentsQuery, enginesQuery, keys, statusQuery, systemQuery, unwrap, type ComponentDoc, type EngineDoc } from '../../shared/api';
import { formatBytes } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { useBreadcrumb, useFeature } from '../../shared/shell';
import { ComponentCard, StorageBar, StorageCleanDialog, WRAP_LABELS, saveTextFile, storageQuery } from '../../shared/system';
import { Button, Dialog, ErrorPanel, Skeleton, StatusPill } from '../../shared/ui';
import { cardFor } from './card';
import { ENGINES_GROUPS, groupOf, titleOf, updateVersion, versionOf } from './model';
import { useComponentActions } from './useComponentActions';

const COMPUTE_LOCATIONS = ['ssh', 'slurm', 'container'] as const;

export function EnginesPage() {
  const hosted = import.meta.env.VITE_LIGANDRY_HOSTED === '1';
  useBreadcrumb([{ label: copy('ui.engines_page.title') }]);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const components = useQuery(componentsQuery());
  const engines = useQuery(enginesQuery());
  const system = useQuery(systemQuery());
  const status = useQuery({ ...statusQuery(false), refetchInterval: (q) => (q.state.data?.install ? 2_000 : false) });
  const storage = useQuery(storageQuery());
  const offline = useFeature('offline_bundle');
  const [cleanIds, setCleanIds] = useState<string[] | null>(null);
  const [restore, setRestore] = useState<{ plan: Awaited<ReturnType<typeof restoreLock>>; name: string } | null>(null);
  const restoreInput = useRef<HTMLInputElement | null>(null);

  const list = components.data ?? [];
  const titles = useMemo(() => Object.fromEntries(list.map((c) => [c.id, titleOf(c)])), [list]);
  const engineOf = (c: ComponentDoc): EngineDoc | null => (engines.data ?? []).find((e) => e.component === c.id || e.id === c.engine_id) ?? null;
  const actions = useComponentActions({ system: system.data, status: status.data, titles });

  const check = useMutation({
    mutationFn: async () => unwrap(await api.GET('/api/components', { params: { query: { refresh: 1 } } })),
    onSuccess: (next) => queryClient.setQueryData(keys.components(), next),
  });
  const save = useMutation({
    // The JSON setup (the same file Setup Review's `Save lock` writes): it is what `Restore a setup` reads, so a setup saved here can be restored here.
    mutationFn: async () => saveTextFile('components.lock', JSON.stringify(unwrap(await api.GET('/api/components/lock')), null, 2), 'application/json;charset=utf-8'),
  });
  const restoreMutation = useMutation({
    mutationFn: async (file: File) => ({ plan: await restoreLock(await file.text()), name: file.name }),
    onSuccess: (r) => setRestore(r),
  });
  // Starting the restore can be refused (another installation is running, the plan changed): the dialog stays open and says why.
  const startRestore = useMutation({
    mutationFn: async (planHash: string) => unwrap(await api.POST('/api/install', { body: { plan_hash: planHash, source: 'browser' } })),
    onSuccess: (r) => {
      setRestore(null);
      void navigate({ to: '/setup/install/$installId', params: { installId: r.install_id } });
    },
  });

  const grouped = ENGINES_GROUPS.map((g) => ({ group: g, items: list.filter((c) => groupOf(c) === g) }));
  const loading = components.isPending || engines.isPending;
  const error = components.error ?? engines.error;

  const renderCard = (c: ComponentDoc) => {
    const engine = engineOf(c);
    const base = cardFor(c, engine, titles, status.data, system.data?.machine_changed);
    const state = actions.skipped.has(c.id) && base.state === 'update_available' ? 'installed' : base.state;
    return (
      <ComponentCard
        key={c.id}
        {...base}
        state={state}
        onAction={actions.handlers(c, engine, state)}
        busy={actions.busy(c)}
        disabledReasons={actions.disabledReasons(c, state)}
        headingLevel={3}
      />
    );
  };

  return (
    <div className={`content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-8 py-6 ${WRAP_LABELS}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title">
          {copy('ui.engines_page.title')}
          <span className="sr-only">ENGINES</span>
        </h1>
      </div>

      {actions.error ? <ErrorPanel error={actions.error} alert /> : null}

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2" aria-busy="true">
          <Skeleton lines={5} label={copy('ui.state.loading')} />
          <Skeleton lines={5} label={copy('ui.state.loading')} />
        </div>
      ) : error ? (
        <ErrorPanel
          error={asAppError(error)}
          alert
          actions={
            <>
              <Button variant="primary" size="sm" onClick={() => void components.refetch()}>
                {copy('ui.action.try_again')}
              </Button>
              <Button size="sm" onClick={() => void navigate({ to: '/doctor' })}>
                {copy('ui.action.open_doctor')}
              </Button>
            </>
          }
        />
      ) : (
        grouped.map(({ group, items }) => (
          <section key={group} aria-labelledby={`engines-group-${group}`} className="space-y-3" data-engines-group={group}>
            <h2 id={`engines-group-${group}`} className="text-md font-[600] text-ink">
              {copyCode('engines', 'manage.group', group)}
            </h2>
            <div className="grid gap-4 md:grid-cols-2">
              {items.map(renderCard)}
              {group === 'compute' ? COMPUTE_LOCATIONS.map((kind) => <ComputeLocation key={kind} kind={kind} />) : null}
            </div>
            {items.length === 0 && group !== 'compute' ? <p className="text-sm text-ink-2">{copy('engines.manage.group_empty')}</p> : null}
          </section>
        ))
      )}

      <section aria-labelledby="engines-storage" className="space-y-3" data-storage-card="">
        <h2 id="engines-storage" className="text-md font-[600] text-ink">
          {copy('engines.manage.storage.title')}
        </h2>
        {storage.data?.categories ? (
          <StorageBar
            categories={storage.data.categories}
            freeBytes={storage.data.free_bytes}
            totalBytes={storage.data.total_bytes}
            otherCaches={storage.data.other_caches}
            onAction={hosted ? undefined : (_category, action) => setCleanIds([action.id])}
          />
        ) : storage.isPending ? (
          <Skeleton lines={3} label={copy('ui.state.loading')} />
        ) : (
          <p className="text-sm text-ink-2">{copy('engines.manage.storage.unreadable')}</p>
        )}
      </section>

      {!hosted ? (
        <section aria-labelledby="engines-updates" className="space-y-3 panel p-4" data-updates-card="">
          <h2 id="engines-updates" className="text-md font-[600] text-ink">
            {copy('engines.manage.updates.title')}
          </h2>
          <p className="text-sm text-ink-2">{copy('engines.manage.updates.body')}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => check.mutate()} loading={check.isPending}>
              {copy('engines.manage.updates.check')}
            </Button>
            <Button onClick={() => save.mutate()} loading={save.isPending}>
              {copy('engines.manage.updates.save')}
            </Button>
            <Button onClick={() => restoreInput.current?.click()} loading={restoreMutation.isPending}>
              {copy('engines.manage.updates.restore')}
            </Button>
            <input
              ref={restoreInput}
              type="file"
              className="sr-only"
              tabIndex={-1}
              aria-label={copy('engines.manage.updates.restore_file')}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) restoreMutation.mutate(file);
                e.target.value = '';
              }}
            />
            <Button disabledReason={offline.enabled ? undefined : copy('ui.state.gated')}>{copy('engines.manage.updates.prepare')}</Button>
          </div>
          {check.isSuccess ? (
            <p className="text-sm text-ink-2" role="status">
              {copy('engines.manage.updates.checked', { count: list.filter((c) => updateVersion(c)).length })}
            </p>
          ) : null}
          {save.error ? <ErrorPanel error={asAppError(save.error)} alert /> : null}
          {restoreMutation.error ? <ErrorPanel error={asAppError(restoreMutation.error)} alert /> : null}
          <ul className="space-y-1 text-sm text-ink-2" aria-label={copy('engines.manage.updates.pinned')}>
            {list
              .filter((c) => versionOf(c, engineOf(c)))
              .map((c) => (
                <li key={c.id}>
                  <span className="font-[500] text-ink">{titleOf(c)}</span> <span className="mono text-xs">{versionOf(c, engineOf(c))}</span>
                </li>
              ))}
          </ul>
        </section>
      ) : null}

      {actions.dialogs}
      {cleanIds ? <StorageCleanDialog open onOpenChange={(open) => !open && setCleanIds(null)} actionIds={cleanIds} onDone={() => void storage.refetch()} /> : null}
      {restore ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (open) return;
            setRestore(null);
            startRestore.reset();
          }}
          title={copy('engines.manage.restore.title', { name: restore.name })}
          description={copy('engines.manage.restore.body')}
          actions={
            <>
              <Button
                onClick={() => {
                  setRestore(null);
                  startRestore.reset();
                }}
              >
                {copy('ui.action.cancel')}
              </Button>
              <Button
                variant="primary"
                loading={startRestore.isPending}
                disabledReason={restore.plan.can_start ? undefined : (restore.plan.blockers[0]?.title ?? copy('ui.status.blocker'))}
                onClick={() => startRestore.mutate(restore.plan.plan_hash)}
              >
                {copy('engines.manage.restore.confirm', { count: restore.plan.totals.parts })}
              </Button>
            </>
          }
        >
          <ul className="space-y-1 text-sm text-ink-2" data-restore-plan="">
            {restore.plan.components.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-[500] text-ink">{c.title}</span>
                <span className="num">{formatBytes(c.download_bytes)}</span>
              </li>
            ))}
          </ul>
          {startRestore.error ? <ErrorPanel className="mt-4" error={asAppError(startRestore.error)} alert /> : null}
        </Dialog>
      ) : null}
    </div>
  );
}

async function restoreLock(text: string) {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error(copy('engines.manage.restore.not_json'));
  }
  return unwrap(await api.POST('/api/components/lock', { body: doc as never }));
}

function ComputeLocation({ kind }: { kind: (typeof COMPUTE_LOCATIONS)[number] }) {
  return (
    <section aria-label={copyCode('engines', 'manage.compute', kind)} className="space-y-2 rounded-3 border border-dashed border-line-2 bg-surface-1 p-4" data-compute={kind}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-[600] text-ink">{copyCode('engines', 'manage.compute', kind)}</h3>
        <StatusPill kind="not_available" word={copy('install.S14.coming_later')} />
      </div>
      <p className="text-sm text-ink-2">{copyCode('engines', 'manage.compute_why', kind)}</p>
    </section>
  );
}

