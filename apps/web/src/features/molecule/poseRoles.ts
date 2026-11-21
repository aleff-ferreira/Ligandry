// What the molecule page tells the viewer about the audit's bond roles on the pose it shows (UX_SPEC 5.10): the roles themselves,
// as the server placed them on the pose's own atoms (API_CONTRACT 9.2 `bond_roles`), and whether the control can be used, or why
// not, in the server's own words. The page decides nothing about chemistry: it only maps the answer onto the viewer's props.
import type { BondRoles } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import type { MovedBondsInput, PoseRolesInput } from '../../shared/viewer';

export interface PoseRolesForViewer {
  roles: PoseRolesInput | null;
  movedBonds: MovedBondsInput;
}

/** `pending`: the pose's metadata is still on its way; `roles`: its `bond_roles`, absent when the request failed. */
export function poseRolesForViewer(pending: boolean, roles: BondRoles | null | undefined): PoseRolesForViewer {
  if (pending) return { roles: null, movedBonds: { state: 'unavailable', reason: copy('ui.viewer.roles_loading') } };
  if (!roles) return { roles: null, movedBonds: { state: 'unavailable', reason: copy('ui.viewer.roles_failed') } };
  if (!roles.available || typeof roles.atoms !== 'number') {
    return { roles: null, movedBonds: { state: 'unavailable', reason: roles.reason ?? copy('ui.viewer.roles_failed') } };
  }
  const placed: PoseRolesInput = { atoms: roles.atoms, bonds: roles.bonds };
  if (roles.bonds.length > 0) return { roles: placed, movedBonds: { state: 'available', ambiguous: roles.ambiguous } };
  // Placed, and nothing to mark: a molecule nothing in which can twist, or one whose every candidate bond has an identical twin of
  // another role. Say which; never leave a control that looks like it is still loading.
  const reason = roles.ambiguous > 0 ? copy('ui.viewer.roles_ambiguous', { count: formatCount(roles.ambiguous), n: roles.ambiguous }) : copy('ui.viewer.roles_none');
  return { roles: placed, movedBonds: { state: 'unavailable', reason } };
}
