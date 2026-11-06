// The Storage card's stacked bar (UX_SPEC 7.1): Software, Caches, Maps cache, Molecule sets, Screens, Logs, each with a
// size and a safe action that previews exactly what goes. Each category has its own pattern as well as its word and
// size in the list under the bar, so the bar never depends on colour (L12). Caches Ligandry did not create are shown
// for information only and never offered for deletion (I-11).
import { useId } from 'react';
import { formatBytes } from '../lib';
import { copy, copyCode } from '../messages';
import { Button, cn } from '../ui';
import { Measure } from './Measure';
import type { StorageDoc } from './types';

type Category = StorageDoc['categories'][number];

/** Eight fills that differ in pattern, not only in tone; the swatch in the list under the bar repeats the same one. */
const PATTERNS: string[] = [
  'var(--ink-1)',
  'repeating-linear-gradient(45deg, var(--ink-1) 0 2px, var(--bg-3) 2px 6px)',
  'radial-gradient(var(--ink-1) 1.5px, var(--bg-3) 1.6px) 0 0 / 6px 6px',
  'repeating-linear-gradient(90deg, var(--ink-2) 0 3px, var(--bg-3) 3px 6px)',
  'var(--ink-2)',
  'repeating-linear-gradient(0deg, var(--ink-1) 0 2px, var(--bg-3) 2px 5px)',
  'var(--ink-3)',
  'repeating-linear-gradient(135deg, var(--ink-2) 0 2px, var(--bg-3) 2px 4px)',
];

export interface StorageBarProps {
  categories: Category[];
  freeBytes: number;
  totalBytes: number;
  /** Other programs' caches: shown so the person can decide, never deleted by Ligandry. */
  otherCaches?: StorageDoc['other_caches'];
  /** Previews what an action removes before anything is deleted. */
  onAction?: (category: Category['id'], action: Category['actions'][number]) => void;
  busyAction?: string | null;
  className?: string;
}

export function categoryName(id: Category['id']): string {
  return copyCode('engines', 'manage.storage.category', id, undefined, id);
}

export function StorageBar({ categories, freeBytes, totalBytes, otherCaches = [], onAction, busyAction, className }: StorageBarProps) {
  const listId = useId();
  const used = categories.reduce((sum, c) => sum + c.bytes, 0);
  const whole = Math.max(totalBytes, used + freeBytes, 1);
  const summary = categories.map((c) => `${categoryName(c.id)} ${formatBytes(c.bytes)}`).join(', ');
  return (
    <section className={cn('space-y-3', className)} data-storage-bar="">
      <div
        role="img"
        aria-label={copy('engines.manage.storage.bar_label', { summary, free: formatBytes(freeBytes) })}
        className="flex h-4 w-full overflow-hidden rounded-pill border border-line-2 bg-surface-3"
      >
        {categories.map((c, i) => (
          <span key={c.id} className="h-full border-r border-canvas last:border-r-0" style={{ width: `${(c.bytes / whole) * 100}%`, background: PATTERNS[i % PATTERNS.length] }} data-segment={c.id} />
        ))}
      </div>
      <ul id={listId} className="grid gap-2 sm:grid-cols-2">
        {categories.map((c, i) => (
          <li key={c.id} className="space-y-1 rounded-2 border border-line-2 bg-surface-1 px-3 py-2" data-category={c.id}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-block h-3 w-5 shrink-0 rounded-1 border border-line-2" style={{ background: PATTERNS[i % PATTERNS.length] }} aria-hidden="true" />
              <span className="font-[500] text-ink">{categoryName(c.id)}</span>
              <Measure kind="size" text={formatBytes(c.bytes)} basis={`storage:${c.id}:${c.path}`} what={copy('engines.manage.storage.what', { category: categoryName(c.id), path: c.path })} />
            </div>
            <p className="mono break-all text-xs text-ink-3">{c.path}</p>
            {c.actions.length > 0 ? (
              <div className="flex flex-wrap gap-2 pt-1">
                {c.actions.map((a) => (
                  <Button key={a.id} size="sm" onClick={onAction ? () => onAction(c.id, a) : undefined} loading={busyAction === a.id} disabledReason={onAction ? undefined : copy('engines.manage.storage.no_actions')} data-storage-action={a.id}>
                    {a.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </li>
        ))}
        <li className="space-y-1 rounded-2 border border-dashed border-line-2 px-3 py-2" data-category="free">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-block h-3 w-5 shrink-0 rounded-1 border border-line-2 bg-surface-3" aria-hidden="true" />
            <span className="font-[500] text-ink">{copy('engines.manage.storage.free')}</span>
            <Measure kind="free" text={formatBytes(freeBytes)} basis="storage:free" />
          </div>
        </li>
      </ul>
      {otherCaches.length > 0 ? (
        <div className="space-y-1 text-sm text-ink-2" data-other-caches="">
          <p>
            {copy('engines.manage.storage.others', {
              list: otherCaches.map((o) => `${o.tool} ${formatBytes(o.bytes)}`).join(', '),
            })}
          </p>
        </div>
      ) : null}
    </section>
  );
}
