// NEW.OVERVIEW (UX_SPEC 4.0, route /screens/new): six cards, one per step, each with its status, a one-line summary of what is
// chosen, and Open. Nothing is gated: an expert can open Review with nothing chosen and see what is missing. **Guide me** walks the
// first step that is not done; `Run the Example instead` leads to the Examples. The summaries are the Plan's own readiness lines. Owner: W6.
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useMemo } from 'react';
import { asAppError } from '../../../shared/api';
import { copy, copyCode } from '../../../shared/messages';
import { SoftLink, StepFrame, apiTransport, firstIncompleteStep, needsYouCount, stepHref, stepStates, useGo, useWizard, type StepStatus, type WizardStepId } from '../../../shared/plan';
import { usePrimaryAction, type MarginNotes } from '../../../shared/shell';
import { Button, ErrorPanel, Skeleton, StatusPill, type StateKind } from '../../../shared/ui';

const CARDS = ['target', 'pocket', 'molecules', 'engines', 'flexibility', 'review'] as const;

const KIND: Record<StepStatus, StateKind> = { not_started: 'queued', ready: 'info', needs_you: 'decision', done: 'done', locked: 'not_available' };
const WORD: Record<StepStatus, () => string> = {
  not_started: () => copy('ui.status.not_started'),
  ready: () => copy('ui.status.ok'),
  needs_you: () => copy('ui.status.decision'),
  done: () => copy('ui.status.done'),
  locked: () => copy('plan.frame.locked'),
};

export function NewOverviewPage() {
  const navigate = useNavigate();
  const go = useGo();
  const { draft, loading, planApi, unsaved } = useWizard();
  const newBlank = useMutation({
    mutationFn: () => apiTransport.createDraft({}),
    onSuccess: (created) => void navigate({ to: '/screens/new/target', search: { draft: created.id } as never }),
  });
  const { plan } = planApi;
  const states = useMemo(() => stepStates(plan), [plan]);
  const notes = useMemo<MarginNotes>(() => ({ about: copy('plan.overview.about'), noticed: [], unsure: null }), []);
  const count = needsYouCount(plan, draft);

  const open = (step: WizardStepId) => go(stepHref(step));
  const guide = () => open(firstIncompleteStep(plan));
  usePrimaryAction(guide);
  const summary = (step: (typeof CARDS)[number]): string => {
    const state = states[step];
    if (step === 'review') {
      if (state.status === 'ready') return copy('plan.overview.review_ready');
      if (state.status === 'needs_you') return copy('plan.overview.review_needs', { count, n: String(count) });
      return copy('plan.overview.review_empty');
    }
    return state.text ?? copy('plan.overview.step_empty');
  };

  return (
    <StepFrame step="overview" title={copy('plan.overview.title')} notes={notes} primary={<Button variant="primary" onClick={guide} data-guide-me="">{copy('plan.overview.guide_me')}</Button>}>
      <div className="space-y-6" data-new-overview="">
        {loading ? (
          <Skeleton lines={4} label={copy('ui.state.loading')} />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2" data-overview-cards="">
            {CARDS.map((step) => {
              const state = states[step];
              const label = copyCode('ui', 'new_wizard.step', step);
              return (
                <li key={step} className="flex flex-col justify-between gap-3 panel p-4" data-overview-card={step} data-step-status={state.status}>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-md font-[600] text-ink">{label}</h2>
                      <StatusPill kind={KIND[state.status]} word={WORD[state.status]()} />
                    </div>
                    <p className="text-sm text-ink-2">{summary(step)}</p>
                    {state.status === 'locked' && state.reason ? <p className="text-xs text-ink-3">{state.reason}</p> : null}
                  </div>
                  <div>
                    <Button onClick={() => open(step)} aria-label={copy('plan.overview.open_named', { step: label })}>
                      {copy('plan.overview.open')}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-4">
          {draft ? (
            <Button onClick={() => newBlank.mutate()} loading={newBlank.isPending} disabledReason={unsaved ? copy('plan.overview.finish_saving') : undefined}>
              {copy('plan.overview.new_blank')}
            </Button>
          ) : null}
          <SoftLink href="/examples">{copy('plan.overview.example')}</SoftLink>
        </div>
        {newBlank.error ? <ErrorPanel error={asAppError(newBlank.error)} /> : null}
      </div>
    </StepFrame>
  );
}
