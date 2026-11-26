// The word a control carries in the results grid and on a molecule's page.
//
// The server answers `binder` or `nonbinder` (API_CONTRACT 8.10; the older fake API spelled the second `non_binder`). Before the MMP-1
// audit of 26 November 2026 it answered `binder` for every flagged molecule, because the plan lists control names without their roles, so a
// molecule the person had said does not bind read "Control: binder" and was the control the hit rule measured against.
import { copy } from '../messages';

/** "binder" or "non-binder" in words. Any other value is shown as the server wrote it, never quietly called a binder. */
export function controlKindWord(kind: string): string {
  if (kind === 'binder') return copy('ui.results_page.control_kind.binder');
  if (kind === 'nonbinder' || kind === 'non_binder') return copy('ui.results_page.control_kind.nonbinder');
  return kind;
}
