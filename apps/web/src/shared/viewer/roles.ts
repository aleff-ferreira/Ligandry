// The audit's bond roles, as counts and as a key (UX_SPEC 5.10). Types and arithmetic only, so the always-loaded viewer shell can
// import it without pulling the renderer's palette in; the shapes each role is drawn as are in `roleshapes.ts`.
import type { RoleBond } from './types';

/** Whether a role is the one the person asked for (`reason: user`): frozen, with a dot. */
export const isYours = (role: Pick<RoleBond, 'state' | 'reason'>): boolean => role.state === 'frozen' && role.reason === 'user';

/** What is drawn, as words and counts (the text twin): how many bonds of each role. */
export interface RoleCounts {
  free: number;
  frozen: number;
  user: number;
  cut: number;
}

export function countRoles(bonds: readonly Pick<RoleBond, 'state' | 'reason'>[]): RoleCounts {
  const counts: RoleCounts = { free: 0, frozen: 0, user: 0, cut: 0 };
  for (const bond of bonds) {
    if (bond.state === 'free') counts.free += 1;
    else if (bond.state === 'cut') counts.cut += 1;
    else if (isYours(bond)) counts.user += 1;
    else counts.frozen += 1;
  }
  return counts;
}

const STATE_CODE: Record<RoleBond['state'], string> = { free: 'f', frozen: 'h', cut: 'c' };

/** A short string that changes when the roles change, so a pose is rebuilt for new roles and never for the same ones. */
export const rolesKey = (roles: { atoms: number; bonds: readonly RoleBond[] } | null | undefined): string =>
  roles ? `${roles.atoms}|${roles.bonds.map((b) => `${b.a}-${b.b}${STATE_CODE[b.state]}${b.reason === 'user' ? 'u' : ''}`).join(',')}` : '';
