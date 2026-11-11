// EXPORT (UX_SPEC 6.9, 6.10, route /screens/$id/export): export bundle builder with What/Include options (record.json
// default on, AC-EXPORT-01), RigidStamp notice (AC-EXPORT-02), desktop structure sessions (PyMOL/ChimeraX), SLURM/Bash
// pipeline scripts, pre-build archive manifest preview, bundle polling, and zero host paths.
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { api, asAppError, exportJobQuery, fetchText, runQuery, unwrap, type ExportIn } from '../../shared/api';
import { formatBytes, formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import {
  Banner,
  Button,
  Checkbox,
  CodeBlock,
  ErrorPanel,
  NumberField,
  RigidStamp,
  SegmentedControl,
  StatusPill,
} from '../../shared/ui';

type ExportWhatMode = 'all' | 'filter' | 'top';
type ViewerScriptMode = 'none' | 'pymol' | 'chimerax';
type ScriptFormatMode = 'bash' | 'slurm';

export function ExportPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const run = useQuery(runQuery(id));

  const [whatMode, setWhatMode] = useState<ExportWhatMode>('all');
  const [topN, setTopN] = useState<number | null>(50);
  const [incCsv, setIncCsv] = useState(true);
  const [incPoses, setIncPoses] = useState(true);
  const [incRecord, setIncRecord] = useState(true);
  const [incAudit, setIncAudit] = useState(true);
  const [incReport, setIncReport] = useState(false);
  const [incScript, setIncScript] = useState(true);
  const [incComplexes, setIncComplexes] = useState(false);
  const [incBibtex, setIncBibtex] = useState(false);
  const [viewerScript, setViewerScript] = useState<ViewerScriptMode>('none');
  const [scriptFormat, setScriptFormat] = useState<ScriptFormatMode>('bash');

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.export_page.title') },
  ]);

  const anySelected =
    incCsv || incPoses || incRecord || incAudit || incReport || incScript || incComplexes || incBibtex;

  const buildExportBody = (): ExportIn => ({
    what:
      whatMode === 'top'
        ? { kind: 'top', n: Math.max(1, topN ?? 50) }
        : whatMode === 'filter'
          ? { kind: 'filter', filter: '' }
          : { kind: 'all' },
    include: {
      table_csv: incCsv,
      table_parquet: false,
      best_pose_sdf: incPoses,
      all_poses: null,
      pdbqt_poses: false,
      complexes_pdb: incComplexes,
      record_json: incRecord,
      flex_audit_json: incAudit,
      report_html: incReport,
      citations_bibtex: incBibtex,
      figures: false,
      maps: false,
      engine_outputs: false,
      script: incScript ? { format: scriptFormat, flavor: 'ligandry' } : null,
      viewer_script: incComplexes && viewerScript !== 'none' ? viewerScript : null,
    },
    csv: { header_comments: true },
  });

  const manifestPreview = useMutation({
    mutationFn: async () =>
      unwrap(await api.POST('/api/runs/{id}/exports/preview', { params: { path: { id } }, body: buildExportBody() })),
  });

  const createExport = useMutation({
    mutationFn: async () =>
      unwrap(await api.POST('/api/runs/{id}/exports', { params: { path: { id } }, body: buildExportBody() })),
  });

  const exportRes = createExport.data as
    | (typeof createExport.data & { job_id?: string; export_id?: string; download_url?: string })
    | undefined;
  const exportId = exportRes?.export_id ?? exportRes?.job_id ?? exportRes?.job?.job_id ?? null;

  const polledExport = useQuery({
    ...exportJobQuery(exportId ?? ''),
    enabled: Boolean(exportId),
    refetchInterval: (q) => {
      const st = (q.state.data as { status?: string } | undefined)?.status;
      return st === 'finished' || st === 'done' || st === 'ready' || st === 'failed' ? false : 1500;
    },
  });

  const scriptPreview = useMutation({
    mutationFn: async () =>
      fetchText('/api/export/script', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: id, format: scriptFormat, flavor: 'ligandry' }),
      }),
  });

  const isRigid = run.data?.banner?.stamp === 'rigid_body' || run.data?.flexibility?.mode === 'rigid';
  const polledDoc = polledExport.data as { status?: string; download_url?: string } | undefined;
  const bundleStatus = polledDoc?.status ?? (exportRes as { status?: string } | undefined)?.status ?? 'running';
  const bundleReady = bundleStatus === 'finished' || bundleStatus === 'done' || bundleStatus === 'ready';
  const downloadHref =
    polledDoc?.download_url ??
    exportRes?.download_url ??
    (exportId ? `/api/exports/${encodeURIComponent(exportId)}/download` : null);
  const scriptText = scriptPreview.data ?? null;
  const manifestDoc = manifestPreview.data ?? exportRes?.preview ?? null;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-export-page={id}>
      <span className="sr-only">EXPORT</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-[600] text-ink">{copy('ui.export_page.title')}</h1>
          {isRigid ? <RigidStamp /> : null}
        </div>
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.run.live.open_results')}</Button>
        </Link>
      </div>

      {isRigid ? <Banner kind="heads_up" title={copy('results.export.rigid_notice')} /> : null}

      <section className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5">
        <SegmentedControl
          label={copy('results.export.what_label')}
          value={whatMode}
          onChange={(v) => setWhatMode(v as ExportWhatMode)}
          options={[
            { value: 'all', label: copy('results.export.what_everything') },
            { value: 'filter', label: copy('results.export.what_filtered') },
            { value: 'top', label: copy('results.export.what_top_n') },
          ]}
        />
        {whatMode === 'top' ? (
          <div className="w-40">
            <NumberField
              label={copy('results.export.top_n_label')}
              value={topN}
              onChange={setTopN}
              min={1}
              step={10}
              decimals={0}
            />
          </div>
        ) : null}

        <div className="space-y-2 pt-2">
          <h2 className="text-base font-[600] text-ink">{copy('ui.export_page.includes')}</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <Checkbox label={copy('results.export.file.results_csv')} checked={incCsv} onChange={setIncCsv} />
            <Checkbox label={copy('results.export.file.poses_sdf')} checked={incPoses} onChange={setIncPoses} />
            <Checkbox label={copy('results.export.file.record_json')} checked={incRecord} onChange={setIncRecord} />
            <Checkbox label={copy('results.export.file.flex_audit_json')} checked={incAudit} onChange={setIncAudit} />
            <Checkbox label={copy('results.export.file.report_html')} checked={incReport} onChange={setIncReport} />
            <Checkbox label={copy('results.export.file.script')} checked={incScript} onChange={setIncScript} />
            <Checkbox
              label={copy('results.export.file.complexes_pdb')}
              checked={incComplexes}
              onChange={(next) => {
                setIncComplexes(next);
                if (!next) setViewerScript('none');
              }}
            />
            <Checkbox label={copy('results.export.file.citations_bib')} checked={incBibtex} onChange={setIncBibtex} />
          </div>
        </div>

        <div className="grid gap-4 pt-2 sm:grid-cols-2">
          <SegmentedControl
            label={copy('results.export.viewer_label')}
            value={viewerScript}
            onChange={(v) => {
              const next = v as ViewerScriptMode;
              setViewerScript(next);
              if (next !== 'none') setIncComplexes(true);
            }}
            options={[
              { value: 'none', label: copy('results.export.viewer_none') },
              { value: 'pymol', label: copy('results.export.viewer_pymol') },
              { value: 'chimerax', label: copy('results.export.viewer_chimerax') },
            ]}
          />
          <SegmentedControl
            label={copy('results.export.script_format_label')}
            value={scriptFormat}
            onChange={(v) => setScriptFormat(v as ScriptFormatMode)}
            options={[
              { value: 'bash', label: copy('results.export.script_bash') },
              { value: 'slurm', label: copy('results.export.script_slurm') },
            ]}
          />
        </div>

        <p className="text-xs text-ink-3">{copy('results.export.no_paths_note')}</p>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button
            variant="primary"
            onClick={() => createExport.mutate()}
            loading={createExport.isPending}
            disabledReason={!anySelected ? copy('results.export.none_selected') : undefined}
          >
            {copy('ui.export_page.create')}
          </Button>
          <Button
            onClick={() => manifestPreview.mutate()}
            loading={manifestPreview.isPending}
            disabledReason={!anySelected ? copy('results.export.none_selected') : undefined}
          >
            {copy('results.export.preview_btn')}
          </Button>
          <a href={`/api/runs/${encodeURIComponent(id)}/results.csv`} download className="no-underline">
            <Button>{copy('ui.export_page.download')}</Button>
          </a>
          <Button onClick={() => scriptPreview.mutate()} loading={scriptPreview.isPending}>
            {scriptFormat === 'slurm' ? copy('results.export.script_generate_slurm') : copy('results.export.script_generate')}
          </Button>
        </div>

        {manifestDoc ? (
          <div className="space-y-3 rounded-2 border border-line bg-surface-2 p-4" data-export-manifest="">
            <div className="text-sm font-[600] text-ink">
              {copy('results.export.preview_title', {
                molecules: formatCount(manifestDoc.molecules ?? 0),
                size: formatBytes(manifestDoc.total_bytes_estimate),
              })}
            </div>
            {manifestDoc.caps.map((cap) => (
              <Banner key={cap.item} kind="heads_up" title={cap.text} />
            ))}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-ink-3">
                    <th className="py-1.5 pr-3 font-[600]">{copy('results.export.preview_col_file')}</th>
                    <th className="py-1.5 pr-3 text-right font-[600]">{copy('results.export.preview_col_items')}</th>
                    <th className="py-1.5 text-right font-[600]">{copy('results.export.preview_col_size')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {manifestDoc.files.map((f) => (
                    <tr key={f.path}>
                      <td className="py-1.5 pr-3 font-mono text-ink">{f.path}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums text-ink-2">
                        {f.count !== null ? formatCount(f.count) : '—'}
                      </td>
                      <td className="py-1.5 text-right tabular-nums text-ink-2">{formatBytes(f.bytes_estimate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-ink-3">{copy('results.export.preview_always')}</p>
          </div>
        ) : null}

        {exportId ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2 border border-line p-3 text-sm text-ink-2">
            <div className="flex items-center gap-2">
              <StatusPill kind={bundleReady ? 'done' : 'running'} />
              <span>{bundleReady ? copy('results.export.ready') : exportId}</span>
            </div>
            {bundleReady && downloadHref ? (
              <a href={downloadHref} download className="no-underline">
                <Button size="sm" variant="primary">
                  {copy('results.export.download_bundle')}
                </Button>
              </a>
            ) : null}
          </div>
        ) : null}

        {createExport.error ? <ErrorPanel error={asAppError(createExport.error)} /> : null}
        {manifestPreview.error ? <ErrorPanel error={asAppError(manifestPreview.error)} /> : null}
        {scriptPreview.error ? <ErrorPanel error={asAppError(scriptPreview.error)} /> : null}

        {scriptText ? <CodeBlock lines={scriptText.split('\n')} prompt={false} /> : null}
      </section>
    </div>
  );
}

