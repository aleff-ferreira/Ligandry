// A card of Engines and tools (UX_SPEC 7.1): the table of states with a chip, a primary action and secondary actions.
// The table lives here once (`cardPlan`), so a card can never show `Installed` for a part whose self-test failed
// (AC-ENGINES-01): a broken part reads `Needs repair` with the decoded cause. Every action without a handler is shown
// disabled with its reason as text (2.8).
import type { ReactNode } from 'react';
import { copy, copyCode } from '../messages';
import { Button, EngineChip, Popover, Progress, StatusPill, Tag, cn, type StateKind } from '../ui';
import type { ComponentState } from './types';

export type CardAction = 'selftest' | 'update' | 'repair' | 'remove' | 'install' | 'see_plan' | 'why' | 'rebuild' | 'watch' | 'pause' | 'stop' | 'skip_update' | 'copy_report' | 'another_computer';

export interface CardPlan {
  kind: StateKind;
  /** The catalogue field of `engines.state.*`. */
  word: string;
  primary: CardAction | null;
  secondary: CardAction[];
}

/** What the card knows besides the state. `noSelfTest`: the engine has no self-test at all (the status document's `has_selftest` is false). */
export interface CardPlanOptions {
  noSelfTest?: boolean;
}

/** The state table of UX_SPEC 7.1, row by row. */
export function cardPlan(state: ComponentState, options: CardPlanOptions = {}): CardPlan {
  switch (state) {
    case 'installed':
      return { kind: 'ok', word: 'ready', primary: 'selftest', secondary: ['update', 'repair', 'remove'] };
    case 'check_stale':
      // An engine with no self-test stays here for ever (the server's rule: it starts, and there is nothing to check it with). The state is the server's, but there is nothing
      // to run again and nothing pending, so the card is neutral and offers nothing instead of reading as a check that waits (H8).
      return options.noSelfTest ? { kind: 'info', word: 'no_selftest', primary: null, secondary: [] } : { kind: 'heads_up', word: 'check_again', primary: 'selftest', secondary: [] };
    case 'needs_repair':
    case 'installed_not_working':
      return { kind: 'failure', word: 'needs_repair', primary: 'repair', secondary: ['remove', 'copy_report'] };
    case 'needs_rebuild':
      return { kind: 'heads_up', word: 'needs_rebuild', primary: 'rebuild', secondary: [] };
    case 'not_available':
      return { kind: 'not_available', word: 'not_available', primary: 'why', secondary: ['another_computer'] };
    case 'update_available':
      return { kind: 'info', word: 'update', primary: 'update', secondary: ['skip_update'] };
    case 'installing':
      return { kind: 'running', word: 'installing', primary: 'watch', secondary: ['pause', 'stop'] };
    case 'not_installed':
    default:
      return { kind: 'not_available', word: 'not_installed', primary: 'install', secondary: ['see_plan'] };
  }
}

export function cardWord(state: ComponentState, options: CardPlanOptions = {}): string {
  const word = cardPlan(state, options).word;
  return copyCode('engines', 'state', word, undefined, word);
}

export interface ComponentCardProps {
  id: string;
  title: string;
  state: ComponentState;
  why?: string | null;
  /** An engine shows its chip (and `Not verified` when it never ran on this computer, 0.3). */
  engine?: { id: string; verified?: boolean } | null;
  version?: string | null;
  sizeText?: ReactNode;
  selfTestText?: string | null;
  /** The engine has no self-test at all: its card does not read "Check again" and offers none (H8). */
  noSelfTest?: boolean;
  needsText?: string | null;
  neededByText?: string | null;
  limitsText?: ReactNode;
  /** The decoded cause of a broken part (`E_LIB_MISSING`, `E_DRIVER_TOO_OLD`, ...). */
  cause?: { code: string; text: string } | null;
  /** Why a part is not available here, in words. */
  reason?: string | null;
  /** What an update changes. */
  updateText?: string | null;
  progress?: { fraction: number | null; label: string; elapsedSeconds?: number } | null;
  onAction: Partial<Record<CardAction, () => void>>;
  busy?: CardAction | null;
  disabledReasons?: Partial<Record<CardAction, string>>;
  actionLabels?: Partial<Record<CardAction, string>>;
  /** Extra material under the facts: a System step card, a remove preview. */
  children?: ReactNode;
  headingLevel?: 2 | 3;
  className?: string;
}

function label(action: CardAction, override?: string): string {
  return override ?? copyCode('engines', 'manage.action', action, undefined, action);
}

export function ComponentCard(props: ComponentCardProps) {
  const { id, title, state, why, engine, version, sizeText, selfTestText, noSelfTest, needsText, neededByText, limitsText, cause, reason, updateText, progress, onAction, busy, disabledReasons = {}, actionLabels = {}, children, headingLevel = 3, className } = props;
  const plan = cardPlan(state, { noSelfTest });
  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  const headingId = `component-${id}`;
  const actions = [plan.primary, ...plan.secondary].filter((a): a is CardAction => a !== null);

  const renderAction = (action: CardAction, index: number) => {
    const variant = index === 0 ? 'primary' : 'secondary';
    if (action === 'why') {
      return (
        <Popover key={action} label={label('why', actionLabels.why)} trigger={<Button size="sm" variant={variant}>{label('why', actionLabels.why)}</Button>}>
          <p>{reason ?? copy('engines.manage.no_reason')}</p>
        </Popover>
      );
    }
    const handler = onAction[action];
    const why = disabledReasons[action];
    if (!handler && !why) return null;
    return (
      <Button key={action} size="sm" variant={variant} onClick={handler} loading={busy === action} disabledReason={handler ? undefined : why} data-card-action={action}>
        {label(action, actionLabels[action])}
      </Button>
    );
  };

  return (
    <section aria-labelledby={headingId} className={cn('space-y-3 panel p-4', className)} data-component-card={id} data-state={state}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Heading id={headingId} className="min-w-0 text-base font-[600] text-ink">
            {engine ? <EngineChip engine={engine.id} full verified={engine.verified} /> : title}
          </Heading>
          {version ? (
            <Tag>
              <span className="mono">{version}</span>
            </Tag>
          ) : null}
        </div>
        <StatusPill kind={plan.kind} word={cardWord(state, { noSelfTest })} />
      </div>

      {why ? <p className="text-sm text-ink-2">{why}</p> : null}

      {state === 'not_available' && reason ? <p className="text-sm text-ink" data-reason="">{reason}</p> : null}
      {cause ? (
        <p className="text-sm text-ink" data-cause={cause.code}>
          {cause.text} <span className="mono text-xs text-ink-3">{cause.code}</span>
        </p>
      ) : null}
      {state === 'update_available' && updateText ? <p className="text-sm text-ink-2">{updateText}</p> : null}
      {progress ? <Progress label={progress.label} fraction={progress.fraction} elapsedSeconds={progress.fraction === null ? progress.elapsedSeconds : undefined} /> : null}

      <ul className="grid gap-x-6 gap-y-1 text-sm text-ink-2 sm:grid-cols-2" data-facts="">
        {sizeText ? <li>{sizeText}</li> : null}
        {selfTestText ? <li>{selfTestText}</li> : null}
        {needsText ? <li>{needsText}</li> : null}
        {neededByText ? <li>{neededByText}</li> : null}
        {limitsText ? <li>{limitsText}</li> : null}
      </ul>

      {children}

      <div className="flex flex-wrap items-center gap-2 pt-1">{actions.map((a, i) => renderAction(a, i))}</div>
    </section>
  );
}
