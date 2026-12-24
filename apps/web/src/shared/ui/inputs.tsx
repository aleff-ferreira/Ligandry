// Inputs (UX_SPEC 8.13): TextField, NumberField (unit suffix, steppers, min and max messages), Slider (recommended band
// and engine-default tick), Select, Combobox, SegmentedControl, Checkbox, Switch, ChoiceCard, FileDrop (with a button
// twin), ResidueInput, SmilesInput, SeedInput. Validation text sits below the control and is linked by id; units are
// never placeholders; NumberField formats with Intl through format.ts and never parseFloat on text (8.13).
import * as RadixCheckbox from '@radix-ui/react-checkbox';
import * as RadixRadio from '@radix-ui/react-radio-group';
import * as RadixSlider from '@radix-ui/react-slider';
import * as RadixSwitch from '@radix-ui/react-switch';
import { Check, ChevronDown, Dices, HelpCircle, Minus, Plus, Upload } from 'lucide-react';
import { forwardRef, useId, useMemo, useRef, useState, type ChangeEvent, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { describedBy, formatBytes, formatDecimal, formatInteger, useGlide } from '../lib';
import { copy, hasCopy } from '../messages';
import { Button, IconButton } from './Button';
import { cn } from './cn';
import { Term } from './misc';
import { readNumber } from './numberText';
import { useReportFieldError } from './settings';

// ---- Field frame ----------------------------------------------------------------------------------------------------------
export interface FieldProps {
  label: string;
  /** One sentence of help under the label (never in a placeholder). */
  help?: ReactNode;
  /** The validation message, below the control, linked by aria-describedby. */
  error?: string;
  /** Provenance chip or evidence chip next to the label. */
  mark?: ReactNode;
  /** A glossary term (`ui.glossary.<term>`) that explains the label in one plain sentence: a small help button beside it, opening on focus too (9.1). */
  term?: string;
  required?: boolean;
  className?: string;
  labelHidden?: boolean;
}

function useField(props: FieldProps, explicitId?: string) {
  const gen = useId();
  const id = explicitId ?? gen;
  const helpId = props.help ? `${id}-help` : undefined;
  const errorId = props.error ? `${id}-error` : undefined;
  return { id, helpId, errorId, describedBy: describedBy(helpId, errorId) };
}

/** The small help button beside a label: the glossary's one plain sentence for `term` (A.5), opening on focus too. Nothing is drawn for a term the catalogue does not hold. */
export function TermHelp({ term, className }: { term: string | undefined; className?: string }) {
  if (!term || !hasCopy(`ui.glossary.${term}.name`)) return null;
  return (
    <Term term={term} className={cn('inline-flex items-center text-ink-3', className)}>
      <HelpCircle size={14} aria-hidden="true" />
    </Term>
  );
}

function Frame({ field, id, helpId, errorId, children }: { field: FieldProps; id: string; helpId?: string; errorId?: string; children: ReactNode }) {
  return (
    <div className={cn('flex flex-col gap-1', field.className)}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className={cn('text-sm font-[500] text-ink', field.labelHidden && 'sr-only')}>
          {field.label}
        </label>
        {/* A control whose label is hidden (the slider beside its number field) leaves the help to the visible one. */}
        {field.labelHidden ? null : <TermHelp term={field.term} />}
        {field.mark}
      </div>
      {field.help ? (
        <p id={helpId} className="text-sm text-ink-2">
          {field.help}
        </p>
      ) : null}
      {children}
      {field.error ? (
        <p id={errorId} className="text-sm text-crit-text" role="alert">
          {field.error}
        </p>
      ) : null}
    </div>
  );
}

// ---- TextField -------------------------------------------------------------------------------------------------------------
export interface TextFieldProps extends FieldProps, Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'required'> {
  mono?: boolean;
  inputClassName?: string;
  /** Why the field cannot be edited (2.8 Why-not): it is disabled and the reason is printed under it, linked by `aria-describedby`, as every other input does. */
  disabledReason?: string;
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField({ label, help, error, mark, required, className, labelHidden, term, mono, inputClassName, id: explicitId, disabledReason, disabled, ...rest }, ref) {
  const field = { label, help, error, mark, required, className, labelHidden, term };
  const f = useField(field, explicitId);
  const whyId = disabledReason ? `${f.id}-why` : undefined;
  return (
    <Frame field={field} id={f.id} helpId={f.helpId} errorId={f.errorId}>
      <input
        ref={ref}
        id={f.id}
        className={cn('control w-full', mono && 'mono', disabledReason && 'text-ink-disabled', inputClassName)}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy(f.helpId, f.errorId, whyId)}
        aria-required={required || undefined}
        disabled={Boolean(disabledReason) || disabled}
        {...rest}
      />
      {disabledReason ? (
        <p id={whyId} className="text-sm text-ink-2">
          {disabledReason}
        </p>
      ) : null}
    </Frame>
  );
});

