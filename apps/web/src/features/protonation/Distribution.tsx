import { useState } from 'react';
import { formatPercent } from '../../shared/lib';
import { charge, label, percent, stateName, type Analysis } from './model';

const colors = Array.from({ length: 6 }, (_, i) => 'var(--species-' + (i + 1) + ')');
const dash = [undefined, '7 2', '3 1.5', '9 2 2 2', '2 2', '8 3 2 3'];
type Line = { name: string; values: (number | null)[]; key: string };
export function Distribution({
  doc,
  index,
  focus,
  onIndex,
}: {
  doc: Analysis;
  index: number;
  focus: string;
  onIndex: (n: number) => void;
}) {
  const measured = doc.method.population_basis?.reference !== undefined;
  const [mode, setMode] = useState<'states' | 'charge'>(measured ? 'charge' : 'states');
  const [logScale, setLogScale] = useState(false);
  const top = [...doc.states]
    .sort((a, b) => Math.max(...b.populations.map((v) => v ?? 0)) - Math.max(...a.populations.map((v) => v ?? 0)))
    .slice(0, 4);
  const focused = doc.states.find((s) => s.id === focus)!;
  if (!top.includes(focused)) top.push(focused);
  const charges = [...new Set(doc.states.map((s) => s.charge))].sort((a, b) => b - a);
  const lines: Line[] =
    mode === 'states'
      ? top.map((s) => ({ key: s.id, name: stateName(s), values: s.populations }))
      : charges.map((q) => ({
          key: String(q),
          name: label('charge', { q: charge(q) }),
          values: doc.points.map((_, i) => {
            const values = doc.states
              .filter((s) => s.charge === q)
              .map((s) => s.populations[i])
              .filter((v): v is number => v != null);
            return values.length ? values.reduce((sum, v) => sum + v, 0) : null;
          }),
        }));
  const lo = doc.points[0]!,
    hi = doc.points[doc.points.length - 1]!;
  const x = (v: number) => 42 + (382 * (v - lo)) / (hi - lo);
  const ticks = logScale ? [1, 0.01, 0.0001, 0.000001] : [0, 0.5, 1];
  const y = (v: number) => 147 - 122 * (logScale ? (Math.log10(v) + 6) / 6 : v);
  const nearest = (v: number) =>
    doc.points.reduce((best, ph, i) => (Math.abs(ph - v) < Math.abs(doc.points[best]! - v) ? i : best), 0);
  const middle = (hi + lo) / 2;
  return (
    <section className="panel min-w-0 space-y-3 p-4" aria-label={label('chart')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{label('chart')}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={label('chart_group')}
            className="rounded-2 border border-line bg-surface px-2 py-1 text-sm"
            value={mode}
            onChange={(e) => setMode(e.target.value as typeof mode)}
          >
            <option value="states">{label('by_state')}</option>
            <option value="charge">{label('by_charge')}</option>
          </select>
          <label className="inline-flex items-center gap-1 text-sm">
            <input type="checkbox" checked={logScale} onChange={(event) => setLogScale(event.target.checked)} />
            {label('log_scale')}
          </label>
        </div>
      </div>
      {logScale && <p className="text-xs text-ink-2">{label('log_note')}</p>}
      <svg
        viewBox="-14 0 460 178"
        className="w-full cursor-crosshair text-ink-2"
        role="img"
        aria-label={label('chart_alt', { ph: doc.points[index]! })}
        onClick={(e) => {
          const bounds = e.currentTarget.getBoundingClientRect();
          const fraction = (((e.clientX - bounds.left) * 460) / bounds.width - 56) / 382;
          onIndex(nearest(lo + fraction * (hi - lo)));
        }}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1="42" x2="424" y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".24" />
            <text x="35" y={y(v) + 4} textAnchor="end" fill="currentColor" fontSize="11">
              {formatPercent(v, 4)}
            </text>
          </g>
        ))}
        {[lo, middle, hi].map((v) => (
          <text key={v} x={x(v)} y="164" textAnchor="middle" fill="currentColor" fontSize="11">
            {Math.round(100 * v) / 100}
          </text>
        ))}
        <text x="220" y="177" fill="currentColor" fontSize="10">
          pH
        </text>
        {lines.map((line, i) => {
          let prev = false;
          const path = line.values
            .map((v, k) => {
              if (v == null || (logScale && v < 0.000001)) {
                prev = false;
                return '';
              }
              const cmd = prev ? 'L' : 'M';
              prev = true;
              return cmd + x(doc.points[k]!) + ' ' + y(v);
            })
            .join(' ');
          return (
            <path
              key={line.key}
              d={path}
              stroke={colors[i % colors.length]}
              strokeWidth={line.key === focus ? 3.4 : 2.2}
              strokeDasharray={dash[i % dash.length]}
              fill="none"
            >
              <title>{line.name}</title>
            </path>
          );
        })}
        <line
          x1={x(doc.points[index]!)}
          x2={x(doc.points[index]!)}
          y1="22"
          y2="147"
          stroke="currentColor"
          strokeDasharray="3 3"
        />
        <text
          x={Math.max(53, Math.min(400, x(doc.points[index]!)))}
          y="15"
          textAnchor="middle"
          fill="currentColor"
          fontSize="12"
        >
          pH {doc.points[index]}
        </text>
      </svg>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-2">
        {lines.map((l, i) => (
          <span key={l.key}>
            <svg
              viewBox="0 0 22 7"
              width="22"
              height="7"
              className="mr-1 inline-block align-middle"
              aria-hidden="true"
            >
              <line
                x1="0"
                y1="3"
                x2="22"
                y2="3"
                stroke={colors[i % colors.length]}
                strokeWidth="2"
                strokeDasharray={dash[i % dash.length]}
              />
            </svg>
            {l.name}
          </span>
        ))}
      </div>
      <details className="text-sm text-ink-2">
        <summary className="cursor-pointer">{label('chart_values')}</summary>
        <div className="max-h-56 overflow-auto">
          <table className="w-full text-xs">
            <thead>
              <tr>
                <th scope="col">pH</th>
                {lines.map((l) => (
                  <th key={l.key} scope="col">
                    {l.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {doc.points.map((ph, k) => (
                <tr key={ph}>
                  <th scope="row">{ph}</th>
                  {lines.map((l) => (
                    <td key={l.key} className="text-center">
                      {percent(l.values[k] ?? null)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
