// RECORD (UX_SPEC 6.7, route /screens/$id/record): sealed scientific record with hashes, inputs, recorded seeds, tool
// versions, and host fingerprint. Owner: W7, milestone M2.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { asAppError, recordQuery, runQuery } from '../../shared/api';
import { formatCount, formatHash, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, CopyField, EngineChip, ErrorPanel, Skeleton, Tag } from '../../shared/ui';

export function RecordPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const run = useQuery(runQuery(id));
  const record = useQuery(recordQuery(id));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.record_page.title') },
  ]);

  if (record.isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">RECORD</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (record.error || !record.data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">RECORD</span>
        <ErrorPanel
          error={asAppError(record.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void record.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      </div>
    );
  }

  const data = record.data as typeof record.data & {
    label?: string | null;
    sentence_past?: string;
    versions?: Record<string, string>;
    inputs: typeof record.data.inputs & {
      target?: { name: string; sha256: string };
    };
  };
  const targetName = data.inputs.target?.name ?? data.inputs.receptor?.filename ?? '';
  const targetSha = data.inputs.target?.sha256 ?? data.inputs.receptor?.sha256 ?? '';
  const seedRows: Array<{ engine: string; value: number; source: string }> = Array.isArray(data.seeds)
    ? (data.seeds as Array<{ engine: string; value: number; source: string }>)
    : Object.entries(data.seeds ?? {}).map(([engine, list]) => ({
        engine,
        value: list[0] ?? 0,
        source: 'plan',
      }));
  const versionMap: Record<string, string> =
    data.versions ??
    Object.fromEntries((data.environment?.components ?? []).map((c) => [c.id, c.version ?? '']));

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-record-page={id}>
      <span className="sr-only">RECORD</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-[600] text-ink">{copy('ui.record_page.title')}</h1>
          {data.label ? <Tag>{data.label}</Tag> : null}
        </div>
        <Link to="/screens/$id/receipts" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_receipts')}</Button>
        </Link>
      </div>

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
        {data.sealed_at ? <p className="text-xs text-ink-3">{copy('ui.record_page.sealed_at', { when: formatRelative(data.sealed_at) })}</p> : null}
        <p className="text-ink">{data.sentence_past ?? data.sentence_plain}</p>
        <div className="space-y-2 pt-2">
          <h2 className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.record_page.hash')}</h2>
          <CopyField what={copy('ui.record_page.hash')} value={data.record_hash ?? ''} />
        </div>
        <div className="space-y-2 pt-1">
          <h2 className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{copy('ui.record_page.plan_hash')}</h2>
          <CopyField what={copy('ui.record_page.plan_hash')} value={data.plan.plan_hash} />
        </div>
      </section>

      <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5 text-sm">
        <h2 className="text-base font-[600] text-ink">{copy('ui.record_page.inputs')}</h2>
        <dl className="grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-ink-3">{copy('ui.targets.title')}</dt>
            <dd className="font-[500] text-ink">
              {targetName} <span className="mono text-xs text-ink-3">{formatHash(targetSha)}</span>
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">{copy('ui.molsets.title')}</dt>
            <dd className="font-[500] text-ink">
              {data.inputs.library.name} <span className="mono text-xs text-ink-3">{formatHash(data.inputs.library.sha256)}</span>
            </dd>
          </div>
        </dl>
      </section>

      <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5 text-sm">
        <h2 className="text-base font-[600] text-ink">{copy('ui.record_page.seeds')}</h2>
        <ul className="space-y-1">
          {seedRows.map((s) => (
            <li key={s.engine} className="flex items-center justify-between">
              <EngineChip engine={s.engine} full />
              <span className="mono text-ink-2">
                {formatCount(s.value)} ({s.source})
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5 text-sm">
        <h2 className="text-base font-[600] text-ink">{copy('ui.record_page.versions')}</h2>
        <dl className="grid grid-cols-2 gap-2">
          {Object.entries(versionMap).map(([k, v]) => (
            <div key={k} className="flex justify-between border-b border-line pb-1">
              <dt className="text-ink-3">{k}</dt>
              <dd className="mono text-ink-2">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
