// The top bar (UX_SPEC 2.2): logo, breadcrumb with the object's state, palette trigger, GPU chip (free VRAM; amber
// dot when the self-test is stale), Needs-you count, the notices bell, the install pill, and `?` (the palette scoped
// to Why; it never opens documentation).
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleUserRound, HelpCircle, Moon, Search, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { installCurrentQuery, statusQuery, type StatusDoc } from '../../shared/api';
import { formatBytes, formatPercent } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { effectiveTheme, useAppearanceWriter, useShellSlots, useUiStore } from '../../shared/shell';
import { BrandMark, Breadcrumb, Button, IconButton, Kbd, MiniBar, StatusPill, cn } from '../../shared/ui';
import { NoticesBell } from '../notices/NoticesBell';

const POLL_VISIBLE_MS = 5_000;
const POLL_HIDDEN_MS = 30_000;
const POLL_INSTALL_MS = 2_000;

/** The strip is polled: 5 s visible, 30 s hidden, 2 s while an install runs (10.6). */
export function useStatusPoll(enabled: boolean): StatusDoc | undefined {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  const [installing, setInstalling] = useState(false);
  const interval = installing ? POLL_INSTALL_MS : visible ? POLL_VISIBLE_MS : POLL_HIDDEN_MS;
  const { data } = useQuery({ ...statusQuery(enabled ? interval : false), enabled });
  useEffect(() => {
    setInstalling(Boolean(data?.install && (data.install.status === 'running' || data.install.status === 'needs_input')));
  }, [data]);
  return data;
}

/**
 * Whether an engine has a self-test to run again: `check_again` (no self-test on record, one older than 7 days, or one that ran on another card) for an engine that HAS a
 * self-test. Vina-GPU has none at all, so `check_again` is where it stays for ever, and warning about it would put the amber dot on for good; the status document says it
 * (`has_selftest`: not in the generated types yet, and a server that does not send it is read as before, `check_again` meaning stale).
 */
export function hasStaleSelftest(engines: StatusDoc['engines']): boolean {
  return engines.some((e) => e.state === 'check_again' && (e as { has_selftest?: boolean }).has_selftest !== false);
}

export function GpuChip({ status }: { status: StatusDoc | undefined }) {
  const gpu = status?.gpus[0];
  if (!gpu) return <span className="hidden text-xs text-ink-3 md:inline">{status ? copy('ui.topbar.gpu_none') : null}</span>;
  const stale = hasStaleSelftest(status?.engines ?? []);
  const free = gpu.memory_used_mb === null ? null : formatBytes((gpu.memory_total_mb - gpu.memory_used_mb) * 1024 ** 2);
  const total = formatBytes(gpu.memory_total_mb * 1024 ** 2);
  const label = free ? copy('ui.topbar.gpu_label', { name: gpu.name, free, total }) : gpu.name;
  return (
    <Link to="/engines" className="readout hidden h-8 items-center gap-2 rounded-2 border border-line-2 bg-surface-2 px-2 text-xs no-underline text-ink md:inline-flex" aria-label={label} title={stale ? copy('ui.topbar.gpu_stale') : label}>
      <span className={cn('inline-block h-2 w-2 rounded-pill', stale ? 'bg-warn' : 'bg-ok')} aria-hidden="true" />
      {gpu.memory_used_mb === null ? null : <MiniBar fraction={1 - (gpu.memory_total_mb - gpu.memory_used_mb) / gpu.memory_total_mb} />}
      <span>{free ? copy('ui.topbar.gpu_short', { free, total }) : gpu.name}</span>
      {stale ? <span className="sr-only">{copy('ui.topbar.gpu_stale')}</span> : null}
    </Link>
  );
}

/**
 * The install pill. `install/current` carries the progress; it is asked about every 2 s only while the strip's own status (polled anyway, and carrying `install`)
 * says an install is on. With none, nothing is polled for it: the pill used to poll every 2 s, on every page, for as long as the tab was open.
 */
export function InstallPill({ enabled, active }: { enabled: boolean; active: boolean }) {
  const { data } = useQuery({ ...installCurrentQuery(), enabled: enabled && active, refetchInterval: POLL_INSTALL_MS });
  const install = active ? data?.install : undefined;
  if (!install || (install.status !== 'running' && install.status !== 'needs_input' && install.status !== 'paused')) return null;
  const fraction = install.progress.indeterminate ? null : install.progress.fraction;
  const text = install.status === 'needs_input'
    ? copy('ui.install_pill.needs_input')
    : install.status === 'paused'
      ? copy('ui.install_pill.paused')
      : fraction === null
        ? copy('ui.install_pill.working')
        : copy('ui.install_pill.progress', { percent: formatPercent(fraction) });
  return (
    <Link to={`/setup/install/${install.id}` as never} className="inline-flex h-8 items-center gap-2 rounded-pill border border-line-2 bg-surface-2 px-3 text-xs no-underline text-ink" aria-label={copy('ui.install_pill.label', { status: text })} data-install-pill="">
      <StatusPill kind={install.status === 'needs_input' ? 'decision' : 'running'} word={text} />
    </Link>
  );
}

