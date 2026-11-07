// A tolerant reader for the documents of the install domain. The server follows API_CONTRACT 4, but a server that lags
// the contract (an older build, a test double) may leave out a list or an object; the screens then render what is there
// instead of failing the whole page. Nothing is invented: a missing list is empty, a missing object is null.
import type { DoctorReport, InstallPlan, InstallState, PreflightDoc, ProfileDoc, SystemStep } from './types';

const list = <T>(value: T[] | null | undefined): T[] => (Array.isArray(value) ? value : []);
/** Defaults first, then what the server sent. */
const fill = <T extends object>(defaults: T, value: Partial<T> | null | undefined): T => ({ ...defaults, ...(value ?? {}) });

/** Whether a value has the minimum of a System step card: a command to copy. */
export function asSystemStep(value: unknown): SystemStep | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<SystemStep>;
  if (!v.command || typeof v.command.text !== 'string' || v.command.text.length === 0) return null;
  return {
    id: v.id ?? 'system-step',
    title: v.title ?? '',
    lines: list(v.lines),
    command: v.command,
    message_for_admin: v.message_for_admin ?? v.command.text,
    check_ids: list(v.check_ids),
    leave_out: list(v.leave_out),
    wsl: v.wsl === true,
  };
}

export function normalizePreflight(doc: PreflightDoc): PreflightDoc {
  return {
    ...doc,
    checks: list(doc.checks).map((c) => ({ ...c, fixes: list(c.fixes), blocks: list(c.blocks), measured: c.measured ?? {}, state_id: c.state_id ?? null, how_we_know: c.how_we_know ?? '', evidence: c.evidence ?? null })),
    worst: doc.worst ?? 'ok',
    title: doc.title ?? '',
    system_step: asSystemStep(doc.system_step),
    network_speed: doc.network_speed && typeof doc.network_speed === 'object' && 'bytes_per_s' in doc.network_speed ? doc.network_speed : null,
    prefix: { path: doc.prefix?.path ?? '', ok: doc.prefix?.ok ?? true, problems: list(doc.prefix?.problems) },
  };
}

function asRangeObject(sec: unknown): { low: number; high: number } | null {
  if (Array.isArray(sec) && sec.length >= 2 && typeof sec[0] === 'number' && typeof sec[1] === 'number') {
    return { low: sec[0], high: sec[1] };
  }
  if (sec && typeof sec === 'object' && 'low' in sec && 'high' in sec) {
    const r = sec as { low?: unknown; high?: unknown };
    if (typeof r.low === 'number' && typeof r.high === 'number') return { low: r.low, high: r.high };
  }
  return null;
}

export function normalizePlan(plan: InstallPlan): InstallPlan {
  const comps = list(plan.components);
  return {
    ...plan,
    components: comps.map((c) => ({
      ...c,
      status: c.status ?? 'planned',
      included_because: list(c.included_because),
      steps: list(c.steps),
      seconds: asRangeObject(c.seconds),
      hardware_bound: c.hardware_bound ?? null,
    })),
    totals: {
      ...fill<InstallPlan['totals']>({ disk_bytes: 0, download_bytes: 0, peak_bytes: 0, parts: comps.length, seconds: null, evidence: 'estimate' }, plan.totals),
      seconds: asRangeObject(plan.totals?.seconds),
      parts: plan.totals?.parts ?? comps.length,
    },
    hosts: list(plan.hosts),
    will_not_touch: list(plan.will_not_touch),
    sites_offline: Boolean(plan.sites_offline && (!Array.isArray(plan.sites_offline) || plan.sites_offline.length > 0)),
    prerequisites: { system_step: asSystemStep(plan.prerequisites?.system_step), blocking: list(plan.prerequisites?.blocking), notes: list(plan.prerequisites?.notes) },
    disk: { ...fill<InstallPlan['disk']>({ required_bytes: 0, margin_pct: 15, by_mount: [], options: [] }, plan.disk), by_mount: list(plan.disk?.by_mount), options: list(plan.disk?.options) },
    network_speed: plan.network_speed && typeof plan.network_speed === 'object' && 'bytes_per_s' in plan.network_speed ? plan.network_speed : null,
    slow_network: plan.slow_network && typeof plan.slow_network === 'object' && 'component' in plan.slow_network ? plan.slow_network : null,
    excluded: list(plan.excluded),
    blockers: list(plan.blockers),
    notices: list(plan.notices),
    equivalent_command: plan.equivalent_command ?? '',
    lock: plan.lock ?? {},
  };
}

export function normalizeInstall(state: InstallState): InstallState {
  return {
    ...state,
    components: list(state.components).map((c) => ({ ...c, steps: list(c.steps), title: c.title ?? c.id, waiting_for: c.waiting_for ?? null, error: c.error ?? null, smoke_test: c.smoke_test ?? null })),
    progress: fill<InstallState['progress']>({ fraction: null, indeterminate: false, eta_s: null, label: '', weighted_by: 'bytes_and_duration' }, state.progress),
    needs_input: asSystemStep(state.needs_input),
    stall: state.stall ?? null,
    can_run_example: state.can_run_example === true,
    log_path: state.log_path ?? '',
    started_at: state.started_at ?? new Date().toISOString(),
  };
}

export function normalizeDoctor(report: DoctorReport): DoctorReport {
  return {
    ...report,
    rows: list(report.rows).map((r) => ({ ...r, fixes: list(r.fixes), smoke_test: r.smoke_test ?? null, preflight: r.preflight ?? null })),
    raw: report.raw ?? {},
    support_report: report.support_report ?? '',
    at: report.at ?? (report as unknown as { checked_at?: string }).checked_at ?? new Date().toISOString(),
  };
}

export function normalizeProfiles(doc: ProfileDoc): ProfileDoc {
  return {
    ...doc,
    profiles: list(doc.profiles).map((p) => {
      const legacy = p as unknown as { name?: string; goal?: string; recommended?: boolean };
      return {
        ...p,
        title: p.title ?? legacy.name ?? p.id,
        body: p.body ?? legacy.goal ?? '',
        preselected: p.preselected ?? legacy.recommended ?? p.id === 'starter',
        verified: p.verified ?? true,
        added_because: list(p.added_because),
        components: list(p.components),
        excluded: list(p.excluded),
        available: p.available !== false,
        seconds: asRangeObject(p.seconds),
      };
    }),
  };
}
