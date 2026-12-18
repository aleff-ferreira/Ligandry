// The launch bar of NEW.REVIEW (UX_SPEC 4.6): its five states and the label that always names the consequence. The Plan says
// whether Start is possible (`can_start`) and how many molecules each engine will skip; the page only chooses the words. When the
// server sends the label itself (`start_label`) it is used as it is (L11); this builds the same label from the catalogue when it does not.
import type { Plan } from '../../../shared/api';
import { HOSTED, formatCount } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { durationText, openDecisions, problemsOf } from '../../../shared/plan';

export type LaunchState = 'ready' | 'ready_skips' | 'blocked' | 'computing' | 'stale' | 'starting';

export interface BlockReason {
  kind: 'decisions' | 'remainder' | 'engines' | 'engines_broken' | 'problems' | 'audit' | 'other';
  text: string;
  /** Where the link goes: an anchor on this page, or the step that fixes it. */
  to: string;
}

export interface Launch {
  state: LaunchState;
  label: string;
  reasons: BlockReason[];
}

export interface LaunchInput {
  plan: Plan;
  /** An edit is unsaved or the Plan is being computed again. */
  updating: boolean;
  /** A 409 `PLAN_STALE` arrived and its changes have not been acknowledged. */
  stale: boolean;
  starting: boolean;
  /** Staff starts immediately. The hosted gate can also be turned off by the installation. */
  direct?: boolean;
  placementReason?: string;
}

/** The engines in use that will skip molecules, with how many (`3 will be skipped for AutoDock-GPU`). */
export function skipsOf(plan: Plan): { id: string; name: string; skipped: number }[] {
  return (plan.engines ?? []).filter((e) => e.use !== false && (e.counts?.skipped ?? 0) > 0).map((e) => ({ id: e.id, name: e.name ?? e.id, skipped: e.counts.skipped }));
}

/** A sampled audit leaves the molecules not yet checked to a policy: unanswered until the radio or a named Policy answers it (4.6). */
export function remainderOpen(plan: Plan): boolean {
  const audit = plan.flexibility?.audit;
  return Boolean(audit && audit.status === 'sampled' && !audit.remaining_policy);
}

export function blockReasons(plan: Plan): BlockReason[] {
  const out: BlockReason[] = [];
  const decisions = openDecisions(plan).filter((d) => d.kind !== 'over_limit_remainder');
  if (decisions.length > 0) out.push({ kind: 'decisions', text: copy('plan.launch.blocked_decisions', { count: decisions.length, n: formatCount(decisions.length) }), to: '#decisions' });
  if (remainderOpen(plan)) out.push({ kind: 'remainder', text: copy('plan.launch.blocked_remainder'), to: '#remainder' });
  const missing = (plan.engines ?? []).filter((e) => e.use !== false && e.status === 'not_installed');
  if (missing.length > 0) out.push({ kind: 'engines', text: copy('plan.launch.blocked_engines', { count: missing.length, n: formatCount(missing.length) }), to: '/screens/new/engines' });
  const broken = (plan.engines ?? []).filter((e) => e.use !== false && (e.status === 'unhealthy' || e.status === 'blocked'));
  if (broken.length > 0) out.push({ kind: 'engines_broken', text: copy('plan.launch.blocked_engines_broken', { count: broken.length, n: formatCount(broken.length) }), to: '/screens/new/engines' });
  const problems = problemsOf(plan);
  if (problems.length > 0) out.push({ kind: 'problems', text: copy('plan.launch.blocked_problems', { count: problems.length, n: formatCount(problems.length) }), to: '#problems' });
  const audit = plan.flexibility?.audit;
  if (audit && (audit.status === 'pending' || audit.status === 'running')) out.push({ kind: 'audit', text: copy('plan.launch.blocked_audit'), to: '#audit' });
  if (out.length === 0 && !plan.can_start) out.push({ kind: 'other', text: copy('plan.launch.blocked_other'), to: '#readiness' });
  return out;
}

/** `1,198 molecules · 2 engines · about 3 h 50 min`: the duration only where the Plan gave an evidence chip for it. */
function readyParts(plan: Plan): string {
  const molecules = plan.molecules?.selected ?? 0;
  const engines = (plan.engines ?? []).filter((e) => e.use !== false).length;
  const parts = [copy('plan.launch.molecules', { count: molecules, n: formatCount(molecules) }), copy('plan.launch.engines', { count: engines, n: formatCount(engines) })];
  const seconds = plan.estimates?.seconds;
  if (seconds && plan.estimates?.evidence) parts.push(copy('plan.launch.about', { duration: durationText(seconds) }));
  return parts.join(' · ');
}

/** `Start screening 1,198 molecules · 2 engines · about 3 h 50 min`; on the hosted workstation the button says what it does, `Submit for approval`. */
function readyLabel(plan: Plan, held: boolean): string {
  return held ? copy('plan.launch.submit', { parts: readyParts(plan) }) : copy('plan.launch.ready', { parts: readyParts(plan) });
}

function skipsLabel(plan: Plan, skips: ReturnType<typeof skipsOf>): string {
  const molecules = plan.molecules?.selected ?? 0;
  const head = copy('plan.launch.molecules', { count: molecules, n: formatCount(molecules) });
  const [first] = skips;
  if (skips.length === 1 && first) return copy('plan.launch.skips', { molecules: head, n: formatCount(first.skipped), engine: first.name });
  return copy('plan.launch.skips_many', { molecules: head, list: skips.map((s) => `${formatCount(s.skipped)} ${copy('plan.launch.for_engine', { engine: s.name })}`).join(', ') });
}

export function buildLaunch({ plan, updating, stale, starting, direct = false, placementReason }: LaunchInput): Launch {
  if (starting) return { state: 'starting', label: copy('plan.launch.starting'), reasons: [] };
  if (stale) return { state: 'stale', label: copy('plan.start.stale'), reasons: [] };
  if (updating) return { state: 'computing', label: copy('plan.start.computing'), reasons: [] };
  const fromServer = plan.start_label?.trim();
  if (!plan.can_start) {
    const reasons = blockReasons(plan);
    return { state: 'blocked', label: fromServer || copy('plan.launch.blocked', { parts: reasons.map((r) => r.text).join(', ') }), reasons };
  }
  if (placementReason) return { state: 'blocked', label: copy('plan.launch.blocked', { parts: placementReason }), reasons: [{ kind: 'other', text: placementReason, to: '#compute-placement' }] };
  const held = HOSTED && !direct;
  const skips = skipsOf(plan);
  if (skips.length > 0) return { state: 'ready_skips', label: held ? readyLabel(plan, true) : fromServer || skipsLabel(plan, skips), reasons: [] };
  return { state: 'ready', label: held ? readyLabel(plan, true) : fromServer || readyLabel(plan, false), reasons: [] };
}
