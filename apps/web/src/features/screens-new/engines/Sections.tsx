// The sections of NEW.ENGINES that belong to the whole screen rather than to one engine (UX_SPEC 4.4): Repeatability (a concrete
// seed, recorded, and replicates), Hardware (a device by name with its free memory) and Combine engines (separate, or a recipe the
// server lists). Each reads and writes the draft; none holds a default of its own.
// @copy-domains: engines
import { useId, useState } from 'react';
import type { ConsensusPresetsDoc, Draft, EngineDoc, Plan } from '../../../shared/api';
import { formatBytes, formatInteger, formatList } from '../../../shared/lib';
import { copy, copyCode } from '../../../shared/messages';
import { WhatIfCompare, WhyNot, planField, settingMeta, type PatchMeta, type Plain } from '../../../shared/plan';
import { Select, SeedInput, SettingMeta, Tag, TermHelp, cn } from '../../../shared/ui';
import { editAllEngines, isUsed, seedOf, type Device } from './engineModel';

const MIB = 1024 ** 2;

type Patch = (change: (draft: Draft) => Plain, meta?: PatchMeta) => void;

// ---- Repeatability ---------------------------------------------------------------------------------------------------------------------

export function Repeatability({ draft, plan, patch, replicatesEnabled, replicatesReason }: { draft: Draft; plan: Plan | null; patch: Patch; replicatesEnabled: boolean; replicatesReason: string | undefined }) {
  const seed = seedOf(draft.engines ?? [], plan?.engines ?? []);
  const used = (draft.engines ?? []).filter(isUsed);
  const replicates = used[0]?.replicates ?? 1;
  const [rerolled, setRerolled] = useState(false);
  const reasonId = useId();
  return (
    <section className="space-y-4 panel p-5" aria-labelledby={`${reasonId}-h`} data-section="repeatability" {...planField('engines', 'seed')}>
      <h3 id={`${reasonId}-h`} className="text-md font-[600] text-ink">
        {copy('plan.engines.repeatability')}
      </h3>
      {seed.value === null ? (
        <p className="text-sm text-ink-2" data-seed-pending="">
          {copy('plan.engines.seed_pending')}
        </p>
      ) : (
        <SeedInput
          value={seed.value}
          typed={seed.given && !rerolled}
          onChange={(next, by) => {
            setRerolled(by === 'rerolled');
            patch((d) => editAllEngines(d, (e) => ({ ...e, seeds: [next] }), isUsed), settingMeta({ step: 'engines', id: 'engines:seed', label: copy('ui.seed.label'), from: formatInteger(seed.value ?? next), to: formatInteger(next) }));
          }}
        />
      )}
      {seed.value !== null && seed.given ? (
        <SettingMeta
          defaultText={copy('plan.settings.seed_chosen')}
          changed
          valueKey={seed.value}
          resetLabel={copy('ui.setting.reset_named', { label: copy('ui.seed.label') })}
          resetTo={copy('ui.setting.reset_to', { value: copy('plan.settings.seed_chosen') })}
          onReset={() => patch((d) => editAllEngines(d, (e) => ({ ...e, seeds: [] }), isUsed), settingMeta({ step: 'engines', id: 'engines:seed', label: copy('ui.seed.label'), from: formatInteger(seed.value ?? 0), to: copy('plan.settings.seed_chosen'), reset: true }))}
        />
      ) : null}
      <fieldset className="min-w-0 space-y-1 border-0 p-0" data-replicates="">
        <legend className="mb-1 text-sm font-[500] text-ink">
          <span className="inline-flex items-center gap-2">
            {copy('plan.engines.replicates')}
            <TermHelp term="replicate" />
          </span>
        </legend>
        <div className="flex flex-wrap items-center gap-4">
          {([1, 3, 5] as const).map((n) => (
            <label key={n} className={cn('flex items-center gap-2', replicatesEnabled ? 'cursor-pointer' : 'cursor-not-allowed text-ink-disabled')}>
              <input
                type="radio"
                name={`${reasonId}-replicates`}
                value={n}
                checked={replicates === n}
                disabled={!replicatesEnabled}
                aria-describedby={replicatesEnabled ? undefined : reasonId}
                onChange={() => patch((d) => editAllEngines(d, (e) => ({ ...e, replicates: n }), isUsed), settingMeta({ step: 'engines', id: 'engines:replicates', label: copy('plan.engines.replicates'), from: String(replicates), to: String(n) }))}
                className="h-5 w-5 accent-[var(--ink-1)]"
              />
              <span>{n}</span>
            </label>
          ))}
        </div>
        {replicatesEnabled ? <p className="text-sm text-ink-2">{copy('plan.engines.replicates_help', { n: String(Math.max(1, replicates)) })}</p> : <WhyNot id={reasonId} reason={replicatesReason ?? ''} />}
        {replicatesEnabled ? (
          <SettingMeta
            defaultText="1"
            changed={replicates !== 1}
            valueKey={replicates}
            resetLabel={copy('ui.setting.reset_named', { label: copy('plan.engines.replicates') })}
            resetTo={copy('ui.setting.reset_to', { value: '1' })}
            onReset={() => patch((d) => editAllEngines(d, (e) => ({ ...e, replicates: 1 }), isUsed), settingMeta({ step: 'engines', id: 'engines:replicates', label: copy('plan.engines.replicates'), from: String(replicates), to: '1', reset: true }))}
            compare={<WhatIfCompare label={copy('plan.engines.replicates')} yoursText={String(replicates)} defaultText="1" toDefault={(d) => editAllEngines(d, (e) => ({ ...e, replicates: 1 }), isUsed)} onUseDefault={() => patch((d) => editAllEngines(d, (e) => ({ ...e, replicates: 1 }), isUsed), settingMeta({ step: 'engines', id: 'engines:replicates', label: copy('plan.engines.replicates'), from: String(replicates), to: '1', reset: true }))} />}
            compareLabel={copy('plan.engines.replicates')}
          />
        ) : null}
      </fieldset>
    </section>
  );
}

