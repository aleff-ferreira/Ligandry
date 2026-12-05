// Reason codes in words (UX_SPEC 5.3). The server names the reason and, where one exists, the option that changes it
// (`overridable`); this module only finds the catalogue text. Nothing here decides whether a bond may change.
import { MINUS, formatCount, formatDecimal } from '../lib';
import { copy, copyCode, hasCopy } from '../messages';
import type { AuditBond, BondState } from './types';

export function stateWord(state: BondState): string {
  switch (state) {
    case 'free':
      return copy('flex.state.free');
    case 'frozen':
      return copy('flex.state.frozen');
    case 'cut':
      return copy('flex.state.cut');
  }
}

/** The title of a bond's reason (`Amide`, `Free bond`, `Cut bond`). An unknown code is said, never hidden. */
export function reasonTitle(bond: Pick<AuditBond, 'reason' | 'sub'>): string {
  if (bond.reason === 'macro_rigid') {
    if (bond.sub === 'rigid_macrocycles') return copy('flex.reason.macro_rigid.title_by_you');
    if (bond.sub === 'too_large') return copy('flex.reason.macro_rigid.title_too_large');
  }
  const id = `flex.reason.${bond.reason}.title`;
  return hasCopy(id) ? copyCode('flex', `reason.${bond.reason}`, 'title') : copy('flex.reason.unknown.title');
}

/** The explanation of a bond's reason, final copy of 5.3. `perBond` is the audit's kcal/mol per free bond. */
export function reasonText(bond: Pick<AuditBond, 'reason' | 'sub'>, perBond?: number | null): string {
  if (bond.reason === 'macro_rigid') {
    const sub = bond.sub ?? 'no_cc_bond';
    return copyCode('flex', 'reason.macro_rigid', sub);
  }
  if (bond.reason === 'polar_h') {
    return copyCode('flex', 'reason.polar_h', 'text', { per_bond: perBond === null || perBond === undefined ? '' : formatDecimal(perBond, 4) });
  }
  if (bond.reason === 'user') return copy('flex.reason.user.text_short');
  const id = `flex.reason.${bond.reason}.text`;
  return hasCopy(id) ? copyCode('flex', `reason.${bond.reason}`, 'text') : copy('flex.reason.unknown.text', { code: bond.reason });
}

/** A few words for a dense cell (`amide`, `end bond`). */
export function reasonShort(code: string): string {
  const id = `flex.reason.${code}.short`;
  return hasCopy(id) ? copyCode('flex', `reason.${code}`, 'short') : code;
}

/** `amides=flexible` -> the catalogue key `flex.remedy.amides_flexible`; null when this version has no words for it. */
export function remedyId(token: string): string | null {
  const key = token.replace('=', '_');
  const id = `flex.remedy.${key}`;
  return hasCopy(id) ? id : null;
}

export function remedyLabel(token: string): string | null {
  const id = remedyId(token);
  if (!id) return null;
  return copyCode('flex', 'remedy', id.slice('flex.remedy.'.length));
}

/** The sign goes in front of a magnitude only where a digit remains in it: -0.4 as a count is 0, not −0, and -0.04 at one decimal is 0.0. */
function withSign(value: number, magnitude: string): string {
  if (!Number.isFinite(value) || /^0(?:\.0+)?$/.test(magnitude)) return magnitude;
  return `${value > 0 ? '+' : MINUS}${magnitude}`;
}

/** A signed count: `+8`, `−5`, `0` (U+2212 for the minus, 0.6). */
export function signed(value: number): string {
  return withSign(value, formatCount(Math.abs(value)));
}

/** A signed decimal: `+2.4`, `−1.2` (U+2212 for the minus, 0.6). */
export function signedDecimal(value: number, decimals: number): string {
  return withSign(value, formatDecimal(Math.abs(value), decimals));
}

/** `amides=flexible` -> `{option: 'amides', value: 'flexible'}`; a bare token (`ring_opening`) is `true`. */
export function parseOverride(token: string): { option: string; value: string | boolean } {
  const at = token.indexOf('=');
  if (at < 0) return { option: token, value: true };
  const value = token.slice(at + 1);
  return { option: token.slice(0, at), value: value === 'true' ? true : value === 'false' ? false : value };
}
