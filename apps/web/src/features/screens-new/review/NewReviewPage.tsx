// NEW.REVIEW (UX_SPEC 4.6, route /screens/new/review, "Here is exactly what Ligandry will do"): one immutable Plan, rendered in
// the order the specification gives (Sentence, Before you start, Needs you and Heads-up, What will happen, What stays fixed, Cost,
// Reproducibility, Trust checks, the launch bar). Reviewed is executed: Start posts the plan's id, and the server answers 409 when a
// Decision is open or the plan went stale, which this page shows inline with the changes (AC-NEW.REVIEW-01, -02). Owner: W6.
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Notice } from '../../../shared/api';
import { ComputePlacement, SentForApproval, usePlacement } from '../../../shared/approval';
import { HOSTED, formatCount, formatHash, storageGet, storageSet, z } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import {
  DecisionInbox,
  Sentence,
  SoftLink,
  StepFrame,
  focusFirstDecision,
  needsYouCount,
  openDecisions,
  planField,
  problemsOf,
  headsUpsOf,
  stepHref,
  useDecisionActions,
  useEngineNames,
  useWizard,
} from '../../../shared/plan';
import { useFixRunner, usePrimaryAction, useShellSlots, type MarginNotes } from '../../../shared/shell';
import { Banner, Button, ErrorPanel, Skeleton, SplitButton, StatusPill, useToast } from '../../../shared/ui';
import { TRIAL_MOLECULES, useExportScript, useStartRun, useTrial } from './actions';
import { LaunchButton, REASONS_ID } from './LaunchBar';
import { ReviewEstimate } from './ReviewEstimate';
import { buildLaunch, remainderOpen } from './launch';
import { CostTable, EffectiveParameters, ExactCommands, GoodToKnow, HeadsUps, MethodsParagraph, Problems, ReadinessList, RemainderRadio, Reproducibility, TrustChecks, WhatStaysFixed, WhatWillHappen } from './sections';

const ACK_KEY = 'ligandry.review.acknowledged';
const ackSchema = z.record(z.string(), z.array(z.string()));

function Section({ id, title, children, count }: { id: string; title: string; children: ReactNode; count?: number }) {
  return (
    <section aria-labelledby={`${id}-h`} id={id} className="space-y-3 panel p-5" data-review-section={id}>
      <h2 id={`${id}-h`} className="text-md font-[600] text-ink">
        {title}
        {count !== undefined ? <span className="num text-ink-3"> ({formatCount(count)})</span> : null}
      </h2>
      {children}
    </section>
  );
}

