// Step 2 of a new study: how long to simulate. Three presets, each said in plain words (what it costs and what it buys), and behind a fold every number CABS-flex
// takes: the restraint mode, the replicas and the annealing, the temperature, the seed, how many models to keep and the restraints between residues. A number left
// empty is the preset's own; the estimate beside the form always says what the whole choice would take.
// @copy-sections: results.cabs
import { Plus, Trash2 } from 'lucide-react';
import { CABS_PRESETS, type CabsPreset } from '../../shared/api';
import { formatDecimal, formatInteger } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { AdvancedPanel, Button, IconButton, NumberField, SegmentedControl, Select, Switch, TextField, type ChangedItem } from '../../shared/ui';
import { presetWord, type CabsForm, type Restraint } from './model';

function presetEffect(kind: CabsForm['kind'], preset: CabsPreset): string {
  const dock = kind === 'dock';
  switch (preset) {
    case 'quick':
      return dock ? copy('results.cabs.preset.quick_effect_dock') : copy('results.cabs.preset.quick_effect');
    case 'thorough':
      return dock ? copy('results.cabs.preset.thorough_effect_dock') : copy('results.cabs.preset.thorough_effect');
    default:
      return dock ? copy('results.cabs.preset.standard_effect_dock') : copy('results.cabs.preset.standard_effect');
  }
}

const BLANK_RESTRAINT: Restraint = { a: '', b: '', distance: 8, weight: 1, kind: 'ca' };

/** The seed is a whole number the engine can take (0 to 2^31 - 1). Nothing else in this form has an upper bound of its own: how many models, how many residues, how hot, how long. */
const SEED_MAX = 2 ** 31 - 1;

/** A distance or a temperature only has to be above zero; the server says the rest. */
const aboveZero = (value: number | null): string | undefined => (value !== null && !(value > 0) ? copy('results.cabs.new.above_zero') : undefined);

function RestraintRows({ rows, onChange, error }: { rows: Restraint[]; onChange: (next: Restraint[]) => void; error?: string }) {
  const set = (i: number, change: Partial<Restraint>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...change } : r)));
  return (
    <fieldset className="space-y-3 sm:col-span-2" data-cabs-restraints="">
      <legend className="text-sm font-[500] text-ink">{copy('results.cabs.new.restraints')}</legend>
      <p className="text-sm text-ink-2">{copy('results.cabs.new.restraints_help')}</p>
      {rows.map((row, i) => (
        <div key={i} className="grid grid-cols-2 items-end gap-3 rounded-2 border border-line p-3 sm:grid-cols-[1fr_1fr_6.5rem_5.5rem_5.5rem_auto]" data-restraint={i}>
          <TextField label={copy('results.cabs.new.restraint_a')} value={row.a} onChange={(e) => set(i, { a: e.target.value })} mono placeholder="12:A" autoComplete="off" />
          <TextField label={copy('results.cabs.new.restraint_b')} value={row.b} onChange={(e) => set(i, { b: e.target.value })} mono placeholder="40:A" autoComplete="off" />
          <NumberField label={copy('results.cabs.new.restraint_distance')} unit="Å" value={row.distance} onChange={(v) => set(i, { distance: v ?? row.distance })} step={0.5} decimals={1} boundsFromServer={false} error={aboveZero(row.distance)} />
          <NumberField label={copy('results.cabs.new.restraint_weight')} value={row.weight} onChange={(v) => set(i, { weight: v ?? row.weight })} min={0} max={1} step={0.1} decimals={1} boundsFromServer={false} />
          <Select
            label={copy('results.cabs.new.restraint_kind')}
            value={row.kind}
            onChange={(v) => set(i, { kind: v === 'sc' ? 'sc' : 'ca' })}
            options={[
              { value: 'ca', label: copy('results.cabs.new.restraint_ca') },
              { value: 'sc', label: copy('results.cabs.new.restraint_sc') },
            ]}
          />
          <IconButton label={copy('results.cabs.new.restraint_remove')} variant="ghost" onClick={() => onChange(rows.filter((_, k) => k !== i))}>
            <Trash2 size={16} />
          </IconButton>
        </div>
      ))}
      {error ? (
        <p className="text-sm text-crit-text" role="alert">
          {error}
        </p>
      ) : null}
      <Button size="sm" icon={<Plus size={14} />} onClick={() => onChange([...rows, { ...BLANK_RESTRAINT }])}>
        {copy('results.cabs.new.restraint_add')}
      </Button>
    </fieldset>
  );
}

export interface SamplingSectionProps {
  form: CabsForm;
  patch: (change: Partial<CabsForm>) => void;
  /** The field errors the server named, by the request's path. */
  fieldErrors: Record<string, string>;
}

