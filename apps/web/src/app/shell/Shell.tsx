// The application shell (UX_SPEC 2.2): Guided shows margin notes; Workbench shows the Inspector (`]`) and the Status
// Strip. The run banner is sticky on every page of a screen. The shell scrolls inside panels, never the whole window.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { API_ORIGIN, type StatusDoc } from '../../shared/api';
import { formatBytes, formatHash, formatPercent } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useShellSlots, useUiStore, type RunBannerFacts } from '../../shared/shell';
import { Button, EngineChip, IconButton, Popover, RigidStamp, StatusPill, cn, type StateKind } from '../../shared/ui';
import { enginesQuery } from '../../shared/api';
import { Rail } from './Rail';
import { TopBar, useStatusPoll } from './TopBar';

function MarginRail() {
  const notes = useShellSlots((s) => s.marginNotes);
  const open = useUiStore((s) => s.marginOpen);
  const toggle = useUiStore((s) => s.toggleMargin);
  if (!notes) return null;
  return (
    <aside aria-label={copy('ui.margin.label')} className={cn('app-side border-l border-line bg-surface-1', open ? 'w-[var(--layout-margin-rail)]' : 'w-10')}>
      <div className="flex items-center justify-between px-3 py-2">
        {open ? <span className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.margin.label')}</span> : null}
        <IconButton label={copy('ui.margin.toggle')} variant="ghost" size="sm" onClick={toggle} pressed={open}>
          <X size={14} />
        </IconButton>
      </div>
      {open ? (
        <div className="panel-scroll space-y-5 px-4 pb-4 text-sm">
          <section>
            <h2 className="mb-1 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.margin.about')}</h2>
            <p className="text-ink-2">{notes.about}</p>
          </section>
          <section>
            <h2 className="mb-1 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.margin.noticed')}</h2>
            {notes.noticed?.length ? (
              <ul className="space-y-1">
                {notes.noticed.map((n) => (
                  <li key={n.id}>
                    {n.href ? (
                      <a href={n.href} onFocus={n.onFocus} className="inline-flex min-h-6 items-center py-0.5">
                        {n.text}
                      </a>
                    ) : (
                      <span className="text-ink-2">{n.text}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-3">{copy('ui.margin.nothing_noticed')}</p>
            )}
          </section>
          <section>
            <h2 className="mb-1 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.margin.unsure')}</h2>
            {notes.unsure ? (
              <div className="space-y-2">
                <p className="text-ink-2">{notes.unsure.text}</p>
                <Button size="sm" variant="primary" onClick={notes.unsure.onUseThis}>
                  {notes.unsure.useThisLabel ?? copy('ui.margin.use_this')}
                </Button>
              </div>
            ) : (
              <p className="text-ink-3">{copy('ui.margin.nothing_to_suggest')}</p>
            )}
          </section>
        </div>
      ) : null}
    </aside>
  );
}

function Inspector() {
  const content = useShellSlots((s) => s.inspector);
  const open = useUiStore((s) => s.inspectorOpen);
  const setOpen = useUiStore((s) => s.setInspectorOpen);
  if (!open) return null;
  return (
    <aside aria-label={copy('ui.inspector.title')} className="app-side w-[var(--layout-inspector)] border-l border-line bg-surface-1 max-lg:absolute max-lg:inset-y-[var(--layout-top-bar)] max-lg:right-0 max-lg:z-[var(--z-inspector)] max-lg:shadow-modal">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <h2 className="text-sm font-[600]">{copy('ui.inspector.title')}</h2>
        <IconButton label={copy('ui.inspector.close')} variant="ghost" size="sm" onClick={() => setOpen(false)}>
          <X size={14} />
        </IconButton>
      </div>
      <div className="panel-scroll p-4 text-sm">{content ?? <p className="text-ink-3">{copy('ui.inspector.empty')}</p>}</div>
    </aside>
  );
}

const ENGINE_STATE_KIND: Record<string, StateKind> = {
  ready: 'ok',
  check_again: 'heads_up',
  needs_repair: 'failure',
  needs_rebuild: 'heads_up',
  not_installed: 'not_available',
  not_available: 'not_available',
  update_available: 'info',
  installing: 'running',
};

function StatusStrip({ status, connected }: { status: StatusDoc | undefined; connected: boolean }) {
  const engines = useQuery(enginesQuery());
  const disk = status?.disk;
  const free = disk ? formatBytes(disk.data_free_bytes) : null;
  return (
    <footer aria-label={copy('ui.statusstrip.label')} className="app-strip flex h-[var(--layout-status-strip)] items-center gap-1 overflow-x-auto border-t border-line bg-surface-1 px-2 text-xs text-ink-2">
      <Popover label={copy('ui.statusstrip.api')} trigger={<button type="button" className="inline-flex h-6 items-center gap-1.5 rounded-1 px-2 hover:bg-hover"><span className={cn('inline-block h-2 w-2 rounded-pill', connected ? 'bg-ok' : 'bg-crit')} aria-hidden="true" />{copy('ui.statusstrip.api')}</button>}>
        <p>{connected ? copy('ui.statusstrip.connected', { origin: API_ORIGIN }) : copy('ui.statusstrip.disconnected')}</p>
        <p className="text-ink-3">{copy('ui.statusstrip.polling', { seconds: 5 })}</p>
      </Popover>
      {(status?.gpus ?? []).map((g, i) => {
        const used = g.memory_used_mb === null ? null : formatBytes(g.memory_used_mb * 1024 ** 2);
        const total = formatBytes(g.memory_total_mb * 1024 ** 2);
        const util = g.utilisation_pct === null ? copy('ui.statusstrip.not_available', { reason: g.unavailable_reason ?? '' }) : formatPercent(g.utilisation_pct / 100);
        return (
          <Popover key={g.id} label={copy('ui.statusstrip.gpu', { index: i })} trigger={<button type="button" className="num inline-flex h-6 items-center gap-1.5 rounded-1 px-2 hover:bg-hover">{copy('ui.statusstrip.gpu', { index: i })} {used ? `${used}/${total}` : copy('ui.statusstrip.not_available', { reason: g.unavailable_reason ?? '' })}</button>}>
            <p>{copy('ui.statusstrip.gpu_detail', { name: g.name, used: used ?? copy('ui.statusstrip.not_available', { reason: g.unavailable_reason ?? '' }), total, util })}</p>
          </Popover>
        );
      })}
      {status ? (
        <Link to="/screens" className="inline-flex h-6 items-center rounded-1 px-2 no-underline hover:bg-hover">
          <StatusPill kind="decision" word={status.needs_you ? copy('ui.topbar.needs_you', { count: status.needs_you }) : copy('ui.topbar.needs_you_none')} />
        </Link>
      ) : null}
      {disk && free ? (
        <Popover label={copy('ui.statusstrip.disk', { free })} trigger={<button type="button" className={cn('num inline-flex h-6 items-center rounded-1 px-2 hover:bg-hover', disk.warning && 'text-warn-text')}>{copy('ui.statusstrip.disk', { free })}</button>}>
          <p>{disk.warning ?? copy('ui.statusstrip.disk_detail', { free, path: '' })}</p>
        </Popover>
      ) : null}
      <span className="ml-auto inline-flex items-center gap-1" role="group" aria-label={copy('ui.statusstrip.engines')}>
        {(status?.engines ?? []).map((e) => {
          const doc = engines.data?.find((d) => d.id === e.id);
          return (
            <Link key={e.id} to={`/engines/${e.id}` as never} className="inline-flex items-center gap-1 no-underline" title={`${doc?.name ?? e.id}: ${e.state}`}>
              <EngineChip engine={e.id} />
              <StatusPill kind={ENGINE_STATE_KIND[e.state] ?? 'info'} size={16} word="" className="sr-only" />
            </Link>
          );
        })}
      </span>
    </footer>
  );
}

function RunBanner({ facts }: { facts: RunBannerFacts }) {
  const moleculesText = /^molecules:/i.test(facts.molecules) ? facts.molecules : copy('ui.run_banner.molecules', { headline: facts.molecules });
  const planRef = /^[0-9a-f]{8,}$/i.test(facts.plan_short) ? formatHash(facts.plan_short) : facts.plan_short;
  const parts = [facts.protein || copy('ui.run_banner.protein_rigid'), moleculesText, copy('ui.run_banner.seed', { seed: facts.seed }), facts.skipped, ...facts.policies, copy('ui.run_banner.plan', { hash: planRef })].filter(Boolean);
  return (
    <section className="sticky top-0 z-[var(--z-sticky)] flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface-2 px-[var(--gutter)] py-2 text-sm" aria-label={copy('ui.run_banner.label')} data-run-banner="">
      {facts.stamp === 'rigid_body' ? <RigidStamp /> : null}
      <span className="text-ink-2">{parts.join(' · ')}</span>
      {facts.engine_changes.map((c) => (
        <span key={c} className="text-ink-2">
          {c}
        </span>
      ))}
      {facts.ledgerHref ? <a href={facts.ledgerHref}>{copy('ui.run_banner.ledger')}</a> : null}
    </section>
  );
}

export function Shell({ children, onPalette, onWhy, signedIn, connected }: { children: ReactNode; onPalette: () => void; onWhy: () => void; signedIn: boolean; connected: boolean }) {
  const layout = useUiStore((s) => s.appearance.layout);
  const runBanner = useShellSlots((s) => s.runBanner);
  const status = useStatusPoll(signedIn && layout === 'workbench');
  return (
    <div className="app-grid bg-canvas" data-layout={layout}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[var(--z-toast)] focus:rounded-2 focus:bg-surface-2 focus:px-3 focus:py-2">
        {copy('ui.rail.skip')}
      </a>
      <TopBar onPalette={onPalette} onWhy={onWhy} signedIn={signedIn} />
      <Rail />
      <main id="main" className="app-main panel-scroll relative min-w-0 bg-canvas" tabIndex={-1}>
        {runBanner ? <RunBanner facts={runBanner} /> : null}
        {children}
      </main>
      {layout === 'guided' ? <MarginRail /> : <Inspector />}
      {layout === 'workbench' ? <StatusStrip status={status} connected={connected} /> : <div className="app-strip" />}
    </div>
  );
}
