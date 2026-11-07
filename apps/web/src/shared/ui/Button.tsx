// Actions (UX_SPEC 8.13): Button (primary, secondary, ghost, danger), IconButton, SplitButton, Link, CopyField.
// A disabled control always prints its reason beside it and links it with aria-describedby (2.8 Why-not): no dead buttons.
import * as Tooltip from '@radix-ui/react-tooltip';
import { Check, ChevronDown, Copy } from 'lucide-react';
import { forwardRef, useId, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { describedBy } from '../lib';
import { copy } from '../messages';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'md' | 'sm';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Disabled controls MUST say why (2.8). The reason renders as text next to the button, linked by aria-describedby. */
  disabledReason?: string;
  /** A fix link shown after the reason (`[See why]`). */
  disabledFix?: { label: string; onClick?: () => void; href?: string };
  loading?: boolean;
  icon?: ReactNode;
  iconEnd?: ReactNode;
  /** Visual pressed state for toggles (aria-pressed). */
  pressed?: boolean;
}

const base =
  'inline-flex items-center justify-center gap-2 rounded-2 border font-[500] whitespace-nowrap select-none ' +
  'transition-[background-color,border-color,color] duration-[var(--dur-1)] ' +
  'disabled:cursor-not-allowed data-[disabled=true]:cursor-not-allowed';
const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-ink text-canvas border-ink hover:opacity-90 active:opacity-80 data-[disabled=true]:bg-surface-3 data-[disabled=true]:text-ink-disabled data-[disabled=true]:border-line',
  secondary: 'bg-surface-2 text-ink border-line-input hover:bg-surface-3 active:bg-surface-3 data-[disabled=true]:text-ink-disabled data-[disabled=true]:border-line',
  ghost: 'bg-transparent text-ink border-transparent hover:bg-hover active:bg-press data-[disabled=true]:text-ink-disabled',
  danger: 'bg-transparent text-crit-text border-crit hover:bg-hover active:bg-press data-[disabled=true]:text-ink-disabled data-[disabled=true]:border-line',
};
const SIZE: Record<ButtonSize, string> = {
  md: 'h-[var(--control-h)] min-h-[var(--target-min)] px-4 text-base',
  sm: 'h-8 min-h-8 px-3 text-sm',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', disabledReason, disabledFix, loading, icon, iconEnd, pressed, className, children, type = 'button', ...rest },
  ref,
) {
  const reasonId = useId();
  const effectiveReason = disabledReason ?? (loading ? copy('ui.state.loading') : undefined);
  const disabled = Boolean(effectiveReason);
  const callerDescribedBy = rest['aria-describedby'];
  const button = (
    <button
      ref={ref}
      type={type}
      className={cn(base, VARIANT[variant], SIZE[size], variant === 'primary' && size === 'md' && 'min-h-[var(--target-primary)]', className)}
      disabled={disabled}
      data-disabled={disabled ? 'true' : undefined}
      data-variant={variant}
      aria-busy={loading || undefined}
      aria-pressed={pressed}
      {...rest}
      aria-describedby={describedBy(callerDescribedBy, effectiveReason ? reasonId : undefined)}
    >
      {icon ? <span className="inline-flex shrink-0" aria-hidden="true">{icon}</span> : null}
      {children}
      {iconEnd ? <span className="inline-flex shrink-0" aria-hidden="true">{iconEnd}</span> : null}
    </button>
  );
  if (!effectiveReason) return button;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {button}
      <span id={reasonId} className="text-sm text-ink-2" data-why-not="">
        {effectiveReason}
        {disabledFix ? (
          <>
            {' '}
            {disabledFix.href ? (
              <a href={disabledFix.href}>{disabledFix.label}</a>
            ) : (
              <button type="button" className="underline underline-offset-2 text-ink" onClick={disabledFix.onClick}>
                {disabledFix.label}
              </button>
            )}
          </>
        ) : null}
      </span>
    </span>
  );
});

