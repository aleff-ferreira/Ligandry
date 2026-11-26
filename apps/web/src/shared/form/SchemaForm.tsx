// SchemaForm (UX_SPEC 10.7, 4.4): one control anatomy for every parameter of every engine, generated from the engine's JSON
// schema plus its `x-ligandry` annotations, so no per-engine form code exists in a page (L2, AC-NEW.ENGINES-02).
//
// Each control shows: its label, one sentence of help (always visible, never a tooltip), the unit, the recommended band drawn
// on the track separately from the hard limit, the engine default with Reset, the warnings of the rules the server enforces,
// and its level. Basic and Advanced parameters are asked; Managed ones are listed read-only (`ManagedList`); parameters
// without annotations appear only with Expert controls on.
import { useMemo, type ReactNode } from 'react';
import type { Fix, Notice } from '../api';
import { copy, hasCopy } from '../messages';
import { Button, FieldFixes, NumberField, ProvenanceChip, Select, SettingMeta, Slider, StatusPill, Switch, TextField, cn, useResetKey, type ProvenanceKind } from '../ui';
import { evaluate } from './expression';
import { defaultValues, decimalsFor, groupTitle, type FormField, type Level, type NormalizedSchema } from './schema';
import { showNumber } from './validate';
import { useCheckedNumber } from './useCheckedNumber';

export interface SchemaFormProps {
  schema: NormalizedSchema;
  /** The values the controls show: the effective values, not only what the person typed. */
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  /** The parameters the person changed: they carry `chosen by you` and a Reset. */
  chosen?: ReadonlySet<string>;
  /** Provenance by parameter from the Plan (`preset`, `managed`, `derived`, `policy`). */
  provenance?: Record<string, ProvenanceKind>;
  /** Notices of the rules the server enforces; a field lists those whose code is in its `warnings`. */
  notices?: readonly Notice[];
  onFix?: (fix: Fix) => void;
  /** Expert controls on (Settings, Advanced): unannotated parameters and the `expert` level appear. */
  expert?: boolean;
  /** Parameters of these kinds are asked elsewhere (the seed in Repeatability, the device in Hardware). */
  skipKinds?: readonly FormField['kind'][];
  /** Text for an option of a choice (`engines.adg.param.lsmet.option.sd`); the raw value when the catalogue has none. */
  optionLabel?: (field: FormField, value: unknown) => string;
  /** What each parameter returns to: the value its preset sets, else the engine default; and where that comes from (4.4). */
  baselineOf?: (field: FormField) => FieldBaseline | undefined;
  /** Puts one parameter back to its baseline (the page removes what the person set). Without it, Reset writes the baseline value. */
  onReset?: (key: string) => void;
  /** The body of Compare for a changed parameter; the button appears only when a body is given. */
  renderCompare?: (field: FormField, view: { yoursText: string; defaultText: string; reset: () => void }) => ReactNode;
  /** Only the parameters that match (the search of the Advanced panel); sections open while it is set. */
  query?: string;
  /** Opens the inner advanced section (e.g. when Custom effort is active). */
  openAdvanced?: boolean;
  /** Unique per form: ids of controls must not collide between two engine cards. */
  idPrefix: string;
  className?: string;
}

export interface FieldBaseline {
  value: unknown;
  source: 'engine' | 'preset';
  presetTitle?: string;
}

