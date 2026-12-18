// The 3D view of a finished study: one structure drawn solid (the input, or one of the models), coloured by how much each residue moved, with other models of the
// ensemble drawn beside it as thin dashed traces, up to the most the stage can draw together. The models are files of the study, read as the person asks for them.
// @copy-sections: results.cabs
import { useQueries, useQuery } from '@tanstack/react-query';
import { cabsFileTextQuery, type CabsResult, type CabsStudyDocument } from '../../shared/api';
import { copy } from '../../shared/messages';
import { SegmentedControl, Select, cn } from '../../shared/ui';
import { POSE_LAYERS, ViewerShell, type ViewerColorBy, type ViewerPoseOverlay } from '../../shared/viewer';
import { chainsOnly, rampRange } from './model';

export type ColourMode = 'rmsf' | 'chain';

export interface StudyViewerProps {
  study: CabsStudyDocument;
  result: CabsResult;
  /** The structure drawn solid: 0 is the input, n is model n. */
  shown: number;
  onShown: (n: number) => void;
  /** The models drawn beside it, by number. */
  overlay: number[];
  onOverlay: (next: number[]) => void;
  colour: ColourMode;
  onColour: (mode: ColourMode) => void;
  className?: string;
}

export function modelFile(result: CabsResult, n: number): string | null {
  return result.models.find((m) => m.n === n)?.file ?? null;
}

export function StudyViewer({ study, result, shown, onShown, overlay, onOverlay, colour, onColour, className }: StudyViewerProps) {
  const dock = result.kind === 'dock';
  const inputFile = result.files.find((f) => f.name === 'input_rmsf.pdb')?.name ?? null;
  const baseName = shown === 0 ? inputFile : modelFile(result, shown);
  const base = useQuery(cabsFileTextQuery(study.id, baseName ?? '', baseName !== null));
  const beside = overlay.filter((n) => n !== shown && modelFile(result, n) !== null);
  const texts = useQueries({ queries: beside.map((n) => cabsFileTextQuery(study.id, modelFile(result, n) ?? '')) });
  const peptide = result.docking?.peptide_chains ?? [];
  const poses: ViewerPoseOverlay[] = [];
  beside.forEach((n, i) => {
    const text = texts[i]?.data;
    if (!text) return;
    poses.push({ id: `model-${n}`, label: copy('results.cabs.model.short', { n }), structureText: dock ? chainsOnly(text, peptide) : text, tint: dock ? 'peptide' : 'reference' });
  });
  const colorBy: ViewerColorBy | null = colour === 'rmsf' && !dock ? { ...rampRange(result), label: copy('results.cabs.viewer.rmsf'), unit: 'Å' } : null;
  const full = overlay.length >= POSE_LAYERS;
  const toggle = (n: number) => onOverlay(overlay.includes(n) ? overlay.filter((x) => x !== n) : [...overlay, n]);
  return (
    <div className={cn('space-y-3', className)} data-cabs-viewer="">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
        <Select
          label={copy('results.cabs.viewer.structure')}
          value={String(shown)}
          onChange={(v) => onShown(Number(v))}
          options={[
            ...(inputFile ? [{ value: '0', label: copy('results.cabs.viewer.input') }] : []),
            ...result.models.map((m) => ({ value: String(m.n), label: copy('results.cabs.model.long', { n: m.n }) })),
          ]}
        />
        {dock ? null : (
          <SegmentedControl
            label={copy('results.cabs.viewer.colour')}
            value={colour}
            onChange={(v) => onColour(v as ColourMode)}
            options={[
              { value: 'rmsf', label: copy('results.cabs.viewer.colour_rmsf') },
              { value: 'chain', label: copy('results.cabs.viewer.colour_chain') },
            ]}
          />
        )}
        {result.models.length > 1 ? (
          <fieldset className="min-w-0 space-y-1.5" data-cabs-overlay="">
            <legend className="text-sm font-[500] text-ink">{copy('results.cabs.viewer.together')}</legend>
            <div className="flex flex-wrap gap-1.5">
              {result.models.map((m) => {
                const on = overlay.includes(m.n);
                const blocked = !on && full;
                return (
                  <button
                    key={m.n}
                    type="button"
                    aria-pressed={on}
                    aria-label={copy('results.cabs.model.long', { n: m.n })}
                    disabled={blocked}
                    title={blocked ? copy('results.cabs.viewer.together_full', { count: POSE_LAYERS }) : copy('results.cabs.model.long', { n: m.n })}
                    onClick={() => toggle(m.n)}
                    className={cn(
                      'num h-7 min-w-7 rounded-2 border px-2 text-xs font-[500] transition-colors',
                      on ? 'border-ink bg-ink text-canvas' : 'border-line-2 bg-surface-1 text-ink-2 hover:bg-hover hover:text-ink',
                      blocked && 'cursor-not-allowed opacity-50 hover:bg-surface-1 hover:text-ink-2',
                    )}
                  >
                    {m.n}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ) : null}
      </div>
      {full ? <p className="text-xs text-ink-3">{copy('results.cabs.viewer.together_full', { count: POSE_LAYERS })}</p> : null}
      <ViewerShell structureText={base.data ?? null} loading={base.isPending && baseName !== null} poses={poses} colorBy={colorBy} className="!p-3" />
    </div>
  );
}
