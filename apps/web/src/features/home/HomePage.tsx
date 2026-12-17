// HOME (UX_SPEC 2.5): one next best action. The rule that fired is `rule_id` in `GET /api/home` and the card's title
// and body are the server's sentences, so this page contains no condition of its own (AC-HOME-03, L11). Guided renders
// no dashboard tile (AC-HOME-04); the Workbench Bridge is a Settings choice and shows the fixed panels of 2.5.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { api, asAppError, computePoolQuery, homeQuery, keys, statusQuery, unwrap, type ComputePool, type HomeDoc } from '../../shared/api';
import { formatBytes, formatClock, formatCount, formatPercent, formatRelative, formatAbsolute } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { useBreadcrumb, useFixRunner, useUiStore } from '../../shared/shell';
import { Banner, Button, ContourField, EngineChip, ErrorPanel, Legend, Skeleton, SpectrumRule, StatusPill, Tag, type StateKind } from '../../shared/ui';

type Attention = HomeDoc['attention'][number];
type Fix = Attention['fix'];

/** The committed schema types a screen row and the storage panel of the Bridge as empty records (the server sends these fields: F259); read them through this shape. */
interface BridgeRun {
  id: string;
  name: string;
  status: string;
  paused: boolean;
  engine: string | null;
  done: number;
  total: number;
}
interface BridgeStorage {
  data_free_bytes: number;
  data_total_bytes: number;
  warning: string | null;
  path: string;
}
type BridgeDoc = Omit<NonNullable<HomeDoc['bridge']>, 'running' | 'storage'> & { running: BridgeRun[]; storage: BridgeStorage };

/** Run statuses (API_CONTRACT 8.2) mapped to the shapes of 8.4; the word is the catalogue's, never the raw status. */
const RUN_STATE: Record<string, StateKind> = {
  queued: 'queued',
  running: 'running',
  paused: 'paused',
  done: 'done',
  failed: 'failure',
  stopped: 'stopped',
  interrupted: 'stopped',
};

/** The engine states of API_CONTRACT 4.4 mapped to the shapes of 8.4; the word comes from the catalogue. */
const ENGINE_STATE: Record<string, StateKind> = {
  ready: 'ok',
  check_again: 'heads_up',
  needs_repair: 'failure',
  needs_rebuild: 'heads_up',
  not_installed: 'not_available',
  not_available: 'not_available',
  update_available: 'info',
  installing: 'running',
};

function FixButton({ fix, variant = 'secondary' }: { fix: Fix; variant?: 'primary' | 'secondary' }) {
  const run = useFixRunner();
  return (
    <Button variant={variant} onClick={() => run(fix)} data-fix={fix.id}>
      {fix.label}
    </Button>
  );
}

