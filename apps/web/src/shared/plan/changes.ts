// @copy-sections: flex.mode flex.rules
// What differs from the recommended defaults, across the steps (UX_SPEC 4.7: "every default is visible, carries its provenance
// when it differs, and resets with one click"), as pure functions over the documents the server sent. The settings tray lists these,
// resets one or all of them, and Undo takes a reset back. Nothing here holds a default of an engine: those come from its schema and
// presets; the few of the Draft's own fields are named once in `defaults.ts`.
import type { Draft, EngineDoc, Plan, ReceptorChoices, SettingDefault } from '../api';
import { catalogueKey, decimalsFor, normalizePresets, type FormField, type FormPreset, type NormalizedSchema } from '../form';
import { NBSP, formatDecimal, formatInteger } from '../lib';
import { copy, copyCode, hasCopy } from '../messages';
import type { Defaults } from './defaults';
import { applyPreset, editAllEngines, editEngine, isUsed } from './engineEdits';
import type { PatchMeta } from './history';
import type { StepId } from './model';
import { RETYPE_UNDO, hasRetypeAnswer, retypeState, retypeText } from './natz';
import type { NormalizedReceptor } from './receptor';
import { applyMergePatch, composePatches, deepEqual, type Plain } from './patch';
import type { DraftChange } from './store';

export interface SettingChange {
  /** Stable: `engines:autodock-gpu:nrun`, `pocket:padding`. */
  id: string;
  step: StepId | 'review';
  /** The engine's name for an engine's value; null for a setting of the screen. */
  group: string | null;
  label: string;
  /** The default, as text with its unit. */
  from: string;
  /** What it is now. */
  to: string;
  /** The edit that restores the default. Null where it cannot be reset by an edit of the draft. */
  reset: DraftChange | null;
  /** For a setting that is not an edit of the draft (a choice of the receptor): the request that puts the default back. */
  action?: () => void;
  /** The control to focus: `data-plan-field` of its step. */
  field: string;
}

export interface ChangeSources {
  draft: Draft | null | undefined;
  plan: Plan | null | undefined;
  engines: readonly EngineDoc[];
  schemas: Readonly<Record<string, NormalizedSchema | null | undefined>>;
  /** The server's defaults (`GET /api/defaults`). Without them, the settings of the Draft's own fields are not compared: no default is guessed. */
  defaults?: Defaults;
  /** The draft's receptor, for the choices that are the receptor's (the pH, the waters, the additives), and the request that changes them. */
  receptor?: NormalizedReceptor | null;
  applyChoices?: (choices: ReceptorChoices) => void;
  /** The Flexibility options with nothing changed, as the server computes them (`useFlexibilityDefaults`); without them the options are counted, not compared. */
  flexDefaults?: Record<string, unknown> | null;
}

// ---- values as text ---------------------------------------------------------------------------------------------------------------------------

export interface ValueFormat {
  /** A fixed number of decimals, for a value that has no schema field (the padding, the grid spacing). */
  decimals?: number;
  field?: Pick<FormField, 'type' | 'engineDefault' | 'schemaDefault' | 'minimum' | 'maximum' | 'recommended' | 'multipleOf'> | null;
  unit?: string | null;
  optionLabel?: (value: unknown) => string;
}

/** A setting's value for a person: numbers with the decimals their own bounds carry, then the unit; switches in words; choices by their label. */
export function formatSettingValue(value: unknown, { field, unit, optionLabel, decimals }: ValueFormat = {}): string {
  let text: string;
  if (value === null || value === undefined) text = copy('plan.engines.off');
  else if (typeof value === 'number' && decimals !== undefined) text = formatDecimal(value, decimals);
  else if (typeof value === 'number') text = Number.isInteger(value) && (!field || field.type === 'integer' || decimalsFor(field) === 0) ? formatInteger(value) : formatDecimal(value, field ? decimalsFor(field) : 2);
  else if (typeof value === 'boolean') text = value ? copy('plan.engines.on') : copy('plan.engines.off');
  else if (typeof value === 'string') text = optionLabel ? optionLabel(value) : value;
  else text = JSON.stringify(value);
  return unit && typeof value === 'number' ? `${text}${NBSP}${unit}` : text;
}

