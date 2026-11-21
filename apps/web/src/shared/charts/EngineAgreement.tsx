// EngineAgreement (UX_SPEC 6.3): do the engines agree? The Spearman matrix with a value in every cell, the agreement
// scatter of the picked pair (rank against rank, identity line), and the overlap of every engine's best N. All of it is
// the server's arithmetic (`aggregates`); nothing here ranks or correlates anything. Each chart has its table twin.
import { useMemo, useState } from 'react';
import type { AggregatesDoc, AgreementDoc, MatrixDoc, OverlapDoc } from './aggregates';
import { ChartFrame } from './ChartFrame';
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { cn } from '../ui';
import { EngineMarker, engineStyle } from './markers';
import { ScatterChart } from './ScatterChart';
import type { ScatterPoint } from './scatterModel';

const name = (engine: string): string => engineStyle(engine).name;

/**
 * The diverging step (1 to 7) of a correlation in [-1, 1]. The blue arm is agreement and the warm arm disagreement, so
 * a pair of engines that rank alike reads calm and one that ranks in opposite orders reads warm; the number is printed
 * in every cell, so colour never carries it alone.
 */
export function divergingStep(rho: number): number {
  const clamped = Math.max(-1, Math.min(1, rho));
  return Math.min(7, Math.max(1, 7 - Math.round(((clamped + 1) / 2) * 6)));
}

