// A button label longer than the window may wrap (UX_SPEC 9.2: at 360 px nothing scrolls sideways). The design system's
// Button never wraps (`whitespace-nowrap`), which is right for a short label and pushes a long one such as "Show details
// (live log, command, copy, save)" past the edge of a phone. The screens of Setup, Engines and Doctor put this on their
// root, so the buttons of the state cards and system components inherit it. The selector names `Button` only (it carries a
// `data-variant`), so a checkbox or a radio keeps its size.
export const WRAP_LABELS = '[&_button[data-variant]]:h-auto [&_button[data-variant]]:whitespace-normal [&_button[data-variant]]:py-1.5 [&_button[data-variant]]:text-left';
