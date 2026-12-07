// The Decision inbox (UX_SPEC 2.8): the open Decisions of a Plan as cards, at most three expanded at a time; the rest are a
// counted list that opens one by one. Answered Decisions stay below as chips, with the time, and can be changed until Start.
import { useEffect, useState } from 'react';
import { formatCount } from '../lib';
import { copy } from '../messages';
import { cn } from '../ui';
import { DecisionCard } from './DecisionCard';
import type { Decision, DecisionOption } from './decisionTypes';
import { isOpen } from './model';

/** How many cards of the inbox are open at once (2.8). */
export const INBOX_EXPANDED = 3;

export interface DecisionInboxProps {
  decisions: readonly Decision[];
  /** See `DecisionCard`: an answer that is a request returns its promise. */
  onAnswer: (decision: Decision, option: DecisionOption) => void | Promise<unknown>;
  onAcknowledge?: (decision: Decision, option: DecisionOption) => void;
  engineName?: (id: string) => string;
  policiesHref?: string;
  /** Show the answered Decisions as chips under the open ones (the Review does; the frame's inbox does too). */
  showAnswered?: boolean;
  /** What to say when nothing is open. */
  emptyText?: string;
  className?: string;
}

export function DecisionInbox({ decisions, onAnswer, onAcknowledge, engineName, policiesHref, showAnswered = true, emptyText, className }: DecisionInboxProps) {
  const open = decisions.filter(isOpen);
  const answered = decisions.filter((d) => !isOpen(d) && d.answered_by);
  const [expanded, setExpanded] = useState<string[]>(() => open.slice(0, INBOX_EXPANDED).map((d) => d.id));

  // A Decision that appears later (the audit opened one) takes a free place; one that was answered leaves the list.
  const openKey = open.map((d) => d.id).join('|');
  useEffect(() => {
    setExpanded((current) => {
      const ids = new Set(open.map((d) => d.id));
      const kept = current.filter((id) => ids.has(id));
      for (const d of open) if (kept.length < INBOX_EXPANDED && !kept.includes(d.id)) kept.push(d.id);
      return kept.length === current.length && kept.every((id, i) => id === current[i]) ? current : kept;
    });
  }, [openKey]);

  const expand = (id: string) =>
    setExpanded((current) => {
      const next = [...current.filter((x) => x !== id), id];
      return next.slice(Math.max(0, next.length - INBOX_EXPANDED));
    });

  const hidden = open.filter((d) => !expanded.includes(d.id));

  return (
    <div className={cn('space-y-3', className)} data-decision-inbox="">
      {open.length === 0 ? <p className="text-ink-2">{emptyText ?? copy('plan.inbox.empty')}</p> : null}
      {open
        .filter((d) => expanded.includes(d.id))
        .map((d) => (
          <DecisionCard key={d.id} decision={d} onAnswer={onAnswer} onAcknowledge={onAcknowledge} engineName={engineName} policiesHref={policiesHref} />
        ))}
      {hidden.length > 0 ? (
        <div className="space-y-2" data-decision-more="">
          <p className="text-sm font-[500] text-ink-2">{copy('plan.inbox.more', { count: hidden.length, n: formatCount(hidden.length) })}</p>
          {hidden.map((d) => (
            <DecisionCard key={d.id} decision={d} onAnswer={onAnswer} collapsed onExpand={() => expand(d.id)} />
          ))}
        </div>
      ) : null}
      {showAnswered && answered.length > 0 ? (
        <div className="space-y-2" data-decision-answered="">
          <p className="text-sm font-[500] text-ink-2">{copy('plan.inbox.answered', { count: answered.length, n: formatCount(answered.length) })}</p>
          {answered.map((d) => (
            <DecisionCard key={d.id} decision={d} onAnswer={onAnswer} onAcknowledge={onAcknowledge} engineName={engineName} policiesHref={policiesHref} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Moves focus to the first open Decision of the page (L5: the blocked Start button leads here). */
export function focusFirstDecision(): boolean {
  if (typeof document === 'undefined') return false;
  const card = document.querySelector<HTMLElement>('[data-decision-card]:not([data-answered]):not([data-collapsed])');
  const target = card?.querySelector<HTMLElement>('input[type="radio"]') ?? document.querySelector<HTMLElement>('[data-decision-card] button');
  if (!target) return false;
  (card ?? target).scrollIntoView({ block: 'center', behavior: 'auto' });
  target.focus({ preventScroll: true });
  return true;
}
