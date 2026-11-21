// The page's mapping of a pose's `bond_roles` onto the viewer: every answer of the server has a control state with words.
import { describe, expect, it } from 'vitest';
import type { BondRoles } from '../../shared/api';
import { poseRolesForViewer } from './poseRoles';

const available = (extra: Partial<BondRoles> = {}): BondRoles => ({
  available: true,
  measured: false,
  basis: 'audit',
  reason: null,
  code: null,
  atoms: 21,
  bonds: [{ a: 0, b: 4, state: 'free', reason: 'skeleton' }],
  ambiguous: 0,
  unmarked: 15,
  hydrogens: true,
  ...extra,
});

describe('poseRolesForViewer', () => {
  it('says it is looking while the pose metadata is on its way', () => {
    const out = poseRolesForViewer(true, undefined);
    expect(out.roles).toBeNull();
    expect(out.movedBonds).toEqual({ state: 'unavailable', reason: 'Looking up which bonds the audit left free.' });
  });

  it('says the lookup failed, with where to read the bonds, when there is no answer', () => {
    const out = poseRolesForViewer(false, null);
    expect(out.movedBonds).toEqual({ state: 'unavailable', reason: expect.stringContaining('could not be loaded') });
    expect(out.movedBonds.state === 'unavailable' && out.movedBonds.reason).toContain('The Flexibility audit tab lists every bond.');
  });

  it('hands the roles over, and enables the control, when the server placed bonds', () => {
    const out = poseRolesForViewer(false, available({ ambiguous: 2 }));
    expect(out.roles).toEqual({ atoms: 21, bonds: [{ a: 0, b: 4, state: 'free', reason: 'skeleton' }] });
    expect(out.movedBonds).toEqual({ state: 'available', ambiguous: 2 });
  });

  it("gives the server's own reason when it cannot place them, and no roles", () => {
    const out = poseRolesForViewer(false, available({ available: false, code: 'ENGINE_CHOSE', reason: 'GNINA chose its own turning bonds.', bonds: [], atoms: null }));
    expect(out.roles).toBeNull();
    expect(out.movedBonds).toEqual({ state: 'unavailable', reason: 'GNINA chose its own turning bonds.' });
  });

  it('says nothing can twist when the molecule has no bond to mark, never that it is still loading', () => {
    const out = poseRolesForViewer(false, available({ bonds: [] }));
    expect(out.movedBonds).toEqual({ state: 'unavailable', reason: 'Nothing in this molecule can twist, so there is no bond to mark.' });
  });

  it('says how many bonds could not be told from an identical one when that is all that is left out', () => {
    const out = poseRolesForViewer(false, available({ bonds: [], ambiguous: 2 }));
    expect(out.movedBonds).toEqual({ state: 'unavailable', reason: '2 bonds could not be told from identical ones, so they are not marked.' });
    expect(poseRolesForViewer(false, available({ bonds: [], ambiguous: 1 })).movedBonds).toEqual({ state: 'unavailable', reason: '1 bond could not be told from an identical one, so it is not marked.' });
  });
});
