// CONSENSUS (UX_SPEC 6.6, route /screens/$id/consensus): consensus ranking recipes with visible formulas, compatibility
// notes, and per-engine terms. Owner: W7, milestone M4.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { asAppError, consensusPresetsQuery, runQuery } from '../../shared/api';
import { formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, ErrorPanel, Skeleton, Tag } from '../../shared/ui';

export function ConsensusPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const run = useQuery(runQuery(id));
  const presets = useQuery(consensusPresetsQuery());
  const [selectedId, setSelectedId] = useState('rank-mean');

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.consensus_page.title') },
  ]);

  const list = presets.data?.presets ?? [];
  const active = list.find((p) => p.id === selectedId) ?? list[0];

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-consensus-page={id}>
      <span className="sr-only">CONSENSUS</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-[600] text-ink">{copy('ui.consensus_page.title')}</h1>
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_results')}</Button>
        </Link>
      </div>

      {presets.isPending ? (
        <Skeleton lines={4} label={copy('ui.state.loading')} />
      ) : presets.error || !presets.data ? (
        <ErrorPanel
          error={asAppError(presets.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void presets.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : (
        <>
          <section className="space-y-3">
            <h2 className="text-sm font-[600] text-ink">{copy('ui.consensus_page.presets')}</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              {list.map((p) => {
                const isSelected = active?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedId(p.id)}
                    aria-pressed={isSelected}
                    className={`rounded-3 border p-4 text-left ${isSelected ? 'border-ink bg-surface-2' : 'border-line-2 bg-surface-1 hover:bg-hover'}`}
                    data-preset={p.id}
                  >
                    <p className="font-[600] text-ink">{(p as { name?: string }).name ?? p.title}</p>
                    <p className="mt-1 text-xs text-ink-2">{p.formula}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {active ? (
            <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-[600] text-ink">{(active as { name?: string }).name ?? active.title}</h2>
                <Tag>{copy('ui.consensus_page.method', { method: active.method })}</Tag>
              </div>
              <p className="text-sm text-ink-2">{copy('ui.consensus_page.formula', { formula: active.formula })}</p>
              {active.warning ? <p className="text-sm text-warn-text">{active.warning}</p> : null}

              <h3 className="pt-2 text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.consensus_page.terms')}</h3>
              <ul className="space-y-2 text-sm">
                {active.terms.map((t) => {
                  const termId = (t as { id?: string }).id ?? t.source;
                  return (
                    <li key={termId} className="flex items-center justify-between border-b border-line pb-2 last:border-0 last:pb-0">
                      <span>
                        <span className="font-[500] text-ink">{t.label}</span> <code className="mono text-xs text-ink-3">({termId})</code>
                      </span>
                      <span className="num text-ink-2">{formatDecimal(t.weight, 1)}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
