// The word a control carries in the results grid and on a molecule's page.
//
// The server answers `binder` or `nonbinder` (API_CONTRACT 8.10; the older fake API spelled the second `non_binder`). Before the MMP-1
// audit of 26 November 2026 it answered `binder` for every flagged molecule, because the plan lists control names without their roles, so a
// molecule the person had said does not bind read "Control: binder" and was the control the hit rule measured against.
//
// It lives with the other words of the design system (`statusWord`, `evidenceLabel`), not in shared/lib: shared/lib sits below the message
// catalogue and may not import it (UX_SPEC 10.4; the layering rule saw this file only once it could resolve imports, F304).
import { copy } from '../messages';

/** "binder" or "non-binder" in words. Any other value is shown as the server wrote it, never quietly called a binder. */
export function controlKindWord(kind: string): string {
  if (kind === 'binder') return copy('ui.results_page.control_kind.binder');
  if (kind === 'nonbinder' || kind === 'non_binder') return copy('ui.results_page.control_kind.nonbinder');
  return kind;
}
