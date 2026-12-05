// One row of the Setup check and of the Doctor (UX_SPEC 3.6, 7.2): a status as shape plus word (never colour alone),
// the row's name and the value that was measured, `Why?` (one sentence on what is checked and why), the state note the
// catalogue holds for this row, the fixes the server named, and, on request, the raw facts and how we know them.
import { useId, type ReactNode } from 'react';
import { copy, copyCode } from '../messages';
import { Button, EvidenceChip, Popover, Skeleton, StatusPill, type StateKind } from '../ui';
import { CommandBlock } from './CommandBlock';
import { StateCard } from './StateCard';
import { ToolOutput } from './ToolOutput';
import { hasInstallState, installText, paramsFrom } from './text';
import type { PreflightCheck, SystemFix } from './types';

type RowStatus = PreflightCheck['status'];

export const CHECK_KIND: Record<RowStatus, StateKind> = {
  ok: 'ok',
  note: 'info',
  fix: 'heads_up',
  blocked: 'blocker',
  pending: 'waiting',
  skipped: 'skipped',
};

export function checkWord(status: RowStatus): string {
  return copyCode('ui', 'setup.status', status, undefined, status);
}

/** A preflight check, or a row of the Doctor, which has the same anatomy and a few more groups (engine, prep, record). */
export type PreflightRowData = Pick<PreflightCheck, 'id' | 'status' | 'title' | 'detail'> & { group: string } & Partial<Pick<PreflightCheck, 'measured' | 'how_we_know' | 'fixes' | 'evidence' | 'state_id' | 'blocks'>>;

export interface PreflightRowProps {
  check: PreflightRowData;
  /** The page-level `Show details` switch: raw facts and how we know them. */
  showDetails?: boolean;
  /** Carries out a fix the server named. Commands are shown as copyable blocks instead of buttons. */
  onFix?: (fix: SystemFix) => void;
  busy?: boolean;
  /** The verbatim output of the tool that failed (the `nvidia-smi` stderr of S09), shown in a code box. */
  stderr?: string | null;
  /** The state's own buttons, built by the page (Check again, Continue without a GPU). */
  stateActions?: ReactNode;
  /** Extra material inside the state note (a command, a table). */
  stateChildren?: ReactNode;
  /** `card` stands alone (the Doctor); `line` sits inside a group of rows (the Setup check). */
  variant?: 'card' | 'line';
  className?: string;
}

function whyText(group: string): string {
  return copyCode('install', `why.${group}`, 'text', undefined, '');
}

export function PreflightRow({ check, showDetails = false, onFix, busy = false, stderr, stateActions, stateChildren, variant = 'card', className }: PreflightRowProps) {
  const detailsId = useId();
  const pending = check.status === 'pending';
  const kind = CHECK_KIND[check.status] ?? 'info';
  const params = paramsFrom(check.measured);
  const stateId = check.state_id && hasInstallState(check.state_id) && check.state_id !== 'S00' ? check.state_id : null;
  const commandFixes = (check.fixes ?? []).filter((f) => f.kind === 'command' && f.command);
  const buttonFixes = (check.fixes ?? []).filter((f) => !(f.kind === 'command' && f.command));
  const measured = Object.entries(check.measured ?? {});
  const why = whyText(check.group);
  const showStderr = Boolean(stderr) && stateId === 'S09';

  return (
    <li
      className={`${variant === 'card' ? 'rounded-2 border border-line-2 bg-surface-1 px-4 py-3' : 'border-t border-line px-4 py-3 first:border-t-0'} ${className ?? ''}`}
      data-check={check.id}
      data-status={check.status}
      data-group={check.group}
      data-state-id={check.state_id ?? undefined}
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill kind={kind} word={checkWord(check.status)} />
            <span className="font-[500] text-ink">{check.title}</span>
            {check.evidence ? <EvidenceChip evidence={check.evidence} /> : null}
          </div>
          {/* A row still being checked says what it has to say; the skeleton is for one that has nothing to say yet. */}
          {pending && !check.detail ? <Skeleton lines={1} delayMs={0} label={copy('ui.setup.check.running')} /> : <p className="text-sm text-ink-2">{check.detail}</p>}
        </div>
        {why ? (
          <Popover label={copy('ui.setup.check.why_popover')} trigger={<Button size="sm" variant="ghost">{copy('ui.action.why')}</Button>}>
            <p>{why}</p>
            {check.how_we_know ? <p className="mono mt-2 text-xs text-ink-3">{copy('ui.setup.check.how_we_know', { how: check.how_we_know })}</p> : null}
          </Popover>
        ) : null}
      </div>

      {stateId ? (
        <StateCard
          stateId={stateId}
          kind={kind === 'waiting' || kind === 'skipped' ? 'info' : kind}
          params={params}
          fallbackTitle={null}
          className="mt-3"
          actions={stateActions}
        >
          {showStderr ? (
            <div className="space-y-1">
              <p className="text-sm text-ink-2">{installText('S09', 'reported')}</p>
              <ToolOutput text={stderr ?? ''} label={copy('ui.setup.check.tool_output')} />
            </div>
          ) : null}
          {stateChildren}
        </StateCard>
      ) : stateActions ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">{stateActions}</div>
      ) : null}

      {commandFixes.length > 0 ? (
        <div className="mt-3 space-y-2">
          {commandFixes.map((fix) => (
            <div key={fix.id} className="space-y-1" data-fix={fix.id}>
              <p className="text-sm text-ink-2">{fix.label}</p>
              <CommandBlock lines={(fix.command?.text ?? '').split('\n')} label={fix.label} needsRoot={fix.command?.needs_root} />
            </div>
          ))}
        </div>
      ) : null}

      {buttonFixes.length > 0 && onFix ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {buttonFixes.map((fix) => (
            <Button key={fix.id} size="sm" loading={busy} onClick={() => onFix(fix)} data-fix={fix.id}>
              {fix.label}
            </Button>
          ))}
        </div>
      ) : null}

      {showDetails ? (
        <div id={detailsId} className="mt-3 space-y-2 border-t border-line pt-3" data-row-details={check.id}>
          {measured.length > 0 ? (
            <dl className="mono grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              {measured.map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="text-ink-3">{key}</dt>
                  <dd className="break-words text-ink-2">{value === null ? '' : String(value)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-ink-3">{copy('ui.setup.check.no_measured')}</p>
          )}
          {check.how_we_know ? <p className="mono text-xs text-ink-3">{copy('ui.setup.check.how_we_know', { how: check.how_we_know })}</p> : null}
        </div>
      ) : null}
    </li>
  );
}
