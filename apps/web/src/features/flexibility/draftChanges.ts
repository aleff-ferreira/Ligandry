// The edits NEW.FLEX makes to the draft, as JSON merge patches (RFC 7396; `null` deletes a key, arrays replace). Pure
// functions: no React, no network, and no scientific rule. They carry the person's choice to the draft; whether a
// configuration is valid is the server's to say when it computes the Plan (L11). None of them writes the rigid mode: that
// belongs to RigidAcknowledgement alone (U3), so a patch built here can only keep or release bonds, never make a molecule rigid.
import type { Draft } from '../../shared/api';
import type { AuditBond, FlexAudit, FlexibilityOptionsPatch, FreezeRule } from '../../shared/chem';
import { deepEqual, type Plain } from '../../shared/plan';

type Mode = 'flexible' | 'custom' | 'rigid';
type Options = FlexibilityOptionsPatch;

const options = (draft: Pick<Draft, 'flexibility'> | null | undefined): Options => (draft?.flexibility ?? {}) as Options;

/** Changing a rule or freezing a bond makes the mode `custom` (5.4: it becomes active automatically); other modes stay as they are. */
const customFrom = (mode: Mode): Plain => (mode === 'flexible' ? { mode: 'custom' } : {});

const includesRule = (list: readonly FreezeRule[], rule: FreezeRule): boolean => list.some((r) => deepEqual(r, rule));

/** The named rule a class of the freeze assistant stands for, as the option that holds it. */
const NAMED_OPTION: Record<string, string> = { polar_h: 'polar_h_rotors', symmetric_tops: 'symmetric_tops', esters: 'esters' };

export function setOption(mode: Mode, option: string, value: unknown): Plain {
  return { flexibility: { [option]: value, ...(value === null ? {} : customFrom(mode)) } };
}

export function resetAll(): Plain {
  return { flexibility: null };
}

/** Back from a rigid-body choice, one click, until Start (5.4). */
export function switchBackToFlexible(): Plain {
  return { flexibility: { mode: 'flexible', ack: null } };
}

export function chooseCustom(): Plain {
  return { flexibility: { mode: 'custom' } };
}

export function gninaInput(on: boolean): Plain {
  return { flexibility: { gnina_input: on ? 'pdbqt' : null } };
}

export const pairRule = (audit: Pick<FlexAudit, 'ligand' | 'source'>, bond: Pick<AuditBond, 'a' | 'b'>): FreezeRule => ({ kind: 'pair', ligand: audit.ligand, a: bond.a, b: bond.b, input_sha: audit.source.input_sha });

/** The rules this molecule already carries as its own override. */
const ligandFreeze = (draft: Draft | null, ligand: string): FreezeRule[] => [...(options(draft).ligands?.[ligand]?.freeze ?? [])];

export function freezeBond(draft: Draft | null, mode: Mode, audit: Pick<FlexAudit, 'ligand' | 'source'>, bond: Pick<AuditBond, 'a' | 'b'>): Plain {
  const rule = pairRule(audit, bond);
  const current = ligandFreeze(draft, audit.ligand);
  if (includesRule(current, rule)) return {};
  return { flexibility: { ...customFrom(mode), ligands: { [audit.ligand]: { freeze: [...current, rule] } } } };
}

/** Lets a bond the person froze move again. Null when no rule of this molecule's own froze it (a rule for the set did). */
export function unfreezeBond(draft: Draft | null, audit: Pick<FlexAudit, 'ligand' | 'source'>, bond: Pick<AuditBond, 'a' | 'b'>): Plain | null {
  const current = ligandFreeze(draft, audit.ligand);
  const rest = current.filter((r) => !(r.kind === 'pair' && r.ligand === audit.ligand && ((r.a === bond.a && r.b === bond.b) || (r.a === bond.b && r.b === bond.a))));
  if (rest.length === current.length) return null;
  return { flexibility: { ligands: { [audit.ligand]: { freeze: rest } } } };
}

/** What the freeze assistant asked for: this molecule's own rules, or a rule for the whole set (a named class is an option). */
export function applyFreeze(draft: Draft | null, mode: Mode, ligand: string, rules: readonly FreezeRule[], scope: 'ligand' | 'set'): Plain {
  if (rules.length === 0) return {};
  if (scope === 'ligand') {
    const current = ligandFreeze(draft, ligand);
    const next = [...current];
    for (const rule of rules) if (!includesRule(next, rule)) next.push(rule);
    return { flexibility: { ...customFrom(mode), ligands: { [ligand]: { freeze: next } } } };
  }
  const flexibility: Plain = { ...customFrom(mode) };
  const top = [...(options(draft).freeze ?? [])];
  let addedTop = false;
  for (const rule of rules) {
    if (rule.kind === 'named') flexibility[NAMED_OPTION[rule.rule] ?? rule.rule] = 'frozen';
    else if (rule.kind === 'smarts' && !includesRule(top, rule)) {
      top.push(rule);
      addedTop = true;
    }
  }
  if (addedTop) flexibility.freeze = top;
  return { flexibility };
}

export function addPattern(draft: Draft | null, mode: Mode, rule: FreezeRule): Plain {
  const top = [...(options(draft).freeze ?? [])];
  if (includesRule(top, rule)) return {};
  return { flexibility: { ...customFrom(mode), freeze: [...top, rule] } };
}

/** Removes the n-th pattern of the set (counting patterns only, as the panel lists them). */
export function removePattern(draft: Draft | null, n: number): Plain {
  const top = options(draft).freeze ?? [];
  let seen = -1;
  const rest = top.filter((r) => {
    if (r.kind !== 'smarts') return true;
    seen += 1;
    return seen !== n;
  });
  return { flexibility: { freeze: rest } };
}
