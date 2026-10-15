// Stream events (UX_SPEC 10.6, 11.3): every event is parsed by a zod discriminated union on `type`; unknown types are
// ignored with a development warning (forward compatible). The TypeScript twins live in packages/api-client/events.d.ts.
import { z } from 'zod';

export const envelope = z.object({
  seq: z.number().int(),
  epoch: z.number().int().optional(),
  ts: z.string().optional(),
  scope: z.string().optional(),
  v: z.literal(1).optional(),
});

const figureLite = z.object({ state: z.string(), value: z.number().optional(), basis: z.string().optional() }).passthrough();

const runEvents = [
  envelope.extend({ type: z.literal('run.started'), plan_id: z.string(), engines: z.array(z.string()), total: z.number(), expected: z.record(z.string(), z.number()) }),
  envelope.extend({ type: z.literal('run.stage'), stage: z.string(), state: z.string(), counts: z.record(z.string(), z.number()).optional() }),
  envelope.extend({ type: z.literal('prep.ligand'), name: z.string(), free_bonds: z.number().optional(), flags: z.array(z.string()), seconds: z.number().optional(), ok: z.boolean(), error: z.string().optional() }),
  envelope.extend({ type: z.literal('prep.finished'), by_reason: z.record(z.string(), z.number()) }),
  envelope.extend({ type: z.literal('engine.started'), engine: z.string() }),
  envelope.extend({ type: z.literal('engine.progress'), engine: z.string(), done: z.number(), total: z.number(), rate: z.number().optional(), eta_s: z.number().optional(), source: z.enum(['engine_log', 'batch']) }),
  envelope.extend({
    type: z.literal('result'),
    engine: z.string(),
    ligand: z.string(),
    status: z.string(),
    score: figureLite.optional(),
    error: z.string().optional(),
    flex: z.object({ free_bonds: z.number().optional(), engine_confirmed: z.number().optional() }).optional(),
  }),
  envelope.extend({ type: z.literal('notice'), id: z.string(), severity: z.string(), subject: z.string().optional(), text: z.string() }),
  envelope.extend({ type: z.literal('log.batch'), engine: z.string().optional(), ligand: z.string().optional(), offset: z.number(), lines: z.array(z.string()) }),
  envelope.extend({ type: z.literal('decision.opened'), decision_id: z.string() }),
  envelope.extend({ type: z.literal('run.pausing') }),
  envelope.extend({ type: z.literal('run.paused') }),
  envelope.extend({ type: z.literal('run.resumed') }),
  envelope.extend({ type: z.literal('run.stopping') }),
  envelope.extend({ type: z.literal('engine.finished'), engine: z.string(), status: z.string(), message: z.string().optional() }),
  envelope.extend({ type: z.literal('run.finished'), status: z.string(), counts: z.record(z.string(), z.number()).optional(), error: z.string().optional() }),
] as const;