export interface TextAreaProps extends FieldProps, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className' | 'required'> {
  mono?: boolean;
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ label, help, error, mark, required, className, labelHidden, term, mono, id: explicitId, rows = 4, ...rest }, ref) {
  const field = { label, help, error, mark, required, className, labelHidden, term };
  const f = useField(field, explicitId);
  return (
    <Frame field={field} id={f.id} helpId={f.helpId} errorId={f.errorId}>
      <textarea ref={ref} id={f.id} rows={rows} className={cn('control h-auto w-full resize-y py-2', mono && 'mono')} aria-invalid={error ? 'true' : undefined} aria-describedby={f.describedBy} {...rest} />
    </Frame>
  );
});

// ---- NumberField -----------------------------------------------------------------------------------------------------------
export interface NumberFieldProps extends FieldProps {
  value: number | null;
  onChange: (value: number | null) => void;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  /** Where Increase and Decrease start while the field is empty: the data's own end (a score near -8 does not start at 0). Without it, `min`, else 0. */
  origin?: number;
  decimals?: number;
  id?: string;
  disabledReason?: string;
  /** Text under the control naming the bounds the server set (`At least 1`, `At most 2,048`). */
  boundsFromServer?: boolean;
}

export { parseNumberText } from './numberText';

/** How many decimals a number is written with: 0.375 has three, 1e-7 seven, 12 none. */
function decimalPlaces(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const [mantissa = '', exponent = '0'] = n.toString().split('e');
  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent));
}

