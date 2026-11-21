// The Doctor's row for what only this browser can say: how it draws the 3D view (UX_SPEC 7.2, 6.5). The wording is the
// catalogue's; the status follows what was measured, never what was hoped for.
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import type { PreflightRowData } from '../../shared/system';
import type { ViewerBrowserReport } from '../../shared/viewer';

/**
 * Past this many milliseconds a frame (under twenty a second) the view is slow to move, and the Doctor says so even when the
 * browser does not name its renderer, so a software rasteriser behind a hidden name is not reported as fine.
 */
export const SLOW_FRAME_MS = 50;

/** One decimal under ten milliseconds, whole milliseconds above. */
export const formatMs = (ms: number): string => (ms < 10 ? formatDecimal(ms, 1) : formatCount(Math.round(ms)));

export function browserRow(report: ViewerBrowserReport): PreflightRowData {
  const base = { id: 'browser-3d', group: 'browser', title: copy('ui.doctor.browser_3d_title'), evidence: 'measured_here' as const };
  if (!report.webgl2) return { ...base, status: 'fix', detail: copy('ui.doctor.browser_3d_none'), measured: { webgl2: false } };
  if (report.medianMs === null) {
    return { ...base, status: 'note', detail: copy('ui.doctor.browser_3d_failed', { reason: report.reason ?? '' }), measured: { webgl2: true, renderer: report.renderer || null } };
  }
  const ms = formatMs(report.medianMs);
  const named = report.renderer !== '';
  let status: PreflightRowData['status'] = 'ok';
  let detail = named ? copy('ui.doctor.browser_3d_ok', { ms, renderer: report.renderer }) : copy('ui.doctor.browser_3d_ok_unnamed', { ms });
  if (report.software) {
    status = 'note';
    detail = copy('ui.doctor.browser_3d_software', { ms });
  } else if (report.medianMs >= SLOW_FRAME_MS) {
    status = 'note';
    detail = named ? copy('ui.doctor.browser_3d_slow', { ms, renderer: report.renderer }) : copy('ui.doctor.browser_3d_slow_unnamed', { ms });
  }
  return {
    ...base,
    status,
    detail,
    measured: { webgl2: true, renderer: report.renderer || null, software: report.software, median_ms_per_frame: Math.round(report.medianMs * 10) / 10, frames: report.frames, atoms: report.atoms },
    how_we_know: copy('ui.doctor.browser_3d_how', { atoms: formatCount(report.atoms), frames: formatCount(report.frames) }),
  };
}
