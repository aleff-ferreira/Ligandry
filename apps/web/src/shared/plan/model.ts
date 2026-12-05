// What the wizard knows about a Plan and a draft, as pure functions (UX_SPEC 4.0, 4.6, 2.8). Nothing here decides a
// scientific question: every status, count and label is read from what the server sent (L2, L11). The browser only
// chooses how to present it.
// @copy-domains: engines   (textOrCopy reads the ids of an engine's card; the Plan's notices and Decisions arrive as final text)
import { NEW_WIZARD_STEPS, type StepId, type WizardStepId } from '../../entities/plan';
import type { Decision, Draft, Notice, Plan, Schemas } from '../api';
import { hasCopy, copyCode, type Params } from '../messages';

export type SentenceToken = Schemas['SentenceToken'];
export type Readiness = Schemas['Readiness'];
export type PlanEngine = Schemas['PlanEngine'];
export type PlanFlexibility = Schemas['PlanFlexibility'];
export type EffectiveParam = Schemas['EffectiveParam'];
export type { StepId, WizardStepId };

/** The six steps of the journey plus the overview, in order (4.0). */
export const FRAME_STEPS: readonly WizardStepId[] = NEW_WIZARD_STEPS.map((s) => s.id);
/** The five steps a Plan reports a readiness line for. */
export const READINESS_STEPS: readonly StepId[] = ['target', 'pocket', 'molecules', 'engines', 'flexibility'];

export function stepHref(step: WizardStepId): string {
  return NEW_WIZARD_STEPS.find((s) => s.id === step)?.href ?? '/screens/new';
}

/** The step before or after this one; `null` at either end. */
export function neighbour(step: WizardStepId, delta: 1 | -1): WizardStepId | null {
  const index = FRAME_STEPS.indexOf(step);
  return FRAME_STEPS[index + delta] ?? null;
}

/** The screen ids of A.4, which the shell tests and the page matrix look for. */
export const SCREEN_ID: Record<WizardStepId, string> = {
  overview: 'NEW.OVERVIEW',
  target: 'NEW.TARGET',
  pocket: 'NEW.POCKET',
  molecules: 'NEW.MOLECULES',
  engines: 'NEW.ENGINES',
  flexibility: 'NEW.FLEX',
  review: 'NEW.REVIEW',
};

// ---- text ------------------------------------------------------------------------------------------------------------------------

/** A sentence that ends in a full stop, whether or not the text it was made from did. */
export const asSentence = (text: string): string => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

export const sentenceText = (tokens: readonly SentenceToken[] | undefined | null): string => (tokens ?? []).map((t) => t.text).join('');

/**
 * Some servers send the text of an engine card, a rule or a preset; some send the catalogue id of that text. Both render
 * through the one catalogue (9.4): a value that is a catalogue id is looked up, anything else is the sentence itself.
 */
export function textOrCopy(value: string | null | undefined, params?: Params): string {
  if (!value) return '';
  if (!hasCopy(value)) return value;
  const parts = value.split('.');
  return copyCode(parts[0] ?? '', parts.slice(1, -1).join('.'), parts[parts.length - 1] ?? '', params);
}

// ---- decisions, blockers, heads-ups ------------------------------------------------------------------------------------------------

/** A Decision that blocks Start until someone answers it (L5). An answered one, by a person or by a Policy, is not open. */
export const isOpen = (decision: Decision): boolean => decision.required && !decision.answered_by;

export const openDecisions = (plan: Plan | null | undefined): Decision[] => (plan?.decisions ?? []).filter(isOpen);
export const answeredDecisions = (plan: Plan | null | undefined): Decision[] => (plan?.decisions ?? []).filter((d) => d.answered_by);

/** Everything that stops Start and is not a Decision: blockers, failures and values that must not be trusted. */
export function problemsOf(plan: Plan | null | undefined): Notice[] {
  if (!plan) return [];
  const seen = new Set<string>();
  const out: Notice[] = [];
  for (const notice of [...(plan.blockers ?? []), ...(plan.notices ?? []).filter((n) => n.severity === 'blocker' || n.severity === 'failure' || n.severity === 'invalid')]) {
    if (seen.has(notice.id)) continue;
    seen.add(notice.id);
    out.push(notice);
  }
  return out;
}

export const headsUpsOf = (plan: Plan | null | undefined): Notice[] => (plan?.notices ?? []).filter((n) => n.severity === 'heads_up');
export const infosOf = (plan: Plan | null | undefined): Notice[] => (plan?.notices ?? []).filter((n) => n.severity === 'info');

/** The count the Needs-you button carries: open Decisions plus blockers. Without a Plan, the draft's own count. */
export function needsYouCount(plan: Plan | null | undefined, draft: Pick<Draft, 'needs_you'> | null | undefined): number {
  if (plan) return openDecisions(plan).length + problemsOf(plan).length;
  return draft?.needs_you ?? 0;
}

export interface NoticeGroup {
  key: string;
  title: string;
  notices: Notice[];
}

