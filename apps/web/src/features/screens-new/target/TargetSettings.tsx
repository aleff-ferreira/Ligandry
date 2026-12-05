// The settings of the protein report that have a default (UX_SPEC 4.1, 4.7): the pH hydrogens are added at, whether waters stay, whether the listed
// additives stay. They are choices of the receptor, not edits of the draft, so each row gets its own Undo: `Restore {previous}` puts the previous value
// back by the same request (the recorded edit of `shared/plan/receptorChoices.ts`). The defaults are the server's (`GET /api/defaults`); a row that
// does not have them says so and offers no Reset. Compare sets the two values side by side with the server's sentence about the default and, where
// the server states no consequence, says `No estimate for this setting.`
import type { ReceptorChoices, SettingDefault } from '../../../shared/api';
import { rangeField, useCheckedNumber } from '../../../shared/form';
import { formatCount, formatDecimal } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { ValueCompare, defaultDecimals, defaultText, restoreLabel, useDefaults, useReceptorEdits, type NormalizedReceptor } from '../../../shared/plan';
import { FieldFixes, NumberField, SettingMeta, Slider, Switch, type SettingMetaProps } from '../../../shared/ui';

interface RowProps {
  receptor: NormalizedReceptor;
  onPatchChoices: (choices: ReceptorChoices) => void;
}

/** The hydrogens strategies in words (the server's values are `auto`, `keep` and `add`). */
const hydrogensLabel = (value: unknown): string => (value === 'auto' ? copy('plan.target.report.hydrogens_auto') : value === 'keep' ? copy('plan.target.report.hydrogens_keep') : value === 'add' ? copy('plan.target.report.hydrogens_add') : String(value));

const keepOrRemove = (value: unknown): string => (value === 'keep' ? copy('plan.target.report.hetero_keep') : value === 'remove' ? copy('plan.target.report.hetero_remove') : String(value));

/** What every row shows under its control: the default (or why there is none), Restore, Compare. */
function useMeta(receptor: NormalizedReceptor, keys: readonly string[], sd: SettingDefault | undefined, whyNot: string | null, args: { current: unknown; yoursText: string; label: string; reset: () => void; changed: boolean }): SettingMetaProps {
  const edits = useReceptorEdits(receptor.id);
  // The newest recorded change of any setting this row holds (the list is newest first).
  const last = edits.find((e) => keys.includes(e.key));
  const text = sd ? defaultText(sd, keepOrRemove) : '';
  return {
    ...(sd ? { defaultText: text, defaultWhy: sd.reason ?? undefined, defaultBasis: sd.basis ?? undefined } : { unavailableReason: whyNot ?? undefined }),
    changed: args.changed,
    valueKey: args.current,
    onReset: sd ? args.reset : undefined,
    resetLabel: copy('ui.setting.reset_named', { label: args.label }),
    resetTo: sd ? copy('ui.setting.reset_to', { value: text }) : undefined,
    restore: last ? { label: restoreLabel(last.from), onClick: last.restore } : undefined,
    compareLabel: args.label,
    compare: sd ? <ValueCompare label={args.label} yoursText={args.yoursText} defaultText={text} reason={sd.reason} onUseDefault={args.reset} /> : undefined,
  };
}

export function PhSetting({ receptor, onPatchChoices }: RowProps) {
  const defaults = useDefaults();
  const sd = defaults.draft('target.ph');
  const label = copy('plan.target.report.ph');
  const ph = receptor.ph;
  const field = rangeField({ label, minimum: sd?.minimum, maximum: sd?.maximum, multipleOf: sd?.step, exclusiveMinimum: sd?.exclusive_minimum });
  const decimals = sd ? defaultDecimals(sd) : 1;
  const checked = useCheckedNumber(field, 'target-ph', (v) => v !== null && onPatchChoices({ ph: v }), ph);
  const def = typeof sd?.value === 'number' ? sd.value : null;
  const meta = useMeta(receptor, ['ph'], sd, defaults.whyNot('draft', 'target.ph'), {
    current: ph,
    yoursText: ph === null ? '' : formatDecimal(ph, decimals),
    label,
    reset: () => {
      checked.settle();
      if (def !== null) onPatchChoices({ ph: def });
    },
    changed: sd !== undefined && ph !== null && ph !== sd.value,
  });
  if (ph === null) return null;
  // The Hydrogens line above already says at which pH they are added, in each of the three states of the file: the pH has no sentence of its own.
  const min = sd?.minimum !== null && sd?.minimum !== undefined ? sd.minimum + (sd.exclusive_minimum ? (sd.step ?? 0) : 0) : null;
  const max = sd?.maximum ?? null;
  return (
    <div className="space-y-1.5" data-setting="target:ph">
      {min !== null && max !== null ? (
        <Slider key={checked.nonce} label={label} term="ph" value={ph} onChange={(v) => onPatchChoices({ ph: v })} min={min} max={max} step={sd?.step ?? 0.1} decimals={decimals} recommended={sd?.recommended ?? null} />
      ) : (
        <NumberField key={checked.nonce} id="target-ph" label={label} term="ph" value={ph} step={sd?.step ?? 0.1} decimals={decimals} error={checked.error} onChange={checked.commit} />
      )}
      {checked.error ? <FieldFixes fixes={checked.fixes} /> : null}
      <SettingMeta {...meta} />
    </div>
  );
}

