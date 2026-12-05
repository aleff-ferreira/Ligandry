// Stream events (UX_SPEC 10.6; API_CONTRACT 1.6 and 11): every event is parsed by a zod discriminated union on `type`;
// unknown types are ignored with a development warning (forward compatible). The TypeScript twins live in
// packages/api-client/events.d.ts. Payload fields follow the contract exactly; the envelope is lenient about the
// fields a lagging server may omit (epoch, ts, scope, v) because the client's protocol only needs `seq` and `type`.
// @copy-domains: none   (strings such as 'install.started' and 'plan.audit.ligand' here are event type names, not catalogue ids)
import { z } from '../lib';

const timestamp = z.string();
const nStr = z.string().nullable();
const nNum = z.number().nullable();
const strArr = z.array(z.string());
const looseObj = z.looseObject({});

export const envelope = z.object({
  seq: z.number().int(),
  epoch: z.number().int().optional(),
  ts: timestamp.optional(),
  scope: z.enum(['install', 'run', 'job', 'plan']).optional(),
  v: z.literal(2).optional(),
});

/** Documents that travel whole inside an event; validated as objects, typed through the generated schema. */
const doc = looseObj;
const nDoc = looseObj.nullable();
const figure = z.looseObject({ state: z.string(), value: nNum.optional(), basis: z.string() });
const fix = z.looseObject({ id: z.string(), label: z.string(), kind: z.string() });
const ligandryError = z.looseObject({ code: z.string(), severity: z.string(), title: z.string() });
const smokeTest = z.looseObject({ id: z.string(), title: z.string(), status: z.enum(['ok', 'failed', 'not_run']) });
const notice = z.looseObject({ id: z.string(), code: z.string(), severity: z.string(), title: z.string() });
const decision = z.looseObject({ id: z.string(), kind: z.string(), question: z.string(), options: z.array(looseObj) });
const range = z.object({ low: z.number(), high: z.number() });
const funnel = z.object({
  input: z.number(),
  prepared: z.number(),
  prep_failed: z.number(),
  docked: z.number(),
  failed: z.number(),
  skipped: z.number(),
  not_attempted: z.number(),
});
const phase = z.enum(['resolving', 'downloading', 'verifying', 'extracting', 'linking', 'cloning', 'compiling', 'testing', 'writing']);
const evidence = z.enum(['measured_here', 'your_history', 'engine_docs', 'estimate', 'unverified']);
const invalid = z.enum(['ENGINE_DISAGREES', 'FROZEN_MOVED', 'POSE_OUTSIDE_BOX']).nullable();