export function SamplingSection({ form, patch, fieldErrors }: SamplingSectionProps) {
  const fromPreset = copy('results.cabs.new.from_preset');
  const changed: ChangedItem[] = [];
  const note = (id: string, label: string, to: string, reset: Partial<CabsForm>) => changed.push({ id, label, from: fromPreset, to, onReset: () => patch(reset) });
  if (form.mode !== '') note('mode', copy('results.cabs.new.mode'), form.mode, { mode: '' });
  if (form.models !== null) note('models', copy('results.cabs.new.models'), formatInteger(form.models), { models: null });
  if (form.replicas !== null) note('replicas', copy('results.cabs.new.replicas'), formatInteger(form.replicas), { replicas: null });
  if (form.annealing !== null) note('annealing', copy('results.cabs.new.annealing'), formatInteger(form.annealing), { annealing: null });
  if (form.cycles !== null) note('cycles', copy('results.cabs.new.cycles'), formatInteger(form.cycles), { cycles: null });
  if (form.steps !== null) note('steps', copy('results.cabs.new.steps'), formatInteger(form.steps), { steps: null });
  if (form.temperatureFrom !== null || form.temperatureTo !== null) {
    note('temperature', copy('results.cabs.new.temperature'), `${formatDecimal(form.temperatureFrom ?? 0, 2)} to ${formatDecimal(form.temperatureTo ?? 0, 2)}`, { temperatureFrom: null, temperatureTo: null });
  }
  if (form.seed !== null) note('seed', copy('results.cabs.new.seed'), formatInteger(form.seed), { seed: null });
  if (!form.minimize) note('minimize', copy('results.cabs.new.minimize'), copy('results.cabs.new.off'), { minimize: true });
  if (form.restraints.length > 0) note('restraints', copy('results.cabs.new.restraints'), formatInteger(form.restraints.length), { restraints: [] });
  return (
    <div className="space-y-5" data-cabs-sampling="">
      <div className="space-y-2">
        <SegmentedControl
          label={copy('results.cabs.new.preset')}
          value={form.preset}
          onChange={(v) => patch({ preset: v as CabsPreset })}
          options={CABS_PRESETS.map((p) => ({ value: p, label: presetWord(p) }))}
        />
        <p className="max-w-[64ch] text-sm text-ink-2" aria-live="polite" data-cabs-preset-effect={form.preset}>
          {presetEffect(form.kind, form.preset)}
        </p>
      </div>
      <AdvancedPanel persistKey="cabs.new.advanced" title={copy('results.cabs.new.advanced')} changed={changed}>
        <div className="grid gap-4 p-3 sm:grid-cols-2">
          {form.kind !== 'peptide' ? (
            <Select
              label={copy('results.cabs.new.mode')}
              help={copy('results.cabs.new.mode_help')}
              value={form.mode || '__default'}
              onChange={(v) => patch({ mode: v === '__default' ? '' : v })}
              options={[
                { value: '__default', label: form.kind === 'dock' ? copy('results.cabs.mode.default_dock') : copy('results.cabs.mode.default_flex') },
                { value: 'flexible', label: copy('results.cabs.mode.flexible') },
                { value: 'rigid', label: copy('results.cabs.mode.rigid') },
                { value: 'plddt', label: copy('results.cabs.mode.plddt') },
                { value: 'unleashed', label: copy('results.cabs.mode.unleashed') },
              ]}
            />
          ) : null}
          <NumberField label={copy('results.cabs.new.models')} help={copy('results.cabs.new.models_help')} value={form.models} onChange={(v) => patch({ models: v })} min={1} step={1} error={fieldErrors.models} />
          <NumberField label={copy('results.cabs.new.replicas')} term="replicas" value={form.replicas} onChange={(v) => patch({ replicas: v })} min={1} error={fieldErrors['sampling.replicas']} />
          <NumberField label={copy('results.cabs.new.annealing')} term="annealing" value={form.annealing} onChange={(v) => patch({ annealing: v })} min={1} error={fieldErrors['sampling.annealing']} />
          <NumberField label={copy('results.cabs.new.cycles')} value={form.cycles} onChange={(v) => patch({ cycles: v })} min={1} error={fieldErrors['sampling.cycles']} />
          <NumberField label={copy('results.cabs.new.steps')} value={form.steps} onChange={(v) => patch({ steps: v })} min={1} error={fieldErrors['sampling.steps']} />
          <NumberField label={copy('results.cabs.new.temperature_from')} value={form.temperatureFrom} onChange={(v) => patch({ temperatureFrom: v })} step={0.1} decimals={2} boundsFromServer={false} error={aboveZero(form.temperatureFrom) ?? fieldErrors['sampling.temperature']} />
          <NumberField label={copy('results.cabs.new.temperature_to')} value={form.temperatureTo} onChange={(v) => patch({ temperatureTo: v })} step={0.1} decimals={2} boundsFromServer={false} error={aboveZero(form.temperatureTo)} />
          <NumberField label={copy('results.cabs.new.seed')} help={copy('results.cabs.new.seed_help')} value={form.seed} onChange={(v) => patch({ seed: v })} min={0} max={SEED_MAX} error={fieldErrors.seed} />
          <Switch label={copy('results.cabs.new.minimize')} help={copy('results.cabs.new.minimize_help')} checked={form.minimize} onChange={(on) => patch({ minimize: on })} />
          <p className="text-xs text-ink-3 sm:col-span-2">{copy('results.cabs.new.empty_is_preset')}</p>
          <RestraintRows rows={form.restraints} onChange={(restraints) => patch({ restraints })} error={fieldErrors.restraints} />
        </div>
      </AdvancedPanel>
    </div>
  );
}
