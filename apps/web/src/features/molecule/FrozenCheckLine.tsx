// The measured verification of the frozen bonds on the pose shown (UX_SPEC 5.10, I11): one chip, shape and words together (L12), with what
// moved and how it was measured beneath. It sits under the viewer and is separate from the `Free and frozen bonds` overlay on purpose:
// the overlay draws the audit's plan, this line says what the engine did with it.
import { StatusPill } from '../../shared/ui';
import { copy } from '../../shared/messages';
import type { FrozenCheckView } from './frozenCheck';

export function FrozenCheckLine({ view }: { view: FrozenCheckView }) {
  return (
    <section
      className="space-y-1 rounded-2 border border-line bg-surface-2 px-3 py-2"
      aria-label={copy('ui.viewer.frozen_label')}
      data-frozen-check={view.state}
    >
      <StatusPill kind={view.kind} word={view.headline} />
      {view.details.map((line) => (
        <p key={line} className="text-xs text-ink-2">
          {line}
        </p>
      ))}
    </section>
  );
}