export function NumberField({ label, help, error, mark, required, className, labelHidden, term, value, onChange, unit, min, max, step = 1, origin, decimals, id: explicitId, disabledReason, boundsFromServer = true }: NumberFieldProps) {
  const field = { label, help, error, mark, required, className, labelHidden, term };
  const f = useField(field, explicitId);
  const fmt = (v: number) => (decimals === undefined ? (Number.isInteger(v) ? formatInteger(v) : formatDecimal(v, 2)) : formatDecimal(v, decimals));
  const [text, setText] = useState(value === null ? '' : fmt(value));
  // The text follows the value when the value changes from outside (a Reset, an Undo, a fix, the other tab's draft). This is the documented pattern for state
  // derived from a prop: the previous value is *state*, and the update is made while rendering. It must not be a ref written during render: React renders a
  // component twice in a development build, and the second pass then saw the ref already updated and missed the change (the charts re-keyed their fields around it).
  const [seen, setSeen] = useState(value);
  // What the person typed and this field handed to `onChange`, until the value comes back: a value that comes back as that is the field's own echo, and the
  // text they are typing stays as they typed it (`12.25` in a field that shows one decimal is not rewritten under their fingers). Any other change is from outside.
  const [sent, setSent] = useState<{ value: number | null } | null>(null);
  if (seen !== value) {
    setSeen(value);
    if (sent === null || sent.value !== value) setText(value === null ? '' : fmt(value));
    setSent(null);
  }
  // What the text says, read again on every render, so the message always follows the text and never a flag an earlier keystroke left behind. A comma is read by
  // the rules of numberText.ts (a decimal comma is the decimal mark; 1,234 is refused because it could be 1.234 or 1234), and a number that needed one says how.
  const reading = readNumber(text);
  const problem =
    reading.kind === 'bad'
      ? copy('ui.number.not_a_number')
      : reading.kind === 'ambiguous'
        ? copy('ui.number.ambiguous', { text: text.trim(), decimal: String(reading.decimal), whole: String(reading.whole) })
        : undefined;
  const readAs = reading.kind === 'value' && reading.reformatted ? copy('ui.number.read_as', { value: String(reading.value) }) : undefined;
  const readId = readAs ? `${f.id}-read` : undefined;
  // Text that cannot be read never reaches `onChange`, so a page that checks the numbers it is given (useCheckedNumber) never hears of it. The step still has to:
  // the problem goes to the error summary, which lists it and blocks Continue, because the draft holds the last text that was a number and the screen does not.
  useReportFieldError(problem ? { id: `${f.id}:text`, label, message: problem, fieldId: f.id } : null);
  const bounds: string[] = [];
  if (boundsFromServer && min !== undefined) bounds.push(copy('ui.number.min', { min: fmt(min) }));
  if (boundsFromServer && max !== undefined) bounds.push(copy('ui.number.max', { max: fmt(max) }));
  const boundsId = bounds.length ? `${f.id}-bounds` : undefined;
  const commit = (e: ChangeEvent<HTMLInputElement>) => {
    const typed = e.target.value;
    setText(typed);
    const next = readNumber(typed);
    if (next.kind === 'empty') {
      setSent({ value: null });
      onChange(null);
    } else if (next.kind === 'value') {
      setSent({ value: next.value });
      onChange(next.value);
    }
    // Text that is not a number, or that could be two: nothing is written; the message under the field says why.
  };
  const nudge = (dir: 1 | -1) => {
    // An empty field starts from the origin it was given (the data's own end), else from its minimum, else from zero.
    const base = value ?? origin ?? min ?? 0;
    // Binary floats do not add decimals exactly (0.7 + 0.1 = 0.7999999999999999): the step is taken in the decimals the base and the step are written with.
    const scale = 10 ** Math.min(12, Math.max(decimalPlaces(base), decimalPlaces(step)));
    let next = Math.round((base + dir * step) * scale) / scale + 0;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    onChange(next);
  };
  const disabled = Boolean(disabledReason);
  const whyId = disabledReason ? `${f.id}-why` : undefined;
  // The text on screen speaks first: a message from the parent is about the last number it was given.
  const msg = problem ?? error;
  return (
    <Frame field={{ ...field, error: msg }} id={f.id} helpId={f.helpId} errorId={msg ? `${f.id}-error` : undefined}>
      <div className="flex items-stretch">
        <div className={cn('control flex min-w-0 flex-1 items-center gap-2 rounded-r-none pr-2', disabled && 'text-ink-disabled')}>
          <input
            id={f.id}
            type="text"
            inputMode="decimal"
            className="num min-w-0 flex-1 bg-transparent outline-none"
            value={text}
            onChange={commit}
            disabled={disabled}
            aria-invalid={msg ? 'true' : undefined}
            aria-describedby={describedBy(f.helpId, msg ? `${f.id}-error` : undefined, boundsId, readId, whyId)}
            aria-required={required || undefined}
          />
          {unit ? <span className="unit text-sm">{unit}</span> : null}
        </div>
        {/* The field says why once (below); its two steppers are disabled and described by that text, not by a copy each. */}
        <IconButton label={copy('ui.number.decrease')} className="rounded-none border-l-0" onClick={() => nudge(-1)} disabledReason={disabledReason} reasonElsewhere={whyId} size="md">
          <Minus size={16} />
        </IconButton>
        <IconButton label={copy('ui.number.increase')} className="rounded-l-none border-l-0" onClick={() => nudge(1)} disabledReason={disabledReason} reasonElsewhere={whyId} size="md">
          <Plus size={16} />
        </IconButton>
      </div>
      {bounds.length ? (
        <p id={boundsId} className="text-xs text-ink-3">
          {bounds.join(' · ')}
        </p>
      ) : null}
      {readAs ? (
        <p id={readId} className="text-xs text-ink-3">
          {readAs}
        </p>
      ) : null}
      {disabledReason ? (
        <p id={whyId} className="text-sm text-ink-2">
          {disabledReason}
        </p>
      ) : null}
    </Frame>
  );
}

