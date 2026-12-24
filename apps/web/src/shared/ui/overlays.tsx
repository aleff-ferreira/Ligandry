// Overlays (UX_SPEC 8.13): Dialog (confirmations only, the primary button names the consequence), Sheet, Popover,
// HoverCard, Tooltip (never the only carrier of information). Radix handles focus; Esc closes; glass has a solid fallback.
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixHoverCard from '@radix-ui/react-hover-card';
import * as RadixPopover from '@radix-ui/react-popover';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { X } from 'lucide-react';
import { forwardRef, useEffect, useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { copy } from '../messages';
import { Button } from './Button';
import { cn } from './cn';

/**
 * Where the focus goes when a Dialog or a Sheet closes (WCAG 2.4.3). Radix gives it back to a `Dialog.Trigger` and to nothing else, and every overlay of the app is opened by state,
 * so it fell to the top of the page: a keyboard user lost their place. The element that had the focus when the overlay opened gets it back. Left alone: a caller that placed the
 * focus itself (its `onCloseAutoFocus` prevents the default, or the focus is somewhere by the time this runs, as the Ledger's row is), an opener that is no longer in the page, and
 * an overlay opened with nothing focused.
 */
function useReturnFocus(onCloseAutoFocus?: (event: Event) => void) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      const target = opener.current;
      opener.current = null;
      if (event.defaultPrevented) return;
      event.preventDefault();
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (target?.isConnected) target.focus();
    },
  };
}

/**
 * The same rule for an overlay whose content cannot be given `onCloseAutoFocus`: the command palette is cmdk's own dialog, which passes Radix nothing of the kind. Called with the
 * overlay's `open`, it remembers what had the focus when `open` turned true, and hands the focus back when it turns false, under the rules of `useReturnFocus` (an opener that is gone,
 * nothing focused when it opened, or a focus that something put somewhere by then, are left alone). The layout effect runs before every passive effect, the focus scope's that moves the
 * focus into the overlay among them; the give-back waits a tick, so that it comes after the focus scope's own (Radix's, with no Trigger to go to) and after the action the person chose.
 * The overlay must move the focus in an effect, as Radix's scope and the palette do: `autoFocus` acts in the same commit, before the layout effects, and the opener would not be seen.
 */
export function useReturnFocusOnClose(open: boolean): void {
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    window.clearTimeout(timer.current);
    if (open && !wasOpen.current) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    } else if (!open && wasOpen.current) {
      const target = opener.current;
      opener.current = null;
      timer.current = window.setTimeout(() => {
        const active = document.activeElement;
        if ((!active || active === document.body) && target?.isConnected) target.focus();
      }, 0);
    }
    wasOpen.current = open;
  }, [open]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
}

/**
 * The close control of an overlay. It is a labelled button, not an `IconButton`: an IconButton always carries a
 * tooltip, and a tooltip inside a dialog eats the first `Escape` (it closes the tooltip, not the dialog), which
 * breaks the one rule every overlay shares (2.7: Esc closes the topmost overlay).
 *
 * `RadixDialog.Close asChild` hands its `onClick` (the handler that closes) and a `ref` to this component, so it must
 * pass both on to the button it renders: a plain function component dropped them and left a visible X that did nothing.
 */
const CloseButton = forwardRef<HTMLButtonElement, { label: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'>>(function CloseButton(
  { label, className, ...rest },
  ref,
) {
  return (
    <Button ref={ref} {...rest} variant="ghost" size="sm" aria-label={label} className={cn('px-0 w-8', className)}>
      <span className="inline-flex" aria-hidden="true">
        <X size={16} />
      </span>
    </Button>
  );
});

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  /** The buttons; the primary one names the consequence (`Stop and discard the batch`). */
  actions: ReactNode;
  /** A Decision card never closes on Esc (2.8); a confirmation does. */
  dismissable?: boolean;
  className?: string;
}

