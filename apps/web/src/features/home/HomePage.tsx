// HOME (UX_SPEC 2.5): one next best action. The rule that fired is `rule_id` in `GET /api/home` and the card's title
// and body are the server's sentences, so this page contains no condition of its own (AC-HOME-03, L11). Guided renders
// no dashboard tile (AC-HOME-04); the Workbench Bridge is a Settings choice and shows the fixed panels of 2.5.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api, asAppError, homeQuery, keys, type HomeDoc } from '../../shared/api';
import { formatAbsolute, formatRelative } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { useBreadcrumb, useFixRunner, useUiStore } from '../../shared/shell';
import { Button, EngineChip, ErrorPanel, Skeleton, StatusPill, Tag, type StateKind } from '../../shared/ui';

type Attention = HomeDoc['attention'][number];
type Fix = Attention['fix'];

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

/** The Needs-attention strip: at most three items, then "and N more". A blocking item has no snooze control. */
function AttentionStrip({ items, more }: { items: Attention[]; more: number }) {
  const queryClient = useQueryClient();
  const snooze = useMutation({
    mutationFn: (id: string) => api.POST('/api/home/attention/{id}/snooze', { params: { path: { id } }, body: { days: 7 } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.home() }),
  });
  if (items.length === 0) return null;
  return (
    <section aria-label={copy('ui.home.attention', { count: items.length + more })} className="space-y-2" data-attention={items.length + more}>
      <h2 className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.home.attention', { count: items.length + more })}</h2>
      <ul className="space-y-2">
        {items.slice(0, 3).map((item) => (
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
              <Button
                variant="ghost"
                size="sm"
                onClick={() => snooze.mutate(item.id)}
                title={item.snoozed_until ? copy('ui.notices.snoozed', { until: formatAbsolute(item.snoozed_until) }) : undefined}
              >
                {copy('ui.action.snooze')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {more > 0 ? <p className="text-sm text-ink-2">{copy('ui.home.and_more', { count: more })}</p> : null}
    </section>
  );
}

/** The primary card. Every word in it comes from the server's `card`; the page adds only the layout. */
function PrimaryCard({ home }: { home: HomeDoc }) {
  return (
    <section
      aria-labelledby="home-card-title"
      className="rounded-3 border border-line-2 bg-surface-1 p-6"
      data-rule-id={home.rule_id}
      data-primary-card=""
    >
      <h1 id="home-card-title" className="text-2xl font-[600] text-ink">
        {home.card.title}
      </h1>
      {home.card.body ? <p className="mt-2 text-ink-2">{home.card.body}</p> : null}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <FixButton fix={home.card.primary} variant="primary" />
        {home.card.secondary ? <FixButton fix={home.card.secondary} /> : null}
      </div>
    </section>
  );
}

function RecentScreens({ home }: { home: HomeDoc }) {
  if (home.recent.length === 0)
    return (
      <div>
        <h2 className="mb-2 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.home.recent')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.home.no_screens')}</p>
      </div>
    );
  return (
    <div>
      <h2 className="mb-2 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.home.recent')}</h2>
      <ul className="space-y-1 text-sm">
        {home.recent.map((r) => (
          <li key={r.id} className="flex min-h-8 items-center justify-between gap-3">
            <Link to="/screens/$id" params={{ id: r.id }} className="flex min-h-8 min-w-0 flex-1 items-center truncate no-underline hover:underline">
              {r.name}
            </Link>
            <span className="shrink-0 text-ink-3" title={r.finished_at ? formatAbsolute(r.finished_at) : undefined}>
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
      <h2 className="mb-2 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.home.drafts')}</h2>
      {home.drafts.length === 0 ? (
        <p className="text-sm text-ink-2">{copy('ui.home.no_drafts')}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {home.drafts.map((d) => (
            <li key={d.id} className="flex min-h-8 items-center justify-between gap-3">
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
  return (
    <div>
      <h2 className="mb-2 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.home.engines')}</h2>
      {home.engines.length === 0 ? (
        <p className="text-sm text-ink-2">{copy('ui.home.no_engines')}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {home.engines.map((e) => (
            <li key={e.id} className="flex min-h-8 items-center gap-2">
              <EngineChip engine={e.id} />
              <StatusPill kind={ENGINE_STATE[e.state] ?? 'info'} word={copyCode('engines', 'state', e.state, undefined, e.state)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Workbench Bridge (2.5): fixed panels, no rearranging. Shown only when Settings, Appearance says so. */
function Bridge({ home }: { home: HomeDoc }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-bridge="">
      <section className="rounded-2 border border-line-2 bg-surface-1 p-4">
        <h2 className="mb-2 text-sm font-[600]">{copy('ui.home.bridge.needs_you')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.topbar.needs_you', { count: home.drafts.reduce((n, d) => n + d.needs_you, 0) })}</p>
      </section>
      <section className="rounded-2 border border-line-2 bg-surface-1 p-4">
        <h2 className="mb-2 text-sm font-[600]">{copy('ui.home.bridge.running')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.home.bridge.nothing_running')}</p>
      </section>
      <section className="rounded-2 border border-line-2 bg-surface-1 p-4">
        <h2 className="mb-2 text-sm font-[600]">{copy('ui.home.bridge.recent')}</h2>
        <RecentScreens home={home} />
      </section>
      <section className="rounded-2 border border-line-2 bg-surface-1 p-4">
        <h2 className="mb-2 text-sm font-[600]">{copy('ui.home.bridge.engines')}</h2>
        <Engines home={home} />
      </section>
      <section className="rounded-2 border border-line-2 bg-surface-1 p-4">
        <h2 className="mb-2 text-sm font-[600]">{copy('ui.home.bridge.install')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.home.bridge.no_install')}</p>
      </section>
      <section className="rounded-2 border border-line-2 bg-surface-1 p-4">
        <h2 className="mb-2 text-sm font-[600]">{copy('ui.home.bridge.storage')}</h2>
        <p className="text-sm text-ink-2">{home.computer.line}</p>
      </section>
    </div>
  );
}

const WORKFLOW_STEPS = [
  { step: '1', title: () => copy('ui.home.workflow.1.title'), body: () => copy('ui.home.workflow.1.body'), action: () => copy('ui.home.workflow.1.action'), to: '/targets' },
  { step: '2', title: () => copy('ui.home.workflow.2.title'), body: () => copy('ui.home.workflow.2.body'), action: () => copy('ui.home.workflow.2.action'), to: '/molecules' },
  { step: '3', title: () => copy('ui.home.workflow.3.title'), body: () => copy('ui.home.workflow.3.body'), action: () => copy('ui.home.workflow.3.action'), to: '/engines' },
  { step: '4', title: () => copy('ui.home.workflow.4.title'), body: () => copy('ui.home.workflow.4.body'), action: () => copy('ui.home.workflow.4.action'), to: '/screens/new' },
] as const;

function WorkflowStrip() {
  return (
    <section aria-labelledby="home-workflow-title" className="space-y-3 border-t border-line pt-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="home-workflow-title" className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
          {copy('ui.home.workflow_title')}
        </h2>
        <p className="text-xs text-ink-3">{copy('ui.home.workflow_subtitle')}</p>
      </div>
      <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {WORKFLOW_STEPS.map((s) => (
          <li key={s.step} className="flex flex-col justify-between rounded-2 border border-line bg-surface-1 p-4">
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

export function HomePage() {
  useBreadcrumb([{ label: copy('ui.home.title') }]);
  const layout = useUiStore((s) => s.appearance.layout);
  const homeKind = useUiStore((s) => s.appearance.home);
  const { data, error, isPending, refetch } = useQuery(homeQuery());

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
      <AttentionStrip items={data.attention} more={data.attention_more} />
      {bridge ? (
        <Bridge home={data} />
      ) : (
        <>
          <div className="max-w-[var(--layout-wizard-column)]">
            <PrimaryCard home={data} />
          </div>
          <WorkflowStrip />
          <section aria-label={copy('ui.home.this_computer')} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line pt-4 text-sm">
            <span className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.home.this_computer')}</span>
            <span className="text-ink-2">{data.computer.line}</span>
            <Link to="/settings/$section" params={{ section: 'computer' }} className="text-sm">
              {copy('ui.home.details')}
            </Link>
          </section>
          <div className="grid gap-6 border-t border-line pt-4 md:grid-cols-3">
            <RecentScreens home={data} />
            <Drafts home={data} />
            <Engines home={data} />
          </div>
        </>
      )}
    </div>
  );
}