const installEvents = [
  envelope.extend({ type: z.literal('install.plan'), plan_hash: z.string(), components: z.array(z.string()) }),
  envelope.extend({ type: z.literal('install.started'), install_id: z.string() }),
  envelope.extend({ type: z.literal('component.started'), component: z.string(), index: z.number().optional(), of: z.number().optional() }),
  envelope.extend({ type: z.literal('step.started'), component: z.string(), step: z.string(), title: z.string().optional() }),
  envelope.extend({ type: z.literal('step.skipped'), component: z.string(), step: z.string(), reason: z.string().optional() }),
  envelope.extend({
    type: z.literal('step.progress'),
    component: z.string(),
    step: z.string(),
    phase: z.string(),
    bytes_done: z.number().optional(),
    bytes_total: z.number().optional(),
    rate_bps: z.number().optional(),
    eta_s: z.number().optional(),
    items_done: z.number().optional(),
    indeterminate: z.boolean(),
    elapsed_s: z.number().optional(),
    lines: z.number().optional(),
    last_line: z.string().optional(),
  }),
  envelope.extend({ type: z.literal('step.log'), component: z.string(), stream: z.enum(['stdout', 'stderr']), lines: z.array(z.string()) }),
  envelope.extend({ type: z.literal('step.retrying'), component: z.string(), attempt: z.number(), of: z.number().optional(), delay: z.number(), error: z.string() }),
  envelope.extend({ type: z.literal('step.finished'), component: z.string(), step: z.string(), seconds: z.number().optional() }),
  envelope.extend({ type: z.literal('component.verifying'), component: z.string(), test: z.string().optional() }),
  envelope.extend({ type: z.literal('component.finished'), component: z.string(), status: z.string(), version: z.string().optional(), smoke_test: z.string().optional(), seconds: z.number().optional() }),
  envelope.extend({ type: z.literal('rollback.started'), component: z.string() }),
  envelope.extend({ type: z.literal('rollback.finished'), component: z.string(), removed: z.array(z.string()), kept: z.array(z.string()) }),
  envelope.extend({ type: z.literal('needs_input'), component: z.string(), checks: z.array(z.string()), commands: z.array(z.string()) }),
  envelope.extend({ type: z.literal('install.paused') }),
  envelope.extend({ type: z.literal('install.resumed') }),
  envelope.extend({ type: z.literal('error'), component: z.string().optional(), code: z.string(), message: z.string(), raw_tail: z.array(z.string()).optional(), fixes: z.array(z.object({ id: z.string(), label: z.string(), kind: z.string() }).passthrough()) }),
  envelope.extend({
    type: z.literal('install.finished'),
    status: z.enum(['success', 'partial', 'failed', 'cancelled']),
    installed: z.array(z.string()),
    failed: z.array(z.string()),
    skipped: z.array(z.string()),
    not_attempted: z.array(z.string()),
    next: z.array(z.string()),
  }),
] as const;

const jobEvents = [
  envelope.extend({ type: z.literal('job.progress'), phase: z.string(), done: z.number(), total: z.number() }),
  envelope.extend({ type: z.literal('plan.audit.ligand'), name: z.string(), free_bonds: z.number(), flags: z.array(z.string()), prep_seconds: z.number() }),
  envelope.extend({ type: z.literal('library.ingest.progress'), read: z.number(), valid: z.number(), problems: z.number(), duplicates: z.number() }),
  envelope.extend({ type: z.literal('doctor.step'), id: z.string(), status: z.string(), detail: z.string().optional() }),
  envelope.extend({ type: z.literal('doctor.finished'), status: z.string() }),
  envelope.extend({ type: z.literal('job.finished'), status: z.string(), result_ref: z.string().optional() }),
] as const;

const controlEvents = [envelope.extend({ type: z.literal('reset'), as_of: z.number() }), envelope.extend({ type: z.literal('end') })] as const;

export const streamEvent = z.discriminatedUnion('type', [...runEvents, ...installEvents, ...jobEvents, ...controlEvents]);
export type StreamEvent = z.infer<typeof streamEvent>;
export type RunEvent = z.infer<(typeof runEvents)[number]>;
export type InstallEvent = z.infer<(typeof installEvents)[number]>;
export type JobEvent = z.infer<(typeof jobEvents)[number]>;

/** The events that end a stream (10.6): never reconnect after one. */
export const TERMINAL_EVENTS = new Set(['run.finished', 'install.finished', 'doctor.finished', 'job.finished', 'end']);
/** Events coalesced to 4 Hz (9.2). */
export const PROGRESS_EVENTS = new Set(['engine.progress', 'step.progress', 'job.progress']);

export function parseEvent(raw: unknown): StreamEvent | null {
  const parsed = streamEvent.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (import.meta.env.DEV) {
    const type = typeof raw === 'object' && raw !== null ? (raw as { type?: unknown }).type : undefined;
    console.warn('[sse] ignored an event this version does not know:', type, parsed.error.issues[0]?.message);
  }
  return null;
}