/** The Needs-attention strip: at most three items, then "and N more". A blocking item has no snooze control; a snoozed one is not here until its date. */
function AttentionStrip({ items, more }: { items: Attention[]; more: number }) {
  const queryClient = useQueryClient();
  const snooze = useMutation({
    mutationFn: async (id: string) => unwrap(await api.POST('/api/home/attention/{id}/snooze', { params: { path: { id } }, body: { days: 7 } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.home() }),
  });
  const shown = items.filter((item) => !item.snoozed_until || Date.parse(item.snoozed_until) <= Date.now()).slice(0, 3);
  if (shown.length === 0) return null;
  const failure = snooze.isError ? asAppError(snooze.error) : null;
  return (
    <section aria-label={copy('ui.home.attention', { count: shown.length + more })} className="space-y-2" data-attention={shown.length + more}>
      <h2 className="legend">{copy('ui.home.attention', { count: shown.length + more })}</h2>
      <ul className="space-y-2">
        {shown.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-3 rounded-2 border border-line-2 bg-surface-1 px-4 py-3" data-notice={item.code}>
            <StatusPill kind={item.blocking ? 'blocker' : 'heads_up'} />
            <span className="min-w-0 flex-1 text-ink">{item.text}</span>
            <Tag>
              <span className="mono">{item.code}</span>
            </Tag>
            <FixButton fix={item.fix} />
            {item.blocking ? (
              <span className="text-xs text-ink-3">{copy('ui.notices.blocking')}</span>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => snooze.mutate(item.id)} loading={snooze.isPending && snooze.variables === item.id}>
                {copy('ui.action.snooze')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {more > 0 ? <p className="text-sm text-ink-2">{copy('ui.home.and_more', { count: more })}</p> : null}
      {failure ? (
        <Banner kind="failure" live="alert" title={copy('ui.notices.snooze_failed')} onDismiss={() => snooze.reset()}>
          {[failure.title, failure.cause_text].filter(Boolean).join(' ')}
        </Banner>
      ) : null}
    </section>
  );
}

/** The primary card. Every word in it comes from the server's `card`; the page adds only the layout and the picture. */
function PrimaryCard({ home }: { home: HomeDoc }) {
  return (
    <section
      aria-labelledby="home-card-title"
      className="panel rise relative overflow-hidden p-6 md:p-10"
      data-rule-id={home.rule_id}
      data-primary-card=""
    >
      <ContourField className="pointer-events-none absolute inset-y-0 right-0 h-full w-full text-ink-3 [mask-image:linear-gradient(to_left,black_0%,black_25%,transparent_72%)] md:w-[68%]" />
      <div className="relative max-w-[40rem]">
        <Legend as="p" className="mb-3">
          {copy('ui.home.next')}
        </Legend>
        <h1 id="home-card-title" className="display-lg">
          {home.card.title}
        </h1>
        <SpectrumRule className="mt-5 w-24" />
        {home.card.body ? <p className="mt-5 text-md text-ink-2">{home.card.body}</p> : null}
        <div className="mt-7 flex flex-wrap items-center gap-3">
          <FixButton fix={home.card.primary} variant="primary" />
          {home.card.secondary ? <FixButton fix={home.card.secondary} /> : null}
        </div>
      </div>
    </section>
  );
}

function RecentScreens({ home }: { home: HomeDoc }) {
  if (home.recent.length === 0)
    return (
      <div>
        <h2 className="mb-2 legend">{copy('ui.home.recent')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.home.no_screens')}</p>
      </div>
    );
  return (
    <div>
      <h2 className="mb-2 legend">{copy('ui.home.recent')}</h2>
      <ul className="space-y-1 text-sm">
        {home.recent.map((r) => (
          <li key={r.id} className="-mx-2 flex min-h-9 items-center justify-between gap-3 rounded-2 px-2 hover:bg-hover">
            <Link to="/screens/$id" params={{ id: r.id }} className="flex min-h-8 min-w-0 flex-1 items-center truncate no-underline hover:underline">
              {r.name}
            </Link>
            <span className="readout shrink-0 text-xs text-ink-3" title={r.finished_at ? formatAbsolute(r.finished_at) : undefined}>
              {r.finished_at ? formatRelative(r.finished_at) : <StatusPill kind={RUN_STATE[r.status] ?? 'info'} size={16} />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Drafts({ home }: { home: HomeDoc }) {
  return (
    <div>
      <h2 className="mb-2 legend">{copy('ui.home.drafts')}</h2>
      {home.drafts.length === 0 ? (
        <p className="text-sm text-ink-2">{copy('ui.home.no_drafts')}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {home.drafts.map((d) => (
            <li key={d.id} className="-mx-2 flex min-h-9 items-center justify-between gap-3 rounded-2 px-2 hover:bg-hover">
              <Link to="/screens/new" search={{ draft: d.id } as never} className="flex min-h-8 min-w-0 flex-1 items-center truncate no-underline hover:underline">
                {d.name}
              </Link>
              {d.needs_you > 0 ? <StatusPill kind="decision" size={16} word={copy('ui.topbar.needs_you', { count: d.needs_you })} /> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Engines({ home }: { home: HomeDoc }) {
  const { data } = useQuery(statusQuery(false));
  return (
    <div>
      <h2 className="mb-2 legend">{copy('ui.home.engines')}</h2>
      {home.engines.length === 0 ? (
        <p className="text-sm text-ink-2">{copy('ui.home.no_engines')}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {home.engines.map((e) => (
            <li key={e.id} className="flex min-h-9 items-center gap-3">
              <EngineChip engine={e.id} full />
              {e.state === 'check_again' && data?.engines?.find((item) => item.id === e.id)?.has_selftest === false ? (
                <StatusPill kind="info" word={copy('engines.state.no_selftest')} />
              ) : (
                <StatusPill kind={ENGINE_STATE[e.state] ?? 'info'} word={copyCode('engines', 'state', e.state, undefined, e.state)} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Workbench Bridge (2.5): fixed panels, no rearranging, every one read from the server's `bridge`. Shown only when Settings, Appearance says so. */
function Bridge({ home }: { home: HomeDoc }) {
  const bridge = home.bridge as unknown as BridgeDoc | null;
  const needsYou = bridge ? bridge.needs_you.length : home.drafts.reduce((n, d) => n + d.needs_you, 0);
  const install = bridge?.install ?? null;
  const percent = install && typeof install.progress.fraction === 'number' ? formatPercent(install.progress.fraction) : null;
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-bridge="">
      <section className="panel p-4">
        <h2 className="legend mb-2">{copy('ui.home.bridge.needs_you')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.topbar.needs_you', { count: needsYou })}</p>
      </section>
      <section className="panel p-4">
        <h2 className="legend mb-2">{copy('ui.home.bridge.running')}</h2>
        {bridge && bridge.running.length > 0 ? (
          <ul className="space-y-1 text-sm text-ink-2">
            {bridge.running.map((run) => (
              <li key={run.id}>
                <Link to="/screens/$id" params={{ id: run.id }} className="no-underline hover:underline">
                  {copy('ui.home.bridge.run', { name: run.name, done: formatCount(run.done), total: formatCount(run.total) })}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-2">{copy('ui.home.bridge.nothing_running')}</p>
        )}
      </section>
      <section className="panel p-4">
        <h2 className="legend mb-2">{copy('ui.home.bridge.recent')}</h2>
        <RecentScreens home={home} />
      </section>
      <section className="panel p-4">
        <h2 className="legend mb-2">{copy('ui.home.bridge.engines')}</h2>
        <Engines home={home} />
      </section>
      <section className="panel p-4">
        <h2 className="legend mb-2">{copy('ui.home.bridge.devices')}</h2>
        {!bridge ? (
          <p className="text-sm text-ink-2">{home.computer.line}</p>
        ) : bridge.devices.length > 0 ? (
          <ul className="space-y-1 text-sm text-ink-2">
            {bridge.devices.map((gpu) => (
              <li key={gpu.id}>
                <span className="text-ink">{gpu.name}</span>
                {gpu.memory_free_mb !== null && gpu.memory_free_mb !== undefined ? (
                  <span> · {copy('ui.home.bridge.vram', { free: formatBytes(gpu.memory_free_mb * 1024 ** 2), total: formatBytes(gpu.memory_mb * 1024 ** 2) })}</span>
                ) : null}
                {gpu.utilisation_pct !== null && gpu.utilisation_pct !== undefined ? (
                  <span> · {copy('ui.home.bridge.util', { percent: formatPercent(gpu.utilisation_pct / 100) })}</span>
                ) : null}
                {gpu.unavailable_reason ? <span className="block text-xs text-ink-3">{gpu.unavailable_reason}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-2">{copy('ui.topbar.gpu_none')}</p>
        )}
      </section>
      <section className="panel p-4">
        <h2 className="legend mb-2">{copy('ui.home.bridge.storage')}</h2>
        {bridge ? (
          <>
            <p className="text-sm text-ink-2">
              {copy('ui.home.bridge.disk', { free: formatBytes(bridge.storage.data_free_bytes), total: formatBytes(bridge.storage.data_total_bytes), path: bridge.storage.path })}
            </p>
            {bridge.storage.warning ? <p className="mt-1 text-xs text-ink-3">{bridge.storage.warning}</p> : null}
          </>
        ) : (
          <p className="text-sm text-ink-2">{home.computer.line}</p>
        )}
      </section>
      <section className="panel p-4">
        <h2 className="legend mb-2">{copy('ui.home.bridge.install')}</h2>
        {install ? (
          <p className="text-sm text-ink-2">
            <Link to="/setup/install/$installId" params={{ installId: install.id }} className="no-underline hover:underline">
              {install.progress.label}
            </Link>
            {percent ? <span> · {percent}</span> : null}
          </p>
        ) : (
          <p className="text-sm text-ink-2">{copy('ui.home.bridge.no_install')}</p>
        )}
      </section>
    </div>
  );
}

const WORKFLOW_STEPS = [
  { step: '1', title: () => copy('ui.home.workflow.1.title'), body: () => copy('ui.home.workflow.1.body'), action: () => copy('ui.home.workflow.1.action'), to: '/targets' },
  { step: '2', title: () => copy('ui.home.workflow.2.title'), body: () => copy('ui.home.workflow.2.body'), action: () => copy('ui.home.workflow.2.action'), to: '/molecules' },
  { step: '3', title: () => import.meta.env.VITE_LIGANDRY_HOSTED === '1' ? copy('ui.hosted.docking') : copy('ui.home.workflow.3.title'), body: () => import.meta.env.VITE_LIGANDRY_HOSTED === '1' ? copy('ui.hosted.docking_note') : copy('ui.home.workflow.3.body'), action: () => copy('ui.home.workflow.3.action'), to: '/engines' },
  { step: '4', title: () => copy('ui.home.workflow.4.title'), body: () => copy('ui.home.workflow.4.body'), action: () => copy('ui.home.workflow.4.action'), to: '/screens/new' },
] as const;

function WorkflowStrip() {
  return (
    <section aria-labelledby="home-workflow-title" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="home-workflow-title" className="legend">
          {copy('ui.home.workflow_title')}
        </h2>
        <p className="text-xs text-ink-3">{import.meta.env.VITE_LIGANDRY_HOSTED === '1' ? copy('ui.hosted.workflow') : copy('ui.home.workflow_subtitle')}</p>
      </div>
      <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {WORKFLOW_STEPS.map((s) => (
          <li key={s.step} className="panel rise flex flex-col justify-between p-4" style={{ ['--i' as string]: 3 + Number(s.step) }}>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-pill border border-line-2 bg-surface-2 text-xs font-[600] text-ink-2">
                  {s.step}
                </span>
                <span className="text-sm font-[600] text-ink">{s.title()}</span>
              </div>
              <p className="text-xs text-ink-2">{s.body()}</p>
            </div>
            <div className="mt-3 pt-1">
              <Link to={s.to as never} className="inline-flex items-center gap-1 text-xs font-[500] text-ink hover:underline">
                <span>{s.action()}</span>
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function HostedCapacity({ pool, pending }: { pool: ComputePool | undefined; pending: boolean }) {
  const ready = pool?.total ? copy('ui.pool.ready', { ready: pool.ready, total: pool.total }) : copy('ui.pool.unknown');
  return (
    <section className="panel-well space-y-2 px-4 py-3 text-sm" data-compute-pool="">
      <details className="group">
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-1">
          <strong>{copy('ui.home.hosted')}</strong>
          <span className="readout inline-flex items-center gap-2 text-xs text-ink-2">
            {pending ? copy('ui.pool.checking') : ready}
            <ChevronDown size={14} className="group-open:rotate-180" aria-hidden="true" />
          </span>
        </summary>
        <div className="mt-2 grid gap-x-6 gap-y-4 border-y border-line py-3 lg:grid-cols-2">
          {pool?.nodes.map((node) => (
            <section key={node.name} className="min-w-0">
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2">
                <h3 className="font-semibold">{node.name}</h3>
                <span className="text-xs text-ink-2">
                  {node.online && node.cpu_threads && node.ram_mib
                    ? copy('ui.pool.details', { threads: node.cpu_threads, ram: Math.round(node.ram_mib / 1024) })
                    : copy('ui.pool.offline')}
                </span>
              </div>
              <ul className="divide-y divide-line">
                {node.gpus.map((card) => (
                  <li key={card.index} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-xs">
                    <span className="readout text-ink-3">{copy('ui.pool.card', { index: card.index })}</span>
                    <span>{card.name}</span>
                    <span className="readout text-ink-2">{copy('ui.pool.memory', { memory: Math.round(card.memory_mib / 1024) })}</span>
                    <span className="ml-auto inline-flex items-center gap-1.5 text-ink-2">
                      <span aria-hidden="true" className={card.ready ? 'h-1.5 w-1.5 rounded-pill bg-ok' : 'h-px w-1.5 bg-ink-3'} />
                      {card.ready ? copy('ui.pool.available') : copy('ui.pool.busy')}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="max-w-none text-xs text-ink-2 lg:col-span-2">
            {pool?.checked ? copy('ui.pool.checked', { time: formatClock(pool.checked * 1000) }) : copy('ui.hosted.workflow')}
          </p>
        </div>
      </details>
      <p className="max-w-none text-ink-2">{copy('ui.home.hosted_note')}</p>
    </section>
  );
}

export function HomePage() {
  useBreadcrumb([{ label: copy('ui.home.title') }]);
  const layout = useUiStore((s) => s.appearance.layout);
  const homeKind = useUiStore((s) => s.appearance.home);
  const { data, error, isPending, refetch } = useQuery(homeQuery());
  const capacity = useQuery(computePoolQuery());

  if (isPending)
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6">
        <Skeleton className="max-w-[var(--layout-wizard-column)]" lines={3} label={copy('ui.state.loading')} />
      </div>
    );

  if (error || !data) {
    const failure = asAppError(error);
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <ErrorPanel
          error={{
            code: failure.code,
            title: copy('ui.home.error'),
            cause_text: failure.cause_text ?? failure.title,
            effect: failure.effect,
            todo: failure.todo,
            raw: failure.raw,
            id: failure.id,
            fixes: failure.fixes,
            details: () => failure.details(),
          }}
          actions={
            <>
              <Button variant="primary" size="sm" onClick={() => void refetch()}>
                {copy('ui.action.try_again')}
              </Button>
              <Link to="/doctor" className="no-underline">
                <Button size="sm">{copy('ui.action.open_doctor')}</Button>
              </Link>
            </>
          }
        />
      </div>
    );
  }

  const bridge = layout === 'workbench' && homeKind === 'bridge';
  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6">
      {import.meta.env.VITE_LIGANDRY_HOSTED === '1' && (
        <HostedCapacity pool={capacity.isError ? undefined : capacity.data} pending={capacity.isPending} />
      )}
      <AttentionStrip items={data.attention} more={data.attention_more} />
      {bridge ? (
        <Bridge home={data} />
      ) : (
        <>
          <PrimaryCard home={data} />
          <WorkflowStrip />
          <section aria-label={copy('ui.home.this_computer')} className="panel-well rise flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3 text-sm" style={{ ['--i' as string]: 2 }}>
            <span className="legend">{import.meta.env.VITE_LIGANDRY_HOSTED === '1' ? copy('ui.pool.host') : copy('ui.home.this_computer')}</span>
            <span className="readout text-xs text-ink-2">{data.computer.line}</span>
            <Link to="/settings/$section" params={{ section: 'computer' }} className="text-sm">
              {copy('ui.home.details')}
            </Link>
          </section>
          <div className="@container"><div className="grid grid-cols-1 items-start gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
            {[RecentScreens, Drafts, Engines].map((Column, i) => (
              <div key={i} className="panel rise p-5" style={{ ['--i' as string]: 3 + i }}>
                <Column home={data} />
              </div>
            ))}
          </div></div>
        </>
      )}
    </div>
  );
}
