// The Sentence (UX_SPEC 2.8): a server-built list of clauses, each text plus slot parts. The page styles and links the
// slots; the words exist once, on the server. The underline carries the clause status and the accessible description
// repeats it in words: dotted = default, solid = chosen by you, wavy with a triangle = a Decision is open. Activating a
// slot scrolls to and focuses its control.
import { useId, type MouseEvent } from 'react';
import { copy } from '../messages';
import { cn } from '../ui';
import { sentenceText, stepHref, type SentenceToken, type StepId } from './model';

type Status = 'default' | 'chosen' | 'decision';
type SlotRef = NonNullable<SentenceToken['ref']>;

/** The words that repeat each underline in the accessible description (L12: never a mark alone). */
const STATUS_WORD: Record<Status, () => string> = {
  default: () => copy('plan.sentence.status.default'),
  chosen: () => copy('plan.sentence.status.chosen'),
  decision: () => copy('plan.sentence.status.decision'),
};

const UNDERLINE: Record<Status, string> = {
  default: 'underline decoration-dotted',
  chosen: 'underline decoration-solid',
  decision: 'underline decoration-wavy',
};

export interface SentenceProps {
  tokens: readonly SentenceToken[];
  /** The slots of these steps show `Updating`, and only they: never the whole page (2.8). */
  updating?: readonly StepId[];
  /** Called when a slot is activated. Without it the slot is an ordinary link to its step. */
  onSlot?: (ref: SlotRef) => void;
  className?: string;
  /** Limit the height to this many lines (the sticky bar); the full text stays in the accessible name. */
  lines?: number;
}

function Triangle() {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true" focusable="false" className="ml-0.5 inline-block align-baseline">
      <path d="M8 1.5l7 12.5H1z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

export function Sentence({ tokens, updating = [], onSlot, className, lines }: SentenceProps) {
  const prefix = useId();
  const style = lines ? { display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' } : undefined;
  return (
    <p className={cn('max-w-none text-base text-ink', className)} data-sentence="" style={style}>
      {tokens.map((token, index) => {
        const ref = token.ref;
        if (!ref) return <span key={index}>{token.text}</span>;
        const status: Status = token.status ?? 'default';
        const busy = updating.includes(ref.step);
        const descId = `${prefix}-${index}`;
        const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
          if (!onSlot || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onSlot(ref);
        };
        return (
          <a
            key={index}
            href={`${stepHref(ref.step)}#${encodeURIComponent(ref.field)}`}
            onClick={onClick}
            aria-describedby={descId}
            aria-busy={busy || undefined}
            data-slot-status={status}
            data-slot-step={ref.step}
            data-slot-field={ref.field}
            className={cn('rounded-1 font-[500] text-ink decoration-[1.5px] underline-offset-[0.3em] hover:bg-hover', UNDERLINE[status], busy && 'skeleton inline-block align-baseline no-underline')}
          >
            <span aria-hidden={busy || undefined}>{token.text}</span>
            {status === 'decision' ? <Triangle /> : null}
            {busy ? <span className="sr-only">{copy('plan.updating.title')}</span> : null}
            <span id={descId} className="sr-only">
              {STATUS_WORD[status]()}
            </span>
          </a>
        );
      })}
    </p>
  );
}

/** The sentence as plain text, for the accessible label of the bar and for copying. */
export { sentenceText };
