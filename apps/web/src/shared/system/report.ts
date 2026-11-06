// The support report (UX_SPEC 3.10.2, 7.2): plain text with the home folder written as `~`, no tokens, the host
// summary, the check results, the failing step and the last lines of its log. Built from what the server already sent
// so the preview shows exactly what Copy copies. Nothing is ever sent anywhere.
import type { Schemas } from '../api';
import { formatBytes } from '../lib';
import { copy } from '../messages';
import { homeToTilde, redactLines } from './redact';

export interface ReportCheck {
  id: string;
  title: string;
  status: string;
  detail: string;
}

export interface SupportReportInput {
  /** `Ligandry 0.1.0` and the one-line summary of this computer. */
  heading: string;
  host: string[];
  checks: ReportCheck[];
  failing?: { component: string; step: string | null; code: string | null; message: string } | null;
  logTail?: string[];
  /** How many of the last log lines to keep; the number is a presentation choice, not a scientific one. */
  tail?: number;
}

const DEFAULT_TAIL = 40;

export function buildSupportReport(input: SupportReportInput): string {
  const lines: string[] = [input.heading, ''];
  if (input.host.length > 0) lines.push(...input.host, '');
  if (input.checks.length > 0) {
    lines.push(...input.checks.map((c) => `[${c.status}] ${c.id} ${c.title}: ${c.detail}`), '');
  }
  if (input.failing) {
    const f = input.failing;
    lines.push(`${f.component}${f.step ? ` / ${f.step}` : ''}${f.code ? ` (${f.code})` : ''}: ${f.message}`, '');
  }
  const tail = (input.logTail ?? []).slice(-(input.tail ?? DEFAULT_TAIL));
  if (tail.length > 0) lines.push(...tail, '');
  return homeToTilde(redactLines(lines).join('\n')).trimEnd();
}

// ---- the report for a screen, from what the server already sent ----------------------------------------------------------------
export function hostLines(system: Schemas['SystemDoc'] | null | undefined): string[] {
  if (!system) return [];
  const lines: string[] = [];
  const version = system.distro_version?.value ?? '';
  const kind = system.wsl_kind === 'wsl2' ? ' (WSL2)' : system.wsl_kind === 'wsl1' ? ' (WSL1)' : '';
  lines.push(copy('install.report.host_os', { distro: system.distro, version, kind, arch: system.arch }));
  const memory = system.memory?.value.total_bytes;
  lines.push(copy('install.report.host_cpu', { threads: system.cpu_count, memory: memory ? formatBytes(memory) : '' }));
  for (const gpu of system.gpus) lines.push(copy('install.report.host_gpu', { name: gpu.name, driver: gpu.driver }));
  if (system.prefix) lines.push(copy('install.report.host_prefix', { prefix: system.prefix.path }));
  return lines;
}

export function supportReport(input: {
  system: Schemas['SystemDoc'] | null | undefined;
  checks?: Pick<Schemas['PreflightCheck'], 'id' | 'title' | 'status' | 'detail'>[];
  failing?: { component: string; step: string | null; code: string | null; message: string } | null;
  logTail?: string[];
}): string {
  const checks: ReportCheck[] = (input.checks ?? []).map((c) => ({ id: c.id, title: c.title, status: c.status, detail: c.detail }));
  return buildSupportReport({
    heading: copy('install.report.heading', { version: input.system?.version ?? '' }).replace(/\s+/g, ' ').trim(),
    host: hostLines(input.system),
    checks,
    failing: input.failing ?? null,
    logTail: input.logTail ?? [],
  });
}
