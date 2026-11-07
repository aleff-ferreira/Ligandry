// ChartFrame (UX_SPEC 6.3, AC-RESULTS-06): every chart carries a one-sentence summary and a toggleable table twin.
import { type ReactNode, useState } from 'react';
import { copy } from '../messages';
import { SegmentedControl } from '../ui';

export interface ChartFrameProps {
  title: string;
  summary: string;
  children: ReactNode;
  table: ReactNode;
  controls?: ReactNode;
  defaultView?: 'chart' | 'table';
}

export function ChartFrame({ title, summary, children, table, controls, defaultView = 'chart' }: ChartFrameProps) {
  const [view, setView] = useState<'chart' | 'table'>(defaultView);

  return (
    <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-4" data-chart-frame="">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-[600] text-ink">{title}</h2>
          <p className="text-xs text-ink-2">{summary}</p>
        </div>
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

      {view === 'chart' ? children : table}
      {controls ? <div className="border-t border-line pt-3">{controls}</div> : null}
    </section>
  );
}
