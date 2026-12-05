// Which Decision a Keep or Remove on a cofactor or an ion answers (UX_SPEC 4.1, AC-NEW.TARGET-01).
import type { Decision } from '../../../shared/api';

/**
 * The Decision that asks about one hetero group: the one the receptor names while it is open, else `hetero_group:<resname>` (once it is answered the
 * receptor names none, and a second click still has to change that same answer). Found by id and by nothing looser: the id of sodium (`NA`) is a part of
 * the id of NAD, and every question the server writes holds the word "Keep", so a test of parts or of words answers another group's Decision.
 */
export function heteroDecisionFor(decisions: readonly Decision[], heteroKey: string, decisionId: string | null): Decision | undefined {
  return (decisionId ? decisions.find((d) => d.id === decisionId) : undefined) ?? decisions.find((d) => d.id === `hetero_group:${heteroKey}`);
}
