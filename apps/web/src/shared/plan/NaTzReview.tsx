// The AutoDock4Zn NA-TZ retype, reviewed where the engines are set up (API_CONTRACT 5.9a, UX_SPEC 4.4). When supplied maps carry TZ pseudo-atoms and a molecule has atoms
// typed NA, the Plan carries `plan.na_tz`: every such atom with what it is, whether the recommended rule would retype it, and what the draft's answer resolved to.
// This panel shows that list and the answer, offers the notice's own fixes (the rule, one molecule) and takes the answer back, so a retype is not chosen
// from one line without seeing the atoms, and is not stuck once chosen. It decides nothing: the atoms and the rule are the server's (L2, L11), the answer is the person's.
import { useId } from 'react';
import type { Draft, Fix, Notice, Plan } from '../api';
import { formatCount, formatHash } from '../lib';
import { copy } from '../messages';
import { Button, StatusPill, Tag, cn } from '../ui';
import { Disclosure } from './Disclosure';
import { planField } from './model';
import { retypeState, retypeText } from './natz';
import { NoticeRow } from './NoticeRow';

type NaTzDoc = NonNullable<Plan['na_tz']>;
type NaTzAtom = NonNullable<NaTzDoc['molecules']>[number]['atoms'][number];

export interface NaTzReviewProps {
  plan: Plan | null | undefined;
  draft: Draft | null | undefined;
  /** Applies a fix of the notice (`Retype 2 tertiary-amine and sulfonamide nitrogens ... to N`, `Retype atom 25 of x to N`): the host edits the draft. */
  onFix: (fix: Fix) => void;
  /** Takes the answer back, the rule and the atoms. */
  onUndo: () => void;
  className?: string;
}

const noticeOf = (plan: Plan, code: string): Notice | undefined => (plan.notices ?? []).find((n) => n.code === code);

function AtomRow({ atom }: { atom: NaTzAtom }) {
  const bonds = (atom.neighbours ?? []).join(', ');
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" data-na-atom={atom.serial} data-na-kind={atom.kind}>
      <span className="font-[500] text-ink">{copy('plan.na_tz.atom', { label: atom.label, serial: atom.serial })}</span>
      {bonds ? <span className="mono text-xs text-ink-3">{copy('plan.na_tz.atom_bonds', { neighbours: bonds })}</span> : null}
      <Tag>{atom.recommended ? copy('plan.na_tz.atom_rule') : copy('plan.na_tz.atom_left')}</Tag>
      <Tag tone={atom.retype ? 'strong' : 'neutral'}>{atom.retype ? copy('plan.na_tz.atom_retyped') : copy('plan.na_tz.atom_typed')}</Tag>
    </li>
  );
}

export function NaTzReview({ plan, draft, onFix, onUndo, className }: NaTzReviewProps) {
  const headingId = useId();
  const na = plan?.na_tz;
  if (!plan || !na) return null;
  const state = retypeState(plan, draft);
  const open = noticeOf(plan, 'ADG-NA-TZ');
  const retyped = noticeOf(plan, 'ADG-NA-TZ-RETYPED');
  const molecules = na.molecules ?? [];
  const shown = molecules.length;
  const answerLine = state.atoms > 0 ? (state.rule === 'recommended' ? copy('plan.na_tz.answer_rule') : copy('plan.na_tz.answer_chosen', { count: state.molecules, n: formatCount(state.molecules) })) : state.answered ? copy('plan.na_tz.answer_waiting') : null;
  const sealed = na.retype?.sha256 ? copy('plan.na_tz.sealed', { hash: formatHash(na.retype.sha256, 12) }) : null;

  return (
    <section aria-labelledby={headingId} className={cn('space-y-3 rounded-2 border border-line-2 bg-surface-1 p-4', className)} data-na-tz="" {...planField('engines', 'natz')}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-md font-[600] text-ink">
          {copy('plan.na_tz.title')}
        </h3>
        <StatusPill kind={state.atoms > 0 ? 'done' : 'info'} word={retypeText(state)} />
      </header>

      {open || retyped ? (
        <ul className="space-y-2" data-na-notices="">
          {open ? <NoticeRow notice={open} onFix={onFix} /> : null}
          {retyped ? <NoticeRow notice={retyped} /> : null}
        </ul>
      ) : null}

      {molecules.length > 0 ? (
        // Open: the person reads the atoms before answering, and after (the tags say which are retyped). A long list scrolls inside its own region.
        <Disclosure summary={copy('plan.na_tz.atoms_summary', { atoms: formatCount(na.atoms), molecules: formatCount(na.with_na) })} open id="na-tz-atoms">
          <div role="region" aria-label={copy('plan.na_tz.atoms_summary', { atoms: formatCount(na.atoms), molecules: formatCount(na.with_na) })} tabIndex={0} className="max-h-80 overflow-auto">
            <ul className="space-y-3" data-na-molecules="">
              {molecules.map((m) => (
                <li key={m.ligand} className="space-y-1" data-na-molecule={m.ligand}>
                  <p className="mono text-sm font-[500] text-ink">{m.ligand}</p>
                  <ul aria-label={copy('plan.na_tz.molecule_atoms', { ligand: m.ligand })} className="space-y-1 pl-3">
                    {m.atoms.map((a) => (
                      <AtomRow key={a.serial} atom={a} />
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
          {na.truncated ? <p className="text-xs text-ink-3">{copy('plan.na_tz.truncated', { shown: formatCount(shown), total: formatCount(na.with_na) })}</p> : null}
        </Disclosure>
      ) : null}

      <div className="space-y-2">
        <div role="status" className="space-y-1" data-na-answer="">
          {answerLine ? <p className="text-sm text-ink-2">{answerLine}</p> : null}
          {sealed ? <p className="text-xs text-ink-3">{sealed}</p> : null}
        </div>
        {state.answered ? (
          <Button size="sm" onClick={onUndo} title={copy('plan.na_tz.undo_what')} data-na-undo="">
            {copy('plan.na_tz.undo')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
