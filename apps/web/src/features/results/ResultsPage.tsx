// RESULTS (UX_SPEC 6.3, route /screens/$id/results): result summary, comparability facts, search/filter bar, and the
// results table rendering all eight Figure states (HT01), RigidStamp, and ENGINE_DISAGREES invalid rows. Owner: W8, M1.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useCallback, useRef, useState } from 'react';
import { asAppError, resultSummaryQuery, resultsQuery, runQuery, type Figure as FigureDoc } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useRunBanner, useSearchFocus } from '../../shared/shell';
import { Button, EngineChip, ErrorPanel, Figure, RigidStamp, Skeleton, Tag, TextField, type FigureKind } from '../../shared/ui';

interface ResultCol {
  id: string;
  label: string;
  engine: string;
  unit?: string | null;
  kind?: string;
}

interface NormalizedResultRow {
  ligand: string;
  control?: 'binder' | 'nonbinder' | null;
  stamp?: string | null;
  invalid?: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null;
  flex?: {
    free_bonds?: FigureDoc;
    free?: number | null;
    label?: string;
    mode?: string;
  } | null;
  scores: Record<string, FigureDoc | undefined>;
  flags?: string[];
}

export function ResultsPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const run = useQuery(runQuery(id));
  const summary = useQuery(resultSummaryQuery(id));
  const results = useQuery(resultsQuery(id, { q: q.trim() || undefined }));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.results_page.title') },
  ]);

  useRunBanner(
    run.data?.banner
      ? {
          protein: run.data.banner.protein,
          molecules: run.data.banner.molecules,
          seed: run.data.banner.seed,
          skipped: run.data.banner.skipped ?? null,
          policies: run.data.banner.policies ?? [],
          plan_short: run.data.banner.plan_short,
          stamp: run.data.banner.stamp === 'rigid_body' ? 'rigid_body' : null,
          engine_changes: run.data.banner.engine_changes ?? [],
          ledgerHref: `/screens/${id}/problems`,
        }
      : null,
  );

  const rawData = results.data as
    | {
        columns?: ResultCol[];
        rows?: NormalizedResultRow[];
        total?: number;
      }
    | undefined;
  const columns: ResultCol[] = rawData?.columns ?? [];
  const rows: NormalizedResultRow[] = rawData?.rows ?? [];
  const totalCount = rawData?.total ?? rows.length;
  const summaryDoc = summary.data as
    | {
        text?: string;
        found?: { text?: string; comparable?: { text?: string[] } };
        comparable?: string[];
        not_comparable?: string[];
      }
    | undefined;
  const summaryText = summaryDoc?.text ?? summaryDoc?.found?.text;
  const comparableList: string[] = summaryDoc?.comparable ?? summaryDoc?.found?.comparable?.text ?? [];
  const notComparableList: string[] = summaryDoc?.not_comparable ?? [];

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-5 py-6" data-results-page={id}>
      <span className="sr-only">RESULTS</span>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-[600] text-ink">{copy('ui.results_page.title')}</h1>
          {summaryText ? <p className="mt-1 text-sm text-ink-2">{summaryText}</p> : null}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            ref={searchRef}
            label={copy('ui.list.search')}
            labelHidden
            placeholder={copy('ui.list.search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            type="search"
          />
          <Link to="/screens/$id/problems" params={{ id }} className="no-underline">
            <Button size="sm">{copy('results.summary.open_problems')}</Button>
          </Link>
          <Link to="/screens/$id/consensus" params={{ id }} className="no-underline">
            <Button size="sm">{copy('ui.run.live.open_consensus')}</Button>
          </Link>
          <Link to="/screens/$id/export" params={{ id }} className="no-underline">
            <Button size="sm">{copy('ui.run.live.open_export')}</Button>
          </Link>
        </div>
      </div>

      {summaryDoc ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.results_page.comparable')}:</span>
          {comparableList.map((c: string) => (
            <Tag key={c}>{c}</Tag>
          ))}
          {notComparableList.map((nc: string) => (
            <Tag key={nc} tone="strong">
              {nc}
            </Tag>
          ))}
        </div>
      ) : null}

      {results.isPending ? (
        <Skeleton lines={6} label={copy('ui.state.loading')} />
      ) : results.error || !results.data ? (
        <ErrorPanel
          error={asAppError(results.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void results.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : (
        <>
          <p className="text-sm text-ink-3">
            {copy('ui.list.showing', { shown: formatCount(rows.length), total: formatCount(totalCount) })}
          </p>
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.results_page.title')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
                  <th scope="col" className="py-2 pr-3">{copy('ui.results_page.col.ligand')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.results_page.col.flex')}</th>
                  {columns
                    .filter((col: ResultCol) => col.id !== 'rank')
                    .map((col: ResultCol) => (
                      <th key={col.id} scope="col" className="py-2 pr-3 text-right">
                        <span className="inline-flex items-center gap-1.5">
                          {col.engine !== 'consensus' ? <EngineChip engine={col.engine} /> : null}
                          <span>{col.label}</span>
                          {col.unit ? <span className="unit">({col.unit})</span> : null}
                        </span>
                      </th>
                    ))}
                  <th scope="col" className="py-2">{copy('ui.results_page.col.flags')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row: NormalizedResultRow) => (
                  <tr key={row.ligand} className="border-b border-line last:border-0" data-result-row={row.ligand}>
                    <th scope="row" className="py-2 pr-3 text-left font-[500]">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link to="/screens/$id/results/$ligand" params={{ id, ligand: row.ligand }} className="no-underline hover:underline">
                          {row.ligand}
                        </Link>
                        {row.control ? <Tag tone="strong">{copy('ui.results_page.control', { kind: row.control })}</Tag> : null}
                        {row.stamp === 'rigid_body' ? <RigidStamp /> : null}
                      </div>
                    </th>
                    <td className="py-2 pr-3">
                      <span className="inline-flex items-center gap-2">
                        {row.flex?.free_bonds ? (
                          <Figure figure={row.flex.free_bonds} basis={row.flex.free_bonds.basis ?? `flex:${row.ligand}`} kind="count" />
                        ) : null}
                        {row.flex?.label ? <span className="text-xs text-ink-3">{row.flex.label}</span> : null}
                      </span>
                    </td>
                    {columns
                      .filter((col: ResultCol) => col.id !== 'rank')
                      .map((col: ResultCol) => {
                        const cell = row.scores?.[col.id];
                        const figKind: FigureKind = col.kind === 'ki' ? 'decimal' : ((col.kind ?? 'score') as FigureKind);
                        return (
                          <td key={col.id} className="py-2 pr-3 text-right">
                            {cell ? (
                              <Figure
                                figure={cell}
                                basis={cell.basis ?? `score:${col.id}:${row.ligand}`}
                                kind={figKind}
                                invalid={row.invalid ?? null}
                              />
                            ) : null}
                          </td>
                        );
                      })}
                    <td className="py-2">
                      <span className="inline-flex flex-wrap gap-1">
                        {(row.flags ?? []).map((f: string) => (
                          <Tag key={f}>
                            <span className="mono">{f}</span>
                          </Tag>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