export function Dialog({ open, onOpenChange, title, description, children, actions, dismissable = true, className }: DialogProps) {
  const returnFocus = useReturnFocus();
  return (
    <RadixDialog.Root open={open} onOpenChange={dismissable ? onOpenChange : () => undefined}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[var(--z-dialog)] bg-scrim" />
        <RadixDialog.Content
          onOpenAutoFocus={returnFocus.onOpenAutoFocus}
          onCloseAutoFocus={returnFocus.onCloseAutoFocus}
          className={cn('glass fixed left-1/2 top-1/2 z-[var(--z-dialog)] w-[min(32rem,calc(100vw-2*var(--gutter)))] -translate-x-1/2 -translate-y-1/2 rounded-3 border border-line-2 p-6 shadow-modal', className)}
          onEscapeKeyDown={(e) => {
            if (!dismissable) e.preventDefault();
          }}
        >
          <RadixDialog.Title className="text-lg font-[600] text-ink">{title}</RadixDialog.Title>
          {description ? <RadixDialog.Description className="mt-2 text-ink-2">{description}</RadixDialog.Description> : null}
          {children ? <div className="mt-4">{children}</div> : null}
          <div data-dialog-actions="" className="mt-6 flex flex-wrap justify-end gap-2">{actions}</div>
          {dismissable ? (
            <RadixDialog.Close asChild>
              <CloseButton label={copy('ui.dialog.close')} className="absolute right-3 top-3" />
            </RadixDialog.Close>
          ) : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  side?: 'right' | 'bottom';
  className?: string;
  onCloseAutoFocus?: (event: Event) => void;
}

/** A drawer from the right (the molecule drawer, the log drawer) or the bottom on narrow screens. */
export function Sheet({ open, onOpenChange, title, children, side = 'right', className, onCloseAutoFocus }: SheetProps) {
  const returnFocus = useReturnFocus(onCloseAutoFocus);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[var(--z-dialog)] bg-scrim" />
        <RadixDialog.Content
          onOpenAutoFocus={returnFocus.onOpenAutoFocus}
          onCloseAutoFocus={returnFocus.onCloseAutoFocus}
          data-drawer={side}
          className={cn(
            'glass fixed z-[var(--z-dialog)] flex flex-col border-line-2 shadow-modal',
            side === 'right' ? 'inset-y-0 right-0 w-[min(40rem,100vw)] border-l' : 'inset-x-0 bottom-0 max-h-[85vh] rounded-t-3 border-t',
            className,
          )}
        >
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <RadixDialog.Title className="text-md font-[600] text-ink">{title}</RadixDialog.Title>
            <RadixDialog.Close asChild>
              <CloseButton label={copy('ui.sheet.close')} />
            </RadixDialog.Close>
          </header>
          <div className="panel-scroll min-h-0 flex-1 p-4">{children}</div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface PopoverProps {
  trigger: ReactNode;
  children: ReactNode;
  label: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function Popover({ trigger, children, label, side = 'bottom', align = 'start', className, open, onOpenChange }: PopoverProps) {
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          side={side}
          align={align}
          sideOffset={6}
          aria-label={label}
          className={cn('glass z-[var(--z-palette)] w-[min(24rem,calc(100vw-2*var(--gutter)))] rounded-3 border border-line-2 p-4 text-sm text-ink shadow-pop', className)}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

export interface HoverCardProps {
  trigger: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Opens on focus as well as hover, stays open while hovered, Esc dismisses (9.1 1.4.13). */
export function HoverCard({ trigger, children, className }: HoverCardProps) {
  return (
    <RadixHoverCard.Root openDelay={250} closeDelay={150}>
      <RadixHoverCard.Trigger asChild>{trigger}</RadixHoverCard.Trigger>
      <RadixHoverCard.Portal>
        <RadixHoverCard.Content sideOffset={6} className={cn('glass z-[var(--z-tooltip)] w-[min(22rem,calc(100vw-2*var(--gutter)))] rounded-3 border border-line-2 p-3 text-sm text-ink shadow-pop', className)}>
          {children}
        </RadixHoverCard.Content>
      </RadixHoverCard.Portal>
    </RadixHoverCard.Root>
  );
}

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <RadixTooltip.Provider delayDuration={400}>{children}</RadixTooltip.Provider>;
}

/** A tooltip repeats what is already visible or in the accessible name; it never carries information alone. */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content side="bottom" sideOffset={6} className="z-[var(--z-tooltip)] rounded-1 border border-line-2 bg-surface-2 px-2 py-1 text-xs text-ink shadow-pop">
          {text}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}