/** How many decimals a default is shown with: those its own value, step, range and band carry (a whole number stays whole). */
export function defaultDecimals(sd: Pick<SettingDefault, 'value' | 'minimum' | 'maximum' | 'step' | 'recommended'>): number {
  const whole = [sd.value, sd.minimum, sd.maximum, sd.step, sd.recommended?.min, sd.recommended?.max].every((n) => n === null || n === undefined || (typeof n === 'number' && Number.isInteger(n)));
  return decimalsFor({ type: whole ? 'integer' : 'number', engineDefault: sd.value, schemaDefault: undefined, minimum: sd.minimum, maximum: sd.maximum, recommended: sd.recommended, multipleOf: sd.step });
}

/** A default as a person reads it: the value with its unit, on or off, or the label of the choice; `none set` when the server's default is no value. */
export function defaultText(sd: SettingDefault, optionLabel?: (value: string) => string): string {
  const v = sd.value;
  if (v === null || v === undefined) return copy('plan.settings.default_none');
  if (typeof v === 'boolean') return v ? copy('plan.engines.on') : copy('plan.engines.off');
  if (typeof v === 'number') return formatSettingValue(v, { unit: sd.unit, decimals: defaultDecimals(sd) });
  if (Array.isArray(v)) return v.length === 0 ? copy('plan.settings.default_none') : v.map(String).join(', ');
  if (typeof v === 'string') return v === '' ? copy('plan.settings.default_none') : optionLabel ? optionLabel(v) : v;
  return JSON.stringify(v);
}

/**
 * Whether a setting's current value is the default. An unset value (`null`), an empty text and an empty list are the same thing, because the server
 * stores a cleared setting as `null` and answers an empty list for "every one" (RFC 7396: a `null` leaf is removed and the default applies again).
 */
export function isDefaultValue(current: unknown, def: unknown): boolean {
  const unset = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
  if (unset(current) || unset(def)) return unset(current) && unset(def);
  return JSON.stringify(current) === JSON.stringify(def);
}

// ---- the Flexibility options -----------------------------------------------------------------------------------------------------------------

/** The options of the Flexibility step that take exactly two values: a changed one differs from its default by being the other of the two. */
const TWO_VALUED: Readonly<Record<string, readonly [unknown, unknown]>> = {
  amides: ['frozen', 'flexible'],
  macrocycles: ['open', 'rigid'],
  polar_h_rotors: ['flexible', 'frozen'],
  symmetric_tops: ['flexible', 'frozen'],
  esters: ['flexible', 'frozen'],
  macrocycle_allow_aromatic_cut: [false, true],
};

/**
 * The default of a Flexibility option, from the Plan alone: the server lists the options that differ from their defaults, so an option that is
 * not listed IS at its default, and a two-valued one that is listed has the other value as its default. Where that cannot say (a three-valued
 * option that differs, the list of patterns, the mode) it is the Plan of the same draft with nothing changed, `fromServer`; without it, nothing:
 * a default is never guessed.
 */
export function flexDefaultOf(key: string, now: unknown, changed: readonly string[], fromServer?: Record<string, unknown> | null): unknown {
  if (fromServer && key in fromServer) return fromServer[key];
  if (now === undefined) return undefined;
  if (!changed.includes(key)) return now;
  const pair = TWO_VALUED[key];
  if (!pair) return undefined;
  return deepEqual(now as never, pair[0] as never) ? pair[1] : pair[0];
}

/** The name of a Flexibility option as the step prints it. */
export function flexLabelText(key: string): string {
  if (key === 'mode') return copy('flex.mode.legend');
  if (key === 'freeze') return copy('flex.rules.pattern.title');
  return copyCode('flex.rules', key, 'title', undefined, key);
}

/** A Flexibility option's value in words: the catalogue's own label for each value, never the raw one. */
export function flexValueText(key: string, value: unknown): string {
  if (key === 'ring_opening') {
    if (value === null || value === undefined) return copy('flex.rules.ring_opening.off');
    return (value as { min_ring_size?: number }).min_ring_size === 5 ? copy('flex.rules.ring_opening.five') : copy('flex.rules.ring_opening.six');
  }
  if (key === 'freeze') return copy('flex.rules.pattern.count', { count: Array.isArray(value) ? value.length : 0 });
  if (key === 'mode') return copyCode('flex.mode', String(value), 'title', undefined, String(value));
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'boolean') return copyCode('flex.rules', key, String(value), undefined, String(value));
  return JSON.stringify(value);
}

const shapeLabel = (value: string): string => (value === 'rebuild_all' ? copy('plan.molecules.shape.rebuild') : value === 'keep_file_3d' ? copy('plan.molecules.shape.keep') : value);

