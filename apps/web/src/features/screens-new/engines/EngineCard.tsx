// One engine card of NEW.ENGINES (UX_SPEC 4.4): the accent mark and monogram, what the engine does to the protein and the
// molecules, its limits with the date they were probed, how fast it is here, what it reads; then, for a ready engine, the
// checkbox that uses it, the effort presets with a Custom diff, Fine-tuning generated from its schema, the values Ligandry sets,
// and the exact command. Every fact on it arrives from the description, the schema or the Plan: the page holds none (L2).
import { useId, useState, type ReactNode } from 'react';
import type { EngineDoc, Fix } from '../../../shared/api';
import { ManagedList, SchemaForm, defaultValues, visibleFields, type FieldBaseline, type FormField, type FormPreset, type NormalizedSchema } from '../../../shared/form';
import { NBSP, formatAbsolute, formatCount, formatDecimal, formatRelative } from '../../../shared/lib';
import { copy, copyCode, hasCopy } from '../../../shared/messages';
import { Disclosure, NoticeRow, PriceTag, QuantityFigure, SoftLink, WhatIfCompare, WhyNot, canSelectEngine, formatSettingValue, planField, readEffectiveParams, settingMeta, type PatchMeta, type Plain } from '../../../shared/plan';
import { useUiStore } from '../../../shared/shell';
import { AdvancedPanel, Button, Checkbox, CodeBlock, EngineChip, EvidenceChip, Popover, StatusPill, Tag, TextField, cn, type ChangedItem, type ProvenanceKind, type StateKind } from '../../../shared/ui';
import { applyCustom, applyPreset, blockedOf, cardText, catalogueKey, editEngine, effectiveValues, isReady, isUsed, presetState, shellJoin, stateWord, type DraftEngine, type PlanEngine } from './engineModel';

const STATE_KIND: Record<string, StateKind> = {
  ready: 'ok',
  check_again: 'heads_up',
  needs_repair: 'failure',
  needs_rebuild: 'heads_up',
  not_installed: 'not_available',
  not_available: 'not_available',
  update_available: 'info',
  installing: 'running',
};

export interface EngineCardProps {
  engine: EngineDoc;
  draftEngine: DraftEngine | undefined;
  planEngine: PlanEngine | undefined;
  /** The Plan on screen was computed for the draft as it is now; only then are its values and notices shown as current. */
  planCurrent: boolean;
  schema: NormalizedSchema | null;
  /** Presets of the engine: its description's, else its schema's. */
  presets: readonly FormPreset[];
  /** Edits this engine's entry of the draft (adds it when the draft has none). With `meta`, the edit is a recorded settings edit that Undo takes back. */
  onEdit: (mutate: (entry: DraftEngine) => DraftEngine, meta?: PatchMeta) => void;
  onFix: (fix: Fix) => void;
  recommended: boolean;
  /** There is no draft yet: the card shows the recommendation (the engines that are ready) and asks for nothing else until a first choice starts one. */
  noDraft?: boolean;
  className?: string;
}

// Numbers on a card open their provenance by click or Enter (QuantityFigure). The design system's `Figure` also opens on focus, which
// takes focus into its popover as the person tabs past it; a card has several numbers before its first control, so it would trap
// a keyboard (reported to W2 in INTEGRATION_NOTES). Every number still names its basis (L3).
function LimitsLine({ engine }: { engine: EngineDoc }) {
  const limits = engine.limits;
  if (!limits || limits.max_torsions == null || limits.max_atoms == null) {
    return <p className="text-sm text-ink-2">{copy('engines.card.limits_none')}</p>;
  }
  const basis = `${limits.source}:${limits.checked_at ?? 'unknown'}`;
  return (
    <p className="text-sm text-ink-2" data-engine-limits="">
      {copy('engines.card.limits_label')}{' '}
      <QuantityFigure text={formatCount(limits.max_torsions)} what={copy('plan.engines.what_limit_bonds', { engine: engine.name })} basis={`${basis}:max_torsions`} evidence={limits.evidence} /> {copy('engines.card.limits_bonds')},{' '}
      <QuantityFigure text={formatCount(limits.max_atoms)} what={copy('plan.engines.what_limit_atoms', { engine: engine.name })} basis={`${basis}:max_atoms`} evidence={limits.evidence} /> {copy('engines.card.limits_atoms')}
      {limits.checked_at ? (
        <>
          {' '}
          <span title={formatAbsolute(limits.checked_at)}>{copy('engines.card.limits_checked', { date: formatRelative(limits.checked_at) })}</span>
        </>
      ) : null}
    </p>
  );
}