// ---- Slider ---------------------------------------------------------------------------------------------------------------
export interface SliderProps extends FieldProps {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  /** The recommended band drawn on the track (from x-ligandry.recommended, never a page constant). */
  recommended?: { min: number; max: number } | null;
  /** The engine default tick (x-ligandry.engine_default). */
  engineDefault?: number | null;
  id?: string;
  decimals?: number;
}

export function Slider({ label, help, error, mark, className, labelHidden, term, value, onChange, min, max, step = 1, unit, recommended, engineDefault, id: explicitId, decimals = 0 }: SliderProps) {
  const field = { label, help, error, mark, className, labelHidden, term };
  const f = useField(field, explicitId);
  const pct = (v: number) => `${((v - min) / (max - min || 1)) * 100}%`;
  return (
    <Frame field={field} id={f.id} helpId={f.helpId} errorId={f.errorId}>
      <div className="flex items-center gap-3">
        <RadixSlider.Root id={f.id} className="relative flex h-8 flex-1 touch-none select-none items-center" value={[value]} onValueChange={([v]) => onChange(v ?? value)} min={min} max={max} step={step} aria-describedby={f.describedBy}>
          <RadixSlider.Track data-groove="" className="relative h-1.5 flex-1 rounded-pill bg-surface-3">
            {recommended ? (
              <span className="absolute top-0 h-full rounded-pill bg-ink-3 opacity-60" style={{ left: pct(recommended.min), width: `calc(${pct(recommended.max)} - ${pct(recommended.min)})` }} title={copy('ui.slider.recommended', { min: formatDecimal(recommended.min, decimals), max: formatDecimal(recommended.max, decimals) })} />
            ) : null}
            <RadixSlider.Range className="absolute h-full rounded-pill bg-ink" />
            {typeof engineDefault === 'number' ? <span className="absolute top-[-4px] h-[14px] w-[2px] bg-ink-2" style={{ left: pct(engineDefault) }} title={copy('ui.slider.engine_default', { value: formatDecimal(engineDefault, decimals) })} /> : null}
          </RadixSlider.Track>
          <RadixSlider.Thumb data-key="" className="block h-5 w-5 rounded-pill border-2 border-ink bg-surface-1" aria-label={label} aria-valuetext={`${formatDecimal(value, decimals)}${unit ? ` ${unit}` : ''}`} />
        </RadixSlider.Root>
        <output className="num min-w-16 text-right text-sm" htmlFor={f.id}>
          {formatDecimal(value, decimals)}
          {unit ? <span className="unit"> {unit}</span> : null}
        </output>
      </div>
      {recommended || typeof engineDefault === 'number' ? (
        <p className="text-xs text-ink-3">
          {recommended ? copy('ui.slider.recommended', { min: formatDecimal(recommended.min, decimals), max: formatDecimal(recommended.max, decimals) }) : null}
          {recommended && typeof engineDefault === 'number' ? ' · ' : null}
          {typeof engineDefault === 'number' ? copy('ui.slider.engine_default', { value: formatDecimal(engineDefault, decimals) }) : null}
        </p>
      ) : null}
    </Frame>
  );
}

// ---- Select ---------------------------------------------------------------------------------------------------------------
export interface SelectOption {
  value: string;
  label: string;
  disabledReason?: string;
}
export interface SelectProps extends FieldProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  id?: string;
  placeholder?: string;
  disabledReason?: string;
}

/** A native select: the most accessible primitive; styled through the control class. */
export function Select({ label, help, error, mark, required, className, labelHidden, term, value, onChange, options, id: explicitId, placeholder, disabledReason }: SelectProps) {
  const field = { label, help, error, mark, required, className, labelHidden, term };
  const f = useField(field, explicitId);
  const whyId = disabledReason ? `${f.id}-why` : undefined;
  return (
    <Frame field={field} id={f.id} helpId={f.helpId} errorId={f.errorId}>
      <div className="relative">
        <select id={f.id} className="control w-full appearance-none pr-9" value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={describedBy(f.describedBy, whyId)} aria-invalid={error ? 'true' : undefined} disabled={Boolean(disabledReason)}>
          {placeholder ? (
            <option value="" disabled>
              {placeholder}
            </option>
          ) : null}
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={Boolean(o.disabledReason)}>
              {o.label}
              {o.disabledReason ? ` (${o.disabledReason})` : ''}
            </option>
          ))}
        </select>
        <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-3" />
      </div>
      {disabledReason ? (
        <p id={whyId} className="text-sm text-ink-2">
          {disabledReason}
        </p>
      ) : null}
    </Frame>
  );
}

