// The Decision card (UX_SPEC 2.8, L5): a `fieldset` with a `legend` (the question) and two to four radio options, each with a
// label that names its consequence and a one-line consequence. The recommended option is marked `Recommended` and has a
// **Use this** shortcut; it is never preselected, because the choices a Decision exists for (rigid, skip, over-limit, a
// cofactor) have no safe default. One button, **Apply my choice**, names the consequence once an option is chosen. `Esc` never
// dismisses a Decision: it is stored, it blocks Start, and an answered one stays visible and can be changed until Start.
import { useId, useState } from 'react';
import type { Decision, DecisionOption } from './decisionTypes';
import { asAppError, type AppError } from '../api';
import { formatClock, formatCount, formatList } from '../lib';
import { copy } from '../messages';
import { Button, ErrorPanel, StatusPill, Tag, cn } from '../ui';
import { SoftLink } from './SoftLink';
import { WhyNot } from './WhyNot';

export interface DecisionCardProps {
  decision: Decision;
  /**
   * Records the answer. Never called for an option that needs a written acknowledgement (see `onAcknowledge`). An answer that is a request (a choice of the
   * receptor) returns its promise: the card is busy until it is settled, and shows why when it is refused, with the option still chosen to try again.
   */
  onAnswer: (decision: Decision, option: DecisionOption) => void | Promise<unknown>;
  /** An option that needs an acknowledgement is answered where the acknowledgement lives (the Flexibility step), not here. */
  onAcknowledge?: (decision: Decision, option: DecisionOption) => void;
  /** Display names of engines by id (`autodock-gpu` to `AutoDock-GPU`). */
  engineName?: (id: string) => string;
  /** The Settings, Policies page, for the line that says a Policy could answer this class (2.8). */
  policiesHref?: string;
  /** A collapsed card is one line; the inbox keeps at most three expanded. */
  collapsed?: boolean;
  onExpand?: () => void;
  /** An answer is being saved. */
  busy?: boolean;
  className?: string;
}

