// How decisive rank 1 is, said once above the saved poses (see poseLandscape.ts). The chip carries shape and words together (L12);
// the line under it carries the numbers, and the saved-poses table below is the table twin of the plot (the plot is a gesture, never the
// only carrier of a number).
import { StatusPill } from '../../shared/ui';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { RIVAL_RMSD_A, WINDOW_KCAL, landscapePlot, type PoseLandscapeView } from './poseLandscape';

const PLOT_WIDTH = 200;
const PLOT_HEIGHT = 40;

export function PoseLandscape({ view }: { view: PoseLandscapeView }) {
  const crowded = view.tone === 'crowded';
  const plot = landscapePlot(view, PLOT_WIDTH, PLOT_HEIGHT);
  const params = { rmsd: formatDecimal(RIVAL_RMSD_A, 1), window: formatDecimal(WINDOW_KCAL, 1) };
  const verdict =
    view.rivals === null
      ? copy('results.molecule.landscape.crowded_unmeasured', { ...params, count: view.withinOne })
      : crowded
        ? copy('results.molecule.landscape.crowded', { ...params, count: view.rivals, number: formatCount(view.rivals) })
        : copy('results.molecule.landscape.decisive', params);
  const numbers = copy('results.molecule.landscape.counts', {
    ...params,
    near: formatCount(view.withinOne),
    total: formatCount(view.total),
    half: formatCount(view.withinHalf),
    two: formatCount(view.withinTwo),
    best: formatDecimal(view.best, 2),
    worst: formatDecimal(view.worst, 2),
  });
  return (
    <section
      className="space-y-2 rounded-2 border border-line bg-surface-2 px-3 py-2"
      aria-label={copy('results.molecule.landscape.title')}
      data-pose-landscape={view.tone}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StatusPill
          kind={crowded ? 'heads_up' : 'info'}
          word={crowded ? copy('results.molecule.landscape.crowded_word') : copy('results.molecule.landscape.decisive_word')}
        />
        {plot ? (
          <svg
            width={PLOT_WIDTH}
            height={PLOT_HEIGHT}
            viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
            className="block max-w-full overflow-hidden"
            role="img"
            aria-label={copy('results.molecule.landscape.plot_label', { total: formatCount(view.total), window: params.window })}
            data-landscape-plot=""
          >
            <rect x="0" y={plot.band.y} width={PLOT_WIDTH} height={plot.band.height} fill="var(--ink-3)" opacity="0.18" />
            <path d={plot.line} fill="none" stroke="var(--ink-2)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
        ) : null}
        <p className="min-w-0 flex-1 text-sm text-ink">{verdict}</p>
      </div>
      <p className="num text-xs text-ink-2">{numbers}</p>
      <p className="text-xs text-ink-3" data-landscape-rmsd={view.rmsdBasis}>
        {view.rmsdBasis === 'symmetry' ? copy('results.molecule.landscape.rmsd_symmetry') : copy('results.molecule.landscape.rmsd_file_order')}
      </p>
      {crowded ? <p className="text-xs text-ink-3">{copy('results.molecule.landscape.why')}</p> : null}
    </section>
  );
}