export function WatersSetting({ receptor, onPatchChoices }: RowProps) {
  const defaults = useDefaults();
  const sd = defaults.draft('target.waters');
  const label = copy('plan.target.report.keep_waters_switch');
  const keep = receptor.waterChoice === 'keep';
  const meta = useMeta(receptor, ['waters'], sd, defaults.whyNot('draft', 'target.waters'), {
    current: receptor.waterChoice,
    yoursText: keepOrRemove(receptor.waterChoice),
    label,
    reset: () => sd && onPatchChoices({ waters: sd.value === 'keep' ? 'keep' : 'remove' }),
    changed: sd !== undefined && receptor.waterChoice !== sd.value,
  });
  if (receptor.waterCount === 0) return null;
  return (
    <div className="space-y-1.5" data-setting="target:waters">
      <Switch
        label={label}
        help={keep ? copy('plan.target.report.waters_keep', { count: receptor.waterCount, n: formatCount(receptor.waterCount) }) : copy('plan.target.report.waters_remove', { count: receptor.waterCount, n: formatCount(receptor.waterCount) })}
        checked={keep}
        onChange={(on) => onPatchChoices({ waters: on ? 'keep' : 'remove' })}
      />
      <SettingMeta {...meta} />
    </div>
  );
}

/** The listed crystallisation additives: one switch each, and one default line and Reset for the group. */
export function AdditivesSetting({ receptor, onPatchChoices }: RowProps) {
  const defaults = useDefaults();
  const sd = defaults.draft('target.additives');
  const label = copy('plan.target.report.additives');
  const choices = receptor.additives.map((a) => a.choice).join(',');
  const meta = useMeta(receptor, receptor.additives.map((a) => `hetero:${a.key}`), sd, defaults.whyNot('draft', 'target.additives'), {
    current: choices,
    yoursText: receptor.additives.map((a) => `${a.resname} ${keepOrRemove(a.choice).toLowerCase()}`).join(', '),
    label,
    reset: () => sd && onPatchChoices({ hetero: Object.fromEntries(receptor.additives.map((a) => [a.key, sd.value === 'keep' ? 'keep' : 'remove'])) as NonNullable<ReceptorChoices['hetero']> }),
    changed: sd !== undefined && receptor.additives.some((a) => a.choice !== sd.value),
  });
  if (receptor.additives.length === 0) return null;
  return (
    <div className="space-y-2" data-setting="target:additives">
      {receptor.additives.map((a) => (
        <Switch
          key={`${a.key}:${a.chain ?? ''}`}
          label={copy('plan.target.report.additive_keep', {
            name: a.chain
              ? copy('plan.target.report.additive_chain', { resname: a.resname, chain: a.chain, count: formatCount(a.count) })
              : `${a.resname} (×${formatCount(a.count)})`,
          })}
          checked={a.choice === 'keep'}
          onChange={(keep) => onPatchChoices({ hetero: { [a.key]: keep ? 'keep' : 'remove' } })}
        />
      ))}
      <SettingMeta {...meta} />
    </div>
  );
}

/** The hydrogens line has no control of its own (the file decides, the pH is above): it states the server's default and why. */
export function HydrogensDefault() {
  const defaults = useDefaults();
  const sd = defaults.draft('target.hydrogens');
  if (!sd) return null;
  return <SettingMeta defaultText={defaultText(sd, hydrogensLabel)} defaultWhy={sd.reason ?? undefined} defaultBasis={sd.basis ?? undefined} changed={false} />;
}
