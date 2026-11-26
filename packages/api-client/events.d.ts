// Hand-written TypeScript twins of docs/API_CONTRACT.md section 11 (event streams). The runtime validators that
// mirror these types live in apps/web/src/shared/api/events.ts (zod). Owner: W9. Do not import from the server.
import type { components } from './schema';

type S = components['schemas'];
export type Timestamp = string;
export type Id = string;

/** 1.6 / 11: the envelope every v2 event carries. */
export interface Envelope {
  seq: number;
  epoch: number;
  ts: Timestamp;
  scope: 'install' | 'run' | 'job' | 'plan';
  v: 2;
  type: string;
}

// ---- 11.1 install scope ---------------------------------------------------------------------------------------------------
interface InstallBase extends Envelope {
  scope: 'install';
  install_id: Id;
}
export type InstallEvent =
  | (InstallBase & { type: 'install.plan'; plan: S['InstallPlan'] })
  | (InstallBase & { type: 'install.started'; selected: string[]; dry_run: boolean; prefix: string; plan_hash: string; source: 'browser' | 'terminal'; pid: number })
  | (InstallBase & { type: 'component.started'; component: string; index: number; count: number; title: string })
  | (InstallBase & {
      type: 'step.started';
      component: string;
      step: number;
      count: number;
      step_type: S['InstallPlanStep']['type'];
      title: string;
      why: string;
      command: string[] | null;
      phases: S['Phase'][];
      indeterminate: boolean;
      est_seconds: S['Range'] | null;
      evidence: S['Evidence'];
    })
  | (InstallBase & { type: 'step.skipped'; component: string; step: number; reason: string; token: string | null })
  | (InstallBase & {
      type: 'step.progress';
      component: string;
      step: number;
      phase: S['Phase'];
      bytes_done: number | null;
      bytes_total: number | null;
      items_done: number | null;
      items_total: number | null;
      rate_bps: number | null;
      eta_s: number | null;
      indeterminate: boolean;
      elapsed_s: number;
      lines: number;
      last_line: string | null;
      fraction: number | null;
    })
  | (InstallBase & { type: 'step.log'; component: string; step: number; stream: 'stdout' | 'stderr'; lines: string[]; offset: number })
  | (InstallBase & { type: 'step.retrying'; component: string; step: number; attempt: number; max_attempts: number; delay_s: number; error: S['LigandryError'] })
  | (InstallBase & { type: 'step.stalled'; component: string; step: number; since_s: number; attempt: number; next_retry_s: number })
  | (InstallBase & { type: 'step.finished'; component: string; step: number; status: 'ok' | 'failed' | 'cancelled' | 'skipped'; duration_s: number; bytes_transferred: number | null; sha256: string | null })
  | (InstallBase & { type: 'component.verifying'; component: string; test: string; title: string })
  | (InstallBase & {
      type: 'component.finished';
      component: string;
      status: 'installed' | 'installed_not_working' | 'failed' | 'rolled_back' | 'skipped' | 'cancelled' | 'not_attempted';
      version: string | null;
      sha256: string | null;
      smoke_test: S['SmokeTest'] | null;
      error: S['LigandryError'] | null;
      duration_s: number;
      waiting_for: string | null;
    })
  | (InstallBase & { type: 'rollback.started'; component: string; removes: string[]; keeps: string[] })
  | (InstallBase & { type: 'rollback.finished'; component: string; removed: string[]; kept: string[] })
  | (InstallBase & { type: 'needs_input'; component: string | null; checks: string[]; system_step: S['SystemStep'] })
  | (InstallBase & { type: 'install.paused'; at: { component: string; step: number } })
  | (InstallBase & { type: 'install.resumed' })
  | (InstallBase & { type: 'install.progress'; fraction: number | null; indeterminate: boolean; eta_s: number | null; label: string; can_run_example: boolean })
  | (InstallBase & { type: 'error'; component: string | null; step: number | null; error: S['LigandryError']; raw_tail: string[] })
  | (InstallBase & {
      type: 'install.finished';
      status: 'success' | 'partial' | 'failed' | 'cancelled';
      installed: string[];
      failed: string[];
      skipped: string[];
      not_attempted: string[];
      next: S['Fix'][];
      duration_s: number;
      log_path: string;
      lock_path: string;
    });

