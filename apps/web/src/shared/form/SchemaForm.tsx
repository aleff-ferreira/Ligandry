// SchemaForm (UX_SPEC 10.7, 4.4): one control anatomy for every parameter of every engine, generated from the engine's JSON
// schema plus its `x-ligandry` annotations, so no per-engine form code exists in a page (L2, AC-NEW.ENGINES-02).
//
// Each control shows: its label, one sentence of help (always visible, never a tooltip), the unit, the recommended band drawn
// on the track separately from the hard limit, the engine default with Reset, the warnings of the rules the server enforces,
// and its level. Basic and Advanced parameters are asked; Managed ones are listed read-only (`ManagedList`); parameters
// without annotations appear only with Expert controls on.
import { useMemo, type ReactNode } from 'react';
import type { Fix, Notice } from '../api';
import { formatDecimal } from '../lib';
import { copy } from '../messages';
import { Button, NumberField, ProvenanceChip, Select, Slider, StatusPill, Switch, TextField, cn, type ProvenanceKind } from '../ui';
import { evaluate } from './expression';
import { defaultValues, groupTitle, type FormField, type Level, type NormalizedSchema } from './schema';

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
  /** Unique per form: ids of controls must not collide between two engine cards. */
  idPrefix: string;
  className?: string;
}

/** How many decimals a number is shown with: those its own bounds and defaults carry. Display only. */
function decimalsFor(field: FormField): number {
  if (field.type === 'integer') return 0;
  const samples = [field.engineDefault, field.schemaDefault, field.minimum, field.maximum, field.recommended?.min, field.recommended?.max, field.multipleOf];
  let most = 0;
  for (const s of samples) {
    if (typeof s !== 'number') continue;
    const text = String(s);
    const dot = text.indexOf('.');
    if (dot >= 0 && !text.includes('e')) most = Math.max(most, text.length - dot - 1);
  }
  return Math.min(4, most || 1);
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

function Control({ field, value, onChange, mark, id, optionLabel }: { field: FormField; value: unknown; onChange: (v: unknown) => void; mark: ReactNode; id: string; optionLabel: NonNullable<SchemaFormProps['optionLabel']> }) {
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
            id={id}
            label={field.label}
            help={field.help}
            mark={mark}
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
      return <TextField id={id} label={field.label} help={field.help} mark={mark} value={value === undefined || value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
  }
}

function FieldRow({ field, value, schemaProps, id, rules }: { field: FormField; value: unknown; schemaProps: SchemaFormProps; id: string; rules: readonly Notice[] }) {
  const { onChange, chosen, provenance, onFix, optionLabel } = schemaProps;
  const isChosen = chosen?.has(field.key) ?? false;
  const kind = provenance?.[field.key];
  const mark = isChosen ? <ProvenanceChip kind="chosen" showAll /> : kind && kind !== 'default' ? <ProvenanceChip kind={kind} /> : null;
  const differs = field.engineDefault !== undefined && JSON.stringify(field.engineDefault) !== JSON.stringify(value);
  const requiresMissing = field.requires.filter((req) => value !== undefined && value !== null && value !== false && value !== '' && (schemaProps.values[req] === undefined || schemaProps.values[req] === null || schemaProps.values[req] === ''));
  return (
    <div className="space-y-1.5 border-b border-line py-3 last:border-0" data-field={field.key} data-level={field.level}>
      <Control field={field} value={value} onChange={(v) => onChange(field.key, v)} mark={mark} id={id} optionLabel={optionLabel ?? ((_field, option) => String(option))} />
      {field.costHint?.text ? <p className="text-sm text-ink-3">{field.costHint.text}</p> : null}
      {field.engineDefault !== undefined && field.kind !== 'switch' ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
          <span>{copy('ui.slider.engine_default', { value: typeof field.engineDefault === 'number' ? formatDecimal(field.engineDefault, decimalsFor(field)) : String(field.engineDefault) })}</span>
          {differs ? (
            <Button size="sm" variant="ghost" onClick={() => onChange(field.key, field.engineDefault)} aria-label={copy('plan.form.reset_named', { label: field.label })}>
              {copy('ui.action.reset')}
            </Button>
          ) : null}
        </p>
      ) : differs ? (
        <Button size="sm" variant="ghost" onClick={() => onChange(field.key, field.engineDefault)} aria-label={copy('plan.form.reset_named', { label: field.label })}>
          {copy('ui.action.reset')}
        </Button>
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

export function SchemaForm(props: SchemaFormProps) {
  const { schema, values, notices = [], expert = false, skipKinds = ['seed', 'device', 'file'], idPrefix, className } = props;
  const all = useMemo(() => ({ ...defaultValues(schema), ...values }), [schema, values]);

  // The fields the person is asked about, by level.
  const shown = schema.fields.filter((f) => !skipKinds.includes(f.kind) && evaluate(f.visibleIf, all));
  const asked = (level: Level) => shown.filter((f) => f.level === level && (f.annotated || expert));
  const basic = asked('basic');
  const advanced = asked('advanced');
  const expertOnly = expert ? shown.filter((f) => f.level === 'expert' || !f.annotated) : [];

  const render = (fields: FormField[]) => {
    const groupNames = [...new Set(fields.map((f) => f.group))];
    const ordered = groupNames.sort((a, b) => (schema.groups.find((g) => g.title === a)?.order ?? 99) - (schema.groups.find((g) => g.title === b)?.order ?? 99));
    return ordered.map((group) => (
      <div key={group} className="space-y-0" data-field-group={group}>
        <h5 className="pt-2 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{groupTitle(group)}</h5>
        {fields
          .filter((f) => f.group === group)
          .map((f) => (
            <FieldRow key={f.key} field={f} value={all[f.key]} schemaProps={{ ...props, values: all }} id={`${idPrefix}-${f.key}`} rules={notices.filter((n) => f.warnings.includes(n.code))} />
          ))}
      </div>
    ));
  };

  if (basic.length + advanced.length + expertOnly.length === 0) {
    return (
      <p className={cn('text-sm text-ink-2', className)} data-schema-form="empty">
        {copy('plan.form.nothing_to_set')}
      </p>
    );
  }
  return (
    <div className={cn('space-y-3', className)} data-schema-form="">
      {basic.length > 0 ? <div>{render(basic)}</div> : null}
      {advanced.length > 0 ? (
        <Section title={copy('plan.form.advanced')} count={advanced.length}>
          {render(advanced)}
        </Section>
      ) : null}
      {expertOnly.length > 0 ? (
        <Section title={copy('plan.form.expert')} count={expertOnly.length}>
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
