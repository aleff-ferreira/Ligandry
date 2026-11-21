// The instant checks of 4.8 ("Syntax and bounds (instant): client, from the JSON schema subset"): a typed number is compared with the
// property's own `type`, `minimum`, `maximum` and `multipleOf`, and the result says what is wrong in words and what would fix it. The
// browser never decides whether a configuration is valid (L11): this is only the part the schema states and a person can fix on the spot.
import { NBSP, formatDecimal, formatInteger } from '../lib';
import { copy } from '../messages';
import { decimalsFor, type FormField } from './schema';

export interface NumberFix {
  /** The value the button writes. */
  value: number;
  label: string;
}

export interface NumberCheck {
  message: string;
  fixes: NumberFix[];
}

const EPSILON = 1e-9;

/** A number as a person reads it: the decimals its own bounds carry, then its unit. */
export function showNumber(field: FormField, value: number): string {
  const text = Number.isInteger(value) && decimalsFor(field) === 0 ? formatInteger(value) : formatDecimal(value, Math.max(decimalsFor(field), Number.isInteger(value) ? 0 : 2));
  return field.unit ? `${text}${NBSP}${field.unit}` : text;
}

const fix = (field: FormField, value: number): NumberFix => ({ value, label: copy('ui.setting.fix_use', { value: showNumber(field, value) }) });

/** `null` when the typed value is fine (or empty); otherwise the message and the fixes, each a value that would pass. */
export function checkNumber(field: FormField, value: number | null): NumberCheck | null {
  if (value === null || !Number.isFinite(value)) return null;
  const { minimum, maximum, multipleOf } = field;
  if (field.exclusiveMinimum && minimum !== null && value <= minimum) {
    const above = field.multipleOf ? Math.round((minimum + field.multipleOf) * 1e6) / 1e6 : null;
    return { message: copy('ui.setting.too_low_exclusive', { label: field.label, min: showNumber(field, minimum) }), fixes: above !== null && (maximum === null || above <= maximum) ? [fix(field, above)] : [] };
  }
  if (minimum !== null && value < minimum) return { message: copy('ui.setting.too_low', { label: field.label, min: showNumber(field, minimum) }), fixes: [fix(field, minimum)] };
  if (maximum !== null && value > maximum) return { message: copy('ui.setting.too_high', { label: field.label, max: showNumber(field, maximum) }), fixes: [fix(field, maximum)] };
  if (field.type === 'integer' && !Number.isInteger(value)) {
    const near = Math.round(value);
    const inside = (n: number) => (minimum === null || n >= minimum) && (maximum === null || n <= maximum);
    return { message: copy('ui.setting.not_whole', { label: field.label }), fixes: inside(near) ? [fix(field, near)] : [] };
  }
  if (multipleOf !== null && multipleOf > 0) {
    const ratio = value / multipleOf;
    if (Math.abs(ratio - Math.round(ratio)) > EPSILON * Math.max(1, Math.abs(ratio))) {
      const near = Math.round(Math.round(ratio) * multipleOf * 1e6) / 1e6;
      const inside = (minimum === null || near >= minimum) && (maximum === null || near <= maximum);
      return { message: copy('ui.setting.not_multiple', { label: field.label, step: showNumber(field, multipleOf) }), fixes: inside ? [fix(field, near)] : [] };
    }
  }
  return null;
}
