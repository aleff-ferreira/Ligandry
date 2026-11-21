// A number field that checks what is typed against its schema at once (UX_SPEC 4.8) and keeps the value the draft holds until the typed one
// passes: out of range, not whole, off the step. The message and the fixes are for the field; the same message goes to the step's error
// summary (`useReportFieldError`), which also blocks Continue. Used by every number field of the wizard that has bounds, so the behaviour is one.
import { useState } from 'react';
import { copy } from '../messages';
import { useReportFieldError, type FieldFix } from '../ui';
import type { FormField } from './schema';
import { checkNumber, showNumber, type NumberCheck } from './validate';

/** A field description for a control that is not generated from a schema (the grid spacing, the padding): only what the check needs. */
export function rangeField(args: { label: string; unit?: string | null; type?: 'integer' | 'number'; minimum?: number | null; maximum?: number | null; multipleOf?: number | null; exclusiveMinimum?: boolean }): FormField {
  return {
    key: args.label,
    type: args.type ?? 'number',
    options: null,
    schemaDefault: undefined,
    minimum: args.minimum ?? null,
    maximum: args.maximum ?? null,
    multipleOf: args.multipleOf ?? null,
    exclusiveMinimum: args.exclusiveMinimum ?? false,
    annotated: true,
    label: args.label,
    help: '',
    unit: args.unit ?? null,
    level: 'basic',
    group: '',
    recommended: null,
    engineDefault: undefined,
    requires: [],
    visibleIf: null,
    warnings: [],
    costHint: null,
    honoured: true,
    kind: 'number',
  };
}

export interface CheckedNumber {
  /** The message to print under the control (`error` of NumberField), or undefined. */
  error: string | undefined;
  /** The fixes as buttons: the values that would pass, and the last good value. */
  fixes: FieldFix[];
  /** Changes when a fix or a restore settles the field: give it to the control as `key` so its text is read from the value again. */
  nonce: number;
  /** The control's `onChange`: a value that passes goes on, one that does not waits here with its message. */
  commit: (value: number | null) => void;
  /** Drops what was typed and reads the text from the value again (a Reset does this). */
  settle: () => void;
}

export function useCheckedNumber(field: FormField, fieldId: string, onValid: (value: number | null) => void, lastValid: number | null): CheckedNumber {
  const [typed, setTyped] = useState<NumberCheck | null>(null);
  const [nonce, setNonce] = useState(0);
  const settle = () => {
    setTyped(null);
    setNonce((n) => n + 1);
  };
  const commit = (value: number | null) => {
    if (value !== null) {
      const check = checkNumber(field, value);
      if (check) {
        setTyped(check);
        return;
      }
    }
    setTyped(null);
    onValid(value);
  };
  useReportFieldError(typed ? { id: fieldId, label: field.label, message: typed.message, fieldId } : null);
  const fixes: FieldFix[] = typed
    ? [
        ...typed.fixes.map((f) => ({
          label: f.label,
          onClick: () => {
            settle();
            onValid(f.value);
          },
        })),
        ...(lastValid !== null ? [{ label: copy('ui.setting.restore', { value: showNumber(field, lastValid) }), onClick: settle }] : []),
      ]
    : [];
  return { error: typed?.message, fixes, nonce, commit, settle };
}
