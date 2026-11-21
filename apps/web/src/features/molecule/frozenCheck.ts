// What the molecule page says about the measured frozen-bond check of the pose it shows (UX_SPEC 5.10, I11; API_CONTRACT 9.2
// `frozen_check`). The server measures, the page only words the answer: a check that measured nothing never reads as verified, and a
// frozen bond that moved is said first, with the number.
import type { FrozenCheck } from '../../shared/api';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import type { StateKind } from '../../shared/ui';

export interface FrozenCheckView {
  /** `failed`: the pose's metadata could not be loaded, so there is no answer to word. */
  state: FrozenCheck['state'] | 'failed';
  kind: Extract<StateKind, 'ok' | 'invalid' | 'not_available'>;
  /** The chip: shape and these words, always together. */
  headline: string;
  /** Sentences under it: what moved, what turned, how it was measured, or why nothing was measured. */
  details: string[];
}

const degrees = (value: number | null | undefined): string => formatDecimal(value ?? 0, 1);

/** `pending`: the metadata is still on its way (nothing is shown, so nothing can be misread); `check`: absent when the request failed. */
export function frozenCheckView(pending: boolean, check: FrozenCheck | null | undefined): FrozenCheckView | null {
  if (pending) return null;
  if (!check) {
    return { state: 'failed', kind: 'not_available', headline: copy('ui.viewer.frozen_not_measured'), details: [copy('ui.viewer.frozen_failed')] };
  }
  if (check.state === 'not_measured') {
    return { state: 'not_measured', kind: 'not_available', headline: copy('ui.viewer.frozen_not_measured'), details: check.reason ? [check.reason] : [] };
  }
  const details: string[] = [];
  const worst = check.worst?.dihedral_change_deg ?? check.max_change_deg;
  if (check.state === 'violated') {
    details.push(copy('ui.viewer.frozen_violated_note', { count: check.moved_frozen }));
  }
  if (check.free.checked > 0) {
    details.push(
      copy('ui.viewer.frozen_free', {
        turned: formatCount(check.free.turned),
        count: check.free.checked,
        max: degrees(check.free.max_change_deg),
      }),
    );
  }
  details.push(copy('ui.viewer.frozen_how', { limit: formatDecimal(check.tolerance_deg, 0), count: check.tolerance_deg }));
  return check.state === 'violated'
    ? { state: 'violated', kind: 'invalid', headline: copy('ui.viewer.frozen_violated', { max: degrees(worst) }), details }
    : { state: 'verified', kind: 'ok', headline: copy('ui.viewer.frozen_verified', { max: degrees(check.max_change_deg) }), details };
}