// ---- the matrix -----------------------------------------------------------------------------------------------------------
function SpearmanMatrix({ matrix, pair, onPick }: { matrix: MatrixDoc; pair: [string, string] | null; onPick: (a: string, b: string) => void }) {
  const { engines, spearman, n } = matrix;
  return (
    <div className="panel-scroll">
      <table className="border-collapse text-xs" data-spearman-matrix="">
        <caption className="sr-only">{copy('results.chart.agree_title')}</caption>
        <thead>
          <tr>
            <td />
            {engines.map((e) => (
              <th key={e} scope="col" className="px-1 pb-2 text-center align-bottom">
                <span className="inline-flex items-center gap-1.5 font-[500] text-ink-2">
                  <EngineMarker engine={e} size={12} />
                  {name(e)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {engines.map((a, i) => (
            <tr key={a}>
              <th scope="row" className="pr-3 text-right">
                <span className="inline-flex items-center gap-1.5 font-[500] text-ink-2">
                  {name(a)}
                  <EngineMarker engine={a} size={12} />
                </span>
              </th>
              {engines.map((b, j) => {
                const rho = spearman[i]?.[j] ?? null;
                const count = n[i]?.[j] ?? 0;
                if (i === j) {
                  return (
                    <td key={b} className="p-0.5">
                      <div className="grid h-14 min-w-24 place-items-center rounded-2 border border-line bg-surface-2 text-ink-3" aria-label={copy('results.chart.agree_diag', { engine: name(a), n: formatCount(count) })}>
                        <span className="readout">{count > 0 ? formatCount(count) : ''}</span>
                      </div>
                    </td>
                  );
                }
                const chosen = pair !== null && ((pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a));
                const label = rho === null ? copy('results.chart.agree_cell_na', { a: name(a), b: name(b) }) : copy('results.chart.agree_cell', { a: name(a), b: name(b), rho: formatDecimal(rho, 2), n: formatCount(count) });
                return (
                  <td key={b} className="p-0.5">
                    <button
                      type="button"
                      onClick={() => onPick(a, b)}
                      aria-label={label}
                      aria-pressed={chosen}
                      title={label}
                      data-rho={rho ?? undefined}
                      className={cn('grid h-14 min-w-24 place-items-center rounded-2 border text-sm font-[500] text-ink transition-[border-color] duration-[var(--dur-1)] hover:border-ink-2', chosen ? 'border-ink' : 'border-line')}
                      style={{ background: rho === null ? 'var(--bg-inset)' : `color-mix(in srgb, var(--div-${divergingStep(rho)}) 60%, transparent)` }}
                    >
                      <span className="readout">{rho === null ? copy('results.chart.agree_na') : formatDecimal(rho, 2)}</span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MatrixTable({ matrix }: { matrix: MatrixDoc }) {
  const rows: { a: string; b: string; rho: number | null; n: number }[] = [];
  matrix.engines.forEach((a, i) => matrix.engines.forEach((b, j) => i < j && rows.push({ a, b, rho: matrix.spearman[i]?.[j] ?? null, n: matrix.n[i]?.[j] ?? 0 })));
  return (
    <div className="panel-scroll">
      <table className="w-full border-collapse text-xs">
        <caption className="sr-only">{copy('results.chart.agree_title')}</caption>
        <thead>
          <tr className="legend border-b border-line-2 text-left">
            <th scope="col" className="py-1.5 pr-3">
              {copy('results.chart.agree_table_engine')}
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right">
              Spearman
            </th>
            <th scope="col" className="py-1.5 text-right">
              {copy('results.chart.col_count')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.a}|${r.b}`} className="border-b border-line last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-[500] text-ink">
                {name(r.a)} / {name(r.b)}
              </th>
              <td className="num py-1.5 pr-3 text-right text-ink-2">{r.rho === null ? copy('results.chart.agree_na') : formatDecimal(r.rho, 2)}</td>
              <td className="num py-1.5 text-right text-ink-2">{formatCount(r.n)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- the overlap ----------------------------------------------------------------------------------------------------------
interface OverlapRow {
  key: string;
  members: string[];
  count: number;
  text: string;
  names: string[] | null;
}

function overlapRows(overlap: OverlapDoc, engines: string[]): OverlapRow[] {
  // "In all" means every engine of the run; a run whose engine list was not sent says it of the engines the sets mention.
  const everyone = engines.length > 1 ? engines.length : new Set(Object.keys(overlap.sets).flatMap((k) => k.split('&'))).size;
  return Object.entries(overlap.sets)
    .map(([key, count]) => {
      const members = key.split('&');
      const text =
        members.length === 1
          ? copy('results.chart.overlap_only', { engine: name(members[0] as string) })
          : members.length === everyone
            ? copy('results.chart.overlap_in_all', { count: String(members.length) })
            : members.map(name).join(' + ');
      return { key, members, count, text, names: overlap.members?.[key] ?? null };
    })
    .sort((a, b) => b.count - a.count || b.members.length - a.members.length);
}

function OverlapTable({ rows, hasNames }: { rows: OverlapRow[]; hasNames: boolean }) {
  return (
    <div className="panel-scroll space-y-2" data-overlap-text="">
      <table className="w-full border-collapse text-xs">
        <caption className="sr-only">{copy('results.chart.overlap_title')}</caption>
        <thead>
          <tr className="legend border-b border-line-2 text-left">
            <th scope="col" className="py-1.5 pr-3">
              {copy('results.chart.overlap_col_set')}
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right">
              {copy('results.chart.overlap_col_count')}
            </th>
            {hasNames ? (
              <th scope="col" className="py-1.5">
                {copy('results.chart.overlap_col_names')}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line align-top last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-[500] text-ink">
                {r.text}
              </th>
              <td className="num py-1.5 pr-3 text-right text-ink-2">{formatCount(r.count)}</td>
              {hasNames ? <td className="mono py-1.5 text-ink-2 [overflow-wrap:anywhere]">{r.names && r.names.length > 0 ? r.names.join(', ') : ''}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
      {hasNames ? null : <p className="text-ink-3">{copy('results.chart.overlap_no_names')}</p>}
    </div>
  );
}

function OverlapBars({ rows }: { rows: OverlapRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="space-y-2" data-overlap="">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(8rem,14rem)_1fr_3rem] items-center gap-3 text-sm">
          <span className="flex items-center gap-1.5 text-ink-2">
            {r.members.map((m) => (
              <EngineMarker key={m} engine={m} size={12} />
            ))}
            <span className="truncate">{r.text}</span>
          </span>
          <span className="h-3 overflow-hidden rounded-1 bg-surface-3" aria-hidden="true">
            <span className="block h-full origin-left rounded-1 bg-ink-2" style={{ transform: `scaleX(${r.count / max})`, transitionProperty: 'transform', transitionDuration: 'var(--dur-4)', transitionTimingFunction: 'var(--ease-expo)' }} />
          </span>
          <span className="num text-right text-ink">{formatCount(r.count)}</span>
        </li>
      ))}
    </ul>
  );
}

// ---- the whole -----------------------------------------------------------------------------------------------------------
/** Whether there is anything to compare: agreement is between two engines at least (a one-engine run has a 1 x 1 matrix and one overlap set). */
export function hasEngineAgreement(doc: AggregatesDoc): boolean {
  const engines = doc.matrix?.engines.length ?? doc.engines.length;
  return engines >= 2 && (doc.matrix !== null || doc.agreement.length > 0 || doc.overlap !== null);
}

export interface EngineAgreementProps {
  doc: AggregatesDoc;
  /** The molecule picked in the scatter; the page highlights its row. */
  selectedLigand?: string | null;
  onSelectLigand?: (ligand: string | null) => void;
}

export function EngineAgreement({ doc, selectedLigand = null, onSelectLigand }: EngineAgreementProps) {
  const pairs = doc.agreement;
  const [pair, setPair] = useState<[string, string] | null>(pairs[0] ? [pairs[0].x, pairs[0].y] : null);
  const chosen: AgreementDoc | undefined = useMemo(() => (pair ? pairs.find((p) => (p.x === pair[0] && p.y === pair[1]) || (p.x === pair[1] && p.y === pair[0])) : undefined), [pair, pairs]);
  const flipped = Boolean(chosen && pair && chosen.x !== pair[0]);
  const points = useMemo<ScatterPoint[]>(
    () => (chosen?.points ?? []).map((p, i) => ({ id: p.name ?? `#${i + 1}`, label: p.name ?? `#${i + 1}`, x: flipped ? p.y : p.x, y: flipped ? p.x : p.y })),
    [chosen, flipped],
  );
  const overlap = doc.overlap && Object.keys(doc.overlap.sets).length > 0 ? doc.overlap : null;
  const overlapList = useMemo(() => (overlap ? overlapRows(overlap, doc.engines) : []), [overlap, doc.engines]);
  const xe = pair ? pair[0] : '';
  const ye = pair ? pair[1] : '';

  return (
    <div className="space-y-5" data-engine-agreement="">
      {doc.matrix ? (
        <ChartFrame title={copy('results.chart.agree_title')} summary={copy('results.chart.agree_summary')} table={<MatrixTable matrix={doc.matrix} />}>
          <SpearmanMatrix matrix={doc.matrix} pair={pair} onPick={(a, b) => setPair([a, b])} />
        </ChartFrame>
      ) : null}

      {pair && chosen?.points && points.length > 0 ? (
        <ScatterChart
          title={copy('results.chart.pair_title', { y: name(ye), x: name(xe) })}
          summary={copy('results.chart.pair_summary', { n: formatCount(points.length) })}
          nameColumn={copy('results.chart.col_molecule')}
          points={points}
          x={{ label: copy('results.chart.pair_rank', { engine: name(xe) }), unit: copy('results.chart.pair_rank_unit'), integer: true }}
          y={{ label: copy('results.chart.pair_rank', { engine: name(ye) }), unit: copy('results.chart.pair_rank_unit'), integer: true }}
          neutral
          identity
          // Without names a dot cannot be matched to a molecule, so it cannot be picked for the page: the chart stays a read-only picture.
          selectedId={chosen.named ? selectedLigand : null}
          onSelect={chosen.named ? onSelectLigand : undefined}
          meta={chosen.spearman === null ? copy('results.chart.pair_meta_none', { n: formatCount(chosen.n) }) : copy('results.chart.pair_meta', { rho: formatDecimal(chosen.spearman, 2), n: formatCount(chosen.n) })}
          status={chosen.named ? null : <span data-no-names="">{copy('results.chart.no_names')}</span>}
          decimals={{ x: 1, y: 1 }}
        />
      ) : pair && chosen?.binned ? (
        <p className="text-sm text-ink-3">{copy('results.chart.pair_binned', { x: name(xe), y: name(ye) })}</p>
      ) : null}

      {overlap ? (
        <ChartFrame title={copy('results.chart.overlap_title')} summary={copy('results.chart.overlap_summary', { n: formatCount(overlap.n) })} table={<OverlapTable rows={overlapList} hasNames={overlap.members !== null} />}>
          <OverlapBars rows={overlapList} />
        </ChartFrame>
      ) : null}
    </div>
  );
}