// ---- 11.1 install scope ------------------------------------------------------------------------------------------------------
const install = envelope.extend({ install_id: z.string() });
const installEvents = [
  install.extend({ type: z.literal('install.plan'), plan: doc }),
  install.extend({ type: z.literal('install.started'), selected: strArr, dry_run: z.boolean(), prefix: z.string(), plan_hash: z.string(), source: z.enum(['browser', 'terminal']), pid: z.number() }),
  install.extend({ type: z.literal('component.started'), component: z.string(), index: z.number(), count: z.number(), title: z.string() }),
  install.extend({
    type: z.literal('step.started'),
    component: z.string(),
    step: z.number(),
    count: z.number(),
    step_type: z.string(),
    title: z.string(),
    why: z.string(),
    command: strArr.nullable(),
    phases: z.array(phase),
    indeterminate: z.boolean(),
    est_seconds: range.nullable(),
    evidence,
  }),
  install.extend({ type: z.literal('step.skipped'), component: z.string(), step: z.number(), reason: z.string(), token: nStr }),
  install.extend({
    type: z.literal('step.progress'),
    component: z.string(),
    step: z.number(),
    phase,
    bytes_done: nNum,
    bytes_total: nNum,
    items_done: nNum,
    items_total: nNum,
    rate_bps: nNum,
    eta_s: nNum,
    indeterminate: z.boolean(),
    elapsed_s: z.number(),
    lines: z.number(),
    last_line: nStr,
    fraction: nNum,
  }),
  install.extend({ type: z.literal('step.log'), component: z.string(), step: z.number(), stream: z.enum(['stdout', 'stderr']), lines: strArr, offset: z.number() }),
  install.extend({ type: z.literal('step.retrying'), component: z.string(), step: z.number(), attempt: z.number(), max_attempts: z.number(), delay_s: z.number(), error: ligandryError }),
  install.extend({ type: z.literal('step.stalled'), component: z.string(), step: z.number(), since_s: z.number(), attempt: z.number(), next_retry_s: z.number() }),
  install.extend({
    type: z.literal('step.finished'),
    component: z.string(),
    step: z.number(),
    status: z.enum(['ok', 'failed', 'cancelled', 'skipped']),
    duration_s: z.number(),
    bytes_transferred: nNum,
    sha256: nStr,
  }),
  install.extend({ type: z.literal('component.verifying'), component: z.string(), test: z.string(), title: z.string() }),
  install.extend({
    type: z.literal('component.finished'),
    component: z.string(),
    status: z.enum(['installed', 'installed_not_working', 'failed', 'rolled_back', 'skipped', 'cancelled', 'not_attempted']),
    version: nStr,
    sha256: nStr,
    smoke_test: smokeTest.nullable(),
    error: ligandryError.nullable(),
    duration_s: z.number(),
    waiting_for: nStr,
  }),
  install.extend({ type: z.literal('rollback.started'), component: z.string(), removes: strArr, keeps: strArr }),
  install.extend({ type: z.literal('rollback.finished'), component: z.string(), removed: strArr, kept: strArr }),
  install.extend({ type: z.literal('needs_input'), component: nStr, checks: strArr, system_step: doc }),
  install.extend({ type: z.literal('install.paused'), at: z.object({ component: z.string(), step: z.number() }) }),
  install.extend({ type: z.literal('install.resumed') }),
  install.extend({ type: z.literal('install.progress'), fraction: nNum, indeterminate: z.boolean(), eta_s: nNum, label: z.string(), can_run_example: z.boolean() }),
  install.extend({ type: z.literal('error'), component: nStr, step: nNum, error: ligandryError, raw_tail: strArr }),
  install.extend({
    type: z.literal('install.finished'),
    status: z.enum(['success', 'partial', 'failed', 'cancelled']),
    installed: strArr,
    failed: strArr,
    skipped: strArr,
    not_attempted: strArr,
    next: z.array(fix),
    duration_s: z.number(),
    log_path: z.string(),
    lock_path: z.string(),
  }),
] as const;