// ---- Combobox -------------------------------------------------------------------------------------------------------------
export interface ComboboxProps extends FieldProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  id?: string;
  /** Shown when nothing matches. */
  emptyText?: string;
}

/** A text input with a filtered listbox (ARIA combobox pattern); arrows move, Enter picks, Esc closes. */
export function Combobox({ label, help, error, mark, required, className, labelHidden, term, value, onChange, options, id: explicitId, emptyText }: ComboboxProps) {
  const field = { label, help, error, mark, required, className, labelHidden, term };
  const f = useField(field, explicitId);
  const listId = `${f.id}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const filtered = useMemo(() => options.filter((o) => o.label.toLowerCase().includes(value.toLowerCase())), [options, value]);
  const pick = (o: SelectOption) => {
    onChange(o.label);
    setOpen(false);
  };
  return (
    <Frame field={field} id={f.id} helpId={f.helpId} errorId={f.errorId}>
      <div className="relative">
        <input
          id={f.id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && filtered[active] ? `${listId}-${active}` : undefined}
          aria-describedby={f.describedBy}
          className="control w-full pr-9"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
              setActive((a) => Math.min(filtered.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === 'Enter' && open && filtered[active]) {
              e.preventDefault();
              pick(filtered[active]);
            } else if (e.key === 'Escape') setOpen(false);
          }}
        />
        <IconButton label={copy('ui.combobox.open')} variant="ghost" size="sm" className="absolute right-1 top-1/2 -translate-y-1/2" onClick={() => setOpen((o) => !o)} tabIndex={-1}>
          <ChevronDown size={16} />
        </IconButton>
        {open ? (
          <ul id={listId} role="listbox" className="absolute left-0 right-0 top-full z-[var(--z-dialog)] mt-1 max-h-64 overflow-auto rounded-2 border border-line-2 bg-surface-2 p-1 shadow-pop">
            {filtered.length === 0 ? <li className="px-3 py-2 text-sm text-ink-3">{emptyText ?? copy('ui.combobox.no_match')}</li> : null}
            {filtered.map((o, i) => (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={cn('cursor-default rounded-1 px-3 py-2 text-sm', i === active && 'row-selected')}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(o);
                }}
                onMouseEnter={() => setActive(i)}
              >
                {o.label}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Frame>
  );
}

// ---- SegmentedControl ---------------------------------------------------------------------------------------------------
export interface SegmentedControlProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; disabledReason?: string }[];
  className?: string;
  size?: 'md' | 'sm';
}

/** A radio group drawn as segments (arrows move, Space selects). */
export function SegmentedControl({ label, value, onChange, options, className, size = 'md' }: SegmentedControlProps) {
  const segId = useId();
  const here = useGlide(segId);
  const disabledOptions = options.filter((o) => o.disabledReason);
  return (
    <div className={cn('inline-flex flex-col gap-1', className)}>
      <RadixRadio.Root aria-label={label} value={value} onValueChange={onChange} className="inline-flex self-start rounded-2 border border-line-input bg-inset p-0.5" data-glide="">
        {options.map((o) => {
          const whyId = o.disabledReason ? `${segId}-${o.value}-why` : undefined;
          return (
            <RadixRadio.Item
              key={o.value}
              value={o.value}
              disabled={Boolean(o.disabledReason)}
              aria-describedby={whyId}
              className={cn(
                'relative isolate rounded-1 px-3 font-[500] text-ink-2 hover:text-ink data-[state=checked]:text-ink disabled:text-ink-disabled',
                size === 'md' ? 'h-[calc(var(--control-h)-6px)] text-base' : 'h-7 text-sm',
              )}
            >
              {o.label}
              {o.value === value ? <span ref={here} data-key="" className="absolute inset-0 -z-10 rounded-1 bg-surface-3" aria-hidden="true" /> : null}
            </RadixRadio.Item>
          );
        })}
      </RadixRadio.Root>
      {disabledOptions.map((o) => (
        <p key={o.value} id={`${segId}-${o.value}-why`} className="text-xs text-ink-2">
          {o.label}: {o.disabledReason}
        </p>
      ))}
    </div>
  );
}

// ---- Checkbox, Switch -----------------------------------------------------------------------------------------------------
export interface CheckboxProps {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  help?: ReactNode;
  disabledReason?: string;
  className?: string;
  id?: string;
  indeterminate?: boolean;
}

export function Checkbox({ label, checked, onChange, help, disabledReason, className, id: explicitId, indeterminate }: CheckboxProps) {
  const gen = useId();
  const id = explicitId ?? gen;
  const helpId = help ? `${id}-help` : undefined;
  const whyId = disabledReason ? `${id}-why` : undefined;
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div className="flex items-start gap-2">
        <RadixCheckbox.Root
          id={id}
          checked={indeterminate ? 'indeterminate' : checked}
          onCheckedChange={(v) => onChange(v === true)}
          disabled={Boolean(disabledReason)}
          aria-describedby={describedBy(helpId, whyId)}
          data-groove=""
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-1 border border-line-input bg-inset data-[state=checked]:border-ink data-[state=checked]:bg-ink data-[state=indeterminate]:bg-ink disabled:border-line disabled:bg-surface-3"
        >
          <RadixCheckbox.Indicator className="text-canvas">{indeterminate ? <Minus size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}</RadixCheckbox.Indicator>
        </RadixCheckbox.Root>
        <label htmlFor={id} className={cn('text-base', disabledReason && 'text-ink-disabled')}>
          {label}
        </label>
      </div>
      {help ? (
        <p id={helpId} className="pl-7 text-sm text-ink-2">
          {help}
        </p>
      ) : null}
      {disabledReason ? (
        <p id={whyId} className="pl-7 text-sm text-ink-2">
          {disabledReason}
        </p>
      ) : null}
    </div>
  );
}

export interface SwitchProps {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  help?: ReactNode;
  disabledReason?: string;
  className?: string;
  id?: string;
}

export function Switch({ label, checked, onChange, help, disabledReason, className, id: explicitId }: SwitchProps) {
  const gen = useId();
  const id = explicitId ?? gen;
  const helpId = help ? `${id}-help` : undefined;
  const whyId = disabledReason ? `${id}-why` : undefined;
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className={cn('text-base', disabledReason && 'text-ink-disabled')}>
          {label}
        </label>
        <RadixSwitch.Root
          id={id}
          checked={checked}
          onCheckedChange={onChange}
          disabled={Boolean(disabledReason)}
          aria-describedby={describedBy(helpId, whyId)}
          data-groove=""
          className="relative h-6 w-11 shrink-0 rounded-pill border border-line-input bg-inset data-[state=checked]:border-ink data-[state=checked]:bg-ink disabled:border-line disabled:bg-surface-3"
        >
          <RadixSwitch.Thumb data-key="" className="block h-4 w-4 translate-x-1 rounded-pill bg-ink transition-transform duration-[var(--dur-2)] data-[state=checked]:translate-x-6 data-[state=checked]:bg-canvas" />
        </RadixSwitch.Root>
      </div>
      {help ? (
        <p id={helpId} className="text-sm text-ink-2">
          {help}
        </p>
      ) : null}
      {disabledReason ? (
        <p id={whyId} className="text-sm text-ink-2">
          {disabledReason}
        </p>
      ) : null}
    </div>
  );
}

// ---- ChoiceCard ---------------------------------------------------------------------------------------------------------
export interface ChoiceCardOption {
  value: string;
  title: string;
  /** One line that names the consequence. */
  consequence: ReactNode;
  recommended?: boolean;
  disabledReason?: string;
  mark?: ReactNode;
}
export interface ChoiceCardGroupProps {
  /** The question, rendered as the legend (2.8 Decision card is a fieldset with legend). */
  legend: string;
  value: string | null;
  onChange: (value: string) => void;
  options: ChoiceCardOption[];
  recommendedLabel?: string;
  className?: string;
}

/** Radio cards in a fieldset; nothing is preselected unless `value` says so (a risky option never is, 2.8). */
export function ChoiceCardGroup({ legend, value, onChange, options, recommendedLabel, className }: ChoiceCardGroupProps) {
  const groupId = useId();
  return (
    <fieldset className={cn('m-0 min-w-0 border-0 p-0', className)}>
      <legend className="mb-3 text-lg font-[600] text-ink">{legend}</legend>
      <RadixRadio.Root value={value ?? ''} onValueChange={onChange} className="grid gap-2">
        {options.map((o) => {
          const id = `${groupId}-choice-${o.value}`;
          const whyId = o.disabledReason ? `${id}-why` : undefined;
          return (
            <label key={o.value} htmlFor={id} className={cn('flex cursor-pointer items-start gap-3 rounded-2 border border-line-2 bg-surface-1 p-3 hover:bg-hover has-[[data-state=checked]]:border-ink has-[[data-state=checked]]:bg-surface-2', o.disabledReason && 'cursor-not-allowed')}>
              <RadixRadio.Item id={id} value={o.value} disabled={Boolean(o.disabledReason)} aria-describedby={whyId} className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-pill border border-line-input bg-inset data-[state=checked]:border-ink disabled:border-line">
                <RadixRadio.Indicator className="h-2.5 w-2.5 rounded-pill bg-ink" />
              </RadixRadio.Item>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 font-[500] text-ink">
                  {o.title}
                  {o.recommended && recommendedLabel ? <span className="rounded-1 border border-line-2 px-1.5 text-xs text-ink-2">{recommendedLabel}</span> : null}
                  {o.mark}
                </span>
                <span className="block text-sm text-ink-2">{o.consequence}</span>
                {o.disabledReason ? (
                  <span id={whyId} className="block text-sm text-ink-2">
                    {o.disabledReason}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
      </RadixRadio.Root>
    </fieldset>
  );
}

// ---- FileDrop ------------------------------------------------------------------------------------------------------------
export interface FileDropProps {
  label: string;
  accept: string;
  /** Human-readable formats (`.pdb, .cif, .pdbqt, also gzipped`). */
  formats: string;
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  disabledReason?: string;
  className?: string;
  chosen?: File[];
}

/** A drop zone with a button twin: the button is the keyboard and screen-reader path (9.1 2.5.1). */
export function FileDrop({ label, accept, formats, onFiles, multiple = false, disabledReason, className, chosen = [] }: FileDropProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const id = useId();
  const disabled = Boolean(disabledReason);
  return (
    <div
      className={cn('flex flex-col items-center gap-2 rounded-2 border border-dashed p-6 text-center', over ? 'border-ink bg-surface-2' : 'border-line-2', disabled && 'opacity-70', className)}
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(false);
        onFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <Upload size={24} aria-hidden="true" className="text-ink-3" />
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        aria-label={label}
        aria-describedby={disabledReason ? `${id}-why` : undefined}
        tabIndex={-1}
        disabled={disabled}
        onChange={(e) => onFiles(Array.from(e.target.files ?? []))}
      />
      {disabledReason ? (
        <span id={`${id}-why`} className="sr-only">
          {disabledReason}
        </span>
      ) : null}
      <Button onClick={() => inputRef.current?.click()} disabledReason={disabledReason} aria-describedby={`${id}-formats`}>
        {label}
      </Button>
      <p className="text-sm text-ink-2">{copy('ui.file.drop')}</p>
      <p id={`${id}-formats`} className="text-xs text-ink-3">
        {copy('ui.file.formats', { formats })}
      </p>
      {chosen.length ? (
        <ul className="text-sm text-ink">
          {chosen.map((f) => (
            <li key={f.name}>{copy('ui.file.chosen', { name: f.name, size: formatBytes(f.size) })}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ---- ResidueInput, SmilesInput, SeedInput ---------------------------------------------------------------------------------
/**
 * The grammar of the server's `parse_residue_selection` (ligandry/pocket.py `_RES_REF`): an optional chain of one or two characters and a colon, an optional
 * three-letter residue name, a number, an optional range end (`10-20`) and an optional insertion code. The browser must not be stricter than the server: a list
 * the server reads would be refused here, with a message that is wrong, and "Suggest box" would stay disabled.
 */
const RESIDUE = /^(?:[A-Za-z0-9]{1,2}:)?(?:[A-Z]{3})?-?\d+(?:--?\d+)?[A-Z]?$/;

/** Parses `A:461, B:466, A:10-20, 455` into tokens and reports the first bad one (syntax only; the server validates meaning, L11). */
export function parseResidues(text: string): { tokens: string[]; bad: string | null } {
  const tokens = text
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const bad = tokens.find((t) => !RESIDUE.test(t)) ?? null;
  return { tokens, bad };
}

export function ResidueInput({ value, onChange, className, id }: { value: string; onChange: (value: string) => void; className?: string; id?: string }) {
  const { bad } = parseResidues(value);
  return <TextField id={id} label={copy('ui.residue.label')} help={copy('ui.residue.help')} value={value} onChange={(e) => onChange(e.target.value)} error={bad ? copy('ui.residue.invalid', { token: bad }) : undefined} mono className={className} />;
}

export function SmilesInput({ value, onChange, problems = [], className, id }: { value: string; onChange: (value: string) => void; problems?: { line: number; reason: string }[]; className?: string; id?: string }) {
  const lines = value.split('\n').filter((l) => l.trim()).length;
  const first = problems[0];
  return (
    <div className={className}>
      <TextArea id={id} label={copy('ui.smiles.label')} help={copy('ui.smiles.help')} value={value} onChange={(e) => onChange(e.target.value)} mono rows={6} error={first ? copy('ui.smiles.line_problem', { line: first.line, reason: first.reason }) : undefined} />
      <p className="mt-1 text-xs text-ink-3">{copy('ui.smiles.count', { count: lines })}</p>
    </div>
  );
}

export interface SeedInputProps {
  value: number;
  onChange: (value: number, by: 'typed' | 'rerolled') => void;
  /** Whether the current value was typed by the user (recorded as such). */
  typed: boolean;
  className?: string;
  id?: string;
}

/** A seed is concrete and recorded (L9): the chosen value is shown, re-rolling is a button, typing fixes it. */
export function SeedInput({ value, onChange, typed, className, id: explicitId }: SeedInputProps) {
  const gen = useId();
  const id = explicitId ?? gen;
  const [text, setText] = useState(String(value));
  const [bad, setBad] = useState(false);
  // Follows the value when it changes from outside: derived state kept as state, not a ref written while rendering (see NumberField).
  const [seen, setSeen] = useState(value);
  const [sent, setSent] = useState<number | null>(null);
  if (seen !== value) {
    setSeen(value);
    if (sent !== value) setText(String(value));
    setSent(null);
  }
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm font-[500] text-ink">
          {copy('ui.seed.label')}
        </label>
        <TermHelp term="seed" />
      </div>
      <p className="text-sm text-ink-2">{copy('ui.seed.help')}</p>
      <div className="flex items-stretch gap-2">
        <input
          id={id}
          className="control mono w-40"
          inputMode="numeric"
          value={text}
          aria-invalid={bad ? 'true' : undefined}
          aria-describedby={`${id}-status`}
          onChange={(e) => {
            setText(e.target.value);
            if (/^\d+$/.test(e.target.value.trim())) {
              setBad(false);
              setSent(Number(e.target.value.trim()));
              onChange(Number(e.target.value.trim()), 'typed');
            } else setBad(true);
          }}
        />
        <Button icon={<Dices size={16} />} onClick={() => onChange(Math.floor(Math.random() * 65536), 'rerolled')}>
          {copy('ui.seed.reroll')}
        </Button>
      </div>
      <p id={`${id}-status`} className={cn('text-xs', bad ? 'text-crit-text' : 'text-ink-3')}>
        {bad ? copy('ui.seed.integer') : typed ? copy('ui.seed.fixed', { seed: formatInteger(value) }) : copy('ui.seed.chosen', { seed: formatInteger(value) })}
      </p>
    </div>
  );
}

