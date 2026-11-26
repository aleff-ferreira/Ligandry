// ChartFrame (UX_SPEC 6.3, 8.10, AC-RESULTS-06): every chart carries a title, a one-sentence summary, a legend when it
// has two or more series, and a toggleable table twin. The stage is an inset well with reticle corners; units and
// direction live in the chart, the words live here.
import { type ReactNode, useRef, useState } from 'react';
import { copy } from '../messages';
import { Button, SegmentedControl, cn, downloadPngElement, downloadSvgElement } from '../ui';

export interface ChartFrameProps {
  title: string;
  summary: string;
  children: ReactNode;
  table: ReactNode;
  controls?: ReactNode;
  defaultView?: 'chart' | 'table';
  /** Engine marks with their names (8.10: a legend is always present for two or more series). */
  legend?: ReactNode;
  /** A short mono readout beside the title (`128 molecules`). */
  meta?: ReactNode;
  /** A live line under the stage (the brush's count); the chart owns its politeness. */
  status?: ReactNode;
  exportName?: string;
  className?: string;
}

function slugifyTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chart';
}

export function ChartFrame({ title, summary, children, table, controls, defaultView = 'chart', legend, meta, status, exportName, className }: ChartFrameProps) {
  const [view, setView] = useState<'chart' | 'table'>(defaultView);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const baseName = exportName ?? slugifyTitle(title);

  const handleSvgExport = () => {
    const svg = stageRef.current?.querySelector('svg');
    downloadSvgElement(svg, `${baseName}.svg`);
  };

  const handlePngExport = () => {
    const svg = stageRef.current?.querySelector('svg');
    downloadPngElement(svg, `${baseName}.png`);
  };

  return (
    <section className={cn('panel space-y-4 p-4 sm:p-5', className)} data-chart-frame="">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{title}</h2>
            {meta ? <span className="legend num">{meta}</span> : null}
          </div>
          <p className="max-w-[72ch] text-sm text-ink-2">{summary}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view === 'chart' ? (
            <div className="flex items-center gap-1.5" data-chart-export-actions="">
              <Button
                size="sm"
                variant="secondary"
                aria-label={copy('ui.chart.download_svg_label', { title })}
                onClick={handleSvgExport}
              >
                {copy('ui.chart.download_svg')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                aria-label={copy('ui.chart.download_png_label', { title })}
                onClick={handlePngExport}
              >
                {copy('ui.chart.download_png')}
              </Button>
            </div>
          ) : null}
          <SegmentedControl
            label={copy('results.chart.view_label')}
            value={view}
            onChange={(v) => setView(v as 'chart' | 'table')}
            options={[
              { value: 'chart', label: copy('results.chart.view_chart') },
              { value: 'table', label: copy('results.chart.view_table') },
            ]}
          />
        </div>
      </div>

      {view === 'chart' && legend ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-2">{legend}</div> : null}

      {view === 'chart' ? <div ref={stageRef} className="panel-well reticle px-3 pb-6 pt-8 sm:px-5">{children}</div> : <div className="panel-well p-3">{table}</div>}

      {view === 'chart' && status ? <div className="min-h-5 text-sm text-ink-2">{status}</div> : null}
      {controls ? <div className="border-t border-line pt-4">{controls}</div> : null}
    </section>
  );
}
