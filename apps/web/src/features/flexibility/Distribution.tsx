// The free-bond distribution of 5.5 (owner W7): a minimal inline bar chart with a table twin. The shared chart frame is
// built later by another stream (W8), so this is a few SVG elements, not ECharts. A vertical rule sits at each SELECTED
// engine's limit and at the caution value, both read from the engine description (L2, U12: each limit prints its source and
// date); a rule is drawn as a solid or a dashed line AND named, never a colour. A bar can be chosen to filter the ledger
// (brushing); the table below is the keyboard way to do the same.
import { formatAbsolute, formatCount } from '../../shared/lib';
import { FocusSafeFigure as Figure } from '../../shared/chem';
import { copy, copyCode } from '../../shared/messages';
import { EngineChip, TermHelp, cn } from '../../shared/ui';
import type { Histogram } from './model';

export interface DistributionEngine {
  id: string;
  name: string;
  /** The engine's limit on free bonds, or null when none is known. */
  max: number | null;
  source: string | null;
  checkedAt: string | null;
}

export interface DistributionProps {
  histogram: Histogram | null;
  engines: readonly DistributionEngine[];
  caution: number | null;
  active: { from: number; to: number } | null;
  /** Filter the ledger to an inclusive range of free bonds; null shows every molecule again. */
  onFilter: (range: { from: number; to: number } | null) => void;
  basis: string;
  /** A newer Plan is being computed. */
  updating?: boolean;
}

const W = 560;
const H = 190;
const M = { l: 40, r: 16, t: 34, b: 28 };

/** A step of 1, 2, 5 times a power of ten that gives about `want` ticks: axis arithmetic, not science. */
function niceStep(span: number, want: number): number {
  const raw = span / want;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
}