const optionLabelFor = (engineId: string, key: string) => (value: unknown): string => {
  const id = `engines.${catalogueKey(engineId)}.param.${key}.option.${String(value)}`;
  return hasCopy(id) ? copyCode('engines', `${catalogueKey(engineId)}.param.${key}.option`, String(value)) : String(value);
};

/** What Undo says it undoes: `Search repetitions (runs): 50 runs to 80 runs`. */
export const changeLabel = (label: string, from: string, to: string): string => copy('plan.settings.change', { label, from, to });

/** The history meta of one setting's edit; edits to the same setting within a second or so are one step of Undo. */
export function settingMeta(args: { step: StepId | 'review'; id: string; label: string; from: string; to: string; reset?: boolean }): PatchMeta {
  // A Reset never merges into the edit before it, however quickly it follows: Undo takes it back on its own.
  return { step: args.step, setting: args.reset ? `${args.id}#reset` : args.id, label: changeLabel(args.label, args.from, args.to) };
}

// ---- the collectors ---------------------------------------------------------------------------------------------------------------------------

const omit = (params: Plain, key: string): Plain => {
  const { [key]: _gone, ...rest } = params;
  return rest;
};

/** The preset an engine recommends: the one its description marks, else none. A fresh draft starts with it. */
export function defaultPresetOf(presets: readonly FormPreset[]): FormPreset | null {
  return presets.find((p) => p.isDefault) ?? presets.find((p) => p.id === 'balanced') ?? null;
}

function presetsOf(doc: EngineDoc | undefined, schema: NormalizedSchema | null | undefined): FormPreset[] {
  const own = normalizePresets(doc?.presets);
  return own.length > 0 ? own : (schema?.presets ?? []);
}

function engineChanges({ draft, plan, engines, schemas }: ChangeSources): SettingChange[] {
  const out: SettingChange[] = [];
  const used = (draft?.engines ?? []).filter(isUsed);
  for (const entry of used) {
    const doc = engines.find((e) => e.id === entry.id);
    const name = doc?.name ?? entry.id;
    const schema = schemas[entry.id] ?? null;
    const presets = presetsOf(doc, schema);
    const recommended = defaultPresetOf(presets);
    const chosen = presets.find((p) => p.id === entry.preset) ?? null;

    // Effort: a preset other than the recommended one.
    if (recommended && entry.preset !== recommended.id) {
      out.push({
        id: `engines:${entry.id}:effort`,
        step: 'engines',
        group: name,
        label: copy('plan.engines.effort'),
        from: recommended.title,
        to: entry.preset === 'custom' ? copyCode('engines', 'preset.custom', 'title') : (chosen?.title ?? String(entry.preset)),
        reset: (d) => editEngine(d, entry.id, (e) => applyPreset(e, recommended, recommended.id), presets),
        field: entry.id,
      });
    }

    // Values: each one the person set that differs from what the preset (else the engine) sets. A Custom entry is measured against the recommended preset.
    const baseline = entry.preset === 'custom' ? recommended : chosen;
    for (const [key, value] of Object.entries((entry.params ?? {}) as Plain)) {
      const field = schema?.fields.find((f) => f.key === key) ?? null;
      const fromPreset = baseline && key in baseline.values ? baseline.values[key] : undefined;
      const def = fromPreset !== undefined ? fromPreset : field?.engineDefault;
      if (def === undefined || deepEqual(value, def)) continue;
      const format: ValueFormat = { field, unit: field?.unit ?? null, optionLabel: optionLabelFor(entry.id, key) };
      out.push({
        id: `engines:${entry.id}:${key}`,
        step: 'engines',
        group: name,
        label: field?.label ?? key,
        from: formatSettingValue(def, format),
        to: formatSettingValue(value, format),
        reset: (d) => editEngine(d, entry.id, (e) => ({ ...e, params: omit((e.params ?? {}) as Plain, key) }), presets),
        field: entry.id,
      });
    }
  }

  // The seed, the replicates, the device: written to every engine that is used.
  const first = used[0];
  const typedSeed = used.map((e) => e.seeds ?? []).find((s) => s.length > 0);
  if (typedSeed && typedSeed[0] !== undefined) {
    out.push({
      id: 'engines:seed',
      step: 'engines',
      group: null,
      label: copy('ui.seed.label'),
      from: copy('plan.settings.seed_chosen'),
      to: formatInteger(typedSeed[0]),
      reset: (d) => editAllEngines(d, (e) => ({ ...e, seeds: [] }), isUsed),
      field: 'seed',
    });
  }
  if (first && used.some((e) => (e.replicates ?? 1) > 1)) {
    const n = used.find((e) => (e.replicates ?? 1) > 1)?.replicates ?? 1;
    out.push({
      id: 'engines:replicates',
      step: 'engines',
      group: null,
      label: copy('plan.engines.replicates'),
      from: '1',
      to: String(n),
      reset: (d) => editAllEngines(d, (e) => ({ ...e, replicates: 1 }), isUsed),
      field: 'seed',
    });
  }
  const device = used.find((e) => e.device);
  if (device?.device) {
    const named = (plan?.engines ?? []).find((e) => e.id === device.id)?.device?.name ?? plan?.reproducibility?.device?.name;
    out.push({
      id: 'engines:device',
      step: 'engines',
      group: null,
      label: copy('plan.engines.device_label'),
      from: copy('plan.engines.device_default'),
      to: named ?? device.device,
      reset: (d) => editAllEngines(d, (e) => ({ ...e, device: null }), (e) => isUsed(e) && Boolean(e.device)),
      field: 'device',
    });
  }
  return out;
}