/** Heads-ups grouped by cause (4.6): the server's `group`, else the notice's own code. Order of first appearance. */
export function groupNotices(notices: readonly Notice[]): NoticeGroup[] {
  const groups = new Map<string, NoticeGroup>();
  for (const notice of notices) {
    const key = notice.group ?? notice.code;
    const group = groups.get(key);
    if (group) group.notices.push(notice);
    else groups.set(key, { key, title: notice.title, notices: [notice] });
  }
  return [...groups.values()];
}

// ---- steps -------------------------------------------------------------------------------------------------------------------------

/** Not started, Ready, Needs you, Done; `locked` only when a prerequisite is physically missing, and then with its reason (4.0). */
export type StepStatus = 'not_started' | 'ready' | 'needs_you' | 'done' | 'locked';

export interface StepState {
  status: StepStatus;
  /** The server's one-line readiness text (`Target: tr.pdb, chains A and B`), or null before a Plan exists. */
  text: string | null;
  /** Why a step is `locked`. */
  reason: string | null;
}

/**
 * The status of every step from the Plan's readiness lines and open Decisions. `ok` is Done, `note` is Ready (valid, with
 * a note worth reading), `missing` is Not started, and `needs_you` or `blocked` is Needs you.
 */
export function stepStates(plan: Plan | null | undefined): Record<StepId | 'review', StepState> {
  const open = openDecisions(plan);
  const states = {} as Record<StepId | 'review', StepState>;
  let missingBefore = false;
  for (const step of READINESS_STEPS) {
    const readiness = plan?.readiness?.[step];
    const hasOpen = open.some((d) => d.step === step);
    let status: StepStatus;
    let reason: string | null = null;
    if (!readiness) status = hasOpen ? 'needs_you' : 'not_started';
    else if (readiness.status === 'blocked' && missingBefore) {
      status = 'locked';
      reason = readiness.text;
    } else if (hasOpen || readiness.status === 'needs_you' || readiness.status === 'blocked') status = 'needs_you';
    else if (readiness.status === 'missing') status = 'not_started';
    else if (readiness.status === 'note') status = 'ready';
    else status = 'done';
    if (status === 'not_started' && readiness?.status === 'missing') missingBefore = true;
    states[step] = { status, text: readiness?.text ?? null, reason };
  }
  let review: StepStatus = 'not_started';
  if (plan) {
    if (plan.can_start) review = 'ready';
    else if (open.length > 0 || problemsOf(plan).length > 0) review = 'needs_you';
  }
  states.review = { status: review, text: null, reason: null };
  return states;
}

/** A step is complete enough to skip when nothing is missing or waiting; used by Guide me to find the first one that is not. */
export function firstIncompleteStep(plan: Plan | null | undefined): WizardStepId {
  const states = stepStates(plan);
  for (const step of READINESS_STEPS) {
    const { status } = states[step];
    if (status === 'not_started' || status === 'needs_you' || status === 'locked') return step;
  }
  return 'review';
}

// ---- field focus: a Sentence slot scrolls to and focuses its control (2.8) -------------------------------------------------------------

/** The attributes a page puts on the control (or its group) that a Sentence token or a notice points at. */
export function planField(step: StepId | 'review', field: string): { 'data-plan-field': string } {
  return { 'data-plan-field': `${step}:${field}` };
}

/** Scrolls to the control for a step and field and focuses it, or its first focusable part. Returns false when the page has no such control. */
export function focusPlanField(step: StepId | 'review', field: string): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.querySelector<HTMLElement>(`[data-plan-field="${step}:${field}"]`);
  if (!el) return false;
  const focusable = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const preferred = el.querySelector<HTMLElement>('[data-plan-focus]');
  const target = el.matches(focusable) ? el : ((preferred?.matches(focusable) ? preferred : preferred?.querySelector<HTMLElement>(focusable)) ?? el.querySelector<HTMLElement>(focusable) ?? el);
  if (target === el && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.scrollIntoView({ block: 'center', behavior: 'auto' });
  target.focus({ preventScroll: true });
  return true;
}

// ---- effective parameters ---------------------------------------------------------------------------------------------------------------

export interface EffectiveEntry {
  key: string;
  value: unknown;
  label: string;
  unit: string | null;
  level: EffectiveParam['level'] | null;
  provenance: EffectiveParam['provenance'] | null;
}

/**
 * The parameters in force for an engine, each with where its value came from (L4). The contract sends `{ value, provenance, label,
 * unit, level }` per parameter; a server that sends the bare value is read too, with nothing claimed about its origin.
 */
export function readEffectiveParams(engine: Pick<PlanEngine, 'effective_params'> | null | undefined): EffectiveEntry[] {
  return Object.entries(engine?.effective_params ?? {}).map(([key, raw]) => {
    const entry = raw as unknown;
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry) && 'value' in entry) {
      const e = entry as Partial<EffectiveParam>;
      return { key, value: e.value, label: e.label ?? key, unit: e.unit ?? null, level: e.level ?? null, provenance: e.provenance ?? null };
    }
    return { key, value: entry, label: key, unit: null, level: null, provenance: null };
  });
}