function SpeedLine({ engine }: { engine: EngineDoc }) {
  const timing = engine.timing;
  // An engine without a reference benchmark shows no number at all (L8, AC-NEW.ENGINES-03).
  if (engine.verified === false || !timing?.per_ligand_s) {
    return <p className="text-sm text-ink-2">{engine.verified === false ? copy('engines.card.no_estimate') : copy('engines.card.speed_none')}</p>;
  }
  const basis = timing.basis ?? `engine:${engine.id}:timing`;
  const { low, high } = timing.per_ligand_s;
  const what = copy('plan.engines.what_speed', { engine: engine.name });
  return (
    <p className="text-sm text-ink-2" data-engine-speed="">
      {copy('engines.card.speed_label')} <QuantityFigure text={`${formatDecimal(low, 1)}${NBSP}s`} what={what} basis={`${basis}:low`} evidence={timing.evidence} /> {copy('engines.card.speed_to')}{' '}
      <QuantityFigure text={`${formatDecimal(high, 1)}${NBSP}s`} what={what} basis={`${basis}:high`} evidence={timing.evidence} /> {copy('engines.card.per_molecule')} <EvidenceChip evidence={timing.evidence} showAll />
    </p>
  );
}

function PresetValue({ value, basis }: { value: unknown; basis: string }) {
  if (typeof value === 'number') return <QuantityFigure text={Number.isInteger(value) ? formatCount(value) : formatDecimal(value, 3)} what={copy('plan.engines.what_preset_value')} basis={basis} />;
  if (typeof value === 'boolean') return <span>{value ? copy('plan.engines.on') : copy('plan.engines.off')}</span>;
  return <span className="mono">{String(value)}</span>;
}

