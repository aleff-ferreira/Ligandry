// Compare (UX_SPEC 4.4: "the engine default with Reset", L3 "every number names its basis"): what the default of a setting would cost,
// asked of the server. The contract lets `POST /api/plan` take an inline draft (nothing is stored but the Plan), so the page asks once
// with the setting at its default and sets that Plan beside the one on screen. The page computes no estimate itself: where the server
// has none for a setting, Compare says so instead of guessing.
import { useQuery } from '@tanstack/react-query';
import { useMemo, type ReactNode } from 'react';
import type { Draft, Plan } from '../api';
import { api, unwrap } from '../api';
import { formatBytes } from '../lib';
import { copy } from '../messages';
import { Button, EvidenceChip, cn } from '../ui';
import { flexDefaultOf } from './changes';
import { usePlan, useWizard } from './hooks';
import { applyMergePatch, type Plain } from './patch';
import { durationText } from './PriceTag';
import type { DraftChange } from './store';

type Estimates = Plan['estimates'];

export interface CompareRow {
  key: 'time' | 'vram' | 'disk';
  legend: string;
  current: string;
  other: string;
  same: boolean;
}

const sameRange = (a: { low: number; high: number } | null, b: { low: number; high: number } | null): boolean => (a === null || b === null ? a === b : Math.round(a.low) === Math.round(b.low) && Math.round(a.high) === Math.round(b.high));

/** The rows two sets of estimates can be compared on: only those both Plans carry, in words and units a person reads. */
export function compareEstimates(current: Estimates | null | undefined, other: Estimates | null | undefined): CompareRow[] {
  if (!current || !other) return [];
  const rows: CompareRow[] = [];
  if (current.seconds && other.seconds) rows.push({ key: 'time', legend: copy('plan.price.time'), current: `${copy('plan.price.about')} ${durationText(current.seconds)}`, other: `${copy('plan.price.about')} ${durationText(other.seconds)}`, same: sameRange(current.seconds, other.seconds) });
  if (current.vram_bytes != null && other.vram_bytes != null) rows.push({ key: 'vram', legend: copy('plan.price.vram'), current: formatBytes(current.vram_bytes), other: formatBytes(other.vram_bytes), same: current.vram_bytes === other.vram_bytes });
  if (typeof current.disk_bytes === 'number' && typeof other.disk_bytes === 'number') rows.push({ key: 'disk', legend: copy('plan.price.disk'), current: formatBytes(current.disk_bytes), other: formatBytes(other.disk_bytes), same: current.disk_bytes === other.disk_bytes });
  return rows;
}

/** The Plan the server computes for this draft with one change applied; asked only while `enabled` (the Compare popover is open). */
export function useWhatIf(enabled: boolean, draft: Draft | null, change: DraftChange | null) {
  const delta = useMemo<Plain | null>(() => (draft && change ? (typeof change === 'function' ? change(draft) : change) : null), [draft, change]);
  const key = delta ? JSON.stringify(delta) : '';
  return useQuery({
    queryKey: ['what-if', draft?.id ?? null, draft?.draft_hash ?? null, key],
    enabled: enabled && Boolean(draft && delta),
    staleTime: Infinity,
    retry: false,
    queryFn: async (): Promise<Plan> => {
      const inline = applyMergePatch(draft as Draft, delta ?? {}) as Draft;
      return unwrap(await api.POST('/api/plan', { body: { draft: inline, preview: true } as never }));
    },
  });
}

export interface WhatIfCompareProps {
  label: string;
  /** The two values as text, with their unit. */
  yoursText: string;
  defaultText: string;
  /** The edit that makes the setting its default. */
  toDefault: DraftChange;
  onUseDefault: () => void;
  /** More the server states about the change (the Flexibility rules add what it does to this set), under the table. */
  extra?: ReactNode;
}

