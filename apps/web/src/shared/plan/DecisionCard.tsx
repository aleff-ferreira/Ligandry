// The Decision card (UX_SPEC 2.8, L5): a `fieldset` with a `legend` (the question) and two to four radio options, each with a
// label that names its consequence and a one-line consequence. The recommended option is marked `Recommended` and has a
// **Use this** shortcut; it is never preselected, because the choices a Decision exists for (rigid, skip, over-limit, a
// cofactor) have no safe default. One button, **Apply my choice**, names the consequence once an option is chosen. `Esc` never
// dismisses a Decision: it is stored, it blocks Start, and an answered one stays visible and can be changed until Start.
import { useId, useState } from 'react';
import type { Decision, DecisionOption } from './decisionTypes';
import { asAppError, type AppError, type Fix } from '../api';
import { formatClock, formatCount, formatList } from '../lib';
import { copy } from '../messages';
import { useFixRunner } from '../shell';
import { Button, ErrorPanel, StatusPill, Tag, cn } from '../ui';
import { SoftLink } from './SoftLink';
import { WhyNot } from './WhyNot';

/** An option the server lists and will not accept as an answer now (`available: false`: Boltz-2's own alignment file, the ColabFold server while Work offline is on). */
const cannotBeChosen = (option: DecisionOption): boolean => option.available === false;

/** How many of the entries that need a choice the salts card names; the rest is a count. */
const SALT_NAMES_SHOWN = 5;

/**
 * The `salts` Decision (UX_SPEC 4.3). A salt or a mixture is answered on its own entry of the molecule set (`Keep the largest` or `Reject`, `salt_choice`), never by the draft: the server
 * does not take either option as the card's answer. So this card has nothing to choose from: it says where the answer is given, names the entries that wait for one, and leads there
 * through the fix the server sent (the shared fix runner), or the Molecules step when it sent none.
 */
function SaltsCard({ decision, className }: { decision: Decision; className?: string }) {
  const uid = useId();
  const runFix = useFixRunner();
  const named = decision.ligands ?? decision.affects.ligand_names ?? [];
  const total = Math.max(decision.affects.ligands, named.length);
  const shown = named.slice(0, SALT_NAMES_SHOWN);
  const more = total - shown.length;
  const link: Fix = decision.link ?? { id: 'molecules', label: copy('plan.decision.salts.go'), kind: 'navigate', to: 'molecules' };
  return (
    <section className={cn('min-w-0 space-y-3 rounded-2 border border-line-2 bg-surface-1 p-4', className)} data-decision-card={decision.id} data-kind={decision.kind} aria-labelledby={`${uid}-question`}>
      <h3 id={`${uid}-question`} className="text-md font-[600] text-ink">
        <span className="mr-2 inline-flex align-middle">
          <StatusPill kind="decision" />
        </span>
        {decision.question}
      </h3>
      <p className="text-sm text-ink-2">{copy('plan.decision.affects', { count: decision.affects.ligands, n: formatCount(decision.affects.ligands) })}</p>
      <p className="text-sm text-ink">{copy('plan.decision.salts.where')}</p>
      {shown.length > 0 ? (
        <p className="text-sm text-ink-2" data-salts-entries="">
          {more > 0 ? copy('plan.decision.salts.entries_more', { names: shown.join(', '), count: more }) : copy('plan.decision.salts.entries', { names: shown.join(', ') })}
        </p>
      ) : null}
      <Button variant="primary" onClick={() => runFix(link)}>
        {link.label}
      </Button>
    </section>
  );
}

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
  // An option the server will not take is never the chosen one, whatever put its id here (an answer given before it became unavailable, being changed).
  const option = decision.options.find((o) => o.id === chosen && !cannotBeChosen(o)) ?? null;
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

  if (decision.kind === 'salts') return <SaltsCard decision={decision} className={className} />;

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
        {/* A Decision about the protein, an engine or the screen as a whole (a cofactor, an alignment, a box) names no molecules: the server says 0, and "Affects 0 molecules" read as "does not matter" */}
        {decision.affects.ligands > 0 ? copy('plan.decision.affects', { count: decision.affects.ligands, n: formatCount(decision.affects.ligands) }) : copy('plan.decision.affects_screen')}
        {affectsEngines ? ` · ${affectsEngines}` : ''}
        {names && names.length > 0 ? ` · ${names.join(', ')}` : ''}
      </p>
      <div className="grid gap-2">
        {decision.options.map((o) => {
          const id = `${name}-${o.id}`;
          const unavailable = cannotBeChosen(o);
          const whyId = unavailable ? `${id}-why` : undefined;
          const checked = !unavailable && chosen === o.id;
          return (
            <div key={o.id} className={cn('flex items-start gap-3 rounded-2 border bg-surface-1 p-3', unavailable ? 'border-line' : 'hover:bg-hover', checked ? 'border-ink bg-surface-2' : !unavailable && 'border-line-2')} data-option={o.id} data-unavailable={unavailable ? '' : undefined}>
              <div className="min-w-0 flex-1">
                <label htmlFor={id} className={cn('flex min-w-0 items-start gap-3', unavailable ? 'cursor-not-allowed' : 'cursor-pointer')}>
                  <input
                    id={id}
                    type="radio"
                    name={name}
                    value={o.id}
                    checked={checked}
                    disabled={unavailable}
                    aria-describedby={whyId}
                    onChange={() => setChosen(o.id)}
                    className="mt-1 h-5 w-5 shrink-0 accent-[var(--ink-1)]"
                  />
                  <span className={cn('min-w-0 flex-1 font-[500]', unavailable ? 'text-ink-disabled' : 'text-ink')}>
                    {o.label}
                    {o.recommended ? <Tag className="ml-2">{copy('plan.decision.recommended')}</Tag> : null}
                    {o.needs_ack ? <Tag className="ml-2">{copy('plan.decision.needs_ack')}</Tag> : null}
                    <span className={cn('block text-sm font-[400]', unavailable ? 'text-ink-disabled' : 'text-ink-2')}>{o.consequence}</span>
                  </span>
                </label>
                {unavailable ? <WhyNot id={`${id}-why`} reason={o.why_not || copy('plan.decision.option_unavailable')} className="ml-8 mt-1" /> : null}
              </div>
              {o.recommended && !o.needs_ack && !unavailable ? (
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