export interface IconButtonProps extends ButtonProps {
  /** The accessible name; also the tooltip text (8.13: an IconButton always has a name and a tooltip repeating it). */
  label: string;
}

/** An icon-only button that always has an accessible name and a tooltip repeating it. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ label, className, children, size = 'md', ...rest }, ref) {
  return (
    <Tooltip.Provider delayDuration={400}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Button ref={ref} aria-label={label} size={size} className={cn('px-0', size === 'md' ? 'w-[var(--control-h)]' : 'w-8', className)} {...rest}>
            <span className="inline-flex" aria-hidden="true">
              {children}
            </span>
          </Button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content side="bottom" sideOffset={6} className="z-[var(--z-tooltip)] rounded-1 border border-line-2 bg-surface-2 px-2 py-1 text-xs text-ink shadow-pop">
            {label}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
});

export interface SplitButtonProps extends ButtonProps {
  /** Secondary actions listed under the chevron; each names its consequence. */
  options: { id: string; label: string; onSelect: () => void; disabledReason?: string }[];
  menuLabel: string;
}

/** A primary action with a menu of related actions (`Export CSV`, `Export selected rows`). */
export function SplitButton({ options, menuLabel, children, variant = 'secondary', ...rest }: SplitButtonProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <span className="relative inline-flex">
      <Button variant={variant} className="rounded-r-none" {...rest}>
        {children}
      </Button>
      <Button
        variant={variant}
        className="rounded-l-none border-l-0 px-2"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
      >
        <ChevronDown size={16} aria-hidden="true" />
      </Button>
      {open ? (
        <ul id={listId} role="menu" className="absolute right-0 top-full z-[var(--z-dialog)] mt-1 min-w-48 rounded-3 border border-line-2 bg-surface-2 p-1 shadow-pop">
          {options.map((o) => (
            <li key={o.id} role="none">
              <button
                type="button"
                role="menuitem"
                className="block w-full rounded-1 px-3 py-2 text-left text-sm hover:bg-hover disabled:text-ink-disabled"
                disabled={Boolean(o.disabledReason)}
                title={o.disabledReason}
                onClick={() => {
                  setOpen(false);
                  o.onSelect();
                }}
              >
                {o.label}
                {o.disabledReason ? <span className="block text-xs text-ink-3">{o.disabledReason}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}

/** Links are ink with an underline (8.2 rule 4): blue belongs to AutoDock-GPU. A link always has content. */
export function Link({ className, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a className={cn('text-ink underline underline-offset-[0.15em] hover:opacity-80', className)} {...rest}>
      {children}
    </a>
  );
}

/** Copies text to the clipboard; a transient `Copied` state (toasts are for success only, 2.9). */
export function useCopy(): { copied: boolean; copyText: (text: string) => Promise<boolean> } {
  const [copied, setCopied] = useState(false);
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      return true;
    } catch {
      return false;
    }
  };
  return { copied, copyText };
}

export interface CopyFieldProps {
  /** What the field holds, for the button's accessible name (`Copy {what}`). */
  what: string;
  value: string;
  mono?: boolean;
  className?: string;
}

/** A read-only value with a Copy button (paths, tokens, commands). */
export function CopyField({ what, value, mono = true, className }: CopyFieldProps) {
  const { copied, copyText } = useCopy();
  return (
    <div className={cn('flex items-stretch gap-0', className)}>
      <output className={cn('control flex min-w-0 flex-1 items-center overflow-x-auto rounded-r-none text-sm', mono && 'mono')} tabIndex={0} aria-label={what}>
        {value}
      </output>
      <Button size="md" className="rounded-l-none border-l-0" aria-label={copy('ui.copyfield.label', { what })} onClick={() => void copyText(value)} icon={copied ? <Check size={16} /> : <Copy size={16} />}>
        {copied ? copy('ui.action.copied') : copy('ui.action.copy')}
      </Button>
    </div>
  );
}