function WhatPresetSets({ engine, preset, schema, planEngine }: { engine: EngineDoc; preset: FormPreset; schema: NormalizedSchema | null; planEngine: PlanEngine | undefined }) {
  const entries = Object.entries(preset.values);
  const ck = catalogueKey(engine.id);
  const note = hasCopy(`engines.${ck}.preset.${preset.id}.note`) ? copyCode('engines', `${ck}.preset.${preset.id}`, 'note') : '';
  const accuracy = preset.accuracyNote ?? (hasCopy(`engines.${ck}.preset.${preset.id}.accuracy`) ? copyCode('engines', `${ck}.preset.${preset.id}`, 'accuracy') : null);
  const buckets = planEngine?.buckets ?? null;
  return (
    <details className="rounded-2 border border-line-2 bg-surface-1" data-preset-values={preset.id}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-[500] text-ink">{copy('plan.engines.what_does_set', { preset: preset.title })}</summary>
      <div className="space-y-2 px-3 pb-3">
        <p className="text-sm text-ink-2">{copy('plan.engines.sets_values', { preset: preset.title, count: entries.length, n: formatCount(entries.length) })}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {entries.map(([key, value]) => {
            const field = schema?.fields.find((f) => f.key === key);
            return (
              <div key={key} className="contents">
                <dt className="text-ink-2">{field?.label ?? key}</dt>
                <dd>
                  <PresetValue value={value} basis={`preset:${engine.id}:${preset.id}:${key}`} />
                  {field?.unit ? <span className="unit"> {field.unit}</span> : null}
                </dd>
              </div>
            );
          })}
        </dl>
        {note ? <p className="text-sm text-ink-2">{note}</p> : null}
        {accuracy ? <p className="text-sm text-ink-2">{accuracy}</p> : null}
        {buckets && buckets.length > 0 ? (
          <table className="w-full border-collapse text-left text-sm" data-buckets="">
            <caption className="pb-1 text-left text-xs font-[500] text-ink-3">{copy('plan.engines.buckets')}</caption>
            <thead>
              <tr className="text-xs text-ink-3">
                <th scope="col" className="pr-3 font-[500]">{copy('plan.engines.bucket_bonds')}</th>
                <th scope="col" className="pr-3 text-right font-[500]">{copy('plan.engines.bucket_molecules')}</th>
                <th scope="col" className="pr-3 text-right font-[500]">{copy('plan.engines.bucket_runs')}</th>
                <th scope="col" className="font-[500]">{copy('plan.engines.bucket_note')}</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b, i) => (
                <tr key={i} className="border-t border-line">
                  <th scope="row" className="pr-3 font-[400]">
                    {b.max_free_bonds === null ? copy('plan.engines.bucket_more') : copy('plan.engines.bucket_up_to', { n: formatCount(b.max_free_bonds) })}
                  </th>
                  <td className="num pr-3 text-right">{formatCount(b.ligands)}</td>
                  <td className="num pr-3 text-right">{formatCount(b.nrun)}</td>
                  <td className="text-ink-2">{b.warn ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </details>
  );
}

function ShowCommand({ engine, planEngine }: { engine: EngineDoc; planEngine: PlanEngine | undefined }) {
  const device = planEngine?.device;
  const base = engine.device_index_base;
  return (
    <Popover
      label={copy('plan.engines.show_command')}
      trigger={<Button size="sm">{copy('plan.engines.show_command')}</Button>}
      className="w-[min(40rem,calc(100vw-2*var(--gutter)))]"
    >
      {planEngine?.command && planEngine.command.length > 0 ? (
        <div className="space-y-2">
          <CodeBlock lines={[shellJoin(planEngine.command)]} label={copy('plan.engines.command_label', { engine: engine.name })} />
          {device && device.index_for_engine !== null && device.index_for_engine !== undefined ? (
            <p className="text-sm text-ink-2">
              {copy('plan.engines.device_index', { name: device.name, engine: engine.name, index: formatCount(device.index_for_engine), base: base === null || base === undefined ? '' : formatCount(base) })}
            </p>
          ) : null}
          <p className="text-xs text-ink-3">{copy('plan.engines.command_sample')}</p>
        </div>
      ) : (
        <p className="text-sm text-ink-2">{copy('plan.engines.command_pending')}</p>
      )}
    </Popover>
  );
}

export function EngineCard({ engine, draftEngine, planEngine, planCurrent, schema, presets, onEdit, onFix, recommended, noDraft = false, className }: EngineCardProps) {
  const uid = useId();
  const expert = useUiStore((s) => s.expertControls);
  const workbench = useUiStore((s) => s.appearance.layout === 'workbench');
  const ready = isReady(engine);
  const selectable = canSelectEngine(engine);
  const noSelfTest = engine.state === 'check_again' && engine.has_selftest === false;
  // With no draft yet the card shows the recommendation, and a first click shows at once while the draft is being created.
  const [provisionalUse, setProvisionalUse] = useState<boolean | null>(null);
  const use = noDraft ? (provisionalUse ?? ready) : isUsed(draftEngine);
  const blocked = blockedOf(engine);
  const stateKind = STATE_KIND[engine.state ?? 'not_installed'] ?? 'info';
  const testedAt = engine.selftest?.at ?? engine.health?.checked_at ?? null;
  const device = planEngine?.device;

  const params = ((draftEngine?.params ?? {}) as Plain) ?? {};
  const state = presetState(draftEngine, presets, planEngine, planCurrent);
  const basePreset = presets.find((p) => p.id === state.base) ?? null;
  const defaults = schema ? defaultValues(schema) : {};
  const values = effectiveValues(defaults, basePreset, planEngine, planCurrent, params);
  const chosen = new Set(Object.keys(params));
  const effective = planCurrent ? readEffectiveParams(planEngine) : [];
  const provenance = Object.fromEntries(effective.filter((e) => e.provenance).map((e) => [e.key, e.provenance as ProvenanceKind]));
  const rules = planCurrent ? (planEngine?.rules ?? []) : [];
  const blocking = rules.filter((n) => n.severity === 'blocker' || n.severity === 'decision' || n.severity === 'failure' || n.severity === 'invalid');
  const inline = rules.filter((n) => !blocking.includes(n));
  const managed = [
    ...effective
      .filter((e) => e.level === 'managed')
      .map((e) => ({ key: e.key, label: e.label, value: e.value, unit: e.unit, why: undefined as string | undefined })),
    ...(planCurrent && planEngine && typeof planEngine.workers === 'number' ? [{ key: '_workers', label: copy('plan.engines.workers'), value: planEngine.workers, unit: null, why: undefined as string | undefined }] : []),
    ...(planCurrent && planEngine && typeof planEngine.batch_size === 'number' ? [{ key: '_batch', label: copy('plan.engines.batch'), value: planEngine.batch_size, unit: null, why: planEngine.batch_rule }] : []),
  ];

  const optionLabel = (field: FormField, value: unknown): string => {
    const id = `engines.${catalogueKey(engine.id)}.param.${field.key}.option.${String(value)}`;
    return hasCopy(id) ? copyCode('engines', `${catalogueKey(engine.id)}.param.${field.key}.option`, String(value)) : String(value);
  };

  // ---- settings: what each value returns to, how it resets, how it compares, what the fold of advanced settings shows ----
  const [query, setQuery] = useState('');
  const [openRequest, setOpenRequest] = useState(0);
  const fieldOf = (key: string): FormField | undefined => schema?.fields.find((f) => f.key === key);
  const show = (key: string, value: unknown): string => {
    const field = fieldOf(key);
    return formatSettingValue(value, { field: field ?? null, unit: field?.unit ?? null, optionLabel: (v) => (field ? optionLabel(field, v) : String(v)) });
  };
  const baselineOf = (field: FormField): FieldBaseline | undefined => {
    if (basePreset && field.key in basePreset.values) return { value: basePreset.values[field.key], source: 'preset', presetTitle: basePreset.title };
    return field.engineDefault !== undefined ? { value: field.engineDefault, source: 'engine' } : undefined;
  };
  const metaFor = (key: string, from: unknown, to: unknown, reset = false): PatchMeta => settingMeta({ step: 'engines', id: `engines:${engine.id}:${key}`, label: fieldOf(key)?.label ?? key, from: show(key, from), to: show(key, to), reset });
  const omitParam = (entry: DraftEngine, key: string): DraftEngine => {
    const { [key]: _gone, ...rest } = ((entry.params ?? {}) as Plain);
    return { ...entry, params: rest };
  };
  const setParam = (key: string, value: unknown) => onEdit((entry) => ({ ...entry, params: { ...((entry.params ?? {}) as Plain), [key]: value } }), metaFor(key, values[key], value));
  const resetParam = (key: string) => {
    const field = fieldOf(key);
    onEdit((entry) => omitParam(entry, key), metaFor(key, values[key], field ? baselineOf(field)?.value : undefined, true));
  };
  const asked = schema ? (() => { const v = visibleFields(schema, values, expert); return [...v.basic, ...v.advanced, ...v.expertOnly]; })() : [];
  const changedItems: ChangedItem[] = asked.flatMap((field) => {
    const base = baselineOf(field);
    if (!base || JSON.stringify(base.value) === JSON.stringify(values[field.key])) return [];
    return [{ id: field.key, label: field.label, from: show(field.key, base.value), to: show(field.key, values[field.key]), onReset: () => resetParam(field.key) }];
  });
  const renderCompare = (field: FormField, view: { yoursText: string; defaultText: string; reset: () => void }) => (
    <WhatIfCompare label={field.label} yoursText={view.yoursText} defaultText={view.defaultText} toDefault={(d) => editEngine(d, engine.id, (e) => omitParam(e, field.key), presets)} onUseDefault={view.reset} />
  );

  let status: ReactNode;
  if (!ready) {
    status = noSelfTest
      ? <StatusPill kind="info" word={copy('engines.state.no_selftest')} />
      : <StatusPill kind={stateKind} word={stateWord(engine.state)} />;
  } else {
    status = (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusPill kind="ok" word={stateWord(engine.state)} />
        {testedAt ? <span className="text-sm text-ink-2" title={formatAbsolute(testedAt)}>{copy('engines.card.tested', { when: formatRelative(testedAt) })}</span> : null}
        {device ? <span className="text-sm text-ink-2">{device.name}</span> : null}
      </span>
    );
  }

  const needsSelfTest = engine.state === 'check_again';
  const unhealthy = engine.state === 'needs_repair' || engine.state === 'needs_rebuild';
  const reason = unhealthy ? (engine.health?.message || engine.message || '') : '';

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className={cn('space-y-3 panel p-5', className)}
      data-engine-card={engine.id}
      data-engine-state={engine.state}
      data-engine-verified={engine.verified === false ? 'false' : 'true'}
      {...planField('engines', engine.id)}
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={`${uid}-title`} className="flex flex-wrap items-center gap-2 text-md font-[600] text-ink">
          <EngineChip engine={engine.id} full verified={engine.verified !== false} />
        </h3>
        {status}
      </header>

      <div className="space-y-1">
        <p className="text-ink" data-engine-what="">{cardText(engine, 'what')}</p>
        <p className="text-sm text-ink-2">
          {cardText(engine, 'protein')} {cardText(engine, 'molecule')}
        </p>
        <LimitsLine engine={engine} />
        <p className="text-sm text-ink-2">{cardText(engine, 'score', { per_bond: formatDecimal(engine.torsional_term_kcal_per_bond ?? 0, 4) })}</p>
        <SpeedLine engine={engine} />
        <p className="text-sm text-ink-2">{cardText(engine, 'reads')}</p>
      </div>

      {engine.verified === false ? (
        <p className="text-sm text-ink-2" data-not-verified="">
          {copy('ui.engine.not_verified_detail')}
        </p>
      ) : null}

      {!selectable ? (
        <div className="space-y-2" data-engine-unavailable="">
          {blocked ? <WhyNot id={`${uid}-blocked`} reason={blocked.reason} fix={{ label: copy('ui.action.see_why'), href: `/engines/${engine.id}` }} /> : null}
          {unhealthy ? (
            <p className="text-sm text-ink" data-engine-unhealthy="">
              {copy('engines.card.unhealthy', { reason })}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <SoftLink href={`/engines/${engine.id}`} className="no-underline" data-install-link={engine.id}>
              <Button variant={unhealthy ? 'secondary' : 'primary'}>
                {needsSelfTest ? copy('engines.card.check') : unhealthy || engine.installed ? copy('engines.card.repair') : copy('engines.card.install')}
              </Button>
            </SoftLink>
            <WhyNot id={`${uid}-why`} reason={needsSelfTest ? copy('engines.card.check_reason') : unhealthy ? copy('plan.engines.cannot_use_unhealthy', { name: engine.name }) : copy('plan.engines.cannot_use_missing', { name: engine.name })} />
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <span data-plan-focus="">
              <Checkbox
                label={copy('engines.card.use')}
                checked={use}
                onChange={(on) => {
                  if (noDraft) setProvisionalUse(on);
                  onEdit((entry) => ({ ...entry, use: on }), settingMeta({ step: 'engines', id: `engines:${engine.id}:use`, label: `${engine.name}: ${copy('engines.card.use')}`, from: on ? copy('plan.engines.off') : copy('plan.engines.on'), to: on ? copy('plan.engines.on') : copy('plan.engines.off') }));
                }}
                disabledReason={blocked ? blocked.reason : undefined}
              />
            </span>
            {recommended ? <Tag>{copy('engines.card.recommended')}</Tag> : null}
          </div>

          {blocking.length > 0 ? (
            <ul className="space-y-2" data-engine-blockers="">
              {blocking.map((n) => (
                <NoticeRow key={n.id} notice={n} onFix={onFix} />
              ))}
            </ul>
          ) : null}

          {use && noDraft ? null : use ? (
            <div className="space-y-3">
              {presets.length > 0 ? (
                <fieldset className="min-w-0 space-y-2 border-0 p-0" data-effort="">
                  <legend className="text-sm font-[500] text-ink">{copy('plan.engines.effort')}</legend>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    {[...presets.map((p) => ({ id: p.id, title: p.title })), { id: 'custom', title: copyCode('engines', 'preset.custom', 'title') }].map((option) => {
                      const id = `${uid}-effort-${option.id}`;
                      return (
                        <label key={option.id} htmlFor={id} className="flex cursor-pointer items-center gap-2">
                          <input
                            id={id}
                            type="radio"
                            name={`${uid}-effort`}
                            value={option.id}
                            checked={state.chip === option.id}
                            className="h-5 w-5 accent-[var(--ink-1)]"
                            onChange={() => {
                              if (option.id === 'custom') setOpenRequest((c) => c + 1);
                              onEdit(
                                (entry) => (option.id === 'custom' ? applyCustom(entry, values) : applyPreset(entry, presets.find((p) => p.id === option.id) ?? null, option.id)),
                                settingMeta({
                                  step: 'engines',
                                  id: `engines:${engine.id}:effort`,
                                  label: copy('plan.engines.effort'),
                                  from: state.chip === 'custom' ? copyCode('engines', 'preset.custom', 'title') : (presets.find((p) => p.id === state.chip)?.title ?? state.chip),
                                  to: option.title,
                                }),
                              );
                            }}
                          />
                          <span>{option.title}</span>
                        </label>
                      );
                    })}
                  </div>
                  {planCurrent && planEngine?.estimate?.seconds && engine.verified !== false ? (
                    <PriceTag seconds={planEngine.estimate.seconds} evidence={planEngine.estimate.evidence} basis={planEngine.estimate.basis ?? `plan:${engine.id}:estimate`} />
                  ) : null}
                  {state.chip === 'custom' && state.diff.length > 0 ? (
                    <div className="space-y-1 rounded-2 border border-line-2 bg-inset p-3" data-custom-diff="">
                      <p className="text-sm font-[500] text-ink">{copy('plan.engines.custom_diff', { preset: basePreset?.title ?? '', count: state.diff.length, n: formatCount(state.diff.length) })}</p>
                      <ul className="space-y-0.5 text-sm">
                        {state.diff.map((d) => {
                          const field = schema?.fields.find((f) => f.key === d.key);
                          return (
                            <li key={d.key} data-diff-key={d.key}>
                              <span className="text-ink-2">{field?.label ?? d.key}: </span>
                              <span className="mono text-ink-3 line-through">{String(d.preset ?? '')}</span> <span aria-hidden="true">→</span> <span className="sr-only">{copy('plan.engines.diff_became')}</span>
                              <span className="mono text-ink">{String(d.value)}</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}
                  {basePreset ? <WhatPresetSets engine={engine} preset={basePreset} schema={schema} planEngine={planEngine} /> : null}
                </fieldset>
              ) : null}

              {schema && schema.fields.length > 0 ? (
                <AdvancedPanel persistKey={`engines:${engine.id}`} title={copy('plan.engines.fine_tuning')} changed={changedItems} rowCount={asked.length} query={query} onQuery={setQuery} defaultOpen={workbench} openRequest={openRequest}>
                  {fieldOf('maps_fld') ? (
                    <TextField
                      label={copy('engines.card.supplied_maps')}
                      help={copy('engines.card.supplied_maps_help')}
                      value={typeof params.maps_fld === 'string' ? params.maps_fld : ''}
                      onChange={(event) => {
                        const path = event.currentTarget.value;
                        if (path) setParam('maps_fld', path);
                        else resetParam('maps_fld');
                      }}
                      placeholder="/home/user/my-grid/receptor.maps.fld"
                      spellCheck={false}
                      mono
                    />
                  ) : null}
                  <SchemaForm
                    idPrefix={`${uid}-form`}
                    schema={schema}
                    values={values}
                    chosen={chosen}
                    provenance={provenance}
                    notices={inline}
                    onChange={setParam}
                    onFix={onFix}
                    expert={expert}
                    optionLabel={optionLabel}
                    baselineOf={baselineOf}
                    onReset={resetParam}
                    renderCompare={renderCompare}
                    query={query}
                    openAdvanced={openRequest > 0 && state.chip === 'custom'}
                  />
                </AdvancedPanel>
              ) : null}

              {managed.length > 0 ? (
                <Disclosure summary={copy('plan.engines.managed')}>
                  <ManagedList entries={managed} />
                </Disclosure>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <ShowCommand engine={engine} planEngine={planEngine} />
              </div>
            </div>
          ) : (
            <p className="text-sm text-ink-3">{copy('plan.engines.not_used')}</p>
          )}
        </>
      )}

      {(engine.notices ?? []).length > 0 ? (
        <Disclosure summary={copy('plan.engines.about_engine', { count: (engine.notices ?? []).length, n: formatCount((engine.notices ?? []).length) })}>
          <ul className="space-y-2">
            {(engine.notices ?? []).map((n) => (
              <NoticeRow key={n.id} notice={n} onFix={onFix} />
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </section>
  );
}
