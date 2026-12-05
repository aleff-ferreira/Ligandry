// Chips and small marks (UX_SPEC 8.3, 8.12, 2.8): EngineChip (the only way to name an engine), EvidenceChip,
// ProvenanceChip, Kbd and the Not-verified mark. Colour never carries meaning alone: every chip prints a word.
import type { HTMLAttributes, ReactNode } from 'react';
import type { Evidence } from '../../entities/figure';
import { displayKeys } from '../lib';
import { copy } from '../messages';
import { engines as engineTokens, type EngineId as EngineKey } from '../theme';
import { cn } from './cn';

/** Engine ids as the API sends them (contract 2.1) mapped to the token keys of 8.3. */
export const ENGINE_KEY: Record<string, EngineKey> = {
  'autodock-gpu': 'ad',
  gnina: 'gn',
  'vina-gpu': 'vg',
  boltz2: 'b2',
  dynamicbind: 'db',
  ad: 'ad',
  gn: 'gn',
  vg: 'vg',
  b2: 'b2',
  db: 'db',
};

export function engineKey(id: string): EngineKey | null {
  return ENGINE_KEY[id] ?? null;
}

/**
 * Engines the token table of 8.3 has no accent colour or marker for (the table holds five, and a sixth hue has to pass the
 * colour-blind separation check of every pair, which is a design decision of its own): the name and monogram to print, in the
 * neutral ink the chip already uses for an engine it does not know.
 */
const UNTOKENED_ENGINES: Record<string, { name: string; monogram: string }> = {
  cellgemma: { name: 'CellGemma', monogram: 'CG' },
};

/** The display name of an engine id: the token's name, else the untokened table's, else the id itself. */
export function engineDisplayName(id: string): string | null {
  return UNTOKENED_ENGINES[id]?.name ?? null;
}

export interface EngineChipProps extends HTMLAttributes<HTMLSpanElement> {
  /** API id (`autodock-gpu`) or token key (`ad`). */
  engine: string;
  /** Show the full name when space allows (8.3). */
  full?: boolean;
  /** An unverified engine carries the `Not verified` mark (0.3, 8.3). */
  verified?: boolean;
}

/** A rectangle on bg-2 with a 3 px leading bar in the engine accent and the monogram in ink (8.3). */
export function EngineChip({ engine, full = false, verified = true, className, ...rest }: EngineChipProps) {
  const key = engineKey(engine);
  const untokened = key ? undefined : UNTOKENED_ENGINES[engine];
  const name = key ? engineTokens[key].name : (untokened?.name ?? engine);
  const monogram = key ? engineTokens[key].monogram : (untokened?.monogram ?? engine.slice(0, 2).toUpperCase());
  return (
    <span
      className={cn('inline-flex h-6 items-stretch overflow-hidden rounded-1 border border-line-2 bg-surface-2 align-middle text-[13px] font-[600] text-ink', className)}
      style={key ? { ['--engine-accent' as string]: `var(--eng-${key})` } : undefined}
      aria-label={copy('ui.engine.chip_label', { name })}
      data-engine={key ?? engine}
      {...rest}
    >
      <span className="engine-bar" aria-hidden="true" />
      <span className="flex items-center gap-1.5 px-2 tracking-[0.02em]">
        <span>{monogram}</span>
        {full ? <span className="font-[500] tracking-normal text-ink-2">{name}</span> : null}
      </span>
      {!verified ? <span className="flex items-center border-l border-line-2 px-1.5 text-xs font-[500] tracking-normal text-ink-2">{copy('ui.engine.not_verified')}</span> : null}
    </span>
  );
}

const EVIDENCE_LABEL: Record<Evidence, () => string> = {
  measured_here: () => copy('ui.evidence.measured_here'),
  your_history: () => copy('ui.evidence.your_history'),
  engine_docs: () => copy('ui.evidence.engine_docs'),
  estimate: () => copy('ui.evidence.estimate'),
  unverified: () => copy('ui.evidence.unverified'),
};

export interface EvidenceChipProps extends HTMLAttributes<HTMLSpanElement> {
  evidence: Evidence;
  /** A guideline older than the engine version it was measured on (2.8). */
  stale?: boolean;
  /** `Estimate` and `Not verified` are always visible; the others appear when provenance is shown everywhere (2.8). */
  showAll?: boolean;
}

export function evidenceLabel(evidence: Evidence): string {
  return EVIDENCE_LABEL[evidence]();
}