function screenChanges(sources: ChangeSources): SettingChange[] {
  const { draft, plan, defaults } = sources;
  const out: SettingChange[] = [];
  if (!draft) return out;
  const known = (id: string) => defaults?.draft(id);

  const pocket = draft.pocket;
  const padding = known('pocket.padding');
  if (pocket && padding && typeof pocket.padding === 'number' && pocket.padding !== padding.value) {
    const unit = padding.unit ?? 'Å';
    out.push({
      id: 'pocket:padding',
      step: 'pocket',
      group: null,
      label: copy('plan.pocket.padding'),
      from: defaultText(padding),
      to: formatSettingValue(pocket.padding, { unit, decimals: defaultDecimals(padding) }),
      reset: { pocket: { padding: padding.value } },
      field: 'box',
    });
  }
  const spacing = known('pocket.spacing');
  if (pocket && spacing && typeof pocket.spacing === 'number' && pocket.spacing !== spacing.value) {
    out.push({
      id: 'pocket:spacing',
      step: 'pocket',
      group: null,
      label: copy('plan.pocket.spacing'),
      from: defaultText(spacing),
      to: formatSettingValue(pocket.spacing, { unit: spacing.unit ?? 'Å', decimals: defaultDecimals(spacing) }),
      reset: { pocket: { spacing: spacing.value } },
      field: 'spacing',
    });
  }
  const shape = known('molecules.shape');
  if (draft.molecules && shape && typeof shape.value === 'string' && draft.molecules.shape !== shape.value) {
    out.push({
      id: 'molecules:shape',
      step: 'molecules',
      group: null,
      label: copy('plan.molecules.shape.heading'),
      from: shapeLabel(shape.value),
      to: shapeLabel(draft.molecules.shape),
      reset: { molecules: { shape: shape.value } },
      field: 'shape',
    });
  }

  // The trust checks start off (4.6): a check that is on differs from what the server states. The pilot has no default of its own in the list, so it is not compared.
  const trust = draft.trust_checks;
  const redock = known('trust_checks.redock');
  if (trust?.redock && redock && redock.value !== true) out.push({ id: 'review:redock', step: 'review', group: null, label: copy('plan.review.trust.redock'), from: defaultText(redock), to: copy('plan.engines.on'), reset: { trust_checks: { redock: redock.value } }, field: 'trust' });
  const controls = known('trust_checks.controls_first');
  if (trust?.controls_first && controls && controls.value !== true) {
    out.push({ id: 'review:controls_first', step: 'review', group: null, label: copy('plan.review.trust.controls', { n: draft.molecules?.controls?.length ?? 0 }), from: defaultText(controls), to: copy('plan.engines.on'), reset: { trust_checks: { controls_first: controls.value } }, field: 'trust' });
  }

  // The Flexibility options: each one the server says differs from its default, with what it was and what it is. The mode, and with it the
  // acknowledgement of a rigid body, is never reset from here (that belongs to the acknowledgement alone, U3, and to the card of the step): it is listed
  // and linked to its step.
  const flexChanged = plan?.flexibility?.changed_from_defaults ?? [];
  const flexNow = (plan?.flexibility?.options ?? {}) as Record<string, unknown>;
  for (const key of flexChanged) {
    const was = flexDefaultOf(key, flexNow[key], flexChanged, sources.flexDefaults);
    out.push({
      id: `flexibility:${key}`,
      step: 'flexibility',
      group: null,
      label: flexLabelText(key),
      from: was === undefined ? '' : flexValueText(key, was),
      to: flexValueText(key, flexNow[key]),
      reset: key === 'mode' ? null : { flexibility: { [key]: null } },
      field: 'rules',
    });
  }
  return out;
}


