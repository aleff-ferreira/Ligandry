// DOCTOR (UX_SPEC 7.2, route /doctor): one page, one button, "Check everything". It runs the preflight, each engine's
// real self-test, the install-record check and, on request, the Example in miniature, and returns a report grouped like
// the Setup check. A failing row carries its fix. The support report is shown as the exact text before it can be copied,
// and nothing is ever sent anywhere.
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useId, useMemo, useState } from 'react';
import { formatAbsolute, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb, useFixRunner, usePrimaryAction } from '../../shared/shell';
import { PreflightRow, SupportReportPreview, ToolOutput, WRAP_LABELS, redactLine, useDoctorRun, type DoctorRow, type PreflightRowData } from '../../shared/system';
import { Button, Dialog, EmptyState, ErrorPanel, Skeleton, useToast } from '../../shared/ui';
import { measureViewerInBrowser, type ViewerBrowserReport } from '../../shared/viewer';
import { browserRow } from './browserRow';

function toRow(row: DoctorRow): PreflightRowData {
  return {
    id: row.id,
    group: row.group,
    status: row.status,
    title: row.title,
    detail: row.detail,
    fixes: row.fixes,
    measured: row.preflight?.measured,
    how_we_know: row.preflight?.how_we_know,
    evidence: row.preflight?.evidence ?? null,
    state_id: row.preflight?.state_id ?? null,
  };
}

type BrowserCheck = { state: 'idle' } | { state: 'running' } | { state: 'done'; report: ViewerBrowserReport };

export function DoctorPage() {
  useBreadcrumb([{ label: copy('ui.doctor.title') }]);
  const toast = useToast();
  const runFix = useFixRunner();
  const navigate = useNavigate();
  const doctor = useDoctorRun();
  const [reportOpen, setReportOpen] = useState(false);
  const [raw, setRaw] = useState(false);

  // What only this browser can say: how it draws the 3D view. It is measured here, from a test drawing, and never sent.
  const [browser, setBrowser] = useState<BrowserCheck>({ state: 'idle' });
  const browserHeading = useId();
  const runBrowserCheck = useCallback(() => {
    setBrowser({ state: 'running' });
    measureViewerInBrowser().then(
      (result) => setBrowser({ state: 'done', report: result }),
      (error: unknown) => setBrowser({ state: 'done', report: { webgl2: true, renderer: '', software: false, atoms: 0, frames: 0, medianMs: null, reason: error instanceof Error ? error.message : String(error) } }),
    );
  }, []);

  const report = doctor.report;
  const checkAll = () => {
    doctor.run();
    runBrowserCheck();
  };
  usePrimaryAction(doctor.running ? null : checkAll);

  // A repair of a part goes to that part's page, where the preview of what runs again is shown before anything does (3.10.3).
  const onFix = (fix: Parameters<typeof runFix>[0], row: DoctorRow) => {
    if (fix.kind === 'install' || fix.kind === 'retry') {
      if (row.group === 'engine') void navigate({ to: '/engines/$id', params: { id: row.id } });
      else void navigate({ to: '/engines' });
      return;
    }
    runFix(fix);
  };

  const rawText = useMemo(() => (report ? JSON.stringify(report.raw, null, 2).split('\n').map(redactLine).join('\n') : ''), [report]);
  const rows = doctor.rows;

  return (
    <div className={`content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6 ${WRAP_LABELS}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">
            {copy('ui.doctor.title')}
            <span className="sr-only">DOCTOR</span>
          </h1>
          {report ? (
            <p className="text-sm text-ink-3" data-last-check="">
              <time dateTime={report.at} title={formatAbsolute(report.at)}>
                {copy('ui.doctor.last_check', { when: formatRelative(report.at) })}
              </time>
            </p>
          ) : null}
        </div>
        <Button variant="primary" onClick={checkAll} loading={doctor.running}>
          {copy('ui.doctor.run_all')}
        </Button>
      </div>

      {doctor.running ? (
        <p className="text-sm text-ink-2" role="status" data-doctor-running="">
          {copy('ui.doctor.running', { count: rows.length })}
        </p>
      ) : null}

      {doctor.error ? (
        <ErrorPanel
          error={doctor.error}
          alert
          actions={
            <Button variant="primary" size="sm" onClick={checkAll}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : doctor.loading ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : doctor.none && !doctor.running ? (
        <EmptyState
          sentence={copy('ui.doctor.never')}
          action={
            <Button variant="primary" onClick={checkAll}>
              {copy('ui.doctor.run_all')}
            </Button>
          }
        />
      ) : (
        <>
          <ul className="space-y-2" aria-label={copy('ui.doctor.title')}>
            {rows.map((row) => (
              <PreflightRow key={row.id} check={toRow(row)} onFix={(fix) => onFix(fix, row)} showDetails={raw} />
            ))}
          </ul>

          <div className="flex flex-wrap items-center gap-3">
            {/* The end-to-end test screen is not in this version (the server answers it with a note, `test_screen`), so the button says so up front instead of
                re-running every check to end on that note; the Example, which is a real run, is on the Examples page. */}
            <Button
              disabledReason={copy('ui.doctor.test_screen_gated')}
              disabledFix={{ label: copy('ui.doctor.open_examples'), onClick: () => void navigate({ to: '/examples' }) }}
            >
              {copy('ui.doctor.run_test_screen')}
            </Button>
            <Button onClick={() => setReportOpen(true)} disabledReason={report ? undefined : copy('ui.doctor.no_report')}>
              {copy('ui.doctor.copy_report')}
            </Button>
            <Button pressed={raw} onClick={() => setRaw((v) => !v)} disabledReason={report ? undefined : copy('ui.doctor.no_report')}>
              {raw ? copy('ui.doctor.hide_raw') : copy('ui.doctor.show_raw')}
            </Button>
          </div>

          {raw && report ? (
            <div data-doctor-raw="">
              <ToolOutput text={rawText} label={copy('ui.doctor.raw_label')} maxRows={24} />
            </div>
          ) : null}
        </>
      )}

      <section className="space-y-2" aria-labelledby={browserHeading} data-doctor-group="browser">
        <h2 id={browserHeading} className="legend">
          {copy('ui.doctor.group_browser')}
        </h2>
        <p className="text-sm text-ink-3">{copy('ui.doctor.group_browser_note')}</p>
        {browser.state === 'idle' ? (
          <Button size="sm" onClick={runBrowserCheck} data-browser-check="">
            {copy('ui.doctor.browser_3d_run')}
          </Button>
        ) : (
          <ul className="space-y-2" aria-label={copy('ui.doctor.group_browser')}>
            <PreflightRow
              check={browser.state === 'running' ? { id: 'browser-3d', group: 'browser', status: 'pending', title: copy('ui.doctor.browser_3d_title'), detail: copy('ui.doctor.browser_3d_running') } : browserRow(browser.report)}
              showDetails={raw}
            />
          </ul>
        )}
      </section>

      {report ? (
        <Dialog open={reportOpen} onOpenChange={setReportOpen} title={copy('ui.doctor.support_report')} actions={<Button onClick={() => setReportOpen(false)}>{copy('ui.action.close')}</Button>} className="w-[min(44rem,calc(100vw-2*var(--gutter)))]">
          <SupportReportPreview text={report.support_report} onCopied={() => toast(copy('ui.toast.copied'))} />
        </Dialog>
      ) : null}
    </div>
  );
}