export function EvidenceChip({ evidence, stale, showAll = false, className, ...rest }: EvidenceChipProps) {
  const alwaysVisible = evidence === 'estimate' || evidence === 'unverified';
  if (!alwaysVisible && !showAll) return null;
  return (
    <span
      className={cn('inline-flex h-5 items-center gap-1 rounded-1 border border-line-2 bg-surface-2 px-1.5 text-xs font-[500] text-ink-2 align-middle', className)}
      data-evidence={evidence}
      {...rest}
    >
      {evidenceLabel(evidence)}
      {stale ? (
        <span className="border-l border-line-2 pl-1" title={copy('ui.evidence.stale_detail')}>
          {copy('ui.evidence.stale')}
        </span>
      ) : null}
    </span>
  );
}

export type ProvenanceKind = 'default' | 'chosen' | 'preset' | 'derived' | 'detected' | 'managed' | 'policy';

const PROVENANCE_LABEL: Record<ProvenanceKind, () => string> = {
  default: () => copy('ui.provenance.default'),
  chosen: () => copy('ui.provenance.chosen'),
  preset: () => copy('ui.provenance.preset'),
  derived: () => copy('ui.provenance.derived'),
  detected: () => copy('ui.provenance.detected'),
  managed: () => copy('ui.provenance.managed'),
  policy: () => copy('ui.provenance.policy'),
};

export function provenanceLabel(kind: ProvenanceKind): string {
  return PROVENANCE_LABEL[kind]();
}

export interface ProvenanceChipProps extends HTMLAttributes<HTMLSpanElement> {
  kind: ProvenanceKind;
  /** Guided shows a chip only when the value differs from its default or is derived, detected or managed (MD20). */
  showAll?: boolean;
  /** `changed by you` with a Reset link when the value differs from its default. */
  onReset?: () => void;
  /** Dense tables may hide the word visually; it stays in the accessible name. */
  wordHidden?: boolean;
}

/** Seven data kinds (8.12); the word is always present, at least for assistive technology. */
export function ProvenanceChip({ kind, showAll = false, onReset, wordHidden = false, className, ...rest }: ProvenanceChipProps) {
  const changed = kind === 'chosen' && Boolean(onReset);
  const visible = showAll || changed || kind === 'derived' || kind === 'detected' || kind === 'managed' || kind === 'policy';
  if (!visible) return null;
  const word = changed ? copy('ui.provenance.changed_by_you') : provenanceLabel(kind);
  return (
    <span className={cn('inline-flex h-5 items-center gap-1 rounded-1 border border-dashed border-line-2 px-1.5 text-xs text-ink-2 align-middle', className)} data-provenance={kind} {...rest}>
      <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-ink-3" />
      <span className={wordHidden ? 'sr-only' : undefined}>{word}</span>
      {changed ? (
        <button type="button" className="underline underline-offset-2 text-ink" onClick={onReset}>
          {copy('ui.provenance.reset')}
        </button>
      ) : null}
    </span>
  );
}

/** Keyboard keys as the sheet and the palette print them: `ctrl+k` -> Ctrl K; `g h` -> G then H. */
export function Kbd({ keys, className }: { keys: string; className?: string }) {
  const steps = displayKeys(keys);
  return (
    <span className={cn('inline-flex items-center gap-1 align-middle', className)}>
      {steps.map((combo, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 ? <span className="text-xs text-ink-3">{copy('ui.keys.then')}</span> : null}
          {combo.map((part) => (
            <kbd key={part} className="inline-flex h-5 min-w-5 items-center justify-center rounded-1 border border-line-2 bg-surface-2 px-1 text-xs text-ink">
              {part}
            </kbd>
          ))}
        </span>
      ))}
    </span>
  );
}

/** A small neutral tag (counts, `Draft`, `Example`). */
export function Tag({ children, className, tone = 'neutral' }: { children: ReactNode; className?: string; tone?: 'neutral' | 'strong' }) {
  return (
    <span className={cn('inline-flex h-5 items-center rounded-1 border px-1.5 text-xs font-[500] align-middle', tone === 'strong' ? 'border-ink bg-ink text-canvas' : 'border-line-2 bg-surface-2 text-ink-2', className)}>
      {children}
    </span>
  );
}

/** The bordered RIGID BODY (your choice) stamp: text and icon, never colour alone (2.8). */
export function RigidStamp({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-1 border-2 border-ink px-2 py-0.5 text-xs font-[600] uppercase tracking-[0.02em] text-ink', className)} data-stamp="rigid_body">
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="2" width="12" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path d="M5 5h6v6H5z" fill="currentColor" />
      </svg>
      {copy('ui.run_banner.stamp')}
    </span>
  );
}