// ---- 11.2 run scope -------------------------------------------------------------------------------------------------------------
const run = envelope.extend({ run_id: z.string() });
const runEvents = [
  run.extend({ type: z.literal('run.started'), plan_id: nStr, engines: strArr, total: z.number(), expected: z.record(z.string(), z.number()), epoch_reason: z.enum(['start', 'restart', 'retry']) }),
  run.extend({
    type: z.literal('run.stage'),
    stage: z.enum(['prep', 'engine', 'rank', 'finished', 'controls_first']),
    state: z.enum(['running', 'done', 'failed', 'skipped']),
    engine: nStr,
    counts: funnel.extend({ done: z.number(), total: z.number() }).partial(),
    controls_passed: z.boolean().nullable().optional(),
    failed_controls: strArr.optional(),
    roc_auc: nNum.optional(),
  }),
  run.extend({ type: z.literal('prep.started'), ligands: z.number(), receptor: z.boolean(), maps: z.enum(['build', 'cached', 'none']) }),
  run.extend({
    type: z.literal('prep.ligand'),
    name: z.string(),
    safe_name: z.string(),
    ok: z.boolean(),
    free_bonds: nNum,
    flags: strArr,
    seconds: z.number(),
    error: nStr,
    source: z.string(),
    chunk: z.number(),
  }),
  run.extend({ type: z.literal('prep.receptor'), status: z.enum(['done', 'failed']), hydrogens: z.enum(['kept', 'added']), seconds: z.number(), sha256: nStr, error: nStr }),
  run.extend({ type: z.literal('prep.maps'), status: z.enum(['cached', 'built', 'failed']), key: nStr, seconds: z.number(), bytes: nNum, error: nStr }),
  run.extend({
    type: z.literal('prep.finished'),
    ligand_errors: z.number(),
    engine_errors: z.record(z.string(), z.string()),
    by_reason: z.array(z.object({ code: z.string(), count: z.number() })),
    flagged: z.number(),
    rigid_bodies: z.number(),
    seconds: z.number(),
  }),
  run.extend({ type: z.literal('engine.started'), engine: z.string(), total: z.number(), pending: z.number(), batches: nNum, version: nStr, device: nStr, seeds: z.array(z.number()) }),
  run.extend({
    type: z.literal('engine.progress'),
    engine: z.string(),
    done: z.number(),
    total: z.number(),
    failed: z.number(),
    skipped: z.number(),
    batch: z.object({ index: z.number(), count: z.number(), started_at: timestamp }).nullable(),
    rate_per_s: nNum,
    eta_s: nNum,
    source: z.enum(['engine_log', 'batch', 'per_ligand']),
  }),
  run.extend({
    type: z.literal('result'),
    engine: z.string(),
    ligand: z.string(),
    status: z.enum(['done', 'failed', 'skipped']),
    score: nNum,
    score_figure: figure,
    error: nStr,
    code: nStr,
    flex: z.object({ free_bonds: nNum, engine_confirmed: nNum, basis: z.enum(['engine', 'estimated', 'n/a']) }).nullable(),
    invalid,
  }),
  run.extend({ type: z.literal('notice'), notice }),
  run.extend({ type: z.literal('log.batch'), engine: z.string(), ligand: nStr, stream: z.enum(['stdout', 'stderr', 'prep']), offset: z.number(), lines: strArr }),
  run.extend({ type: z.literal('decision.opened'), decision }),
  run.extend({ type: z.literal('decision.answered'), decision_id: z.string(), option: z.string() }),
  run.extend({
    type: z.literal('run.pausing'),
    reason: z.enum(['user', 'decision']),
    waiting_for: z.object({ engine: z.string(), batch: nNum, ligand: nStr }),
    eta_s: nNum,
  }),
  run.extend({ type: z.literal('run.paused') }),
  run.extend({ type: z.literal('run.resumed') }),
  run.extend({ type: z.literal('run.stopping'), discarding: z.object({ engine: z.string(), batch: nNum, ligands: z.number() }).nullable(), keep_partial: z.boolean() }),
  run.extend({
    type: z.literal('engine.finished'),
    engine: z.string(),
    status: z.enum(['done', 'stopped', 'not_installed', 'prep_failed', 'unhealthy', 'skipped']),
    message: nStr,
    seconds: z.number(),
    counts: z.object({ done: z.number(), failed: z.number(), skipped: z.number() }),
  }),
  run.extend({ type: z.literal('run.finished'), status: z.enum(['done', 'failed', 'stopped']), counts: funnel, error: nStr, record_hash: nStr, summary: z.string() }),
] as const;

