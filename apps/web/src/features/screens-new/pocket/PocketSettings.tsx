// The two settings of the box that have a default and a range (UX_SPEC 4.2): the padding around a picked molecule or residues, and the grid
// spacing. Each is the settings pattern of 4.4: its unit, its default as the server states it (`GET /api/defaults`), a Changed marker, Reset,
// Compare (what the default would cost, asked of the server), a check of what is typed against the server's range with the fix beside it, and an
// Undo-able edit of the draft. While the defaults are not here the row says so and offers no Reset: it never guesses one (L2).
import { rangeField, useCheckedNumber } from '../../../shared/form';
import { formatDecimal, NBSP } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { WhatIfCompare, defaultDecimals, defaultText, settingMeta, useDefaults, type PatchMeta } from '../../../shared/plan';
import type { SettingDefault } from '../../../shared/api';
import { FieldFixes, NumberField, SettingRow, Slider } from '../../../shared/ui';

type Edit = (value: number | null, meta: PatchMeta) => void;

const withUnit = (value: number, sd: SettingDefault | undefined, fallbackDecimals: number): string => `${formatDecimal(value, sd ? defaultDecimals(sd) : fallbackDecimals)}${sd?.unit ? `${NBSP}${sd.unit}` : ''}`;

/** What the row shows beside the control: the default with its source and the server's reason, or why there is none. */
function rowDefault(sd: SettingDefault | undefined, whyNot: string | null) {
  return sd
    ? { defaultText: defaultText(sd), defaultWhy: sd.reason ?? undefined, defaultBasis: sd.basis ?? undefined }
    : { unavailableReason: whyNot ?? undefined, defaultText: undefined as string | undefined, defaultWhy: undefined as string | undefined, defaultBasis: undefined as string | undefined };
}

export function PaddingSetting({ value, onEdit }: { value: number | null; onEdit: Edit }) {
  const defaults = useDefaults();
  const sd = defaults.draft('pocket.padding');
  const label = copy('plan.pocket.padding');
  const field = rangeField({ label, unit: sd?.unit ?? 'Å', minimum: sd?.minimum, maximum: sd?.maximum, multipleOf: sd?.step, exclusiveMinimum: sd?.exclusive_minimum });
  const decimals = sd ? defaultDecimals(sd) : 1;
  const text = (v: number | null) => (v === null ? copy('plan.settings.default_none') : withUnit(v, sd, 1));
  const meta = (to: number | null, reset = false) => settingMeta({ step: 'pocket', id: 'pocket:padding', label, from: text(value), to: text(to), reset });
  const checked = useCheckedNumber(field, 'pocket-padding', (v) => v !== null && onEdit(v, meta(v)), value);
  const def = typeof sd?.value === 'number' ? sd.value : null;
  const changed = sd !== undefined && value !== null && value !== sd.value;
  const row = rowDefault(sd, defaults.whyNot('draft', 'pocket.padding'));
  return (
    <SettingRow
      id="pocket:padding"
      {...row}
      changed={changed}
      valueKey={value}
      onReset={sd ? () => { checked.settle(); onEdit(def, meta(def, true)); } : undefined}
      resetLabel={copy('ui.setting.reset_named', { label })}
      resetTo={sd ? copy('ui.setting.reset_to', { value: text(def) }) : undefined}
      compareLabel={label}
      compare={sd ? <WhatIfCompare label={label} yoursText={text(value)} defaultText={text(def)} toDefault={{ pocket: { padding: sd.value } }} onUseDefault={() => onEdit(def, meta(def, true))} /> : undefined}
    >
      <NumberField
        key={checked.nonce}
        id="pocket-padding"
        label={label}
        term="padding"
        help={copy('plan.pocket.padding_help')}
        value={value}
        min={sd?.minimum ?? undefined}
        max={sd?.maximum ?? undefined}
        step={sd?.step ?? 1}
        decimals={decimals}
        unit={sd?.unit ?? 'Å'}
        error={checked.error}
        onChange={checked.commit}
      />
      {checked.error ? <FieldFixes fixes={checked.fixes} /> : null}
    </SettingRow>
  );
}

export function SpacingSetting({ value, onEdit }: { value: number | null; onEdit: Edit }) {
  const defaults = useDefaults();
  const sd = defaults.draft('pocket.spacing');
  const label = copy('plan.pocket.spacing');
  const field = rangeField({ label, unit: sd?.unit ?? 'Å', minimum: sd?.minimum, maximum: sd?.maximum, multipleOf: sd?.step, exclusiveMinimum: sd?.exclusive_minimum });
  const decimals = sd ? defaultDecimals(sd) : 3;
  const text = (v: number | null) => (v === null ? copy('plan.settings.default_none') : withUnit(v, sd, 3));
  const meta = (to: number | null, reset = false) => settingMeta({ step: 'pocket', id: 'pocket:spacing', label, from: text(value), to: text(to), reset });
  const checked = useCheckedNumber(field, 'pocket-spacing', (v) => v !== null && onEdit(v, meta(v)), value);
  const def = typeof sd?.value === 'number' ? sd.value : null;
  const changed = sd !== undefined && value !== null && value !== sd.value;
  const row = rowDefault(sd, defaults.whyNot('draft', 'pocket.spacing'));
  // A slider needs both ends of the range from the server (its lowest allowed value is one step above an exclusive minimum); without them the field is a number field.
  const step = sd?.step ?? 0.025;
  const min = sd?.minimum !== null && sd?.minimum !== undefined ? sd.minimum + (sd.exclusive_minimum ? step : 0) : null;
  const max = sd?.maximum ?? null;
  return (
    <SettingRow
      id="pocket:spacing"
      {...row}
      changed={changed}
      valueKey={value}
      onReset={sd ? () => { checked.settle(); onEdit(def, meta(def, true)); } : undefined}
      resetLabel={copy('ui.setting.reset_named', { label })}
      resetTo={sd ? copy('ui.setting.reset_to', { value: text(def) }) : undefined}
      compareLabel={label}
      compare={sd ? <WhatIfCompare label={label} yoursText={text(value)} defaultText={text(def)} toDefault={{ pocket: { spacing: sd.value } }} onUseDefault={() => onEdit(def, meta(def, true))} /> : undefined}
    >
      {value !== null && min !== null && max !== null ? (
        <Slider
          key={checked.nonce}
          id="pocket-spacing"
          label={label}
          term="grid_spacing"
          help={copy('plan.pocket.spacing_help')}
          value={value}
          min={min}
          max={max}
          step={step}
          decimals={decimals}
          unit={sd?.unit ?? 'Å'}
          recommended={sd?.recommended ?? null}
          engineDefault={def}
          onChange={(v) => onEdit(v, meta(v))}
        />
      ) : (
        <NumberField key={checked.nonce} id="pocket-spacing" label={label} term="grid_spacing" help={copy('plan.pocket.spacing_help')} value={value} step={step} decimals={decimals} unit={sd?.unit ?? 'Å'} error={checked.error} onChange={checked.commit} />
      )}
      {checked.error ? <FieldFixes fixes={checked.fixes} /> : null}
    </SettingRow>
  );
}
