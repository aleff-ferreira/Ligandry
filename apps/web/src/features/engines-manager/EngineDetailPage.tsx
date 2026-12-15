// ENGINES detail (UX_SPEC 7.1, route /engines/$id): what a part is, how it treats the protein and the molecules (the same
// sentences as its card), its size, version and pinned source with checksum, the probed limits with their date and
// "Check limits again", the self-test, the devices it can use, the licence and citation text, and who needs it. The limits
// are measured values with a basis, never literals (L2). Remove shows what goes and what stays before anything is deleted.
// @copy-domains: engines install flex   (the engine description names its sentences by catalogue id)
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useMemo } from 'react';
import { api, asAppError, componentsQuery, engineQuery, engineSchemaQuery, keys, statusQuery, systemQuery, unwrap, type Schemas } from '../../shared/api';
import { formatAbsolute, formatBytes, formatDuration, formatRelative } from '../../shared/lib';
import { copy, copyCode, hasCopy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { ComponentCard, DeviceCard, Measure, WRAP_LABELS, jobFailure, useJobRun } from '../../shared/system';
import { Button, CopyField, ErrorPanel, Figure, Skeleton } from '../../shared/ui';
import { cardFor } from './card';
import { limitBasis } from './limits';
import { titleOf, versionOf } from './model';
import { useComponentActions } from './useComponentActions';

/** A sentence the server named by catalogue id (`engines.adg.card.what`) or sent as text; both read the same. */
function sentence(value: string | undefined | null): string {
  if (!value) return '';
  if (!hasCopy(value)) return value;
  const parts = value.split('.');
  return copyCode(parts[0] ?? 'engines', parts.slice(1, -1).join('.'), parts[parts.length - 1] ?? '', undefined, value);
}

type SchemaProperty = { default?: unknown; 'x-ligandry'?: { label?: string; help?: string; unit?: string } };

export function EngineDetailPage() {
  const { id = 'autodock-gpu' } = useParams({ strict: false }) as { id?: string };
  const queryClient = useQueryClient();
  const engine = useQuery(engineQuery(id));
  const schema = useQuery(engineSchemaQuery(id));
  const components = useQuery(componentsQuery());
  const system = useQuery(systemQuery());
  const status = useQuery({ ...statusQuery(false), refetchInterval: (q) => (q.state.data?.install ? 2_000 : false) });
  const devices = useQuery({ queryKey: [...keys.all, 'devices'], queryFn: async () => unwrap(await api.GET('/api/devices')) });

  const doc = engine.data;
  const component = (components.data ?? []).find((c) => c.id === doc?.component || c.id === id || c.engine_id === id);
  const titles = useMemo(() => Object.fromEntries((components.data ?? []).map((c) => [c.id, titleOf(c)])), [components.data]);
  const actions = useComponentActions({ system: system.data, status: status.data, titles });
  const probe = useJobRun(() => {
    void queryClient.invalidateQueries({ queryKey: keys.engine(id) });
    void queryClient.invalidateQueries({ queryKey: keys.engines() });
  });

  useBreadcrumb([{ label: copy('ui.engines_page.title'), href: '/engines' }, { label: doc?.name ?? id }]);

  if (engine.isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">ENGINES</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }
  if (engine.error || !doc) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">ENGINES</span>
        <ErrorPanel
          error={asAppError(engine.error)}
          alert
          actions={
            <Button variant="primary" size="sm" onClick={() => void engine.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      </div>
    );
  }

  const basis = limitBasis(doc);
  const limits = doc.limits;
  const properties = ((schema.data?.schema as { properties?: Record<string, SchemaProperty> } | undefined)?.properties ?? {}) as Record<string, SchemaProperty>;
  const version = component?.version as Schemas['ComponentDoc']['version'] | string | undefined;
  const versionDoc = version && typeof version === 'object' ? version : undefined;
  const card = component ? cardFor(component, doc, titles, status.data, system.data?.machine_changed) : null;
  const dependants = (component?.dependants ?? []).map((d) => titles[d] ?? d);
  const probing = probe.status === 'starting' || probe.status === 'running';
  // A check of the limits that could not start, could not be followed or failed on the server says why, in four parts (H6).
  const probeFailure = jobFailure(probe, copy('engines.manage.probe.job', { title: doc.name }));
  const rows: [string, number | null | undefined, string][] = [
    [copy('ui.engines_page.max_torsions'), limits?.max_torsions, copy('engines.manage.unit_free_bonds')],
    [copy('ui.engines_page.max_atoms'), limits?.max_atoms, copy('engines.manage.unit_atoms')],
    [copy('ui.engines_page.max_atom_types'), limits?.max_atom_types, ''],
    [copy('ui.engines_page.max_grid_points'), limits?.max_grid_points, copy('engines.manage.unit_points')],
  ];
  const deviceList = devices.data?.devices ?? [];

  return (
    <div className={`content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6 ${WRAP_LABELS}`} data-engine-detail={doc.id}>
      <span className="sr-only">ENGINES</span>
      <h1 className="sr-only">{doc.name}</h1>

      {actions.error ? <ErrorPanel error={actions.error} alert /> : null}

      {component && card ? (
        <ComponentCard
          {...card}
          onAction={actions.handlers(component, doc, card.state)}
          busy={actions.busy(component)}
          disabledReasons={actions.disabledReasons(component, card.state)}
          headingLevel={2}
        />
      ) : null}

      <section className="space-y-2 panel p-5" aria-labelledby="detail-what">
        <h2 id="detail-what" className="text-base font-[600] text-ink">
          {copy('engines.manage.detail.what')}
        </h2>
        <p className="text-ink">{sentence(doc.card?.what)}</p>
        <p className="text-sm text-ink-2">{sentence(doc.protein?.sentence ?? doc.card?.protein)}</p>
        <p className="text-sm text-ink-2">{sentence(doc.molecule?.sentence ?? doc.card?.molecule)}</p>
        <p className="text-sm text-ink-2">{sentence(doc.card?.reads)}</p>
      </section>

      <section className="space-y-3 panel p-5" aria-labelledby="detail-installed" data-detail-installed="">
        <h2 id="detail-installed" className="text-base font-[600] text-ink">
          {copy('engines.manage.detail.installed')}
        </h2>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-ink-3">{copy('engines.manage.detail.size')}</dt>
            <dd>{component?.size_on_disk_bytes ? <Measure kind="disk" text={formatBytes(component.size_on_disk_bytes)} basis={`component:${component.id}:size_on_disk`} /> : copy('engines.manage.detail.not_installed')}</dd>
          </div>
          <div>
            <dt className="text-ink-3">{copy('engines.manage.detail.version')}</dt>
            <dd className="mono">{component ? (versionOf(component, doc) ?? copy('engines.manage.detail.not_installed')) : (doc.version ?? '')}</dd>
          </div>
          {versionDoc?.pinned ? (
            <div>
              <dt className="text-ink-3">{copy('engines.manage.detail.pinned')}</dt>
              <dd className="mono break-all">{versionDoc.pinned}</dd>
            </div>
          ) : null}
          {versionDoc?.source ? (
            <div>
              <dt className="text-ink-3">{copy('engines.manage.detail.source')}</dt>
              <dd className="mono break-all">{versionDoc.source}</dd>
            </div>
          ) : null}
          {versionDoc?.sha256 ? (
            <div className="sm:col-span-2">
              <dt className="text-ink-3">{copy('engines.manage.detail.checksum')}</dt>
              <dd className="mono break-all">{versionDoc.sha256}</dd>
            </div>
          ) : null}
          {versionDoc?.installed_at ? (
            <div>
              <dt className="text-ink-3">{copy('engines.manage.detail.installed_at')}</dt>
              <dd>
                <time dateTime={versionDoc.installed_at} title={formatAbsolute(versionDoc.installed_at)}>
                  {formatRelative(versionDoc.installed_at)}
                </time>
              </dd>
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <dt className="text-ink-3">{copy('engines.manage.detail.log')}</dt>
            <dd className="mono break-all text-ink-2">{system.data?.prefix ? `${system.data.prefix.path}/logs` : copy('engines.manage.detail.log_unknown')}</dd>
          </div>
        </dl>
      </section>

      <section className="space-y-3 panel p-5" aria-labelledby="detail-limits" data-detail-limits="">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="detail-limits" className="text-base font-[600] text-ink">
            {copy('ui.engines_page.limits_title')}
          </h2>
          {import.meta.env.VITE_LIGANDRY_HOSTED === '1' ? null : (
            <Button
              size="sm"
              onClick={() => probe.start(async () => unwrap(await api.POST('/api/engines/{id}/probe-limits', { params: { path: { id } }, body: {} })))}
              loading={probing}
              disabledReason={doc.installed ? undefined : copy('engines.limits.not_installed', { engine: doc.name })}
            >
              {copy('engines.manage.detail.check_limits')}
            </Button>
          )}
        </div>
        <p className="text-sm text-ink-2" data-limits-date="">
          {limits?.checked_at ? (
            <>
              {copy('engines.manage.detail.checked')}{' '}
              <time dateTime={limits.checked_at} title={formatAbsolute(limits.checked_at)}>
                {formatRelative(limits.checked_at)}
              </time>
              {limits.engine_version ? ` – ${limits.engine_version}` : ''}
            </>
          ) : (
            copy('engines.limits.no_probe', { engine: doc.name })
          )}
        </p>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          {rows.map(([label, value, unit]) => (
            <div key={label} className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
              <dt className="text-ink-3">{label}</dt>
              <dd>
                <Figure
                  figure={typeof value === 'number' ? { state: 'value', value, unit, evidence: limits?.evidence, basis } : { state: 'missing', reason: copy('engines.manage.limit_missing'), basis }}
                  basis={basis}
                  kind="count"
                />
              </dd>
            </div>
          ))}
        </dl>
        {probeFailure ? <ErrorPanel error={probeFailure} alert /> : null}
      </section>

      {doc.selftest ? (
        <section className="space-y-2 panel p-5" aria-labelledby="detail-selftest" data-detail-selftest="">
          <h2 id="detail-selftest" className="text-base font-[600] text-ink">
            {copy('engines.manage.detail.selftest')}
          </h2>
          <p className="text-sm text-ink" data-selftest-status={doc.selftest.status}>
            {doc.selftest.title}
            {doc.selftest.seconds !== null ? <span className="text-ink-2"> – {formatDuration(doc.selftest.seconds)}</span> : null}
            {doc.selftest.at ? (
              <span className="text-ink-2">
                {' – '}
                <time dateTime={doc.selftest.at} title={formatAbsolute(doc.selftest.at)}>
                  {formatRelative(doc.selftest.at)}
                </time>
              </span>
            ) : null}
          </p>
          {doc.selftest.detail ? <p className="text-sm text-ink-2">{doc.selftest.detail}</p> : null}
        </section>
      ) : null}

      {deviceList.length > 0 ? (
        <section className="space-y-3" aria-labelledby="detail-devices" data-detail-devices="">
          <h2 id="detail-devices" className="text-base font-[600] text-ink">
            {copy('engines.manage.detail.devices')}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {deviceList.map((d) => (
              <DeviceCard key={d.id} device={d} engineNames={{ [doc.id]: doc.name }} />
            ))}
          </div>
        </section>
      ) : null}

      {Object.keys(properties).length > 0 ? (
        <section className="space-y-3 panel p-5" aria-labelledby="detail-params">
          <h2 id="detail-params" className="text-base font-[600] text-ink">
            {copy('ui.engines_page.parameters')}
          </h2>
          <dl className="space-y-2 text-sm">
            {Object.entries(properties).map(([key, prop]) => (
              <div key={key} className="border-b border-line pb-2 last:border-0 last:pb-0">
                <dt className="font-[500] text-ink">
                  {prop['x-ligandry']?.label ?? key} <code className="mono text-xs text-ink-3">({key})</code>
                </dt>
                <dd className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-ink-2">
                  <span>{prop['x-ligandry']?.help ?? ''}</span>
                  <span className="mono">{String(prop.default ?? '')}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      <section className="space-y-2 panel p-5 text-sm" aria-labelledby="detail-cite" data-detail-cite="">
        <h2 id="detail-cite" className="text-base font-[600] text-ink">
          {copy('ui.engines_page.citation')}
        </h2>
        <p className="text-ink-2">{sentence(typeof doc.citation === 'string' ? (doc.citation as string) : doc.citation?.text)}</p>
        {doc.citation && typeof doc.citation === 'object' && doc.citation.bibtex ? <CopyField what={copy('engines.manage.detail.bibtex')} value={doc.citation.bibtex} /> : null}
        <p className="text-xs text-ink-3">
          {copy('ui.engines_page.licence')}: {doc.licence}
        </p>
      </section>

      <section className="space-y-1 text-sm" aria-labelledby="detail-needed" data-detail-needed="">
        <h2 id="detail-needed" className="text-base font-[600] text-ink">
          {copy('engines.manage.detail.who')}
        </h2>
        <p className="text-ink-2">{dependants.length > 0 ? copy('engines.manage.needed_by', { list: dependants.join(', ') }) : copy('engines.manage.needed_by_nothing')}</p>
      </section>

      <div>
        <Link to="/engines" className="text-sm">
          {copy('ui.action.back')}
        </Link>
      </div>
      {actions.dialogs}
    </div>
  );
}
