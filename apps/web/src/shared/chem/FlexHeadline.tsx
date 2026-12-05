// FlexHeadline (UX_SPEC 5.5, owner W7): the first thing read on NEW.FLEX and on Review, the server's own sentence. The
// clauses are text and slots (2.8): the page styles and links the slots, the copy exists once, on the server. Underline
// carries the clause status and the accessible text repeats it in words: dotted = default, solid = chosen by you, wavy with
// a triangle = a Decision is open. Zero rigid bodies and zero open decisions are said in words, never as a green tick.
// @copy-sections: plan.updating   (its one word of the plan domain; the molecule page loads shared/chem without the Plan)
import { copy } from '../messages';
import { RigidStamp, StateGlyph, cn } from '../ui';
import type { SentenceToken } from './types';

type Ref = NonNullable<SentenceToken['ref']>;

export interface FlexHeadlineProps {
  tokens: readonly SentenceToken[];
  /** Used when the server sent no tokens, and as the plain-text twin. */
  plain?: string;
  /** A slot with a `ref` is a button; this is what it does (scroll to and focus the control, or go to its step). */
  onSlot?: (ref: Ref) => void;
  /** The bordered RIGID BODY (your choice) stamp: text and icon, never colour alone (2.8). */
  stamp?: boolean;
  /** The protein sentences of the selected engines (`The protein is held rigid.`), as the server wrote them. */
  protein?: readonly string[];
  /** Where the starting shape comes from, from the plan's molecule block. */
  shape?: { kind: 'keep_file_3d' | 'rebuild_all'; seed: number } | null;
  /** A new Plan is being computed: the clause says `Updating` instead of showing a stale number as final (2.8). */
  updating?: boolean;
  className?: string;
}

const UNDERLINE: Record<string, string> = {
  default: 'underline decoration-dotted decoration-1 underline-offset-[0.25em]',
  chosen: 'underline decoration-solid decoration-1 underline-offset-[0.25em]',
  decision: 'underline decoration-wavy decoration-1 underline-offset-[0.25em]',
};

function statusWord(status: SentenceToken['status']): string | null {
  if (status === 'default') return copy('flex.headline.status.default');
  if (status === 'chosen') return copy('flex.headline.status.chosen');
  if (status === 'decision') return copy('flex.headline.status.decision');
  return null;
}

export function FlexHeadline({ tokens, plain, onSlot, stamp = false, protein = [], shape = null, updating = false, className }: FlexHeadlineProps) {
  const shapeText = !shape ? null : shape.kind === 'keep_file_3d' ? copy('flex.headline.start.keep_file_3d', { seed: shape.seed }) : copy('flex.headline.start.rebuild_all', { seed: shape.seed });
  const proteinText = protein.length > 0 ? Array.from(new Set(protein)).join(' ') : null;
  return (
    <section aria-label={copy('flex.headline.label')} aria-busy={updating || undefined} className={cn('space-y-2 panel p-5', className)} data-flex-headline="">
      <div className="flex flex-wrap items-start gap-3">
        <p className="min-w-0 flex-1 whitespace-pre-wrap text-md text-ink" data-headline-text="">
          {tokens.length === 0
            ? (plain ?? '')
            : tokens.map((token, i) => {
                const status = token.status ?? null;
                const style = status ? UNDERLINE[status] : '';
                const word = statusWord(status);
                const inner = (
                  <>
                    {status === 'decision' ? <StateGlyph kind="decision" size={16} className="mr-1 inline-block align-text-bottom" /> : null}
                    {token.text}
                    {word ? <span className="sr-only"> ({word})</span> : null}
                  </>
                );
                if (token.ref && onSlot) {
                  const ref = token.ref;
                  return (
                    <button key={i} type="button" className={cn('inline rounded-1 text-left text-ink hover:bg-hover', style)} onClick={() => onSlot(ref)} data-slot={`${ref.step}.${ref.field}`} data-status={status ?? undefined}>
                      {inner}
                    </button>
                  );
                }
                return (
                  <span key={i} className={style} data-status={status ?? undefined}>
                    {inner}
                  </span>
                );
              })}
        </p>
        {stamp ? <RigidStamp /> : null}
        {updating ? <span className="text-sm text-ink-2">{copy('plan.updating.title')}</span> : null}
      </div>
      {proteinText || shapeText ? (
        <p className="text-sm text-ink-2" data-headline-facts="">
          {proteinText ? (
            <span>
              <span className="font-[500] text-ink">{copy('flex.headline.protein')}</span>: {proteinText}
            </span>
          ) : null}
          {proteinText && shapeText ? ' ' : null}
          {shapeText ? (
            <span>
              <span className="font-[500] text-ink">{copy('flex.headline.start')}</span>: {shapeText}
            </span>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