export function NewReviewPage() {
  const { draft, loading, patch, saveNow, planApi } = useWizard();
  const { plan, phase, error: planError, refresh } = planApi;
  const navigate = useNavigate();
  const engineName = useEngineNames(plan);
  const { answer, applyFix } = useDecisionActions();
  const runFix = useFixRunner(applyFix);
  const toast = useToast();
  const hosted = useShellSlots((s) => s.hosted);
  const direct = hosted?.operator === true || hosted?.approval === false;
  const canPlace = HOSTED && hosted?.placement === true;
  const controls = usePlacement(canPlace, (plan?.engines ?? []).filter((engine) => engine.use !== false).map((engine) => engine.id), draft?.id ?? '');
  const startRun = useStartRun(controls.choice.target);
  const trial = useTrial(draft, controls.choice.target);
  const script = useExportScript(plan);
  const [ackSession, setAckSession] = useState<string[]>([]);
  const draftId = draft?.id ?? null;
  // What was acknowledged in this session for this draft, which a reload of the page keeps.
  useEffect(() => {
    setAckSession(draftId ? (storageGet(ACK_KEY, ackSchema, 'session')?.[draftId] ?? []) : []);
  }, [draftId]);
  const acknowledged = useMemo(() => new Set(ackSession), [ackSession]);

  const acknowledge = useCallback(
    (notice: Notice) => {
      setAckSession((current) => {
        const next = current.includes(notice.id) ? current : [...current, notice.id];
        if (draft) storageSet(ACK_KEY, { ...(storageGet(ACK_KEY, ackSchema, 'session') ?? {}), [draft.id]: next }, 'session');
        return next;
      });
    },
    [draft],
  );

  // "I understand" hides a heads-up for this session; the line that says so brings them back, with the fixes they carry.
  const showAcknowledged = useCallback(() => {
    setAckSession([]);
    if (draft) storageSet(ACK_KEY, { ...(storageGet(ACK_KEY, ackSchema, 'session') ?? {}), [draft.id]: [] }, 'session');
  }, [draft]);

  const launch = plan ? buildLaunch({ plan, direct, placementReason: controls.reason, updating: phase === 'updating', stale: startRun.stale !== null, starting: startRun.starting }) : null;
  const canStart = launch?.state === 'ready' || launch?.state === 'ready_skips';
  const start = useCallback(() => {
    if (plan && canStart) startRun.start(plan.plan_id);
  }, [plan, canStart, startRun]);
  usePrimaryAction(canStart ? start : null);

  // Keyboard use (AC-NEW-05): the Start button that was pressed is disabled while the request runs and after a refusal, so the focus goes
  // where the next step is: the confirmation of the changes, the first open Decision, or back to Start when it failed and can be tried again.
  const confirmRef = useRef<HTMLButtonElement>(null);
  const wantsStart = useRef(false);
  const focusStart = () => document.querySelector<HTMLElement>('[data-launch]')?.focus();
  useEffect(() => {
    if (startRun.stale) confirmRef.current?.focus();
  }, [startRun.stale]);
  useEffect(() => {
    if (startRun.openDecisions) focusFirstDecision();
  }, [startRun.openDecisions]);
  useEffect(() => {
    if (startRun.error) focusStart();
  }, [startRun.error]);
  useEffect(() => {
    if (wantsStart.current && canStart) {
      wantsStart.current = false;
      focusStart();
    }
  }, [canStart, startRun.stale]);
  const confirmChanges = () => {
    wantsStart.current = true;
    startRun.acknowledge();
  };

  const goToReason = (to: string) => {
    if (to === '#decisions' && focusFirstDecision()) return;
    if (to.startsWith('#')) {
      const el = document.getElementById(to.slice(1));
      el?.scrollIntoView({ block: 'center' });
      el?.setAttribute('tabindex', '-1');
      el?.focus({ preventScroll: true });
    }
  };
  const onBlocked = () => {
    const first = launch?.reasons[0];
    if (first) goToReason(first.to);
  };

  const decisions = (plan?.decisions ?? []).filter((d) => d.kind !== 'over_limit_remainder');
  const shownDecisions = decisions.some((d) => !d.answered_by) || !startRun.openDecisions ? decisions : startRun.openDecisions;
  const open = openDecisions(plan).filter((d) => d.kind !== 'over_limit_remainder').length;
  const problems = problemsOf(plan);
  const headsUps = headsUpsOf(plan).filter((n) => !acknowledged.has(n.id));
  const needs = (plan ? open + problems.length + (remainderOpen(plan) ? 1 : 0) : 0) || needsYouCount(plan, draft);

  const notes = useMemo<MarginNotes>(
    () => ({
      about: copy('plan.review.about'),
      // The Review lists every one of these in full, so the margin only says what was noticed (no link: the page is the target).
      noticed: [...problemsOf(plan), ...headsUpsOf(plan)].slice(0, 3).map((n) => ({ id: n.id, text: n.title })),
      unsure: null,
    }),
    [plan],
  );

  const bar = launch ? <LaunchButton launch={launch} onStart={start} onBlocked={onBlocked} /> : undefined;

  // A screen that waits for the operator's approval is not a screen that started: the page says so, with what it would take and where to look for the answer.
  const held = HOSTED ? (startRun.held ?? trial.held) : null;
  if (held) {
    return (
      <StepFrame step="review" title={copy('plan.review.title')} notes={notes}>
        <SentForApproval submission={held} onShowSubmissions={() => void navigate({ to: '/submissions' })} onBack={() => (startRun.held ? startRun.clearHeld() : trial.clearHeld())} backLabel={copy('plan.review.back_to_review')} />
      </StepFrame>
    );
  }

  return (
    <StepFrame step="review" title={copy('plan.review.title')} notes={notes} primary={bar}>
      <div className="space-y-6" data-new-review="">
        {loading ? (
          <Skeleton lines={5} label={copy('ui.state.loading')} />
        ) : !draft ? (
          <>
            <p className="text-ink" data-review-empty="">
              {copy('plan.review.nothing_chosen')}
            </p>
            <Section id="readiness" title={copy('plan.review.before')}>
              <ReadinessList plan={null} />
            </Section>
          </>
        ) : !plan ? (
          planError ? (
            <ErrorPanel
              error={planError}
              actions={
                <Button size="sm" onClick={refresh}>
                  {copy('ui.action.try_again')}
                </Button>
              }
            />
          ) : (
            <Skeleton lines={5} label={copy('plan.frame.plan_computing')} />
          )
        ) : (
          <>
            <section aria-labelledby="sentence-h" className="space-y-2 panel p-5" data-review-section="sentence" {...planField('review', 'sentence')}>
              <h2 id="sentence-h" className="flex flex-wrap items-baseline gap-3 text-sm font-[500] text-ink-3">
                <span>{copy('plan.review.plan_named', { hash: formatHash(plan.plan_hash) })}</span>
                <span className="font-[400]">{copy('plan.review.sealed')}</span>
              </h2>
              <Sentence tokens={plan.sentence} className="text-md" updating={phase === 'updating' ? ['target', 'pocket', 'molecules', 'engines', 'flexibility'] : []} />
              <span className="sr-only" data-sentence-plain="">
                {plan.sentence_plain}
              </span>
            </section>

            {plan.readiness ? (
              <Section id="readiness" title={copy('plan.review.before')}>
                <ReadinessList plan={plan} />
              </Section>
            ) : null}

            <Section id="needs" title={copy('plan.review.needs_you')} count={needs}>
              <div id="decisions" tabIndex={-1} className="space-y-3 outline-none">
                {startRun.openDecisions ? (
                  <Banner kind="decision" live="alert" title={copy('plan.DECISIONS_OPEN.title', { count: startRun.openDecisions.length })}>
                    {copy('plan.review.decisions_open_body')}
                  </Banner>
                ) : null}
                {shownDecisions.length > 0 ? (
                  <DecisionInbox decisions={shownDecisions} onAnswer={answer} onAcknowledge={() => void navigate({ to: stepHref('flexibility') as never, hash: 'rigid' })} engineName={engineName} policiesHref="/settings/policies" />
                ) : null}
              </div>
              <Problems plan={plan} onFix={runFix} />
              <RemainderRadio plan={plan} value={draft.over_limit_remainder ?? null} onChange={(value) => patch({ over_limit_remainder: value })} />
              {shownDecisions.length === 0 && problems.length === 0 && !remainderOpen(plan) ? <p className="text-sm text-ink-2">{copy('plan.review.needs_nothing')}</p> : null}
              {(plan.policies_applied ?? []).length > 0 ? (
                <ul className="space-y-1 text-sm text-ink-2" data-policies-applied="">
                  {plan.policies_applied.map((p) => (
                    <li key={p.decision_id}>
                      <StatusPill kind="info" word={copy('plan.review.policy_answered', { policy: p.policy_name })} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </Section>

            <Section id="heads-up" title={copy('plan.review.heads_up')} count={headsUps.length}>
              <HeadsUps plan={plan} acknowledged={acknowledged} onAcknowledge={acknowledge} onFix={runFix} onShowAcknowledged={showAcknowledged} />
              <GoodToKnow plan={plan} onFix={runFix} />
            </Section>

            <Section id="will-happen" title={copy('plan.review.will_happen')}>
              <WhatWillHappen plan={plan} />
            </Section>

            <Section id="stays-fixed" title={copy('plan.review.stays_fixed')}>
              <WhatStaysFixed plan={plan} />
            </Section>

            <Section id="cost" title={copy('plan.review.cost')}>
              <CostTable plan={plan} />
            </Section>

            {plan.reproducibility ? (
              <Section id="reproducibility" title={copy('plan.review.reproducibility')}>
                <Reproducibility plan={plan} />
              </Section>
            ) : null}

            {plan.trust_checks ? (
              <Section id="trust" title={copy('plan.review.trust')}>
                <TrustChecks plan={plan} draft={draft} patch={patch} />
              </Section>
            ) : null}

            <div className="space-y-2" data-review-folds="">
              <ExactCommands plan={plan} />
              <EffectiveParameters plan={plan} />
              <MethodsParagraph plan={plan} />
            </div>

            <div className="flex flex-wrap items-center gap-3" data-review-actions="">
              <Button
                onClick={() =>
                  void saveNow().then(() => toast(copy('ui.toast.draft_saved')))
                }
              >
                {copy('plan.review.save_draft')}
              </Button>
              <SplitButton
                menuLabel={copy('plan.review.export_more')}
                onClick={() => script.exportScript('bash')}
                loading={script.exporting}
                disabledReason={script.exporting ? copy('plan.review.exporting') : phase === 'updating' ? copy('plan.review.launch_computing_note') : undefined}
                options={[{ id: 'slurm', label: copy('plan.review.export_slurm'), onSelect: () => script.exportScript('slurm'), disabledReason: phase === 'updating' ? copy('plan.review.launch_computing_note') : undefined }]}
              >
                {copy('plan.review.export_script')}
              </SplitButton>
              {(plan.molecules?.selected ?? 0) > TRIAL_MOLECULES && <span className="inline-flex flex-wrap items-center gap-2">
                <Button onClick={() => trial.run(copy('plan.review.trial_name', { name: draft.name }))} loading={trial.running} disabledReason={trial.running ? copy('plan.review.trial_starting') : phase === 'updating' ? copy('plan.review.launch_computing_note') : controls.reason} data-trial="">
                  {copy('plan.review.try_first')}
                </Button>
                {(plan as { trial_recommended?: boolean }).trial_recommended ? (
                  <StatusPill kind="info" word={copy('plan.review.try_recommended', { n: formatCount(plan.molecules?.selected ?? 0) })} />
                ) : null}
              </span>}
            </div>
            {script.error ? <ErrorPanel error={script.error} /> : null}
            {trial.error ? <ErrorPanel error={trial.error} /> : null}
            {trial.blocked ? <Banner kind="decision" title={copy('plan.review.trial_blocked')}>{copy('plan.review.trial_blocked_body')}</Banner> : null}

            <section aria-label={copy('plan.review.launch')} className="space-y-3" data-launch-panel="">
              <ReviewEstimate planId={plan.plan_id} enabled={plan.can_start && phase !== 'updating'} />
              {canPlace ? <div id="compute-placement" tabIndex={-1}><ComputePlacement controls={controls} /></div> : null}
              {launch?.state === 'blocked' ? (
                <ul id={REASONS_ID} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-block-reasons="">
                  {launch.reasons.map((r) => (
                    <li key={r.kind}>
                      {r.to.startsWith('#') ? (
                        <button type="button" className="underline underline-offset-2 text-ink" onClick={() => goToReason(r.to)}>
                          {r.text}
                        </button>
                      ) : (
                        <SoftLink href={r.to}>{r.text}</SoftLink>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {startRun.stale ? (
                <Banner
                  kind="heads_up"
                  live="alert"
                  title={copy('plan.start.stale')}
                  actions={<Button ref={confirmRef} onClick={confirmChanges}>{copy('plan.review.stale_ack')}</Button>}
                >
                  <p>{copy('ui.state.changed_since', { what: (startRun.stale.diff?.changes ?? []).map((c) => c.label).join(', ') || copy('plan.review.stale_unknown') })}</p>
                  {startRun.stale.diff && startRun.stale.diff.changes.length > 0 ? (
                    <ul className="mt-1 list-disc pl-5" data-plan-diff="">
                      {startRun.stale.diff.changes.map((c) => (
                        <li key={c.path}>{c.text}</li>
                      ))}
                    </ul>
                  ) : null}
                </Banner>
              ) : null}
              {startRun.error ? (
                <ErrorPanel
                  error={startRun.error}
                  alert
                  actions={startRun.error.fixes.map((fix) => (
                    <Button key={fix.id} size="sm" onClick={() => runFix(fix)}>
                      {fix.label}
                    </Button>
                  ))}
                />
              ) : null}
              {launch ? (
                <p className="text-xs text-ink-3" data-launch-note="">
                  {launch.state === 'blocked' ? copy('plan.review.launch_blocked_note') : HOSTED && !direct ? copy('plan.review.hosted_note') : copy('plan.review.launch_note')}
                </p>
              ) : null}
            </section>
          </>
        )}
      </div>
    </StepFrame>
  );
}
