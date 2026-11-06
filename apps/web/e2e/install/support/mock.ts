// A stand-in for the install endpoints of API_CONTRACT 4, answering from the documents of ./docs.ts and recording every
// call, so a spec can assert what the page asked for ("the plan effect") as well as what it showed. Everything it does not
// answer goes on to the fake API (session, settings, status, home), so the page around the install screens is the real one.
import type { Page, Route } from '@playwright/test';
import {
  componentsDocs,
  planDoc,
  preflightDoc,
  baseChecks,
  profilesDoc,
  storageDoc,
  type ComponentDoc,
  type DoctorReport,
  type EngineDoc,
  type InstallPlan,
  type InstallState,
  type PreflightDoc,
  type ProfileDoc,
  type StorageDoc,
} from './docs';
import type { HostFixture } from '../../helpers';

export interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

export interface Reply {
  status?: number;
  body?: unknown;
  /** Sent as text/event-stream when set. */
  sse?: string;
  /** The connection fails, as when the server is gone (S38). */
  abort?: boolean;
}

type Handler = { method: string; match: RegExp; fn: (call: Call) => Reply | null | Promise<Reply | null> };

export function fail(status: number, code: string, title: string, extra: Record<string, unknown> = {}): Reply {
  const { current, fixes, cause, effect, subject, ...rest } = extra as { current?: unknown; fixes?: unknown; cause?: unknown; effect?: unknown; subject?: unknown };
  return {
    status,
    body: {
      detail: title,
      error: { code, severity: 'blocker', title, cause: cause ?? null, effect: effect ?? null, fixes: fixes ?? [], raw: null, subject: subject ?? null, request_id: 'e2e', ...rest },
      ...(current === undefined ? {} : { current }),
    },
  };
}

export const END_OF_STREAM = 'id: 1.99\nevent: end\ndata: {"type":"end","seq":99,"epoch":1,"v":2}\n\n';

const JOB = (id: string, kind: string) => ({ job_id: id, kind, status: 'running', events_url: `/api/jobs/${id}/events`, result_url: null });

export class MockApi {
  readonly calls: Call[] = [];
  private readonly handlers: Handler[] = [];

  host: HostFixture;
  /** Patches the system document the fake API serves (an existing install, a failing nvidia-smi, a root user). */
  systemPatch: (system: Record<string, unknown>) => Record<string, unknown> = (s) => s;
  statusPatch: (status: Record<string, unknown>) => Record<string, unknown> = (s) => s;
  preflight: PreflightDoc;
  /** What a re-check answers; the default repeats the preflight. */
  recheck: (body: { check_ids: string[]; for?: string[] }) => PreflightDoc;
  prefixCheck: (prefix: string) => PreflightDoc;
  profiles: ProfileDoc = profilesDoc();
  components: ComponentDoc[] = componentsDocs();
  plan: InstallPlan | ((body: Record<string, unknown>) => InstallPlan);
  install: InstallState | null = null;
  log: string[] = [];
  storage: StorageDoc = storageDoc();
  doctor: DoctorReport | null = null;
  engines: EngineDoc[] = [];
  repairPreview: unknown = { steps: [{ index: 0, count: 1, type: 'download', title: 'Download it again', why: 'The checksum differs.', applies: true, skipped_reason: null, download_bytes: 1, disk_bytes: 1, seconds: { low: 5, high: 20 }, evidence: 'estimate', indeterminate: false, phases: ['downloading'], command: null, hosts: [], resumable: true }], needs_root: null, environment_cause: null };
  removePreview: unknown = { removes: [{ path: '~/.ligandry/components/gnina', bytes: 2 * 1024 ** 3 }], keeps: [], dependants: [], frees_bytes: 2 * 1024 ** 3, data_untouched: true, also_remove_offer: null };
  /** The answer of `POST /api/install`. */
  start: (body: Record<string, unknown>) => Reply = () => ({ status: 202, body: { install_id: 'inst-01', events_url: '/api/install/inst-01/events', state_url: '/api/install/inst-01' } });

