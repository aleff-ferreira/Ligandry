// The Flags cell of a molecule row (UX_SPEC 4.3): the pre-check codes with what each one says, and the visible choice a salt or a
// mixture raises, `[Keep the largest] [Reject]`, never a silent cut (F043).
import type { LigandRow } from '../../../shared/api';
import { copy } from '../../../shared/messages';
import { Button, Popover, Tag } from '../../../shared/ui';
import { saltOf, type SaltChoice } from './model';

const SHOWN = 2;

/** The codes as chips in one button that opens every sentence the server wrote for them, so none is dropped and none is a bare code. */
export function PrecheckFlags({ row }: { row: LigandRow }) {
  const prechecks = row.prechecks ?? [];
  if (prechecks.length === 0) return null;
  const more = prechecks.length - SHOWN;
  return (
    <Popover
      label={copy('plan.molecules.flags.panel', { name: row.name })}
      trigger={
        <button
          type="button"
          className="flex min-w-0 shrink-0 items-center gap-1 rounded-1"
          aria-label={copy('plan.molecules.flags.open', { name: row.name, codes: prechecks.map((p) => p.code).join(', ') })}
          data-prechecks={row.name}
        >
          {prechecks.slice(0, SHOWN).map((p, i) => (
            <Tag key={`${p.code}:${p.engine ?? ''}:${i}`}>{p.code}</Tag>
          ))}
          {more > 0 ? <Tag>{`+${more}`}</Tag> : null}
        </button>
      }
    >
      <ul className="space-y-2" data-precheck-list="">
        {prechecks.map((p, i) => (
          <li key={`${p.code}:${p.engine ?? ''}:${i}`} className="space-y-0.5">
            <span className="mono text-xs font-[600] text-ink">{p.code}</span>
            <p className="text-sm text-ink-2">{p.text}</p>
          </li>
        ))}
      </ul>
    </Popover>
  );
}

export interface SaltChoiceProps {
  row: LigandRow;
  /** The molecule whose choice is being saved, if any (its buttons give way to a status). */
  busy: string | null;
  onChoose: (name: string, choice: SaltChoice) => void;
}

/** The two answers to the `SALT` pre-check; the one made is pressed, and either can be changed later. */
export function SaltChoiceButtons({ row, busy, onChoose }: SaltChoiceProps) {
  const salt = saltOf(row);
  if (!salt) return null;
  if (busy === row.name) {
    return (
      <span role="status" className="text-xs text-ink-2">
        {copy('plan.molecules.salt.saving')}
      </span>
    );
  }
  return (
    <span role="group" aria-label={copy('plan.molecules.salt.group', { name: row.name })} className="flex shrink-0 items-center gap-1" data-salt-choice={salt.choice ?? 'undecided'}>
      <Button
        size="sm"
        variant={salt.choice === 'largest' ? 'primary' : 'secondary'}
        pressed={salt.choice === 'largest'}
        aria-label={copy('plan.molecules.salt.largest_for', { name: row.name })}
        onClick={() => onChoose(row.name, 'largest')}
      >
        {copy('plan.molecules.salt.largest')}
      </Button>
      <Button
        size="sm"
        variant={salt.choice === 'reject' ? 'primary' : 'secondary'}
        pressed={salt.choice === 'reject'}
        aria-label={copy('plan.molecules.salt.reject_for', { name: row.name })}
        onClick={() => onChoose(row.name, 'reject')}
      >
        {copy('plan.molecules.salt.reject')}
      </Button>
    </span>
  );
}