// ---- 11.3 job scope (also /api/plan/{id}/events) ------------------------------------------------------------------------------------
const job = envelope.extend({ job_id: z.string(), kind: z.string() });
const jobEvents = [
  job.extend({ type: z.literal('job.started'), started_at: timestamp, cancellable: z.boolean() }),
  job.extend({ type: z.literal('job.progress'), phase: nStr, done: nNum, total: nNum, indeterminate: z.boolean(), elapsed_s: z.number(), eta_s: nNum, label: z.string() }),
  job.extend({ type: z.literal('job.log'), lines: strArr, offset: z.number() }),
  job.extend({ type: z.literal('job.finished'), status: z.enum(['finished', 'failed', 'cancelled']), result_ref: nDoc, error: ligandryError.nullable(), duration_s: z.number() }),
  job.extend({ type: z.literal('plan.audit.started'), plan_id: z.string(), of: z.number(), method: z.enum(['full', 'stratified_sample']), seed: nNum }),
  job.extend({
    type: z.literal('plan.audit.ligand'),
    plan_id: z.string(),
    name: z.string(),
    ok: z.boolean(),
    free_bonds: nNum,
    flags: strArr,
    prep_seconds: z.number(),
    error: nStr,
    decisions_opened: strArr,
  }),
  job.extend({
    type: z.literal('plan.audit.finished'),
    plan_id: z.string(),
    audited: z.number(),
    of: z.number(),
    flags_by_code: z.record(z.string(), z.number()),
    decisions_opened: z.number(),
    can_start: z.boolean(),
    seconds: z.number(),
  }),
  job.extend({ type: z.literal('library.ingest.progress'), library_id: z.string(), read: z.number(), valid: z.number(), problems: z.number(), duplicates: z.number(), salts: z.number(), file: nStr }),
  job.extend({
    type: z.literal('doctor.step'),
    id: z.string(),
    group: z.enum(['computer', 'gpu', 'engine', 'prep', 'record', 'test_screen']),
    status: z.enum(['ok', 'note', 'fix', 'blocked']),
    title: z.string(),
    detail: z.string(),
    fixes: z.array(fix),
  }),
  job.extend({ type: z.literal('export.file'), path: z.string(), bytes: z.number(), count: nNum }),
  job.extend({ type: z.literal('selftest.result'), engine: z.string(), smoke_test: smokeTest, limits: nDoc }),
] as const;

const controlEvents = [envelope.extend({ type: z.literal('reset'), as_of: z.number() }), envelope.extend({ type: z.literal('end') })] as const;

export const streamEvent = z.discriminatedUnion('type', [...installEvents, ...runEvents, ...jobEvents, ...controlEvents]);
export type StreamEvent = z.infer<typeof streamEvent>;
export type InstallEvent = z.infer<(typeof installEvents)[number]>;
export type RunEvent = z.infer<(typeof runEvents)[number]>;
export type JobEvent = z.infer<(typeof jobEvents)[number]>;
export type ControlEvent = z.infer<(typeof controlEvents)[number]>;
export type StreamEventType = StreamEvent['type'];

/** The events that end a stream (contract 1.6): the server closes the response and the client never reconnects. */
export const TERMINAL_EVENTS: ReadonlySet<string> = new Set(['run.finished', 'install.finished', 'job.finished', 'plan.audit.finished', 'end']);
/** Events coalesced to at most 4 per second (9.2, 10.6). */
export const PROGRESS_EVENTS: ReadonlySet<string> = new Set(['engine.progress', 'step.progress', 'job.progress', 'install.progress']);
/** Events whose lines go to the log ring, never to the event queue consumers one by one. */
export const LOG_EVENTS: ReadonlySet<string> = new Set(['log.batch', 'step.log', 'job.log']);

export function parseEvent(raw: unknown): StreamEvent | null {
  const parsed = streamEvent.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (import.meta.env.DEV) {
    const type = typeof raw === 'object' && raw !== null ? (raw as { type?: unknown }).type : undefined;
    console.warn('[sse] ignored an event this version does not know:', type, parsed.error.issues[0]?.message);
  }
  return null;
}

/** The `id:` field of a v2 frame is `<epoch>.<seq>`; v1 frames carry an integer. */
export function parseEventId(id: string | null | undefined): { epoch: number | null; seq: number } | null {
  if (!id) return null;
  const m = id.match(/^(?:(\d+)\.)?(\d+)$/);
  if (!m) return null;
  return { epoch: m[1] !== undefined ? Number(m[1]) : null, seq: Number(m[2]) };
}
