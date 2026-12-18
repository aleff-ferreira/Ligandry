// The tabs of a finished study. Every number comes from the study's result (what the worker measured); every chart has its sentence and its table; nothing is
// computed here that the result does not already say, except the plain arithmetic of counting and ranking what it lists.
// @copy-sections: results.cabs
import { Download } from 'lucide-react';
import { useState } from 'react';
import { cabsFileUrl, type CabsCitation, type CabsModel, type CabsResult, type CabsStudyDocument } from '../../shared/api';
import { BarList, ContactMap, DockingLandscape, ProfileChart, countContacts, landscapeFunnel } from '../../shared/study-charts';
import { formatBytes, formatCount, formatDecimal, formatDuration, formatHash, formatPercent } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { Button, Checkbox, CodeBlock, CopyField, Kpi, Legend, Tag } from '../../shared/ui';
import { POSE_LAYERS } from '../../shared/viewer';
import { bandsOf, clusterRows, commandLine, contactPairs, hotspotRows, kindWord, mobileStretches, presetWord, profilePoints, stageWord } from './model';
import { StudyViewer, type ColourMode } from './StudyViewer';
import { zipOf } from './zip';

const A = 'Å';

function fileKindWord(kind: string): string {
  switch (kind) {
    case 'ensemble':
      return copy('results.cabs.files.kind_ensemble');
    case 'model':
      return copy('results.cabs.files.kind_model');
    case 'input':
      return copy('results.cabs.files.kind_input');
    case 'rmsf':
      return copy('results.cabs.files.kind_rmsf');
    case 'table':
      return copy('results.cabs.files.kind_table');
    case 'trajectory':
      return copy('results.cabs.files.kind_trajectory');
    default:
      return kind;
  }
}

export interface TabsContext {
  study: CabsStudyDocument;
  result: CabsResult;
  shown: number;
  setShown: (n: number) => void;
  overlay: number[];
  setOverlay: (next: number[]) => void;
  colour: ColourMode;
  setColour: (mode: ColourMode) => void;
  /** Switches to another tab (the ensemble's "show in 3D" goes to the overview). */
  goTo: (tab: string) => void;
  /** Makes model n a target of its own (a flexibility study only). */
  useAsTarget: (n: number) => void;
  targeting: number | null;
}

function Panel({ children, label, className = '' }: { children: React.ReactNode; label?: string; className?: string }) {
  return (
    <section className={`panel space-y-4 p-4 sm:p-5 ${className}`} aria-label={label}>
      {children}
    </section>
  );
}