export function Distribution({ histogram, engines, caution, active, onFilter, basis, updating = false }: DistributionProps) {
  const limited = engines.filter((e) => e.max !== null);
  if (!histogram) {
    return (
      <section className="space-y-2 panel p-5" data-distribution="" aria-busy={updating || undefined}>
        <h2 className="inline-flex items-center gap-2 text-md font-[600] text-ink">
          {copy('flex.dist.title')}
          <TermHelp term="free_bond" />
        </h2>
        <p className="text-sm text-ink-2">{copy('flex.dist.empty')}</p>
      </section>
    );
  }
  const { counts, edges } = histogram;
  const rules = [...limited.map((e) => ({ key: e.id, at: e.max as number, label: copy('flex.dist.limit', { engine: e.name }), dashed: false })), ...(caution === null ? [] : [{ key: 'caution', at: caution, label: copy('flex.dist.caution'), dashed: true }])];
  const first = edges[0] as number;
  const last = edges[edges.length - 1] as number;
  const d0 = Math.min(first, ...rules.map((r) => r.at));
  const d1 = Math.max(last, ...rules.map((r) => r.at));
  const sx = (v: number) => M.l + ((v - d0) / (d1 - d0 || 1)) * (W - M.l - M.r);
  const peak = Math.max(...counts, 1);
  const sy = (n: number) => H - M.b - (n / peak) * (H - M.t - M.b);
  const step = niceStep(d1 - d0 || 1, 6);
  const ticks: number[] = [];
  for (let t = Math.ceil(d0 / step) * step; t <= d1 + 1e-9; t += step) ticks.push(t);
  const newest = limited.map((e) => e.checkedAt).filter((d): d is string => d !== null).sort().pop();
  const bins = counts.map((count, i) => ({ count, from: edges[i] as number, to: (edges[i + 1] as number) - 1 }));
  const isActive = (b: { from: number; to: number }) => active !== null && active.from === b.from && active.to === b.to;
  const range = (b: { from: number; to: number }) => (b.from === b.to ? copy('flex.dist.single', { n: formatCount(b.from) }) : copy('flex.dist.range', { from: formatCount(b.from), to: formatCount(b.to) }));
  return (
    <section className="space-y-3 panel p-5" data-distribution="" aria-busy={updating || undefined}>
      <h2 className="inline-flex items-center gap-2 text-md font-[600] text-ink">
          {copy('flex.dist.title')}
          <TermHelp term="free_bond" />
        </h2>
      <svg role="img" aria-label={copy('flex.dist.aria')} viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-[40rem]" data-chart="">
        <line x1={M.l} y1={H - M.b} x2={W - M.r} y2={H - M.b} stroke="var(--line-2)" strokeWidth="1" />
        {ticks.map((t) => (
          <g key={t}>
            <line x1={sx(t)} y1={H - M.b} x2={sx(t)} y2={H - M.b + 4} stroke="var(--ink-3)" />
            <text x={sx(t)} y={H - M.b + 16} textAnchor="middle" fontSize="11" fill="var(--ink-2)" className="num">
              {formatCount(t)}
            </text>
          </g>
        ))}
        <text x={M.l - 6} y={sy(peak) + 4} textAnchor="end" fontSize="11" fill="var(--ink-2)" className="num">
          {formatCount(peak)}
        </text>
        <text x={M.l - 6} y={sy(0) + 4} textAnchor="end" fontSize="11" fill="var(--ink-2)" className="num">
          0
        </text>
        {bins.map((b, i) => {
          const x0 = sx(b.from);
          const x1 = sx(b.to + 1);
          return (
            <rect
              key={i}
              x={x0 + 0.5}
              y={sy(b.count)}
              width={Math.max(1, x1 - x0 - 1)}
              height={H - M.b - sy(b.count)}
              fill={isActive(b) ? 'var(--ink-1)' : 'var(--ink-2)'}
              stroke="var(--ink-1)"
              strokeWidth={isActive(b) ? 2 : 0}
              data-bin={`${b.from}-${b.to}`}
              data-count={b.count}
              style={{ cursor: b.count > 0 ? 'pointer' : 'default' }}
              onClick={() => (b.count > 0 ? onFilter(isActive(b) ? null : { from: b.from, to: b.to }) : undefined)}
            >
              <title>{copy('flex.dist.bin', { range: range(b), count: formatCount(b.count) })}</title>
            </rect>
          );
        })}
        {rules.map((r, i) => {
          const x = sx(r.at);
          const right = x > W - 150;
          return (
            <g key={r.key} data-rule={r.key} data-dashed={r.dashed || undefined}>
              <line x1={x} y1={M.t - 8 + (i % 2) * 0} x2={x} y2={H - M.b} stroke="var(--ink-1)" strokeWidth={r.dashed ? 1.5 : 2.5} strokeDasharray={r.dashed ? '5 4' : undefined} />
              <text x={right ? x - 5 : x + 5} y={M.t - 14 + i * 13} textAnchor={right ? 'end' : 'start'} fontSize="11" fill="var(--ink-1)" stroke="var(--bg-1)" strokeWidth="3" paintOrder="stroke" style={{ fontFamily: 'var(--font-sans)', fontWeight: 600 }}>
                {r.label}
              </text>
            </g>
          );
        })}
      </svg>
      <ul className="m-0 grid list-none gap-2 p-0 text-sm" aria-label={copy('flex.dist.title')}>
        {engines.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-2" data-limit-line={e.id}>
            <EngineChip engine={e.id} />
            <span className="text-ink-2">{copy('flex.dist.limit', { engine: e.name })}</span>
            {e.max === null ? (
              <span className="text-ink-2">{copy('engines.limits.unknown', { engine: e.name })}</span>
            ) : (
              <>
                <Figure figure={{ state: 'value', value: e.max }} kind="count" basis={`probe:${e.source ?? 'engine'}:${e.checkedAt ?? 'undated'}`} />
                {e.source ? <span className="text-xs text-ink-3">{copyCode('flex', 'limit.source', e.source)}</span> : null}
              </>
            )}
          </li>
        ))}
        {caution !== null ? (
          <li className="flex flex-wrap items-center gap-2" data-limit-line="caution">
            <span className="text-ink-2">{copy('flex.dist.caution')}</span>
            <Figure figure={{ state: 'value', value: caution }} kind="count" basis="bands:engine_description" />
          </li>
        ) : null}
      </ul>
      <p className="text-xs text-ink-3" data-limits-note="">
        {newest ? copy('flex.dist.note', { date: formatAbsolute(newest) }) : copy('flex.dist.note_undated')}
      </p>
      {limited.length === 0 ? <p className="text-sm text-ink-2">{copy('flex.dist.no_limits')}</p> : null}
      {active ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink" role="status" data-dist-filtered="">
          {copy('flex.dist.filtered', { from: formatCount(active.from), to: formatCount(active.to) })}
          <button type="button" className="underline underline-offset-2" onClick={() => onFilter(null)}>
            {copy('flex.dist.clear')}
          </button>
        </p>
      ) : null}
      <details className="rounded-2 border border-line-2" data-dist-table="">
        <summary className="cursor-pointer px-3 py-2 text-sm font-[500] text-ink">{copy('flex.dist.table')}</summary>
        <div className="panel-scroll max-h-64 px-3 pb-3">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">{copy('flex.dist.table')}</caption>
            <thead>
              <tr className="border-b border-line-2 legend">
                <th scope="col" className="py-1.5 pr-3 font-[500]">{copy('flex.dist.col.range')}</th>
                <th scope="col" className="py-1.5 pr-3 font-[500]">{copy('flex.dist.col.molecules')}</th>
                <th scope="col" className="py-1.5 font-[500]">{copy('flex.dist.col.show')}</th>
              </tr>
            </thead>
            <tbody>
              {bins.map((b, i) => (
                <tr key={i} className={cn('border-b border-line last:border-0', isActive(b) && 'row-selected')} data-bin-row={`${b.from}-${b.to}`}>
                  <th scope="row" className="py-1.5 pr-3 font-[500]">{range(b)}</th>
                  <td className="py-1.5 pr-3">
                    <Figure figure={{ state: b.count === 0 ? 'zero' : 'value', value: b.count }} kind="count" basis={`${basis}:histogram`} />
                  </td>
                  <td className="py-1.5">
                    {b.count > 0 ? (
                      <button type="button" className="rounded-1 border border-line-2 px-2 py-0.5 text-sm hover:bg-hover" aria-pressed={isActive(b)} aria-label={`${copy('flex.dist.show')}: ${range(b)}`} onClick={() => onFilter(isActive(b) ? null : { from: b.from, to: b.to })}>
                        {copy('flex.dist.show')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