const asNumber = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function RuleLines({ notices, onFix }: { notices: readonly Notice[]; onFix?: (fix: Fix) => void }) {
  if (notices.length === 0) return null;
  return (
    <ul className="space-y-1" data-field-rules="">
      {notices.map((n) => (
        <li key={n.id} className="space-y-1 text-sm" data-rule={n.code} data-severity={n.severity}>
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill kind={n.severity} />
            <span className="text-ink">{n.title}</span>
            <span className="mono text-xs text-ink-3">{n.code}</span>
          </div>
          {n.cause ? <p className="text-ink-2">{n.cause}</p> : null}
          {onFix && n.fixes.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {n.fixes.map((fix) => (
                <Button key={fix.id} size="sm" variant="primary" onClick={() => onFix(fix)}>
                  {fix.label}
                </Button>
              ))}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The glossary term that explains a parameter: the glossary decides (an entry named after the parameter's key), the form holds no list of jargon. */
const termOf = (field: FormField): string | undefined => (hasCopy(`ui.glossary.${field.key}.name`) ? field.key : undefined);

function Control({ field, value, onChange, mark, id, optionLabel, error, nonce }: { field: FormField; value: unknown; onChange: (v: unknown) => void; mark: ReactNode; id: string; optionLabel: NonNullable<SchemaFormProps['optionLabel']>; error?: string; nonce?: number }) {
  // A value the adapter ignores today is a fact with its reason, not a control that cannot be used.
  if (!field.honoured) {
    return (
      <div className="space-y-1" data-not-used="">
        <p className="flex flex-wrap items-center gap-2 text-sm font-[500] text-ink">
          {field.label}
          {mark}
        </p>
        {field.help ? <p className="text-sm text-ink-2">{field.help}</p> : null}
        <p className="text-sm text-ink">
          <output className="mono" aria-describedby={`${id}-why`}>
            {value === undefined || value === null ? '' : field.kind === 'choice' ? optionLabel(field, value) : String(value)}
          </output>
        </p>
        <p id={`${id}-why`} className="text-sm text-ink-2" data-why-not="">
          {copy('plan.form.not_used_yet')}
        </p>
      </div>
    );
  }
  switch (field.kind) {
    case 'switch':
      return (
        <Switch
          id={id}
          label={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span className="font-[500]">{field.label}</span>
              {mark}
            </span>
          }
          help={field.help}
          checked={value === true}
          onChange={onChange}
        />
      );
    case 'choice': {
      const options = (field.options ?? []).map((o) => ({ value: String(o), label: optionLabel(field, o) }));
      return (
        <Select
          id={id}
          label={field.label}
          term={termOf(field)}
          help={field.help}
          mark={mark}
          value={value === undefined || value === null ? '' : String(value)}
          options={options}
          placeholder={copy('ui.select.placeholder')}
          onChange={(v) => onChange((field.options ?? []).find((o) => String(o) === v) ?? v)}
        />
      );
    }
    case 'number': {
      const n = asNumber(value);
      const decimals = decimalsFor(field);
      const step = field.multipleOf ?? (field.type === 'integer' ? 1 : 10 ** -Math.max(1, decimals - 1));
      const bounded = field.minimum !== null && field.maximum !== null && field.maximum > field.minimum;
      return (
        <div className="space-y-1">
          <NumberField
            key={nonce}
            id={id}
            label={field.label}
            term={termOf(field)}
            help={field.help}
            mark={mark}
            error={error}
            value={n}
            onChange={(v) => onChange(v)}
            unit={field.unit ?? undefined}
            min={field.minimum ?? undefined}
            max={field.maximum ?? undefined}
            step={step}
            decimals={decimals}
          />
          {bounded && n !== null ? (
            <Slider
              label={field.label}
              term={termOf(field)}
              labelHidden
              value={n}
              onChange={(v) => onChange(v)}
              min={field.minimum as number}
              max={field.maximum as number}
              step={step}
              decimals={decimals}
              unit={field.unit ?? undefined}
              recommended={field.recommended}
              engineDefault={asNumber(field.engineDefault)}
            />
          ) : null}
        </div>
      );
    }
    default:
      return <TextField id={id} label={field.label} term={termOf(field)} help={field.help} mark={mark} value={value === undefined || value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
  }
}

function FieldRow({ field, value, schemaProps, id, rules }: { field: FormField; value: unknown; schemaProps: SchemaFormProps; id: string; rules: readonly Notice[] }) {
  const { onChange, chosen, provenance, onFix, optionLabel, baselineOf, onReset, renderCompare } = schemaProps;
  const optionText = optionLabel ?? ((_field: FormField, option: unknown) => String(option));
  const isChosen = chosen?.has(field.key) ?? false;
  const kind = provenance?.[field.key];
  const mark = isChosen ? <ProvenanceChip kind="chosen" showAll /> : kind && kind !== 'default' ? <ProvenanceChip kind={kind} /> : null;
  // What this parameter returns to: the preset's value, else the engine default (4.4). Without either there is nothing to compare with.
  const baseline: FieldBaseline | undefined = baselineOf?.(field) ?? (field.engineDefault !== undefined ? { value: field.engineDefault, source: 'engine' } : undefined);
  const differs = baseline !== undefined && JSON.stringify(baseline.value) !== JSON.stringify(value);
  const requiresMissing = field.requires.filter((req) => value !== undefined && value !== null && value !== false && value !== '' && (schemaProps.values[req] === undefined || schemaProps.values[req] === null || schemaProps.values[req] === ''));

  const text = (v: unknown): string => {
    if (typeof v === 'number') return showNumber(field, v);
    if (typeof v === 'boolean') return v ? copy('plan.engines.on') : copy('plan.engines.off');
    if (v === undefined || v === null) return '';
    return field.kind === 'choice' ? optionText(field, v) : String(v);
  };

  // A typed number is checked against the schema at once (4.8): out of range, not whole, off the step. It is not written to the draft while it is
  // invalid, so the Plan keeps computing from the last good value; the message says what is wrong and the buttons say how to fix it.
  const checked = useCheckedNumber(field, id, (v) => onChange(field.key, v), typeof value === 'number' ? value : null);
  const commit = (v: unknown) => {
    if (field.kind === 'number' && field.honoured && (typeof v === 'number' || v === null)) checked.commit(v);
    else onChange(field.key, v);
  };

  const doReset = () => {
    checked.settle();
    if (onReset) onReset(field.key);
    else if (baseline) onChange(field.key, baseline.value);
  };
  const rowRef = useResetKey<HTMLDivElement>(differs, doReset);
  const resetLabel = baseline?.source === 'preset' ? copy('plan.settings.reset_preset', { label: field.label, preset: baseline.presetTitle ?? '' }) : copy('plan.form.reset_named', { label: field.label });
  return (
    <div ref={rowRef} className="space-y-1.5 border-b border-line py-3 last:border-0" data-field={field.key} data-level={field.level} data-changed={differs ? 'true' : 'false'}>
      <Control field={field} value={value} onChange={commit} mark={mark} id={id} optionLabel={optionText} error={checked.error} nonce={checked.nonce} />
      <FieldFixes fixes={checked.fixes} />
      {field.costHint?.text ? <p className="text-sm text-ink-3">{field.costHint.text}</p> : null}
      {baseline ? (
        <SettingMeta
          defaultText={text(baseline.value)}
          defaultWhy={baseline.source === 'preset' ? copy('plan.settings.from_preset', { preset: baseline.presetTitle ?? '' }) : copy('plan.settings.from_engine')}
          changed={differs}
          valueKey={value}
          onReset={doReset}
          resetLabel={resetLabel}
          resetTo={copy('ui.setting.reset_to', { value: text(baseline.value) })}
          compare={renderCompare && differs ? renderCompare(field, { yoursText: text(value), defaultText: text(baseline.value), reset: doReset }) : undefined}
          compareLabel={field.label}
        />
      ) : null}
      {requiresMissing.length > 0 ? (
        <p className="text-sm text-warn-text" data-requires="">
          {copy('plan.form.requires', { fields: requiresMissing.join(', ') })}
        </p>
      ) : null}
      <RuleLines notices={rules} onFix={onFix} />
    </div>
  );
}

function Section({ title, count, children, open = false }: { title: string; count: number; children: ReactNode; open?: boolean }) {
  return (
    <details className="rounded-2 border border-line-2 bg-surface-1" open={open}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-[500] text-ink">
        {title} <span className="num text-ink-3">({count})</span>
      </summary>
      <div className="px-3 pb-2">{children}</div>
    </details>
  );
}

/** The parameters a person is asked about right now, by level: what the form draws, and what the Advanced panel counts. */
export function visibleFields(schema: NormalizedSchema, values: Record<string, unknown>, expert = false, skipKinds: readonly FormField['kind'][] = ['seed', 'device', 'file']): { basic: FormField[]; advanced: FormField[]; expertOnly: FormField[] } {
  const all = { ...defaultValues(schema), ...values };
  const shown = schema.fields.filter((f) => !skipKinds.includes(f.kind) && evaluate(f.visibleIf, all));
  const asked = (level: Level) => shown.filter((f) => f.level === level && (f.annotated || expert));
  return { basic: asked('basic'), advanced: asked('advanced'), expertOnly: expert ? shown.filter((f) => f.level === 'expert' || !f.annotated) : [] };
}

const matchesQuery = (field: FormField, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return [field.label, field.help, field.key, field.unit ?? ''].some((part) => part.toLowerCase().includes(q));
};

export function SchemaForm(props: SchemaFormProps) {
  const { schema, values, notices = [], expert = false, skipKinds = ['seed', 'device', 'file'], idPrefix, className, query = '', openAdvanced = false } = props;
  const all = useMemo(() => ({ ...defaultValues(schema), ...values }), [schema, values]);

  // The fields the person is asked about, by level; a search keeps only the ones that match and opens the folds that hold them.
  const found = visibleFields(schema, values, expert, skipKinds);
  const searching = query.trim() !== '';
  const basic = found.basic.filter((f) => matchesQuery(f, query));
  const advanced = found.advanced.filter((f) => matchesQuery(f, query));
  const expertOnly = found.expertOnly.filter((f) => matchesQuery(f, query));

  const render = (fields: FormField[]) => {
    const groupNames = [...new Set(fields.map((f) => f.group))];
    const ordered = groupNames.sort((a, b) => (schema.groups.find((g) => g.title === a)?.order ?? 99) - (schema.groups.find((g) => g.title === b)?.order ?? 99));
    return ordered.map((group) => (
      <div key={group} className="space-y-0" data-field-group={group}>
        <h5 className="pt-2 legend">{groupTitle(group)}</h5>
        {fields
          .filter((f) => f.group === group)
          .map((f) => (
            <FieldRow key={f.key} field={f} value={all[f.key]} schemaProps={{ ...props, values: all }} id={`${idPrefix}-${f.key}`} rules={notices.filter((n) => f.warnings.includes(n.code))} />
          ))}
      </div>
    ));
  };

  if (found.basic.length + found.advanced.length + found.expertOnly.length === 0) {
    return (
      <p className={cn('text-sm text-ink-2', className)} data-schema-form="empty">
        {copy('plan.form.nothing_to_set')}
      </p>
    );
  }
  if (searching && basic.length + advanced.length + expertOnly.length === 0) {
    return (
      <p className={cn('text-sm text-ink-2', className)} data-schema-form="no-match" role="status">
        {copy('ui.setting.search_none', { query: query.trim() })}
      </p>
    );
  }
  return (
    <div className={cn('space-y-3', className)} data-schema-form="">
      {basic.length > 0 ? <div>{render(basic)}</div> : null}
      {advanced.length > 0 ? (
        <Section title={copy('plan.form.advanced')} count={advanced.length} open={searching || openAdvanced}>
          {render(advanced)}
        </Section>
      ) : null}
      {expertOnly.length > 0 ? (
        <Section title={copy('plan.form.expert')} count={expertOnly.length} open={searching}>
          {render(expertOnly)}
        </Section>
      ) : null}
    </div>
  );
}

/** `Ligandry sets these (managed)`: the parameters the platform chooses, read-only, each with where its value came from (L4). */
export function ManagedList({ entries, className }: { entries: readonly { key: string; label: string; value: unknown; unit?: string | null; why?: string }[]; className?: string }) {
  if (entries.length === 0) return <p className={cn('text-sm text-ink-2', className)}>{copy('plan.form.managed_none')}</p>;
  return (
    <dl className={cn('grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm', className)} data-managed-list="">
      {entries.map((e) => (
        <div key={e.key} className="contents">
          <dt className="text-ink-2">{e.label}</dt>
          <dd className="mono text-ink">
            {typeof e.value === 'object' && e.value !== null ? JSON.stringify(e.value) : String(e.value ?? '')}
            {e.unit ? <span className="unit"> {e.unit}</span> : null}
            {e.why ? <span className="ml-2 font-sans text-xs text-ink-3">{e.why}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