// ---- overview -------------------------------------------------------------------------------------------------------------------
export function OverviewTab({ ctx }: { ctx: TabsContext }) {
  const { study, result } = ctx;
  const models = result.models;
  const first = models[0];
  const most = result.residues.reduce<CabsResult['residues'][number] | null>((best, r) => (r.rmsf_A !== null && (best === null || (best.rmsf_A ?? 0) < r.rmsf_A) ? r : best), null);
  const kpis: { legend: string; value: string; unit?: string; note?: string }[] = [{ legend: copy('results.cabs.kpi.models'), value: formatCount(models.length), note: copy('results.cabs.kpi.models_note') }];
  if (result.kind === 'dock') {
    kpis.push(
      { legend: copy('results.cabs.kpi.interface'), value: first?.interface_residues !== undefined ? formatCount(first.interface_residues) : '—', note: copy('results.cabs.kpi.interface_note') },
      { legend: copy('results.cabs.kpi.closest'), value: first?.closest_A != null ? formatDecimal(first.closest_A, 1) : '—', unit: A, note: copy('results.cabs.kpi.closest_note') },
      { legend: copy('results.cabs.kpi.hotspot'), value: result.docking?.hotspots[0]?.label ?? '—', note: result.docking?.hotspots[0] ? copy('results.cabs.kpi.hotspot_note', { share: formatPercent(result.docking.hotspots[0].fraction) }) : undefined },
    );
  } else {
    kpis.push(
      { legend: copy('results.cabs.kpi.median'), value: formatDecimal(result.rmsf.median, 2), unit: A, note: copy('results.cabs.kpi.median_note') },
      { legend: copy('results.cabs.kpi.mobile'), value: formatDecimal(result.rmsf.max, 2), unit: A, note: most ? copy('results.cabs.kpi.mobile_note', { residue: most.label, name: most.name }) : undefined },
    );
    if (result.kind === 'flex') {
      const shift = Math.max(0, ...models.map((m) => m.ca_rmsd_to_input_A ?? 0));
      kpis.push({ legend: copy('results.cabs.kpi.shift'), value: formatDecimal(shift, 2), unit: A, note: copy('results.cabs.kpi.shift_note') });
    } else {
      const ends = models.map((m) => m.end_to_end_A).filter((v): v is number => typeof v === 'number');
      kpis.push({ legend: copy('results.cabs.kpi.ends'), value: ends.length ? `${formatDecimal(Math.min(...ends), 1)} to ${formatDecimal(Math.max(...ends), 1)}` : '—', unit: A, note: copy('results.cabs.kpi.ends_note') });
    }
  }
  kpis.push({ legend: copy('results.cabs.kpi.time'), value: formatDuration(result.total_s), note: study.estimate_seconds ? copy('results.cabs.kpi.time_note', { estimate: formatDuration(study.estimate_seconds) }) : undefined });
  const stretches = mobileStretches(profilePoints(result)).slice(0, 5);
  return (
    <div className="space-y-6" data-cabs-tab="overview">
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" data-cabs-kpis="">
        {kpis.map((k) => (
          <li key={k.legend} className="panel p-4">
            <Kpi legend={k.legend} value={k.value} unit={k.unit} note={k.note} />
          </li>
        ))}
      </ul>
      <Panel label={copy('results.cabs.tab.structure')}>
        <StudyViewer study={study} result={result} shown={ctx.shown} onShown={ctx.setShown} overlay={ctx.overlay} onOverlay={ctx.setOverlay} colour={ctx.colour} onColour={ctx.setColour} />
      </Panel>
      {stretches.length > 0 && result.kind !== 'dock' ? (
        <Panel label={copy('results.cabs.overview.mobile')}>
          <div className="space-y-1">
            <Legend as="p">{copy('results.cabs.overview.mobile_legend')}</Legend>
            <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.overview.mobile')}</h2>
            <p className="text-sm text-ink-2">{copy('results.cabs.overview.mobile_lead')}</p>
          </div>
          <ul className="grid gap-2 sm:grid-cols-2" data-cabs-stretches="">
            {stretches.map((s) => (
              <li key={s.from} className="flex items-baseline justify-between gap-3 rounded-2 border border-line px-3 py-2 text-sm">
                <span className="num text-ink">{s.label}</span>
                <span className="num text-ink-2">
                  {copy('results.cabs.overview.peak', { value: formatDecimal(s.peak, 2) })} {A}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

// ---- flexibility ------------------------------------------------------------------------------------------------------------------
export function FlexibilityTab({ ctx }: { ctx: TabsContext }) {
  const { result } = ctx;
  const points = profilePoints(result);
  const stretches = mobileStretches(points);
  const bands = bandsOf(stretches, copy('results.cabs.flex.band'));
  const summary = [
    copy('results.cabs.flex.summary', { count: formatCount(points.length), median: formatDecimal(result.rmsf.median, 2), max: formatDecimal(result.rmsf.max, 2) }),
    stretches.length > 0 ? copy('results.cabs.flex.stand_out', { count: stretches.length, n: formatCount(stretches.length) }) : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="space-y-6" data-cabs-tab="flexibility">
      <ProfileChart
        title={copy('results.cabs.flex.title')}
        summary={summary}
        valueName={copy('results.cabs.flex.value')}
        unit={A}
        points={points}
        bands={bands}
        reference={{ value: result.rmsf.median, label: copy('results.cabs.flex.median', { value: formatDecimal(result.rmsf.median, 2) }) }}
        meta={copy('results.cabs.flex.meta', { count: formatCount(points.length) })}
        exportName="cabs-fluctuation"
      />
      <Panel label={copy('results.cabs.flex.stretches')}>
        <div className="space-y-1">
          <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.flex.stretches')}</h2>
          <p className="text-sm text-ink-2">{copy('results.cabs.flex.stretches_lead')}</p>
        </div>
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{copy('results.cabs.flex.stretches')}</caption>
          <thead>
            <tr className="legend border-b border-line-2 text-left">
              <th scope="col" className="py-2 pr-3">
                {copy('results.cabs.flex.col_stretch')}
              </th>
              <th scope="col" className="py-2 pr-3 text-right">
                {copy('results.cabs.flex.col_length')}
              </th>
              <th scope="col" className="py-2 text-right">
                {copy('results.cabs.flex.col_peak')} ({A})
              </th>
            </tr>
          </thead>
          <tbody>
            {stretches.map((s) => (
              <tr key={s.from} className="border-b border-line last:border-0">
                <th scope="row" className="num py-2 pr-3 text-left font-[500] text-ink">
                  {s.label}
                </th>
                <td className="num py-2 pr-3 text-right text-ink-2">{formatCount(s.to - s.from + 1)}</td>
                <td className="num py-2 text-right text-ink-2">{formatDecimal(s.peak, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}

// ---- ensemble ---------------------------------------------------------------------------------------------------------------------
function modelColumns(kind: CabsResult['kind']): { id: string; head: string; cell: (m: CabsModel) => string }[] {
  const cols: { id: string; head: string; cell: (m: CabsModel) => string }[] = [];
  if (kind === 'flex') cols.push({ id: 'input', head: `${copy('results.cabs.ensemble.col_input')} (${A})`, cell: (m) => (m.ca_rmsd_to_input_A !== undefined ? formatDecimal(m.ca_rmsd_to_input_A, 2) : '—') });
  cols.push({ id: 'first', head: `${copy('results.cabs.ensemble.col_first')} (${A})`, cell: (m) => (m.ca_rmsd_to_first_A !== undefined ? formatDecimal(m.ca_rmsd_to_first_A, 2) : '—') });
  cols.push({ id: 'rg', head: `${copy('results.cabs.ensemble.col_rg')} (${A})`, cell: (m) => (m.radius_of_gyration_A !== undefined ? formatDecimal(m.radius_of_gyration_A, 2) : '—') });
  if (kind === 'peptide') cols.push({ id: 'ends', head: `${copy('results.cabs.ensemble.col_ends')} (${A})`, cell: (m) => (m.end_to_end_A !== undefined ? formatDecimal(m.end_to_end_A, 2) : '—') });
  cols.push({ id: 'cluster', head: copy('results.cabs.ensemble.col_cluster'), cell: (m) => (m.cluster_size !== undefined ? `${formatCount(m.cluster_size)}${m.cluster_fraction !== undefined ? ` · ${formatPercent(m.cluster_fraction)}` : ''}` : '—') });
  return cols;
}

export function EnsembleTab({ ctx }: { ctx: TabsContext }) {
  const { study, result } = ctx;
  const columns = modelColumns(result.kind);
  const clusters = clusterRows(result);
  const full = ctx.overlay.length >= POSE_LAYERS;
  return (
    <div className="space-y-6" data-cabs-tab="ensemble">
      <Panel label={copy('results.cabs.ensemble.title')}>
        <div className="space-y-1">
          <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.ensemble.title')}</h2>
          <p className="max-w-[72ch] text-sm text-ink-2">{copy('results.cabs.ensemble.lead', { count: POSE_LAYERS })}</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] border-collapse text-sm" data-cabs-models="">
            <caption className="sr-only">{copy('results.cabs.ensemble.title')}</caption>
            <thead>
              <tr className="legend border-b border-line-2 text-left">
                <th scope="col" className="py-2 pr-3">
                  {copy('results.cabs.ensemble.col_model')}
                </th>
                {columns.map((c) => (
                  <th key={c.id} scope="col" className="py-2 pr-3 text-right">
                    {c.head}
                  </th>
                ))}
                <th scope="col" className="py-2 pr-3">
                  {copy('results.cabs.ensemble.col_draw')}
                </th>
                <th scope="col" className="py-2 text-right">
                  <span className="sr-only">{copy('results.cabs.ensemble.col_actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {result.models.map((m) => {
                const on = ctx.overlay.includes(m.n);
                return (
                  <tr key={m.n} className="border-b border-line last:border-0" data-model={m.n} data-shown={ctx.shown === m.n || undefined}>
                    <th scope="row" className="py-2 pr-3 text-left font-[500] text-ink">
                      {copy('results.cabs.model.long', { n: m.n })}
                    </th>
                    {columns.map((c) => (
                      <td key={c.id} className="num py-2 pr-3 text-right text-ink-2">
                        {c.cell(m)}
                      </td>
                    ))}
                    <td className="py-2 pr-3">
                      <Checkbox
                        label={<span className="sr-only">{copy('results.cabs.ensemble.draw_with', { n: m.n })}</span>}
                        checked={on}
                        onChange={(next) => ctx.setOverlay(next ? [...ctx.overlay, m.n] : ctx.overlay.filter((x) => x !== m.n))}
                        disabledReason={!on && full ? copy('results.cabs.viewer.together_full', { count: POSE_LAYERS }) : undefined}
                      />
                    </td>
                    <td className="py-2 text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Button
                          size="sm"
                          onClick={() => {
                            ctx.setShown(m.n);
                            ctx.goTo('overview');
                          }}
                        >
                          {copy('results.cabs.ensemble.show')}
                        </Button>
                        <a href={cabsFileUrl(study.id, m.file, true)} download className="no-underline" aria-label={copy('results.cabs.ensemble.download', { n: m.n })}>
                          <Button size="sm" icon={<Download size={14} />}>
                            {copy('results.cabs.ensemble.pdb')}
                          </Button>
                        </a>
                        {result.kind === 'flex' ? (
                          <Button size="sm" loading={ctx.targeting === m.n} onClick={() => ctx.useAsTarget(m.n)} data-use-target={m.n}>
                            {copy('results.cabs.ensemble.use_target')}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      {clusters.length > 0 ? (
        <BarList
          title={copy('results.cabs.ensemble.clusters')}
          summary={copy('results.cabs.ensemble.clusters_summary', { count: formatCount(clusters.length), largest: clusters.reduce((a, b) => (b.value > a.value ? b : a), clusters[0]!).display ?? '' })}
          rows={clusters}
          labelName={copy('results.cabs.ensemble.col_model')}
          valueName={copy('results.cabs.ensemble.col_cluster')}
          selectedId={ctx.shown ? String(ctx.shown) : null}
          onSelect={(id) => ctx.setShown(Number(id))}
          exportName="cabs-clusters"
        />
      ) : null}
    </div>
  );
}

// ---- contacts ---------------------------------------------------------------------------------------------------------------------
export function ContactsTab({ ctx }: { ctx: TabsContext }) {
  const { result } = ctx;
  const pairs = contactPairs(result);
  const counts = countContacts(pairs);
  const labels = result.residues.map((r) => r.label);
  const reference = result.kind === 'flex';
  const summary = reference
    ? copy('results.cabs.contacts.summary_flex', { native: formatCount(counts.native), lost: formatCount(counts.lost), gained: formatCount(counts.gained), models: formatCount(result.contacts?.models ?? 0) })
    : copy('results.cabs.contacts.summary_peptide', { kept: formatCount(counts.kept + counts.gained), models: formatCount(result.contacts?.models ?? 0) });
  return (
    <div className="space-y-6" data-cabs-tab="contacts">
      <ContactMap
        title={copy('results.cabs.contacts.title')}
        summary={summary}
        labels={labels}
        pairs={pairs}
        models={result.contacts?.models ?? result.models.length}
        meta={copy('results.cabs.contacts.meta', { cutoff: formatDecimal(result.contacts?.cutoff_A ?? 0, 1) })}
        exportName="cabs-contacts"
      />
      <p className="max-w-[72ch] text-sm text-ink-2">{copy('results.cabs.contacts.note', { cutoff: formatDecimal(result.contacts?.cutoff_A ?? 0, 1), apart: result.contacts?.min_separation ?? 0 })}</p>
    </div>
  );
}

// ---- interface (docking) ----------------------------------------------------------------------------------------------------------
export function InterfaceTab({ ctx }: { ctx: TabsContext }) {
  const { result } = ctx;
  const docking = result.docking;
  const [model, setModel] = useState(1);
  if (!docking) return null;
  const hotspots = hotspotRows(result, 12);
  const pairs = docking.per_model.find((p) => p.n === model)?.pairs ?? [];
  return (
    <div className="space-y-6" data-cabs-tab="interface">
      <Panel label={copy('results.cabs.interface.models')}>
        <div className="space-y-1">
          <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.interface.models')}</h2>
          <p className="max-w-[72ch] text-sm text-ink-2">{copy('results.cabs.interface.models_lead')}</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] border-collapse text-sm" data-cabs-interface="">
            <caption className="sr-only">{copy('results.cabs.interface.models')}</caption>
            <thead>
              <tr className="legend border-b border-line-2 text-left">
                <th scope="col" className="py-2 pr-3">
                  {copy('results.cabs.ensemble.col_model')}
                </th>
                <th scope="col" className="py-2 pr-3 text-right">
                  {copy('results.cabs.interface.col_residues')}
                </th>
                <th scope="col" className="py-2 pr-3 text-right">
                  {copy('results.cabs.interface.col_pairs')}
                </th>
                <th scope="col" className="py-2 pr-3 text-right">
                  {copy('results.cabs.interface.col_closest')} ({A})
                </th>
                <th scope="col" className="py-2 pr-3 text-right">
                  {copy('results.cabs.interface.col_rmsd')} ({A})
                </th>
                <th scope="col" className="py-2 text-right">
                  <span className="sr-only">{copy('results.cabs.ensemble.col_actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {result.models.map((m) => (
                <tr key={m.n} className="border-b border-line last:border-0" data-model={m.n} data-picked={model === m.n || undefined}>
                  <th scope="row" className="py-2 pr-3 text-left font-[500] text-ink">
                    {copy('results.cabs.model.long', { n: m.n })}
                  </th>
                  <td className="num py-2 pr-3 text-right text-ink-2">{m.interface_residues !== undefined ? formatCount(m.interface_residues) : '—'}</td>
                  <td className="num py-2 pr-3 text-right text-ink-2">{m.contacts !== undefined ? formatCount(m.contacts) : '—'}</td>
                  <td className="num py-2 pr-3 text-right text-ink-2">{m.closest_A != null ? formatDecimal(m.closest_A, 2) : '—'}</td>
                  <td className="num py-2 pr-3 text-right text-ink-2">{m.peptide_rmsd_to_first_A !== undefined ? formatDecimal(m.peptide_rmsd_to_first_A, 2) : '—'}</td>
                  <td className="py-2 text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" onClick={() => setModel(m.n)} aria-pressed={model === m.n}>
                        {copy('results.cabs.interface.pairs')}
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          ctx.setShown(m.n);
                          ctx.goTo('overview');
                        }}
                      >
                        {copy('results.cabs.ensemble.show')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <BarList
        title={copy('results.cabs.interface.hotspots')}
        summary={copy('results.cabs.interface.hotspots_summary', { count: formatCount(docking.hotspots.length), top: hotspots[0]?.label ?? '—', models: formatCount(result.models.length) })}
        rows={hotspots}
        full={1}
        labelName={copy('results.cabs.interface.col_residue')}
        valueName={copy('results.cabs.interface.col_share')}
        empty={copy('results.cabs.interface.no_hotspots')}
        exportName="cabs-hotspots"
      />
      <Panel label={copy('results.cabs.interface.pairs_title', { n: model })}>
        <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.interface.pairs_title', { n: model })}</h2>
        <p className="text-sm text-ink-2">{copy('results.cabs.interface.pairs_lead')}</p>
        {pairs.length === 0 ? (
          <p className="text-sm text-ink-3">{copy('results.cabs.interface.no_pairs')}</p>
        ) : (
          <div className="max-h-72 overflow-auto" tabIndex={0} role="region" aria-label={copy('results.cabs.interface.pairs_title', { n: model })}>
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('results.cabs.interface.pairs_title', { n: model })}</caption>
              <thead>
                <tr className="legend border-b border-line-2 text-left">
                  <th scope="col" className="py-2 pr-3">
                    {copy('results.cabs.interface.col_peptide')}
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    {copy('results.cabs.interface.col_residue')}
                  </th>
                  <th scope="col" className="py-2 text-right">
                    {copy('results.cabs.interface.col_distance')} ({A})
                  </th>
                </tr>
              </thead>
              <tbody>
                {pairs.map(([a, b, d]) => (
                  <tr key={`${a}-${b}`} className="border-b border-line last:border-0">
                    <th scope="row" className="num py-1.5 pr-3 text-left font-[500] text-ink">
                      {a}
                    </th>
                    <td className="num py-1.5 pr-3 text-ink-2">{b}</td>
                    <td className="num py-1.5 text-right text-ink-2">{formatDecimal(d, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ---- landscape (docking) -----------------------------------------------------------------------------------------------------------
export function LandscapeTab({ ctx }: { ctx: TabsContext }) {
  const landscape = ctx.result.landscape;
  const [picked, setPicked] = useState<number | null>(null);
  if (!landscape) return null;
  const funnel = landscapeFunnel(landscape.funnel);
  const model = picked !== null ? landscape.models.find((m) => m.n === picked) : undefined;
  const tiles: { legend: string; value: string; unit?: string; note: string }[] = [
    { legend: copy('results.cabs.landscape.within3'), value: formatCount(funnel.within3), unit: copy('results.cabs.landscape.of_n', { lowest: formatCount(funnel.lowest) }), note: copy('results.cabs.landscape.tile_note', { lowest: formatCount(funnel.lowest) }) },
    { legend: copy('results.cabs.landscape.within5'), value: formatCount(funnel.within5), unit: copy('results.cabs.landscape.of_n', { lowest: formatCount(funnel.lowest) }), note: copy('results.cabs.landscape.tile_note', { lowest: formatCount(funnel.lowest) }) },
    { legend: copy('results.cabs.landscape.median'), value: formatDecimal(landscape.funnel.median_rmsd_A, 1), unit: A, note: copy('results.cabs.landscape.median_note') },
    { legend: copy('results.cabs.landscape.best'), value: formatDecimal(landscape.best.energy, 1), note: copy('results.cabs.landscape.best_note', { rmsd: formatDecimal(landscape.best.peptide_rmsd_A, 1) }) },
  ];
  return (
    <div className="space-y-6" data-cabs-tab="landscape">
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-cabs-funnel="">
        {tiles.map((t) => (
          <li key={t.legend} className="panel p-4">
            <Kpi legend={t.legend} value={t.value} unit={t.unit} note={t.note} />
          </li>
        ))}
      </ul>
      <DockingLandscape
        landscape={landscape}
        selectedModel={picked ?? ctx.shown}
        onSelect={setPicked}
        controls={
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p className="text-ink-2" aria-live="polite" data-landscape-pick="">
              {model ? copy('results.cabs.landscape.picked', { n: model.n, rmsd: formatDecimal(model.peptide_rmsd_A, 2), energy: formatDecimal(model.energy, 2) }) : copy('results.cabs.landscape.pick_hint')}
            </p>
            {model ? (
              <Button
                size="sm"
                onClick={() => {
                  ctx.setShown(model.n);
                  ctx.goTo('overview');
                }}
              >
                {copy('results.cabs.ensemble.show')}
              </Button>
            ) : null}
          </div>
        }
      />
    </div>
  );
}

// ---- files ------------------------------------------------------------------------------------------------------------------------
export function FilesTab({ ctx }: { ctx: TabsContext }) {
  const { study, result } = ctx;
  const [done, setDone] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const total = result.files.length;
  const all = async () => {
    setFailed(false);
    setDone(0);
    try {
      const blob = await zipOf(
        result.files.map((f) => f.name),
        async (name) => {
          const response = await fetch(cabsFileUrl(study.id, name), { credentials: 'same-origin' });
          if (!response.ok) throw new Error(name);
          return new Uint8Array(await response.arrayBuffer());
        },
        setDone,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `cabs-${study.id.slice(0, 6)}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setFailed(true);
    } finally {
      setDone(null);
    }
  };
  return (
    <Panel label={copy('results.cabs.files.title')}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.files.title')}</h2>
          <p className="max-w-[64ch] text-sm text-ink-2">{copy('results.cabs.files.lead')}</p>
        </div>
        <Button icon={<Download size={16} />} loading={done !== null} onClick={() => void all()} data-cabs-download-all="">
          {done !== null ? copy('results.cabs.files.packing', { done: formatCount(done), total: formatCount(total) }) : copy('results.cabs.files.all', { count: formatCount(total) })}
        </Button>
      </div>
      {failed ? (
        <p className="text-sm text-crit-text" role="alert">
          {copy('results.cabs.files.failed')}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[30rem] border-collapse text-sm" data-cabs-files="">
          <caption className="sr-only">{copy('results.cabs.files.title')}</caption>
          <thead>
            <tr className="legend border-b border-line-2 text-left">
              <th scope="col" className="py-2 pr-3">
                {copy('results.cabs.files.col_name')}
              </th>
              <th scope="col" className="py-2 pr-3">
                {copy('results.cabs.files.col_kind')}
              </th>
              <th scope="col" className="py-2 pr-3 text-right">
                {copy('results.cabs.files.col_size')}
              </th>
              <th scope="col" className="py-2 text-right">
                <span className="sr-only">{copy('results.cabs.ensemble.col_actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {result.files.map((f) => (
              <tr key={f.name} className="border-b border-line last:border-0">
                <th scope="row" className="mono py-2 pr-3 text-left text-xs font-[500] text-ink">
                  {f.name}
                </th>
                <td className="py-2 pr-3 text-ink-2">{fileKindWord(f.kind)}</td>
                <td className="num py-2 pr-3 text-right text-ink-2">{formatBytes(f.bytes)}</td>
                <td className="py-2 text-right">
                  <a href={cabsFileUrl(study.id, f.name, true)} download className="no-underline" aria-label={copy('results.cabs.files.download', { name: f.name })}>
                    <Button size="sm" icon={<Download size={14} />}>
                      {copy('results.cabs.files.get')}
                    </Button>
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// ---- provenance -------------------------------------------------------------------------------------------------------------------
export function ProvenanceTab({ ctx, citation, alsoCite = [] }: { ctx: TabsContext; citation?: CabsCitation; alsoCite?: (CabsCitation & { for?: string })[] }) {
  const { study, result } = ctx;
  const settings = result.settings as { preset?: string; seed?: number; models?: number; mode?: string | null; minimize?: boolean; sampling?: Record<string, number | number[]> };
  const versions = Object.entries(result.versions).filter(([, v]) => v !== null && v !== undefined);
  const timings = Object.entries(result.timings_s);
  const estimated = new Map((study.estimate?.stages ?? []).map((s) => [s.id, s.seconds]));
  const rows: [string, string][] = [
    [copy('results.cabs.prov.kind'), kindWord(result.kind)],
    [copy('results.cabs.prov.preset'), settings.preset ? presetWord(settings.preset) : '—'],
    [copy('results.cabs.prov.seed'), settings.seed !== undefined ? String(settings.seed) : '—'],
    [copy('results.cabs.prov.models'), settings.models !== undefined ? formatCount(settings.models) : '—'],
    [copy('results.cabs.prov.mode'), settings.mode ?? '—'],
    [copy('results.cabs.prov.minimize'), settings.minimize === false ? copy('results.cabs.new.off') : copy('results.cabs.prov.on')],
  ];
  const citations: (CabsCitation & { for?: string })[] = [...(citation?.title ? [{ ...citation, for: copy('results.cabs.prov.cite_for_cabs') }] : []), ...alsoCite.filter((c) => c.title)];
  return (
    <div className="space-y-6" data-cabs-tab="provenance">
      <Panel label={copy('results.cabs.prov.run')}>
        <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.prov.run')}</h2>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {rows.map(([name, value]) => (
            <div key={name}>
              <dt className="legend">{name}</dt>
              <dd className="num mt-0.5 text-ink">{value}</dd>
            </div>
          ))}
          {result.input.sha256 ? (
            <div className="sm:col-span-2 lg:col-span-3">
              <dt className="legend">{copy('results.cabs.prov.input_hash')}</dt>
              <dd className="mt-1">
                <CopyField what={copy('results.cabs.prov.input_hash')} value={result.input.sha256} />
                <p className="mt-1 text-xs text-ink-3">{copy('results.cabs.prov.input_hash_short', { hash: formatHash(result.input.sha256, 10) })}</p>
              </dd>
            </div>
          ) : null}
        </dl>
        {settings.sampling ? (
          <ul className="flex flex-wrap gap-1.5" aria-label={copy('results.cabs.prov.sampling')}>
            {Object.entries(settings.sampling).map(([k, v]) => (
              <li key={k}>
                <Tag>
                  {k} {Array.isArray(v) ? v.join(' to ') : String(v)}
                </Tag>
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>
      <Panel label={copy('results.cabs.prov.timings')}>
        <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.prov.timings')}</h2>
        <table className="w-full border-collapse text-sm" data-cabs-timings="">
          <caption className="sr-only">{copy('results.cabs.prov.timings')}</caption>
          <thead>
            <tr className="legend border-b border-line-2 text-left">
              <th scope="col" className="py-2 pr-3">
                {copy('results.cabs.prov.stage')}
              </th>
              <th scope="col" className="py-2 pr-3 text-right">
                {copy('results.cabs.prov.expected')}
              </th>
              <th scope="col" className="py-2 text-right">
                {copy('results.cabs.prov.actual')}
              </th>
            </tr>
          </thead>
          <tbody>
            {timings.map(([stage, seconds]) => (
              <tr key={stage} className="border-b border-line last:border-0">
                <th scope="row" className="py-2 pr-3 text-left font-[500] text-ink">
                  {stageWord(stage)}
                </th>
                <td className="num py-2 pr-3 text-right text-ink-2">{estimated.has(stage) ? formatDuration(estimated.get(stage) as number) : '—'}</td>
                <td className="num py-2 text-right text-ink">{formatDuration(seconds)}</td>
              </tr>
            ))}
            <tr>
              <th scope="row" className="py-2 pr-3 text-left font-[600] text-ink">
                {copy('results.cabs.prov.total')}
              </th>
              <td className="num py-2 pr-3 text-right text-ink-2">{study.estimate_seconds ? formatDuration(study.estimate_seconds) : '—'}</td>
              <td className="num py-2 text-right font-[600] text-ink">{formatDuration(result.total_s)}</td>
            </tr>
          </tbody>
        </table>
      </Panel>
      <Panel label={copy('results.cabs.prov.software')}>
        <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.prov.software')}</h2>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {versions.map(([name, value]) => (
            <div key={name}>
              <dt className="legend">{name}</dt>
              <dd className="num mt-0.5 text-ink">{typeof value === 'boolean' ? (value ? copy('results.cabs.prov.on') : copy('results.cabs.new.off')) : String(value)}</dd>
            </div>
          ))}
        </dl>
        {result.command && result.command.length > 0 ? (
          <div className="space-y-1.5">
            <Legend as="p">{copy('results.cabs.prov.command')}</Legend>
            <CodeBlock lines={[commandLine(result.command)]} prompt={false} label={copy('results.cabs.prov.command')} />
            <p className="text-xs text-ink-3">{copy('results.cabs.prov.command_note')}</p>
          </div>
        ) : null}
      </Panel>
      {result.notices.length > 0 ? (
        <Panel label={copy('results.cabs.prov.notices')}>
          <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.prov.notices')}</h2>
          <ul className="list-inside list-disc space-y-1 text-sm text-ink-2">
            {result.notices.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </Panel>
      ) : null}
      {citations.length > 0 ? (
        <Panel label={copy('results.cabs.prov.cite')}>
          <div className="space-y-1">
            <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{copy('results.cabs.prov.cite')}</h2>
            <p className="text-sm text-ink-2">{copy('results.cabs.prov.cite_lead')}</p>
          </div>
          <ul className="space-y-3" data-cabs-citations="">
            {citations.map((c) => (
              <li key={c.doi ?? c.title} className="space-y-2 rounded-2 border border-line p-3" data-citation={c.doi}>
                <div className="space-y-0.5">
                  {c.for ? <p className="legend">{copy('results.cabs.prov.cite_for', { what: c.for })}</p> : null}
                  <p className="text-sm font-[500] text-ink">{c.title}</p>
                  <p className="text-xs text-ink-3">{c.authors}</p>
                  <p className="text-xs text-ink-2">
                    {c.journal}
                    {c.doi ? (
                      <>
                        {' · '}
                        <a href={`https://doi.org/${c.doi}`} target="_blank" rel="noreferrer noopener">
                          {copy('results.cabs.prov.cite_doi', { doi: c.doi })}
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
                <CopyField what={copy('results.cabs.prov.cite')} value={`${c.authors ?? ''}. ${c.title}. ${c.journal ?? ''}${c.doi ? `. https://doi.org/${c.doi}` : ''}`} mono={false} />
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      <p className="text-xs text-ink-3">{copy('results.cabs.prov.footer')}</p>
    </div>
  );
}
