// A measured or estimated number that opens its provenance (UX_SPEC L3, 8.12): sizes, times, speeds and free space on
// the install screens. The caller formats the text with shared/lib/format; this component adds the five-part popover
// and the evidence chip (Estimate and Not verified are always visible, 2.8).
import { useId } from 'react';
import { copy, copyCode } from '../messages';
import { EvidenceChip, ProvenancePopover, cn, evidenceLabel } from '../ui';
import type { SystemEvidence } from './types';

export type MeasureKind = 'download' | 'disk' | 'peak' | 'free' | 'time' | 'speed' | 'size' | 'seconds' | 'count';

export interface MeasureProps {
  /** The number as shared/lib/format wrote it (`formatBytes`, `formatDuration`, `formatRate`). */
  text: string;
  kind: MeasureKind;
  /** Where the number comes from: a plan hash, a probe, a manifest (L3). */
  basis: string;
  evidence?: SystemEvidence | null;
  /** The sentence for "What it is" when it names something specific (a part, a folder). */
  what?: string;
  className?: string;
}

export function Measure({ text, kind, basis, evidence, what, className }: MeasureProps) {
  const hintId = useId();
  const parts = {
    what: what ?? copyCode('ui', `setup.measure.${kind}`, 'what'),
    how: copyCode('ui', `setup.measure.${kind}`, 'how'),
    how_sure: evidence ? evidenceLabel(evidence) : undefined,
    source: basis,
  };
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1 align-baseline">
      <ProvenancePopover
        basis={basis}
        parts={parts}
        trigger={
          <button
            type="button"
            className={cn('num inline-flex items-baseline rounded-1 border border-transparent px-0.5 text-left hover:border-line-2 focus-visible:border-line-2', className)}
            aria-describedby={hintId}
            data-measure={kind}
          >
            {text}
          </button>
        }
      />
      <span id={hintId} className="sr-only">
        {copy('ui.figure.open')}
      </span>
      {evidence ? <EvidenceChip evidence={evidence} /> : null}
    </span>
  );
}
