// The identity primitives of the Spectral bench look (docs/design/GUI_REDESIGN_2026-11-21.md): the brand mark, Legend,
// Panel, Quantity, Kpi, SpectrumRule and MiniBar. They are thin: every colour comes from the tokens and none of them
// carries meaning that is not also in words. The spectrum band is a signature, never data.
import type { ElementType, HTMLAttributes, ReactNode } from 'react';
import { useChangeFlash, useTween } from '../lib';
import { cn } from './cn';

/** The brand mark: the `[o` glyph in a rounded square ringed by the spectrum band. Decorative; the name sits beside it. */
export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  const glyph = Math.round(size * 0.66);
  return (
    <span className={cn('brand-mark', className)} style={{ width: size, height: size }} aria-hidden="true">
      <svg width={glyph} height={glyph} viewBox="0 0 24 24">
        <path d="M8 3H4v18h4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="14.5" cy="12" r="4.5" fill="none" stroke="currentColor" strokeWidth="2.2" />
      </svg>
    </span>
  );
}

type PolymorphicProps<T extends ElementType> = { as?: T; className?: string; children?: ReactNode } & Omit<HTMLAttributes<HTMLElement>, 'className' | 'children'>;

/** A legend: mono capitals in the quiet ink. `as="h2"` makes it a heading without changing how it looks. */
export function Legend<T extends ElementType = 'span'>({ as, className, children, ...rest }: PolymorphicProps<T>) {
  const Tag = (as ?? 'span') as ElementType;
  return (
    <Tag className={cn('legend', className)} {...rest}>
      {children}
    </Tag>
  );
}

/** A raised surface with the hairline, the top sheen and the soft drop. `well` is the inset variant for data wells. */
export function Panel<T extends ElementType = 'section'>({ as, className, children, well = false, ...rest }: PolymorphicProps<T> & { well?: boolean }) {
  const Tag = (as ?? 'section') as ElementType;
  return (
    <Tag className={cn(well ? 'panel-well' : 'panel', className)} {...rest}>
      {children}
    </Tag>
  );
}

/** A measured quantity: tabular figures, the unit dimmed and never wrapped (UX_SPEC 8.5). */
export function Quantity({ value, unit, className, title }: { value: ReactNode; unit?: string; className?: string; title?: string }) {
  return (
    <span className={cn('quantity', className)} title={title}>
      {value}
      {unit ? <span className="unit">{unit}</span> : null}
    </span>
  );
}

export interface KpiProps {
  /** The legend over the number. */
  legend: ReactNode;
  value: ReactNode;
  unit?: string;
  /** One quiet line under the number (what it is measured against, how fresh it is). */
  note?: ReactNode;
  className?: string;
}

/** A big display numeral with its legend and unit: the unit of the instrument panels. */
export function Kpi({ legend, value, unit, note, className }: KpiProps) {
  return (
    <div className={cn('cell-instrument', className)}>
      <Legend>{legend}</Legend>
      <div className="kpi">
        {value}
        {unit ? <span className="unit text-ink-3">{unit}</span> : null}
      </div>
      {note ? <div className="text-sm text-ink-2">{note}</div> : null}
    </div>
  );
}

/** The five-line brand band as a rule. */
export function SpectrumRule({ className }: { className?: string }) {
  return <div className={cn('spectrum-rule', className)} aria-hidden="true" />;
}

/** A 36 px gauge for a fraction of a whole (free VRAM, disk). The words beside it say the same thing. */
export function MiniBar({ fraction, className }: { fraction: number; className?: string }) {
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  return <span className={cn('gauge-bar', className)} style={{ ['--fill' as string]: String(f) }} aria-hidden="true" />;
}

/**
 * A number that glides to its new value and is washed once when it changes (8.8); the final value at once under
 * reduced motion. `format` receives the in-between values, so round inside it when the quantity is a count.
 */
export function AnimatedNumber({ value, format, className }: { value: number; format: (n: number) => string; className?: string }) {
  const shown = useTween(value);
  const flash = useChangeFlash(value);
  return (
    <span key={flash.key} className={cn('num', flash.className, className)}>
      {format(shown)}
    </span>
  );
}