/** The receptor's choices that differ from the server's defaults: not edits of the draft, so each carries the request that puts the default back. */
function targetChanges({ receptor, defaults, applyChoices }: ChangeSources): SettingChange[] {
  const out: SettingChange[] = [];
  if (!receptor || !defaults) return out;
  const keepRemove = (v: unknown) => (v === 'keep' ? copy('plan.target.report.hetero_keep') : v === 'remove' ? copy('plan.target.report.hetero_remove') : String(v));
  const ph = defaults.draft('target.ph');
  if (ph && typeof ph.value === 'number' && receptor.phUsed && receptor.ph !== null && receptor.ph !== ph.value) {
    const def = ph.value;
    out.push({ id: 'target:ph', step: 'target', group: null, label: copy('plan.target.report.ph'), from: defaultText(ph), to: formatDecimal(receptor.ph, defaultDecimals(ph)), reset: null, action: () => applyChoices?.({ ph: def }), field: 'ph' });
  }
  const waters = defaults.draft('target.waters');
  if (waters && receptor.waterCount > 0 && receptor.waterChoice !== waters.value) {
    const def = waters.value === 'keep' ? 'keep' : 'remove';
    out.push({ id: 'target:waters', step: 'target', group: null, label: copy('plan.target.report.waters'), from: keepRemove(waters.value), to: keepRemove(receptor.waterChoice), reset: null, action: () => applyChoices?.({ waters: def }), field: 'waters' });
  }
  const additives = defaults.draft('target.additives');
  if (additives) {
    const def = additives.value === 'keep' ? 'keep' : 'remove';
    for (const a of receptor.additives) {
      if (a.choice === def || a.choice === null) continue;
      out.push({ id: `target:additive:${a.key}`, step: 'target', group: null, label: a.resname, from: keepRemove(additives.value), to: keepRemove(a.choice), reset: null, action: () => applyChoices?.({ hetero: { [a.key]: def } }), field: 'additives' });
    }
  }
  return out;
}

/**
 * The answer to the AutoDock4Zn NA-TZ notice (5.9a): the default is that no atom is retyped. It is reviewed on the Engines step, where the maps are chosen, so that is where
 * the tray lists it; the reset is the edit that takes the answer back (the rule and the atoms), and Undo takes the reset back.
 */
function retypeChanges({ draft, plan }: ChangeSources): SettingChange[] {
  if (!hasRetypeAnswer(draft)) return [];
  return [{ id: 'molecules:retype', step: 'engines', group: null, label: copy('plan.na_tz.setting'), from: copy('plan.na_tz.state_none'), to: retypeText(retypeState(plan, draft)), reset: RETYPE_UNDO, field: 'natz' }];
}

/** Every setting that differs from its recommended default, in the order of the steps. */
export function collectChanges(sources: ChangeSources): SettingChange[] {
  return [...screenChangesByStep(sources)];
}

const STEP_ORDER: readonly (StepId | 'review')[] = ['target', 'pocket', 'molecules', 'engines', 'flexibility'];
function screenChangesByStep(sources: ChangeSources): SettingChange[] {
  const all = [...targetChanges(sources), ...screenChanges(sources), ...engineChanges(sources), ...retypeChanges(sources)];
  const rank = (step: StepId | 'review') => (step === 'review' ? STEP_ORDER.length : STEP_ORDER.indexOf(step));
  return all.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c.step) - rank(b.c.step) || a.i - b.i).map(({ c }) => c);
}

/** The one merge patch that resets these settings, in order, each seeing what the ones before it changed. Null where there is nothing to reset. */
export function composeResets(changes: readonly SettingChange[], draft: Draft): Plain | null {
  let working = draft as unknown as Plain;
  let total: Plain = {};
  let any = false;
  for (const c of changes) {
    if (!c.reset) continue;
    const delta = typeof c.reset === 'function' ? c.reset(working as unknown as Draft) : c.reset;
    total = composePatches(total, delta);
    working = applyMergePatch(working, delta);
    any = true;
  }
  return any ? total : null;
}
