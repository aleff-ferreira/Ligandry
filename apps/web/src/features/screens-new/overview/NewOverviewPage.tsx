// NEW.OVERVIEW (UX_SPEC 4.0, route /screens/new): six cards, one per step, each with its status, a one-line summary of what is
// chosen, and Open. Nothing is gated: an expert can open Review with nothing chosen and see what is missing. **Guide me** walks the
// first step that is not done; `Run the Example instead` leads to the Examples. The summaries are the Plan's own readiness lines. Owner: W6.
import { useNavigate } from '@tanstack/react-router';
import { useMemo } from 'react';
import { copy, copyCode } from '../../../shared/messages';
import { SoftLink, StepFrame, firstIncompleteStep, needsYouCount, stepHref, stepStates, useWizard, type StepStatus, type WizardStepId } from '../../../shared/plan';
import { usePrimaryAction, type MarginNotes } from '../../../shared/shell';
import { Button, Skeleton, StatusPill, type StateKind } from '../../../shared/ui';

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
  const { draft, loading, planApi } = useWizard();
  const { plan } = planApi;
  const states = useMemo(() => stepStates(plan), [plan]);
  const notes = useMemo<MarginNotes>(() => ({ about: copy('plan.overview.about'), noticed: [], unsure: null }), []);
  const count = needsYouCount(plan, draft);

  const open = (step: WizardStepId) => void navigate({ to: stepHref(step) as never });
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
                <li key={step} className="flex flex-col justify-between gap-3 rounded-3 border border-line-2 bg-surface-1 p-4" data-overview-card={step} data-step-status={state.status}>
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
        <p>
          <SoftLink href="/examples">{copy('plan.overview.example')}</SoftLink>
        </p>
      </div>
    </StepFrame>
  );
}