/** The body of the Compare popover: your value and the default, side by side, with what each costs. */
export function WhatIfCompare({ label, yoursText, defaultText, toDefault, onUseDefault, extra }: WhatIfCompareProps) {
  const { draft } = useWizard();
  const { plan, phase } = usePlan();
  const asked = useWhatIf(true, draft, toDefault);
  const rows = phase === 'ready' ? compareEstimates(plan?.estimates, asked.data?.estimates) : [];
  const evidence = plan?.estimates.evidence ?? null;
  let note: string | null = null;
  if (asked.isPending) note = copy('plan.settings.compare_asking');
  else if (asked.isError) note = copy('plan.settings.compare_failed');
  else if (phase !== 'ready') note = copy('plan.updating.title');
  else if (rows.length === 0) note = copy('plan.settings.compare_none');
  else if (rows.every((r) => r.same)) note = copy('plan.settings.compare_same');
  return (
    <div className="space-y-3" data-compare-body="">
      <p className="font-[600] text-ink">{label}</p>
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">{copy('ui.setting.compare_title')}</caption>
        <thead>
          <tr className="text-ink-3">
            <td />
            <th scope="col" className="legend pb-1 pr-3 font-[400]">{copy('ui.setting.col_default')}</th>
            <th scope="col" className="legend pb-1 font-[400]">{copy('ui.setting.col_yours')}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-line">
            <th scope="row" className="py-1 pr-3 font-[400] text-ink-2">{copy('ui.setting.row_value')}</th>
            <td className="py-1 pr-3 tabular-nums" data-compare-default="">{defaultText}</td>
            <td className="py-1 tabular-nums" data-compare-yours="">{yoursText}</td>
          </tr>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-line" data-compare-row={r.key}>
              <th scope="row" className="py-1 pr-3 font-[400] text-ink-2">{r.legend}</th>
              <td className={cn('py-1 pr-3 tabular-nums', !r.same && 'text-ink')}>{r.other}</td>
              <td className={cn('py-1 tabular-nums', !r.same && 'font-[500] text-ink')}>{r.current}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {extra}
      {note ? (
        <p className="text-sm text-ink-2" data-compare-note="" role="status">
          {note}
        </p>
      ) : (
        <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
          {evidence ? <EvidenceChip evidence={evidence} showAll /> : null}
          <span>{copy('plan.settings.compare_note')}</span>
        </p>
      )}
      <Button size="sm" variant="primary" onClick={onUseDefault}>
        {copy('ui.setting.use_default')}
      </Button>
    </div>
  );
}

export interface ValueCompareProps {
  label: string;
  yoursText: string;
  defaultText: string;
  /** What the server states about the default (its `reason`); the consequence of the two values is the server's to state, and where it states none the popover says so. */
  reason?: string | null;
  onUseDefault: () => void;
}

/** Compare for a setting whose consequence the Plan does not carry (the choices of the receptor): the two values, the server's sentence about the default, and the honest `No estimate`. */
export function ValueCompare({ label, yoursText, defaultText, reason, onUseDefault }: ValueCompareProps) {
  return (
    <div className="space-y-3" data-compare-body="" data-compare-values="">
      <p className="font-[600] text-ink">{label}</p>
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">{copy('ui.setting.compare_title')}</caption>
        <thead>
          <tr className="text-ink-3">
            <td />
            <th scope="col" className="legend pb-1 pr-3 font-[400]">{copy('ui.setting.col_default')}</th>
            <th scope="col" className="legend pb-1 font-[400]">{copy('ui.setting.col_yours')}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-line">
            <th scope="row" className="py-1 pr-3 font-[400] text-ink-2">{copy('ui.setting.row_value')}</th>
            <td className="py-1 pr-3 tabular-nums" data-compare-default="">{defaultText}</td>
            <td className="py-1 tabular-nums" data-compare-yours="">{yoursText}</td>
          </tr>
        </tbody>
      </table>
      {reason ? <p className="text-sm text-ink-2">{copy('plan.settings.compare_reason', { reason })}</p> : null}
      <p className="text-sm text-ink-2" data-compare-note="">
        {copy('plan.settings.compare_none')}
      </p>
      <Button size="sm" variant="primary" onClick={onUseDefault}>
        {copy('ui.setting.use_default')}
      </Button>
    </div>
  );
}

/**
 * The options a Draft would have with none of its flexibility choices changed, as the server computes them (a Plan of the draft with `flexibility` cleared):
 * the defaults of the Flexibility step, which no description document carries. Asked only while `enabled` (the settings tray is open and something differs).
 */
export function useFlexibilityDefaults(enabled: boolean) {
  const { draft } = useWizard();
  return useQuery({
    queryKey: ['flex-defaults', draft?.id ?? null],
    enabled: enabled && Boolean(draft),
    staleTime: Infinity,
    retry: false,
    queryFn: async (): Promise<Record<string, unknown>> => {
      const plan = unwrap(await api.POST('/api/plan', { body: { draft: { ...(draft as Draft), flexibility: {} }, preview: true } as never }));
      return (plan.flexibility?.options ?? {}) as Record<string, unknown>;
    },
  });
}

/**
 * The defaults of the Flexibility options for a Plan, or null: the Plan itself names most of them (an option it does not list as changed is at its
 * default; a two-valued one that it lists has the other value), so the server is asked only while `enabled` and an option that differs is one it cannot name.
 */
export function useFlexibilityDefaultsFor(plan: Plan | null | undefined, enabled: boolean): Record<string, unknown> | null {
  const keys = plan?.flexibility?.changed_from_defaults ?? [];
  const options = (plan?.flexibility?.options ?? {}) as Record<string, unknown>;
  const needed = keys.some((key) => flexDefaultOf(key, options[key], keys) === undefined);
  return useFlexibilityDefaults(enabled && needed).data ?? null;
}
