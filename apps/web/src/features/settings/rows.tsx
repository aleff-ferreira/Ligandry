// The pattern of the settings pages (UX_SPEC 4.4, 7.4): every setting of the record has its default as the server states it (`GET /api/defaults`), says when
// its value differs, and resets with `PUT {section: {key: null}}` (RFC 7396: a `null` leaf is removed from the stored record, so the default applies again).
// A reset can be put back (`Restore {previous}`). While the defaults are not here a row says so and offers no Reset: it never guesses one (L2).
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, asAppError, keys, type SettingsDoc } from '../../shared/api';
import { rangeField, useCheckedNumber } from '../../shared/form';
import { copy } from '../../shared/messages';
import { composePatches, defaultText, isDefaultValue, recordReceptorEdit, restoreLabel, useDefaults, useReceptorEdits, type Plain } from '../../shared/plan';
import { Button, ErrorPanel, FieldFixes, NumberField, SettingMeta, TextField, type SettingMetaProps } from '../../shared/ui';

/** The settings document answers a PUT with itself; a LAN token comes back once, with the answer that turned LAN access on. */
export function useSettingsWriter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Record<string, unknown>) => {
      const r = await api.PUT('/api/settings', { body: patch as never });
      return r.data as (SettingsDoc & { lan_token?: string }) | undefined;
    },
    onSuccess: (data) => {
      if (data) queryClient.setQueryData(keys.settings(), data);
    },
  });
}

/**
 * A write the server refused or could not carry out. The controls always show what is stored, so a switch that was refused snaps back and, with no
 * message, looks like a click that did nothing. This says what happened, with the four parts of any error; the next write that works takes it away.
 */
export function SaveError({ error }: { error: unknown }) {
  return error ? <ErrorPanel className="mt-3" error={asAppError(error)} alert /> : null;
}

/** `network.mirrors.github` read from the document. */
export const getLeaf = (doc: unknown, leaf: string): unknown => leaf.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), doc);

/** The merge patch that sets one leaf (`null` removes it, so the default applies again). */
export const leafPatch = (leaf: string, value: unknown): Plain => leaf.split('.').reduceRight<unknown>((acc, k) => ({ [k]: acc }), value) as Plain;

export interface RowOptions {
  /** The words for a value that is a choice (`debug`, `info`). */
  optionLabel?: (value: string) => string;
  /** Replaces the default's text (an empty list of graphics cards means every one). */
  defaultLabel?: string;
  /** Runs after a Reset has been sent (the interface's own copy of a setting follows). */
  afterReset?: (defaultValue: unknown) => void;
}