// ---- Hardware ----------------------------------------------------------------------------------------------------------------------------

export function Hardware({ draft, devices, engines, patch }: { draft: Draft; devices: Device[]; engines: EngineDoc[]; patch: Patch }) {
  const id = useId();
  const usesDevice = (e: { id: string }) => engines.find((x) => x.id === e.id)?.device_kind !== 'none';
  const current = (draft.engines ?? []).find((e) => isUsed(e) && usesDevice(e))?.device ?? '';
  const options = [
    { value: '', label: copy('plan.engines.device_default') },
    ...devices.map((d) => ({
      value: d.id,
      label: d.freeMb === null ? d.name : copy('plan.engines.device_option', { name: d.name, free: formatBytes(d.freeMb * MIB), total: formatBytes(d.totalMb * MIB) }),
      disabledReason: d.allowed ? undefined : copy('plan.engines.device_not_allowed'),
    })),
  ];
  return (
    <section className="space-y-3 panel p-5" aria-labelledby={`${id}-h`} data-section="hardware" {...planField('engines', 'device')}>
      <h3 id={`${id}-h`} className="text-md font-[600] text-ink">
        {copy('plan.engines.hardware')}
      </h3>
      <p className="text-sm text-ink-2">{copy('plan.engines.run_on')}</p>
      {devices.length === 0 ? (
        <p className="text-sm text-ink-2" data-no-gpu="">
          {copy('plan.engines.no_gpu')}
        </p>
      ) : (
        <Select
          label={copy('plan.engines.device_label')}
          help={copy('plan.engines.device_help')}
          value={current}
          options={options}
          onChange={(value) =>
            patch(
              (d) => editAllEngines(d, (e) => ({ ...e, device: value === '' ? null : value }), (e) => isUsed(e) && usesDevice(e)),
              settingMeta({ step: 'engines', id: 'engines:device', label: copy('plan.engines.device_label'), from: options.find((o) => o.value === current)?.label ?? current, to: options.find((o) => o.value === value)?.label ?? value }),
            )
          }
        />
      )}
      {devices.length > 0 ? (
        <SettingMeta
          defaultText={copy('plan.engines.device_default')}
          changed={current !== ''}
          valueKey={current}
          resetLabel={copy('ui.setting.reset_named', { label: copy('plan.engines.device_label') })}
          resetTo={copy('ui.setting.reset_to', { value: copy('plan.engines.device_default') })}
          onReset={() =>
            patch(
              (d) => editAllEngines(d, (e) => ({ ...e, device: null }), (e) => isUsed(e) && usesDevice(e)),
              settingMeta({ step: 'engines', id: 'engines:device', label: copy('plan.engines.device_label'), from: options.find((o) => o.value === current)?.label ?? current, to: copy('plan.engines.device_default'), reset: true }),
            )
          }
        />
      ) : null}
    </section>
  );
}