// ---- 11.2 run scope ------------------------------------------------------------------------------------------------------
interface RunBase extends Envelope {
  scope: 'run';
  run_id: Id;
}
export type RunEvent =
  | (RunBase & { type: 'run.started'; plan_id: Id | null; engines: string[]; total: number; expected: Record<string, number>; epoch_reason: 'start' | 'restart' | 'retry' })
  | (RunBase & {
      type: 'run.stage';
      stage: 'prep' | 'engine' | 'rank' | 'finished' | 'controls_first';
      state: 'running' | 'done' | 'failed' | 'skipped';
      engine: string | null;
      counts: Partial<S['Funnel6']> & { done?: number; total?: number };
      controls_passed?: boolean | null;
      failed_controls?: string[];
      roc_auc?: number | null;
    })
  | (RunBase & { type: 'prep.started'; ligands: number; receptor: boolean; maps: 'build' | 'cached' | 'none' })
  | (RunBase & {
      type: 'prep.ligand';
      name: string;
      safe_name: string;
      ok: boolean;
      free_bonds: number | null;
      flags: S['AuditFlagCode'][];
      seconds: number;
      error: string | null;
      source: S['AuditSourceKind'];
      chunk: number;
    })
  | (RunBase & { type: 'prep.receptor'; status: 'done' | 'failed'; hydrogens: 'kept' | 'added'; seconds: number; sha256: string | null; error: string | null })
  | (RunBase & { type: 'prep.maps'; status: 'cached' | 'built' | 'failed'; key: string | null; seconds: number; bytes: number | null; error: string | null })
  | (RunBase & {
      type: 'prep.finished';
      ligand_errors: number;
      engine_errors: Record<string, string>;
      by_reason: { code: string; count: number }[];
      flagged: number;
      rigid_bodies: number;
      seconds: number;
    })
  | (RunBase & { type: 'engine.started'; engine: string; total: number; pending: number; batches: number | null; version: string | null; device: string | null; seeds: number[] })
  | (RunBase & {
      type: 'engine.progress';
      engine: string;
      done: number;
      total: number;
      failed: number;
      skipped: number;
      batch: { index: number; count: number; started_at: Timestamp } | null;
      rate_per_s: number | null;
      eta_s: number | null;
      source: 'engine_log' | 'batch' | 'per_ligand';
    })
  | (RunBase & {
      type: 'result';
      engine: string;
      ligand: string;
      status: 'done' | 'failed' | 'skipped';
      score: number | null;
      score_figure: S['Figure'];
      error: string | null;
      code: string | null;
      flex: { free_bonds: number | null; engine_confirmed: number | null; basis: 'engine' | 'estimated' | 'n/a' } | null;
      invalid: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null;
    })
  | (RunBase & { type: 'notice'; notice: S['Notice'] })
  | (RunBase & { type: 'log.batch'; engine: string; ligand: string | null; stream: 'stdout' | 'stderr' | 'prep'; offset: number; lines: string[] })
  | (RunBase & { type: 'decision.opened'; decision: S['Decision'] })
  | (RunBase & { type: 'decision.answered'; decision_id: string; option: string })
  | (RunBase & { type: 'run.pausing'; reason: 'user' | 'decision'; waiting_for: { engine: string; batch: number | null; ligand: string | null }; eta_s: number | null })
  | (RunBase & { type: 'run.paused' })
  | (RunBase & { type: 'run.resumed' })
  | (RunBase & { type: 'run.stopping'; discarding: { engine: string; batch: number | null; ligands: number } | null; keep_partial: boolean })
  | (RunBase & {
      type: 'engine.finished';
      engine: string;
      status: 'done' | 'stopped' | 'not_installed' | 'prep_failed' | 'unhealthy' | 'skipped';
      message: string | null;
      seconds: number;
      counts: { done: number; failed: number; skipped: number };
    })
  | (RunBase & { type: 'run.finished'; status: 'done' | 'failed' | 'stopped'; counts: S['Funnel6']; error: string | null; record_hash: string | null; summary: string });

// ---- 11.3 job scope (also /api/plan/{id}/events) -------------------------------------------------------------------------
interface JobBase extends Envelope {
  scope: 'job' | 'plan';
  job_id: Id;
  kind: S['JobKind'];
}
export type JobEvent =
  | (JobBase & { type: 'job.started'; started_at: Timestamp; cancellable: boolean })
  | (JobBase & { type: 'job.progress'; phase: string | null; done: number | null; total: number | null; indeterminate: boolean; elapsed_s: number; eta_s: number | null; label: string })
  | (JobBase & { type: 'job.log'; lines: string[]; offset: number })
  | (JobBase & { type: 'job.finished'; status: 'finished' | 'failed' | 'cancelled'; result_ref: S['Subject'] | null; error: S['LigandryError'] | null; duration_s: number })
  | (JobBase & { type: 'plan.audit.started'; plan_id: Id; of: number; method: 'full' | 'stratified_sample'; seed: number | null })
  | (JobBase & {
      type: 'plan.audit.ligand';
      plan_id: Id;
      name: string;
      ok: boolean;
      free_bonds: number | null;
      flags: S['AuditFlagCode'][];
      prep_seconds: number;
      error: string | null;
      decisions_opened: string[];
    })
  | (JobBase & {
      type: 'plan.audit.finished';
      plan_id: Id;
      audited: number;
      of: number;
      flags_by_code: Partial<Record<S['AuditFlagCode'], number>>;
      decisions_opened: number;
      can_start: boolean;
      seconds: number;
    })
  | (JobBase & { type: 'library.ingest.progress'; library_id: Id; read: number; valid: number; problems: number; duplicates: number; salts: number; file: string | null })
  | (JobBase & { type: 'doctor.step'; id: string; group: 'computer' | 'gpu' | 'engine' | 'prep' | 'record' | 'test_screen'; status: 'ok' | 'note' | 'fix' | 'blocked'; title: string; detail: string; fixes: S['Fix'][] })
  | (JobBase & { type: 'export.file'; path: string; bytes: number; count: number | null })
  | (JobBase & { type: 'selftest.result'; engine: string; smoke_test: S['SmokeTest']; limits: S['Limits'] | null });

// ---- any scope -----------------------------------------------------------------------------------------------------------
export type ControlEvent = (Envelope & { type: 'reset'; as_of: number }) | (Envelope & { type: 'end' });

export type StreamEvent = InstallEvent | RunEvent | JobEvent | ControlEvent;

/** Events after which the server closes the response; the client never reconnects (1.6). */
export type TerminalEventType = 'run.finished' | 'install.finished' | 'job.finished' | 'plan.audit.finished' | 'end';