export function DecisionCard({ decision, onAnswer, onAcknowledge, engineName = (id) => id, policiesHref, collapsed = false, onExpand, busy = false, className }: DecisionCardProps) {
  const uid = useId();
  const name = `decision-${uid}`;
  const answered = decision.answered_by ?? null;
  const [editing, setEditing] = useState(false);
  // Nothing is preselected when the Decision is open (L5); when changing an answer the current one is the starting point.
  const [chosen, setChosen] = useState<string | null>(null);
  // An answer that is a request is on its way (`pending`), or was refused (`failure`).
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<AppError | null>(null);
  const option = decision.options.find((o) => o.id === chosen) ?? null;
  const current = answered ? decision.options.find((o) => o.id === answered.option) : null;
  const affectsEngines = formatList((decision.affects.engines ?? []).map(engineName));
  const names = decision.affects.ligand_names;

  if (collapsed) {
    return (
      <div className={cn('flex flex-wrap items-center justify-between gap-2 rounded-2 border border-line-2 bg-surface-1 px-4 py-3', className)} data-decision-card={decision.id} data-collapsed="">
        <span className="flex min-w-0 items-center gap-2">
          <StatusPill kind="decision" />
          <span className="min-w-0 truncate font-[500] text-ink">{decision.question}</span>
        </span>
        <Button size="sm" onClick={onExpand}>
          {copy('plan.decision.open')}
        </Button>
      </div>
    );
  }

  if (answered && !editing) {
    const by = answered.policy ? copy('plan.decision.answered_by_policy', { policy: answered.policy }) : copy('plan.decision.answered_by_you');
    return (
      <div className={cn('flex flex-wrap items-start justify-between gap-3 rounded-2 border border-line-2 bg-surface-1 px-4 py-3', className)} data-decision-card={decision.id} data-answered="">
        <div className="min-w-0 space-y-1">
          <p className="font-[500] text-ink">{decision.question}</p>
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <StatusPill kind="done" word={copy('plan.decision.decided')} />
            <span className="text-ink">{current?.label ?? answered.option}</span>
            <Tag>{by}</Tag>
            <time dateTime={answered.at} title={answered.at} className="text-ink-3">
              {formatClock(answered.at)}
            </time>
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => {
            setChosen(answered.option);
            setEditing(true);
          }}
        >
          {copy('plan.decision.change')}
        </Button>
      </div>
    );
  }

  const needsAck = Boolean(option?.needs_ack);
  const hint = `${uid}-hint`;
  const apply = () => {
    if (!option || needsAck || pending) return;
    setFailure(null);
    const result = onAnswer(decision, option);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      setPending(true);
      (result as Promise<unknown>).then(
        () => {
          setPending(false);
          setEditing(false);
        },
        (error: unknown) => {
          setPending(false);
          setFailure(asAppError(error));
        },
      );
      return;
    }
    setEditing(false);
  };

  return (
    <fieldset className={cn('min-w-0 space-y-3 rounded-2 border border-line-2 bg-surface-1 p-4', className)} data-decision-card={decision.id} data-kind={decision.kind} aria-describedby={hint}>
      <legend className="float-left mb-2 w-full text-md font-[600] text-ink">
        <span className="mr-2 inline-flex align-middle">
          <StatusPill kind="decision" />
        </span>
        {decision.question}
      </legend>
      <p id={hint} className="clear-both text-sm text-ink-2">
        {copy('plan.decision.affects', { count: decision.affects.ligands, n: formatCount(decision.affects.ligands) })}
        {affectsEngines ? ` · ${affectsEngines}` : ''}
        {names && names.length > 0 ? ` · ${names.join(', ')}` : ''}
      </p>
      <div className="grid gap-2">
        {decision.options.map((o) => {
          const id = `${name}-${o.id}`;
          const checked = chosen === o.id;
          return (
            <div key={o.id} className={cn('flex items-start gap-3 rounded-2 border bg-surface-1 p-3 hover:bg-hover', checked ? 'border-ink bg-surface-2' : 'border-line-2')}>
              <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                <input id={id} type="radio" name={name} value={o.id} checked={checked} onChange={() => setChosen(o.id)} className="mt-1 h-5 w-5 shrink-0 accent-[var(--ink-1)]" />
                <span className="min-w-0 flex-1 font-[500] text-ink">
                  {o.label}
                  {o.recommended ? <Tag className="ml-2">{copy('plan.decision.recommended')}</Tag> : null}
                  {o.needs_ack ? <Tag className="ml-2">{copy('plan.decision.needs_ack')}</Tag> : null}
                  <span className="block text-sm font-[400] text-ink-2">{o.consequence}</span>
                </span>
              </label>
              {o.recommended && !o.needs_ack ? (
                <Button size="sm" onClick={() => setChosen(o.id)} aria-label={copy('plan.decision.use_this_for', { option: o.label })}>
                  {copy('plan.decision.use_this')}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {needsAck && option ? (
          <>
            <Button variant="primary" onClick={() => onAcknowledge?.(decision, option)} disabledReason={onAcknowledge ? undefined : copy('plan.decision.ack_where')}>
              {copy('plan.decision.acknowledge', { option: option.label })}
            </Button>
            <WhyNot id={`${uid}-ack`} reason={copy('plan.decision.ack_why')} />
          </>
        ) : (
          <Button variant="primary" onClick={apply} loading={busy || pending} disabledReason={busy || pending ? copy('plan.decision.applying') : option ? undefined : copy('plan.decision.choose_first')}>
            {option ? copy('plan.decision.apply_named', { label: option.label }) : copy('plan.decision.apply')}
          </Button>
        )}
        {editing ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            {copy('plan.decision.keep_answer')}
          </Button>
        ) : null}
        {policiesHref && decision.options.some((o) => o.policy_answerable) ? (
          <SoftLink className="text-sm" href={policiesHref}>
            {copy('plan.decision.make_policy')}
          </SoftLink>
        ) : null}
      </div>
      {failure ? (
        <div className="clear-both" data-decision-failed="">
          <ErrorPanel error={failure} alert />
        </div>
      ) : null}
    </fieldset>
  );
}
