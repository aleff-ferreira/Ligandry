// One installer state, rendered from the catalogue by its stable id (UX_SPEC 3.7): `install.S05.title` and
// `install.S05.body`, a shape plus a word for its severity, and the buttons that name their consequence. The server's
// own sentence is only the fallback when the catalogue has no entry or a placeholder cannot be filled.
import { useId, type ReactNode } from 'react';
import type { Params } from '../messages';
import { StateGlyph, cn, isFilledMark, type StateKind } from '../ui';
import { installText } from './text';

export interface StateCardProps {
  /** `S05`, or an error code such as `E_BUILD_FAILED`; both have catalogue entries under `install.<id>`. */
  stateId: string;
  kind?: StateKind;
  params?: Params;
  fallbackTitle?: string | null;
  fallbackBody?: string | null;
  /** A state with a second wording (S33 when the lock is stale) names its fields: `install.S33.stale_title`. */
  titleField?: string;
  bodyField?: string;
  /** More lines under the body (a command, the verbatim output of a tool, a table). */
  children?: ReactNode;
  /** Buttons, each naming its consequence. */
  actions?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

export function StateCard({ stateId, kind = 'info', params, fallbackTitle, fallbackBody, titleField = 'title', bodyField = 'body', children, actions, headingLevel = 3, className }: StateCardProps) {
  const titleId = useId();
  const title = installText(stateId, titleField, params) ?? fallbackTitle ?? stateId;
  const body = installText(stateId, bodyField, params) ?? fallbackBody ?? null;
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  return (
    <section aria-labelledby={titleId} className={cn('rounded-2 border border-line-2 bg-surface-2 px-4 py-3', className)} data-state-id={stateId} data-state-kind={kind}>
      <div className="flex items-start gap-3">
        <span className="state-mark mt-1" data-filled={isFilledMark(kind) ? 'true' : 'false'}>
          <StateGlyph kind={kind} />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <Heading id={titleId} className="text-base font-[600] text-ink">
            {title}
          </Heading>
          {body ? <p className="text-sm text-ink-2">{body}</p> : null}
          {children}
          {actions ? <div className="flex flex-wrap items-center gap-2 pt-1">{actions}</div> : null}
        </div>
      </div>
    </section>
  );
}
