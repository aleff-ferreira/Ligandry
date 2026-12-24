// Small shared pieces (UX_SPEC 8.13): CodeBlock (copy button, the prompt not selectable), Term (glossary hovercard),
// ProvenancePopover (five parts, keyboard reachable), Tabs, Breadcrumb, Stepper, Gated (a flag that is false) and the
// labelled ScreenPlaceholder every feature folder renders until its screen lands (10.3 rule 3).
import * as RadixTabs from '@radix-ui/react-tabs';
import { useRouter } from '@tanstack/react-router';
import { Check, Copy } from 'lucide-react';
import { useId, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import type { ProvenanceParts } from '../../entities/figure';
import { useGlide } from '../lib';
import { copy, copyCode, hasCopy } from '../messages';
import { Button, useCopy } from './Button';
import { cn } from './cn';
import { HoverCard, Popover } from './overlays';

// ---- CodeBlock -------------------------------------------------------------------------------------------------------------
export interface CodeBlockProps {
  /** One command per line; a `$` prompt is drawn and is not selectable. */
  lines: string[];
  label?: string;
  prompt?: boolean;
  className?: string;
  /** Marks commands that need root (shown as a word, never run by Ligandry, 3.1 I-1). */
  needsRoot?: boolean;
}

export function CodeBlock({ lines, label, prompt = true, className, needsRoot }: CodeBlockProps) {
  const { copied, copyText } = useCopy();
  const text = lines.join('\n');
  return (
    <div className={cn('relative rounded-2 border border-line-2 bg-inset', className)}>
      <pre className="mono overflow-x-auto p-3 pr-24 text-sm text-ink" role="region" tabIndex={0} aria-label={label ?? copy('ui.codeblock.label')}>
        {lines.map((line, i) => (
          <span key={i} className="block">
            {prompt ? (
              <span className="select-none text-ink-3" aria-hidden="true">
                $&nbsp;
              </span>
            ) : null}
            {line}
          </span>
        ))}
      </pre>
      <Button size="sm" className="absolute right-2 top-2" onClick={() => void copyText(text)} icon={copied ? <Check size={14} /> : <Copy size={14} />} aria-label={copy('ui.copyfield.label', { what: label ?? copy('ui.codeblock.label') })}>
        {copied ? copy('ui.codeblock.copied') : copy('ui.codeblock.copy')}
      </Button>
      {needsRoot ? <p className="border-t border-line px-3 py-1 text-xs text-ink-3">{copy('ui.codeblock.needs_root')}</p> : null}
    </div>
  );
}

// ---- Term ------------------------------------------------------------------------------------------------------------------
export interface TermProps {
  /** A glossary slug of Appendix A.5 (`free_bond`). */
  term: string;
  children?: ReactNode;
  /** The "On your data" line on data pages. */
  onYourData?: ReactNode;
  className?: string;
}

/** A dotted-underline term whose hovercard holds the one-sentence definition (A.5); opens on focus too. */
export function Term({ term, children, onYourData, className }: TermProps) {
  const known = hasCopy(`ui.glossary.${term}.name`);
  const name = known ? copyCode('ui', `glossary.${term}`, 'name') : term;
  const definition = known ? copyCode('ui', `glossary.${term}`, 'definition') : '';
  return (
    <HoverCard
      trigger={
        <button type="button" className={cn('cursor-help rounded-1 underline decoration-dotted underline-offset-[0.2em] text-ink', className)} aria-label={copy('ui.term.explain', { term: name })}>
          {children ?? name}
        </button>
      }
    >
      <p className="font-[600]">{name}</p>
      <p className="mt-1 text-ink-2">{definition}</p>
      {onYourData ? (
        <p className="mt-2 border-t border-line pt-2">
          <span className="legend">{copy('ui.term.on_your_data')}</span>
          <span className="block">{onYourData}</span>
        </p>
      ) : null}
    </HoverCard>
  );
}

// ---- ProvenancePopover ------------------------------------------------------------------------------------------------------
export interface ProvenancePopoverProps {
  trigger: ReactNode;
  parts: Partial<ProvenanceParts>;
  basis: string;
  recordHref?: string;
  label?: string;
}

/** The five parts of 6.4 for any value that is not a Figure (a seed, a hash, a choice). */
export function ProvenancePopover({ trigger, parts, basis, recordHref, label }: ProvenancePopoverProps) {
  const rows: [string, ReactNode][] = [
    [copy('ui.provenance.what'), parts.what],
    [copy('ui.provenance.how'), parts.how],
    [copy('ui.provenance.how_sure'), parts.how_sure],
    [copy('ui.provenance.compare'), parts.compare],
    [copy('ui.provenance.source'), parts.source ?? basis],
  ];
  return (
    <Popover trigger={trigger} label={label ?? copy('ui.figure.open')}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {rows.map(([k, v]) =>
          v ? (
            <div key={k} className="contents">
              <dt className="text-ink-3">{k}</dt>
              <dd className="break-words">{v}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <p className="mono mt-2 text-xs text-ink-3">{copy('ui.figure.basis', { basis })}</p>
      {recordHref ? (
        <a className="mt-2 inline-block text-sm" href={recordHref}>
          {copy('ui.provenance.open_record')}
        </a>
      ) : null}
    </Popover>
  );
}

// ---- Tabs -------------------------------------------------------------------------------------------------------------------
export interface TabsProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  tabs: { value: string; label: ReactNode; content: ReactNode; disabledReason?: string }[];
  className?: string;
}

export function Tabs({ label, value, onChange, tabs, className }: TabsProps) {
  const here = useGlide(useId());
  return (
    <RadixTabs.Root value={value} onValueChange={onChange} className={className}>
      <RadixTabs.List aria-label={label} className="flex gap-1 border-b border-line" data-glide="">
        {tabs.map((t) => (
          <RadixTabs.Trigger
            key={t.value}
            value={t.value}
            disabled={Boolean(t.disabledReason)}
            title={t.disabledReason}
            className="relative -mb-px border-b-2 border-transparent px-3 py-2 text-sm font-[500] text-ink-2 hover:text-ink data-[state=active]:text-ink disabled:text-ink-disabled"
          >
            {t.label}
            {t.value === value ? <span ref={here} className="absolute inset-x-0 -bottom-0.5 border-b-2 border-ink" aria-hidden="true" /> : null}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {tabs.map((t) => (
        <RadixTabs.Content key={t.value} value={t.value} className="pt-4 outline-none">
          {t.content}
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  );
}

// ---- Breadcrumb ------------------------------------------------------------------------------------------------------------
export interface Crumb {
  label: string;
  href?: string;
  /** The object's state next to its name (`Draft`, `Running`, `Finished`, `Example`), from the catalogue. */
  state?: string;
}

/**
 * A link of the application. With a router it opens its page inside the application: a full page load would lose the query cache, the scroll position and
 * anything not saved yet. It is still an ordinary anchor: it has a real href, a modified or middle click is left to the browser (a new tab), and without a router
 * (the gallery, a component test) the click is an ordinary page load. Only routes of this application are followed: an external address is left alone.
 */
function AppLink({ href, onClick, target, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const router = useRouter({ warn: false });
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (!router || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((target && target !== '_self') || !href.startsWith('/') || href.startsWith('//')) return;
    event.preventDefault();
    void router.navigate({ to: href as never });
  };
  return (
    <a href={href} target={target} onClick={handle} {...rest}>
      {children}
    </a>
  );
}

export function Breadcrumb({ crumbs, className }: { crumbs: Crumb[]; className?: string }) {
  return (
    <nav aria-label={copy('ui.topbar.breadcrumb')} className={cn('min-w-0 overflow-hidden', className)}>
      <ol className="flex min-w-0 items-center gap-1 text-sm">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={`${c.label}-${i}`} className={cn('flex min-w-0 items-center gap-1', !last && 'max-sm:hidden')}>
              {i > 0 ? (
                <span className="text-ink-3 max-sm:hidden" aria-hidden="true">
                  /
                </span>
              ) : null}
              {c.href && !last ? (
                <AppLink href={c.href} className="inline-flex min-h-6 min-w-6 items-center truncate text-ink-2 no-underline hover:underline">
                  {c.label}
                </AppLink>
              ) : (
                <span className={cn('truncate', last ? 'font-[500] text-ink' : 'text-ink-2')} aria-current={last ? 'page' : undefined}>
                  {c.label}
                </span>
              )}
              {c.state ? <span className="rounded-1 border border-line-2 px-1.5 text-xs text-ink-2">{c.state}</span> : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ---- Stepper ---------------------------------------------------------------------------------------------------------------
export interface StepperProps {
  label: string;
  steps: { id: string; label: string; href: string; status?: 'done' | 'current' | 'todo' | 'needs_you' }[];
  current: string;
  className?: string;
}

/** Steps are links; the current one carries aria-current="step" (8.13), and every other one says its status in words that only assistive technology reads. */
export function Stepper({ label, steps, current, className }: StepperProps) {
  return (
    <nav aria-label={label} className={className}>
      <ol className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {steps.map((s, i) => {
          const isCurrent = s.id === current;
          // The numbered marks are hidden from assistive technology and the status is otherwise a border colour and an opacity: the word carries it.
          const status = isCurrent ? null : s.status === 'done' ? copy('ui.stepper.status.done') : s.status === 'needs_you' ? copy('ui.stepper.status.needs_you') : s.status === 'todo' ? copy('ui.stepper.status.todo') : null;
          return (
            <li key={s.id} className="flex items-center gap-2">
              <span className={cn('num inline-flex h-5 w-5 items-center justify-center rounded-pill border text-xs', isCurrent ? 'border-ink bg-ink text-canvas' : s.status === 'done' ? 'border-ink text-ink' : 'border-line-2 text-ink-3')} aria-hidden="true">
                {i + 1}
              </span>
              <AppLink href={s.href} aria-current={isCurrent ? 'step' : undefined} className={cn('inline-flex min-h-6 min-w-6 items-center no-underline hover:underline', isCurrent ? 'font-[500] text-ink' : 'text-ink-2')}>
                {s.label}
                {status ? <span className="sr-only">, {status}</span> : null}
              </AppLink>
            </li>
          );
        })}
      </ol>
      {/* The spectrum band as a progress line: one slice per step, bright when done, dim when still to do. Decorative:
          the numbered marks and aria-current carry the same facts. Opacity is the only thing that changes (8.8). */}
      <div className="mt-2 flex gap-0.5" aria-hidden="true">
        {steps.map((s, i) => (
          <span
            key={s.id}
            className="spectrum-seg h-0.5 flex-1 rounded-pill transition-opacity duration-[var(--dur-3)]"
            style={{
              backgroundImage: 'var(--spectrum)',
              backgroundSize: `${steps.length * 100}% 100%`,
              backgroundPosition: `${steps.length > 1 ? (i / (steps.length - 1)) * 100 : 0}% 0`,
              opacity: s.id === current ? 0.85 : s.status === 'done' ? 1 : s.status === 'needs_you' ? 0.5 : 0.18,
            }}
          />
        ))}
      </div>
    </nav>
  );
}

// ---- Gated ------------------------------------------------------------------------------------------------------------------
export interface GatedProps {
  /** The flag of 11.5 this feature needs. */
  flag: string;
  enabled: boolean;
  children: ReactNode;
  /** Rendered instead of the children when the flag is false: the children disabled with the reason (never hidden, 0.6). */
  fallback?: (reason: string) => ReactNode;
  className?: string;
}

/** A capability gate: a false flag shows `Not available yet in this version` with the flag named, never a hidden control. */
export function Gated({ flag, enabled, children, fallback, className }: GatedProps) {
  if (enabled) return <>{children}</>;
  const reason = copy('ui.state.gated');
  const id = `gated-${flag}`;
  if (fallback) return <>{fallback(reason)}</>;
  return (
    <div className={cn('rounded-2 border border-dashed border-line-2 p-3', className)} aria-describedby={id} data-gated={flag}>
      <div className="pointer-events-none opacity-60" aria-disabled="true">
        {children}
      </div>
      <p id={id} className="mt-2 text-sm text-ink-2">
        {reason}
        <span className="block text-xs text-ink-3">{copy('ui.state.gated_detail', { flag })}</span>
      </p>
    </div>
  );
}

// ---- ScreenPlaceholder ------------------------------------------------------------------------------------------------------
export interface ScreenPlaceholderProps {
  /** The screen id of A.4 (`NEW.TARGET`). */
  screen: string;
  route: string;
  milestone: string;
  owner: string;
}

/** The labelled placeholder a feature folder renders until its stream replaces it; routes never change (10.3 rule 3). */
export function ScreenPlaceholder({ screen, route, milestone, owner }: ScreenPlaceholderProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="mx-auto max-w-[var(--layout-wizard-column)] space-y-3 py-8" data-placeholder={screen}>
      <h1 id={id} className="page-title">
        {copy('ui.placeholder.title', { screen })}
      </h1>
      <p className="text-ink-2">{copy('ui.placeholder.body', { milestone, owner })}</p>
      <p className="mono text-sm text-ink-3">{copy('ui.placeholder.route', { route })}</p>
    </section>
  );
}