// ---- Combine engines -----------------------------------------------------------------------------------------------------------------------

export function CombineEngines({ draft, presets, engineNames, patch }: { draft: Draft; presets: ConsensusPresetsDoc['presets']; engineNames: (id: string) => string; patch: Patch }) {
  const uid = useId();
  const used = new Set((draft.engines ?? []).filter(isUsed).map((e) => e.id));
  const mode = draft.consensus?.mode ?? 'separate';
  const recipeId = draft.consensus?.recipe_id ?? null;
  const normal = presets.filter((p) => !p.compatibility);
  const legacy = presets.filter((p) => p.compatibility);
  const choose = (id: string | null) =>
    patch(() => {
      const preset = id ? presets.find((p) => p.id === id) : undefined;
      return { consensus: preset ? { mode: 'recipe', recipe_id: preset.id, terms: null, method: preset.method } : { mode: 'separate', recipe_id: null, terms: null } };
    });

  const option = (key: string, checked: boolean, title: string, detail: string | null, disabled: string | undefined, onPick: () => void) => {
    const id = `${uid}-${key}`;
    return (
      <div key={key} className={cn('rounded-2 border p-3', checked ? 'border-ink bg-surface-2' : 'border-line-2 bg-surface-1')}>
        <label htmlFor={id} className={cn('flex items-start gap-3', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
          <input id={id} type="radio" name={`${uid}-combine`} checked={checked} disabled={Boolean(disabled)} onChange={onPick} aria-describedby={disabled ? `${id}-why` : undefined} className="mt-1 h-5 w-5 shrink-0 accent-[var(--ink-1)]" />
          <span className={cn('min-w-0 flex-1 font-[500]', disabled ? 'text-ink-disabled' : 'text-ink')}>
            {title}
            {detail ? <span className="block text-sm font-[400] text-ink-2">{detail}</span> : null}
          </span>
        </label>
        {disabled ? <WhyNot id={`${id}-why`} className="pl-8" reason={disabled} /> : null}
      </div>
    );
  };

  const recipe = (p: ConsensusPresetsDoc['presets'][number]) => {
    const missing = (p.engines ?? []).filter((e) => !used.has(e));
    const warningText = p.warning ? copyCode('engines', p.warning, 'title', undefined, p.warning) : null;
    return option(
      p.id,
      mode === 'recipe' && recipeId === p.id,
      p.title,
      [p.formula, warningText].filter(Boolean).join(' · ') || null,
      missing.length > 0 ? copy('plan.engines.combine_needs', { engines: formatList(missing.map(engineNames)) }) : undefined,
      () => choose(p.id),
    );
  };

  return (
    <section className="space-y-3 panel p-5" data-section="combine" {...planField('engines', 'consensus')}>
      <fieldset className="min-w-0 space-y-3 border-0 p-0">
        <legend className="mb-2 text-md font-[600] text-ink">{copy('plan.engines.combine_title')}</legend>
        <div className="grid gap-2">
          {option('separate', mode === 'separate', copy('plan.engines.combine_separate'), null, undefined, () => choose(null))}
          {normal.map(recipe)}
        </div>
        {legacy.length > 0 ? (
          <details className="rounded-2 border border-line-2">
            <summary className="cursor-pointer px-3 py-2 text-sm font-[500] text-ink">
              {copy('plan.engines.combine_compatibility')} <Tag>{legacy.length}</Tag>
            </summary>
            <div className="grid gap-2 px-3 pb-3">{legacy.map(recipe)}</div>
          </details>
        ) : null}
      </fieldset>
      <p className="text-sm text-ink-2">{copy('plan.engines.combine_note')}</p>
    </section>
  );
}