  constructor(hostId: HostFixture = 'HF01') {
    this.host = hostId;
    this.preflight = preflightDoc(baseChecks(hostId), {}, hostId);
    this.recheck = () => this.preflight;
    this.prefixCheck = () => this.preflight;
    this.plan = planDoc({}, hostId);
  }

  /** A handler consulted before the defaults; it returns null to let the default answer. */
  on(method: string, match: RegExp, fn: Handler['fn']): this {
    this.handlers.unshift({ method, match, fn });
    return this;
  }

  writes(): Call[] {
    return this.calls.filter((c) => c.method !== 'GET' && c.path !== '/api/session');
  }
  find(method: string, path: RegExp | string): Call[] {
    return this.calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path)));
  }

  async attach(page: Page): Promise<this> {
    await page.route('**/api/**', (route) => this.handle(route));
    return this;
  }

  private async handle(route: Route): Promise<void> {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    let body: unknown = null;
    try {
      body = req.postDataJSON();
    } catch {
      body = null;
    }
    const call: Call = { method, path, query: Object.fromEntries(url.searchParams), body };
    this.calls.push(call);

    for (const h of this.handlers) {
      if (h.method === method && h.match.test(path)) {
        const reply = await h.fn(call);
        if (reply) return this.send(route, reply);
      }
    }
    if (method === 'GET' && path === '/api/system') {
      const res = await route.fetch();
      return route.fulfill({ response: res, json: this.systemPatch((await res.json()) as Record<string, unknown>) });
    }
    if (method === 'GET' && path === '/api/status') {
      const res = await route.fetch();
      return route.fulfill({ response: res, json: this.statusPatch((await res.json()) as Record<string, unknown>) });
    }
    const reply = this.defaults(call);
    if (!reply) return route.fallback();
    return this.send(route, reply);
  }

  private send(route: Route, reply: Reply): Promise<void> {
    if (reply.abort) return route.abort('connectionrefused');
    if (reply.sse !== undefined) return route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: reply.sse });
    return route.fulfill({ status: reply.status ?? 200, contentType: 'application/json', body: JSON.stringify(reply.body ?? {}) });
  }

  private defaults(call: Call): Reply | null {
    const { method, path } = call;
    const is = (m: string, re: RegExp) => method === m && re.test(path);
    if (is('GET', /^\/api\/preflight$/)) return { body: call.query.prefix ? this.prefixCheck(call.query.prefix) : this.preflight };
    if (is('POST', /^\/api\/preflight\/recheck$/)) return { body: this.recheck((call.body ?? { check_ids: [] }) as { check_ids: string[]; for?: string[] }) };
    if (is('GET', /^\/api\/profiles$/)) return { body: this.profiles };
    if (is('GET', /^\/api\/components$/)) return { body: this.components };
    if (is('POST', /^\/api\/install\/plan$/)) return { body: typeof this.plan === 'function' ? this.plan((call.body ?? {}) as Record<string, unknown>) : this.plan };
    if (is('POST', /^\/api\/install$/)) return this.start((call.body ?? {}) as Record<string, unknown>);
    if (is('GET', /^\/api\/install\/current$/)) return { body: { install: this.install } };
    if (is('GET', /^\/api\/install\/[^/]+\/events$/)) return { sse: END_OF_STREAM };
    if (is('GET', /^\/api\/install\/[^/]+\/log$/)) {
      const offset = Number(call.query.offset ?? 0);
      const limit = Number(call.query.limit ?? this.log.length);
      const lines = this.log.slice(offset, offset + limit);
      return { body: { lines, offset, next_offset: offset + lines.length, total: this.log.length } };
    }
    if (is('POST', /^\/api\/install\/[^/]+\/(pause|resume|cancel|retry-step|skip|cleanup)$/)) {
      const action = path.split('/').pop();
      if (action === 'pause') return { status: 202, body: { ok: true, at: 'step_boundary', waiting_for: { component: this.install?.components.find((c) => c.status === 'running')?.id ?? 'core', step: 0 } } };
      if (action === 'cancel') return { status: 202, body: { ok: true, mode: (call.body as { mode?: string } | null)?.mode ?? 'stop_and_clean', will_keep: [], will_remove: [], downloads_kept: true } };
      if (action === 'skip') return { status: 202, body: { ok: true, not_attempted: [] } };
      if (action === 'cleanup') return { status: 202, body: { ok: true, removed: [] } };
      return { status: 202, body: { ok: true } };
    }
    if (is('GET', /^\/api\/install\/[^/]+$/)) return this.install ? { body: this.install } : fail(404, 'E_NOT_FOUND', 'There is no such installation.');
    if (is('GET', /^\/api\/storage$/)) return { body: this.storage };
    if (is('POST', /^\/api\/storage\/clean$/)) {
      const preview = (call.body as { preview?: boolean } | null)?.preview;
      return preview ? { body: { removes: [{ path: '~/.ligandry/cache/downloads', bytes: 4.1 * 1024 ** 3, what: 'Download cache' }], frees_bytes: 4.1 * 1024 ** 3 } } : { status: 202, body: JOB('job-clean', 'storage.clean') };
    }
    if (is('GET', /^\/api\/doctor\/report$/)) return this.doctor ? { body: this.doctor } : fail(404, 'E_NOT_FOUND', 'There is no report yet.');
    if (is('POST', /^\/api\/doctor$/)) return { status: 202, body: JOB('job-doctor', 'doctor') };
    if (is('GET', /^\/api\/jobs\/[^/]+\/events$/)) {
      const id = path.split('/')[3] ?? 'job';
      const rows = this.doctor?.rows ?? [];
      const events = [
        ...rows.map((r, i) => ({ seq: i + 1, type: 'doctor.step', scope: 'job', job_id: id, kind: 'doctor', id: r.id, group: r.group, status: r.status, title: r.title, detail: r.detail, fixes: r.fixes })),
        { seq: rows.length + 1, type: 'job.finished', scope: 'job', job_id: id, kind: 'doctor', status: 'finished', result_ref: null, error: null, duration_s: 2 },
      ];
      return { sse: events.map((e) => `id: 1.${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify({ ...e, epoch: 1, v: 2, ts: new Date().toISOString() })}\n\n`).join('') };
    }
    if (is('GET', /^\/api\/jobs\/[^/]+$/)) {
      const id = path.split('/')[3] ?? 'job';
      return { body: { job_id: id, kind: 'doctor', status: 'finished', events_url: `/api/jobs/${id}/events`, result_url: null, created_at: new Date().toISOString(), started_at: new Date().toISOString(), finished_at: new Date().toISOString(), progress: { phase: null, done: 1, total: 1, indeterminate: false, elapsed_s: 1 }, result_ref: null, error: null, last_event_seq: 2, epoch: 1, cancellable: false } };
    }
    if (is('POST', /^\/api\/components\/[^/]+\/repair$/)) return (call.body as { preview?: boolean } | null)?.preview ? { body: this.repairPreview } : { status: 202, body: JOB('job-repair', 'component.repair') };
    if (is('DELETE', /^\/api\/components\/[^/]+$/)) return call.query.preview === '1' ? { body: this.removePreview } : { status: 202, body: JOB('job-remove', 'component.remove') };
    if (is('POST', /^\/api\/engines\/[^/]+\/(selftest|probe-limits)$/)) return { status: 202, body: JOB('job-engine', path.endsWith('selftest') ? 'engine.selftest' : 'engine.probe_limits') };
    if (is('GET', /^\/api\/engines$/) && this.engines.length > 0) return { body: this.engines };
    if (is('GET', /^\/api\/engines\/[^/]+$/) && this.engines.length > 0) {
      const doc = this.engines.find((e) => e.id === path.split('/')[3]);
      return doc ? { body: doc } : fail(404, 'E_NOT_FOUND', 'There is no such engine.');
    }
    if (is('GET', /^\/api\/devices$/)) return { body: { devices: [], index_base: {}, cpu: { threads: 8, affinity: 8, suggested_gnina_cpu: 4 }, sampled_at: new Date().toISOString() } };
    return null;
  }
}