export function TopBar({ onPalette, onWhy, signedIn }: { onPalette: () => void; onWhy: () => void; signedIn: boolean }) {
  const crumbs = useShellSlots((s) => s.breadcrumb);
  const theme = useUiStore((s) => s.appearance.theme);
  const writeAppearance = useAppearanceWriter();
  const isLight = effectiveTheme(theme) === 'light';
  const status = useStatusPoll(signedIn);
  const needs = status?.needs_you ?? 0;
  return (
    <header className="app-top topbar flex items-center gap-1.5 border-b border-line bg-surface-1 px-[var(--gutter)] max-[400px]:gap-0.5 max-[400px]:px-2 sm:gap-3">
      <Link to="/" className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-2.5 no-underline sm:justify-start" aria-label={copy('ui.app.name')}>
        <BrandMark />
        <span className="wordmark hidden sm:inline">{copy('ui.app.name')}</span>
      </Link>
      <span className="hidden h-5 w-px shrink-0 bg-line-2 sm:block" aria-hidden="true" />
      <Breadcrumb crumbs={crumbs} className="min-w-0 flex-1 max-[360px]:[&>ol]:sr-only" />
      {/* One control, two shapes: a wide trigger from 800 px, an icon below it. The display switch lives on a wrapper
          because a utility class cannot override the Button's own `inline-flex` (both are single classes, 8.14). */}
      <span className="hidden shrink-0 min-[800px]:flex min-[800px]:min-w-56">
        <Button variant="secondary" size="sm" onClick={onPalette} aria-label={copy('ui.topbar.palette_label')} icon={<Search size={14} />} className="w-full justify-between text-ink-3">
          <span>{copy('ui.topbar.palette')}</span>
          <Kbd keys="ctrl+k" />
        </Button>
      </span>
      <span className="flex shrink-0 min-[800px]:hidden">
        <IconButton label={copy('ui.topbar.palette_label')} variant="ghost" onClick={onPalette}>
          <Search size={18} />
        </IconButton>
      </span>
      <GpuChip status={status} />
      {/* Until the first status arrives nothing is known: "Nothing needs you" would be a claim, so the chip keeps its place and is not shown. */}
      <Link to="/screens" className={cn('inline-flex h-8 shrink-0 items-center rounded-pill border px-2 text-xs no-underline max-[360px]:px-1.5 sm:px-3', needs ? 'border-ink text-ink' : 'border-line-2 text-ink-3', !status && 'invisible')} aria-label={needs ? copy('ui.topbar.needs_you', { count: needs }) : copy('ui.topbar.needs_you_none')} data-needs-you={needs}>
        <StatusPill kind="decision" className="max-lg:hidden" word={needs ? copy('ui.topbar.needs_you', { count: needs }) : copy('ui.topbar.needs_you_none')} />
        <StatusPill kind="decision" className="max-[400px]:hidden lg:hidden" word={needs ? copy('ui.topbar.compact_tasks', { count: needs }) : copy('ui.topbar.compact_clear')} />
        <StatusPill kind="decision" className="min-[400px]:hidden" word={String(needs)} />
      </Link>
      <NoticesBell enabled={signedIn} />
      <InstallPill enabled={signedIn} active={Boolean(status?.install) && status?.install?.status !== 'interrupted'} />
      <IconButton
        label={isLight ? copy('ui.topbar.theme_to_dark') : copy('ui.topbar.theme_to_light')}
        variant="ghost"
        onClick={() => writeAppearance({ theme: isLight ? 'dark' : 'light' })}
      >
        {isLight ? <Moon size={18} /> : <Sun size={18} />}
      </IconButton>
      {import.meta.env.VITE_LIGANDRY_HOSTED === '1' && (
        <IconButton label={copy('ui.topbar.account')} variant="ghost" onClick={() => window.location.assign('/ligandry/')}>
          <CircleUserRound size={18} />
        </IconButton>
      )}
      <IconButton label={copy('ui.topbar.why_label')} variant="ghost" onClick={onWhy}>
        <HelpCircle size={18} />
      </IconButton>
    </header>
  );
}