export function useSettingRows(doc: SettingsDoc) {
  const defaults = useDefaults();
  const write = useSettingsWriter();
  const edits = useReceptorEdits('settings');
  // The settings that nothing in this version reads, with the server's sentence for each (`not_applied`, UX_SPEC 0.6). A server from before the list sent none: every control stays live.
  const unread: Record<string, string> = (doc as { not_applied?: Record<string, string> }).not_applied ?? {};
  /** The sentence that says why a setting's control is disabled, or `undefined` when something in this version reads it. */
  const notApplied = (leaf: string): string | undefined => unread[leaf];

  const meta = (leaf: string, label: string, options: RowOptions = {}): SettingMetaProps => {
    // A setting nothing reads has no default to compare, no Changed and no Reset: its control is disabled and says why, and no write is sent for it.
    if (notApplied(leaf)) return { changed: false, valueKey: getLeaf(doc, leaf) };
    const sd = defaults.setting(leaf);
    const current = getLeaf(doc, leaf);
    if (!sd) return { unavailableReason: defaults.whyNot('settings', leaf) ?? undefined, changed: false, valueKey: current, resetLabel: copy('ui.setting.reset_named', { label }) };
    const text = options.defaultLabel ?? defaultText(sd, options.optionLabel);
    const textOf = (v: unknown) => defaultText({ ...sd, value: v } as typeof sd, options.optionLabel);
    const last = edits.find((e) => e.key === leaf);
    return {
      defaultText: text,
      defaultWhy: sd.reason ?? undefined,
      defaultBasis: sd.basis ?? undefined,
      changed: !isDefaultValue(current, sd.value),
      valueKey: current,
      onReset: () => {
        const previous = current;
        write.mutate(leafPatch(leaf, null), {
          onSuccess: () => {
            recordReceptorEdit({ receptorId: 'settings', key: leaf, label, from: textOf(previous), to: text, restore: () => write.mutate(leafPatch(leaf, previous ?? null)) });
          },
        });
        options.afterReset?.(sd.value);
      },
      resetLabel: copy('ui.setting.reset_named', { label }),
      resetTo: copy('ui.setting.reset_to', { value: text }),
      restore: last ? { label: restoreLabel(last.from), onClick: last.restore } : undefined,
    };
  };

  /** The leaves of `leaves` whose value differs from the default, and the one request that resets them all. A setting nothing reads is neither counted nor written. */
  const summary = (leaves: readonly string[]) => {
    const changed = leaves.filter((leaf) => {
      const sd = defaults.setting(leaf);
      return !notApplied(leaf) && sd !== undefined && !isDefaultValue(getLeaf(doc, leaf), sd.value);
    });
    const patch = changed.reduce<Plain>((acc, leaf) => composePatches(acc, leafPatch(leaf, null)), {});
    return { changed, patch, reset: () => write.mutate(patch) };
  };

  return { defaults, write, meta, summary, notApplied };
}

/** `N settings differ from the defaults` and `Reset all`, at the top of a page; the words say so when the defaults are not here. */
export function SectionSummary({ count, onReset, unavailable }: { count: number; onReset: () => void; unavailable: string | null }) {
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-3 border-b border-line pb-3" data-settings-summary={count}>
      <p className="text-sm text-ink-2">{unavailable ?? (count > 0 ? copy('ui.settings.page.differs', { count }) : copy('ui.settings.page.all_default'))}</p>
      {count > 0 ? (
        <Button size="sm" onClick={onReset}>
          {copy('ui.settings.page.reset_all')}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A number setting that checks what is typed against the server's range and writes only a value that passes (the fix is a button beside it). With a `disabledReason` (a setting nothing reads,
 * UX_SPEC 0.6) the field and its steppers are disabled with the reason beside them, and nothing is written whatever reaches it.
 */
export function CheckedNumberSetting({ label, help, term, value, min, max, step, unit, onSave, id, disabledReason }: { label: string; help?: string; term?: string; value: number; min: number | null; max: number | null; step?: number | null; unit?: string; onSave: (value: number) => void; id: string; disabledReason?: string }) {
  const field = rangeField({ label, unit: unit ?? null, minimum: min, maximum: max, multipleOf: step ?? null, type: 'integer' });
  const checked = useCheckedNumber(field, id, (v) => v !== null && !disabledReason && onSave(v), value);
  return (
    <div className="space-y-1.5">
      <NumberField key={checked.nonce} id={id} label={label} help={help} term={term} value={value} min={min ?? undefined} max={max ?? undefined} step={step ?? 1} unit={unit} decimals={0} error={checked.error} onChange={checked.commit} disabledReason={disabledReason} />
      <FieldFixes fixes={checked.fixes} />
    </div>
  );
}

/** A text setting saved when the field loses focus; the parent re-keys it by the stored value, so a Reset or a Restore shows at once. */
export function SavedTextField({ label, value, onSave, mono = true }: { label: string; value: string; onSave: (value: string) => void; mono?: boolean }) {
  const [text, setText] = useState(value);
  return <TextField label={label} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onSave(text)} mono={mono} />;
}

/** A row that has no control of its own on the page (a value the page only shows): the default line, Reset and Restore alone. */
export function SettingMetaLine({ meta }: { meta: SettingMetaProps }) {
  return <SettingMeta {...meta} className="mt-1" />;
}
