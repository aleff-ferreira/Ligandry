// A `Figure` that a keyboard can pass (WCAG 2.1.2). The shared `Figure` opens its provenance popover as soon as it gets the focus,
// and the popover then takes the focus away, so inside a dialog every Tab lands on the first number again and the person cannot
// leave it (traced in the drawer of NEW.FLEX). This one opens on hover, click, Enter and Space, like any button, and never from
// focus alone. Everything else is the shared `Figure`: the same value, state, unit and provenance basis.
import type { ComponentProps } from 'react';
import { Figure } from '../ui';

export function FocusSafeFigure(props: ComponentProps<typeof Figure>) {
  return (
    <span className="inline-flex max-w-full items-baseline" onFocusCapture={(event) => event.stopPropagation()}>
      <Figure {...props} />
    </span>
  );
}
