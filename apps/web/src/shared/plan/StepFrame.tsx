// The frame every step of the new-screen journey shares (UX_SPEC 4.0): a stepper that is navigation and never a gate, the
// step's title as the question it answers, the draft's name and save status, the margin notes, the sticky Sentence bar with
// the Needs-you button, Back, and one primary button that names the next step (`Continue to Pocket`, never "Next").
//
// A step page renders its own content inside `<StepFrame step="..." title="...">`; the frame reads the draft and the Plan
// from the shared store, so the page never wires the Sentence, the autosave or the Plan loop itself.
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { Decision, Fix } from '../api';
import { formatAbsolute, formatClock, formatCount, formatList, isTextField } from '../lib';
import { copy, copyCode } from '../messages';
import { useBreadcrumb, useFixRunner, useMarginNotes, usePageShortcut, usePrimaryAction, type MarginNotes } from '../shell';
import { Banner, Button, ErrorSummary, Sheet, StateGlyph, StatusPill, cn, useFieldErrors, type StateKind } from '../ui';
import type { DecisionOption } from './decisionTypes';
import { ChangesTray } from './ChangesTray';
import { DecisionInbox } from './DecisionInbox';
import { useActiveDraftLookup, useConflict, useDecisionActions, useHistory, useWizard } from './hooks';
import { LivePreview } from './LivePreview';
import { useEngineNames } from './useEngineNames';
import { useGo } from './useGo';
import {
  FRAME_STEPS,
  READINESS_STEPS,
  asSentence,
  SCREEN_ID,
  focusPlanField,
  needsYouCount,
  neighbour,
  problemsOf,
  stepHref,
  stepStates,
  type StepId,
  type StepStatus,
  type WizardStepId,
} from './model';
import { DraftElsewhereBanner } from './DraftElsewhereBanner';
import { NoticeRow } from '../notices';
import { Sentence } from './Sentence';
import { SoftLink } from './SoftLink';

export interface StepFrameProps {
  step: WizardStepId;
  /** The question the step answers (from the catalogue), shown as the page's one `h1`. */
  title: string;
  children: ReactNode;
  /** About this step, Ligandry noticed, If you are unsure: rendered in the shell's margin rail. Memoise it. */
  notes?: MarginNotes | null;
  /** Replaces the default `Continue to {next}` button (the Review passes its launch bar). It is still the one primary action. */
  primary?: ReactNode;
  /** A step that cannot continue says why, next to the button; the stepper itself never refuses a click. */
  continueDisabledReason?: string;
  /** Runs before the default Continue navigates; return `false` to stay on the step. */
  onContinue?: () => boolean | void;
  className?: string;
}

const STEP_STATUS_KIND: Record<StepStatus, StateKind> = {
  not_started: 'queued',
  ready: 'info',
  needs_you: 'decision',
  done: 'done',
  locked: 'not_available',
};

const stepStatusWord = (status: StepStatus): string => {
  switch (status) {
    case 'not_started':
      return copy('ui.status.not_started');
    case 'ready':
      return copy('ui.status.ok');
    case 'needs_you':
      return copy('ui.status.decision');
    case 'done':
      return copy('ui.status.done');
    case 'locked':
      return copy('plan.frame.locked');
  }
};

export const stepLabel = (step: WizardStepId): string => copyCode('ui', 'new_wizard.step', step);

// ---- the stepper ---------------------------------------------------------------------------------------------------------------------

/** `pending`: the first Plan of the draft is still being computed or fetched, so no step has a status yet; saying "Not started" for them would be a claim nobody checked. */
function StepperNav({ current, states, go, draftId, pending = false }: { current: WizardStepId; states: ReturnType<typeof stepStates>; go: (href: string) => void; draftId?: string; pending?: boolean }) {
  const steps = FRAME_STEPS.filter((s) => s !== 'overview') as Exclude<WizardStepId, 'overview'>[];
  return (
    <nav aria-label={copy('ui.new_wizard.stepper_label')} data-stepper="">
      <ol className="flex flex-wrap items-start gap-x-3 gap-y-2">
        {steps.map((id, index) => {
          const state = states[id];
          const isCurrent = id === current;
          const word = stepStatusWord(state.status);
          const href = stepHref(id);
          const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            go(href);
          };
          return (
            <li key={id} className="min-w-0">
              <a
                href={draftId ? `${href}?draft=${encodeURIComponent(draftId)}` : href}
                onClick={onClick}
                aria-current={isCurrent ? 'step' : undefined}
                data-step={id}
                data-step-status={state.status}
                className={cn('flex flex-col gap-0.5 rounded-2 px-1 py-0.5 no-underline hover:bg-hover', isCurrent ? 'text-ink' : 'text-ink-2')}
              >
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className={cn('num inline-flex h-5 w-5 items-center justify-center rounded-pill border text-xs', isCurrent ? 'border-ink bg-ink text-canvas' : 'border-line-2 text-ink-3')}>
                    {index + 1}
                  </span>
                  <span className={cn('text-sm', isCurrent ? 'font-[600]' : 'font-[500]')}>{stepLabel(id)}</span>
                </span>
                <StatusPill kind={STEP_STATUS_KIND[state.status]} word={word} className={cn('pl-7 text-xs', pending && 'invisible')} />
              </a>
              {state.status === 'locked' && state.reason ? <p className="pl-8 text-xs text-ink-3">{state.reason}</p> : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ---- the draft's name and its save status --------------------------------------------------------------------------------------------

function DraftHeader({ step }: { step: WizardStepId }) {
  const { draft, patch, sync, saveNow, unsaved, planApi } = useWizard();
  const { plan } = planApi;
  const defaultName = copy('plan.frame.name_default');
  const displayValue = (name: string | null | undefined) => (!name || name === defaultName ? '' : name);
  const [text, setText] = useState<string>(() => displayValue(draft?.name));
  const focused = useRef(false);
  const id = 'plan-draft-name';

  // The field follows the draft until the person types in it; the server's placeholder default is rendered via placeholder, not input value.
  useEffect(() => {
    if (!focused.current) setText(!draft?.name || draft.name === defaultName ? '' : draft.name);
  }, [draft?.name, defaultName]);

  const suggestion =
    plan?.target?.name && plan.molecules?.selected
      ? copy('plan.frame.name_suggested', { target: plan.target.name, count: plan.molecules.selected, n: formatCount(plan.molecules.selected) })
      : null;
  const isDefault = !draft?.name || draft.name === defaultName;

  let status: ReactNode;
  if (sync.phase === 'failed' && sync.error) {
    status = (
      <span className="flex flex-wrap items-center gap-2" role="status" data-draft-status="failed">
        <StatusPill kind="failure" word={sync.error.isNetwork ? copy('plan.draft.failed') : copy('plan.draft.failed_other', { reason: asSentence(sync.error.title) })} />
        <Button size="sm" onClick={() => void saveNow().then(() => undefined)}>
          {copy('plan.draft.retry')}
        </Button>
      </span>
    );
  } else if (sync.phase === 'saving' || unsaved) {
    status = (
      <span className="text-sm text-ink-2" data-draft-status="saving">
        {copy('plan.draft.saving')}
      </span>
    );
  } else if (sync.savedAt) {
    status = (
      <span className="text-sm text-ink-2" data-draft-status="saved" title={formatAbsolute(sync.savedAt)}>
        {copy('plan.draft.saved', { time: formatClock(sync.savedAt) })}
      </span>
    );
  } else {
    status = (
      <span className="text-sm text-ink-3" data-draft-status="none">
        {copy('plan.draft.none')}
      </span>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-draft-header={step}>
      <SoftLink href={stepHref('overview')} className="text-sm font-[600] text-ink no-underline hover:underline">
        {copy('plan.frame.title')}
      </SoftLink>
      <div className="flex min-w-0 flex-1 basis-56 items-center gap-2">
        <label htmlFor={id} className="sr-only">
          {copy('plan.frame.name_label')}
        </label>
        <input
          id={id}
          className="control min-w-0 flex-1 text-sm"
          value={text}
          placeholder={defaultName}
          onFocus={() => {
            focused.current = true;
          }}
          onBlur={() => {
            focused.current = false;
            if (text.trim() === '') {
              setText('');
              if (draft?.name && draft.name !== defaultName) patch({ name: defaultName });
            }
          }}
          onChange={(event) => {
            const next = event.target.value;
            setText(next);
            if (next.trim() !== '') {
              patch({ name: next });
            } else if (draft?.name && draft.name !== defaultName) {
              patch({ name: defaultName });
            }
          }}
        />
        {suggestion && isDefault ? (
          <Button
            size="sm"
            onClick={() => {
              setText(suggestion);
              patch({ name: suggestion });
            }}
          >
            {copy('plan.frame.name_use', { name: suggestion })}
          </Button>
        ) : null}
      </div>
      <div className="ml-auto" aria-live="off">
        {status}
      </div>
    </div>
  );
}

function ConflictBanner() {
  const { differences, keepMine, takeTheirs } = useConflict();
  const { sync } = useWizard();
  const [showing, setShowing] = useState(false);
  if (sync.phase !== 'conflict') return null;
  return (
    <Banner
      kind="heads_up"
      live="alert"
      title={copy('plan.draft.conflict')}
      actions={
        <>
          <Button size="sm" onClick={() => setShowing((v) => !v)} aria-expanded={showing}>
            {copy('plan.draft.see_differences')}
          </Button>
          <Button size="sm" onClick={keepMine}>
            {copy('plan.draft.keep_mine')}
          </Button>
          <Button size="sm" onClick={takeTheirs}>
            {copy('plan.draft.take_theirs')}
          </Button>
        </>
      }
    >
      {showing ? (
        differences.length === 0 ? (
          <p>{copy('plan.draft.no_differences')}</p>
        ) : (
          <table className="mt-1 w-full border-collapse text-left text-sm">
            <caption className="sr-only">{copy('plan.draft.see_differences')}</caption>
            <thead>
              <tr className="text-xs text-ink-3">
                <th scope="col" className="pr-3 font-[500]">{copy('plan.draft.col_field')}</th>
                <th scope="col" className="pr-3 font-[500]">{copy('plan.draft.col_theirs')}</th>
                <th scope="col" className="font-[500]">{copy('plan.draft.col_mine')}</th>
              </tr>
            </thead>
            <tbody>
              {differences.map((d) => (
                <tr key={d.path} className="border-t border-line align-top">
                  <th scope="row" className="mono pr-3 font-[400]">{d.path}</th>
                  <td className="mono pr-3 break-all">{JSON.stringify(d.before) ?? ''}</td>
                  <td className="mono break-all">{JSON.stringify(d.after) ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : null}
    </Banner>
  );
}

// ---- the sticky Sentence bar ------------------------------------------------------------------------------------------------------------

/** Keeps a control that takes focus, or is scrolled to, clear of the bar that sticks to the bottom of the page (WCAG 2.4.11). */
function useBarInset(bar: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = bar.current;
    const scroller = el?.closest('main');
    if (!el || !scroller || typeof ResizeObserver === 'undefined') return;
    const previous = scroller.style.scrollPaddingBottom;
    const apply = () => {
      scroller.style.scrollPaddingBottom = `${el.getBoundingClientRect().height + 16}px`;
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => {
      observer.disconnect();
      scroller.style.scrollPaddingBottom = previous;
    };
  }, [bar]);
}

function SentenceBar({ step, go, primary, openInbox }: { step: WizardStepId; go: (href: string, hash?: string) => void; primary: ReactNode; openInbox: () => void }) {
  const { draft, planApi } = useWizard();
  const barRef = useRef<HTMLElement>(null);
  useBarInset(barRef);
  const { plan, phase, audit, error, refresh } = planApi;
  const count = needsYouCount(plan, draft);
  const prev = neighbour(step, -1);
  const updatingSteps: readonly StepId[] = step === 'review' || step === 'overview' ? READINESS_STEPS : READINESS_STEPS.filter((s) => s === step);

  const onSlot = useCallback(
    (ref: { step: StepId; field: string }) => {
      if (ref.step === step && focusPlanField(ref.step, ref.field)) return;
      go(stepHref(ref.step), ref.field);
    },
    [go, step],
  );

  let body: ReactNode;
  if (!plan) {
    body = phase === 'failed' && error ? (
      <span className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
        <StatusPill kind="failure" word={copy('plan.frame.plan_failed', { reason: error.title })} />
        <Button size="sm" onClick={refresh}>
          {copy('ui.action.try_again')}
        </Button>
      </span>
    ) : (
      <p className="text-sm text-ink-2" data-sentence-empty="">
        {draft ? copy('plan.frame.plan_computing') : copy('plan.sentence.empty')}
      </p>
    );
  } else {
    body = <Sentence tokens={plan.sentence} updating={phase === 'updating' ? updatingSteps : []} onSlot={onSlot} lines={3} />;
  }

  return (
    <section ref={barRef} aria-label={copy('plan.frame.sentence_label')} className="sticky bottom-0 z-[var(--z-sticky)] border-t border-line-2 bg-surface-1" data-sentence-bar="">
      <div className="content-gutter mx-auto flex w-full max-w-[var(--layout-wizard-column)] flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div className="min-w-0 flex-1 basis-[22rem] space-y-1" data-sentence-readout="">
          {body}
          <LivePreview />
          {audit && phase !== 'idle' ? (
            <p className="num text-xs text-ink-3" role="status" data-audit-progress="">
              {copy('plan.auditing.title', { n: formatCount(audit.done), total: formatCount(audit.total) })}
            </p>
          ) : phase === 'updating' ? (
            <p className="text-xs text-ink-3" role="status" data-plan-updating="">
              {copy('plan.updating.title')}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2" data-sentence-actions="">
          <ChangesTray step={step} />
          <Button onClick={openInbox} aria-haspopup="dialog" data-needs-you={count} icon={<StateGlyph kind="decision" />}>
            {/* On a phone the words give way to the icon and the count: the bar keeps to two rows. The words stay in the accessible name. */}
            <span className="max-[56rem]:sr-only">{count > 0 ? copy('ui.topbar.needs_you', { count }) : copy('ui.topbar.needs_you_none')}</span>
            {count > 0 ? (
              <span className="num min-[56rem]:hidden" aria-hidden="true">
                {count}
              </span>
            ) : null}
          </Button>
          {prev ? (
            <Button onClick={() => go(stepHref(prev))}>{copy('ui.action.back')}</Button>
          ) : null}
          {primary}
        </div>
      </div>
    </section>
  );
}

// ---- the inbox sheet -------------------------------------------------------------------------------------------------------------------

function InboxSheet({ open, onOpenChange, go }: { open: boolean; onOpenChange: (open: boolean) => void; go: (href: string, hash?: string) => void }) {
  const { planApi, draft } = useWizard();
  const { plan } = planApi;
  const { answer, applyFix } = useDecisionActions();
  const runFix = useFixRunner(applyFix);
  const engineName = useEngineNames(plan);
  const problems = problemsOf(plan);
  const decisions = plan?.decisions ?? [];
  const count = needsYouCount(plan, draft);
  const onAcknowledge = useCallback(
    (_decision: Decision, _option: DecisionOption) => {
      onOpenChange(false);
      go(stepHref('flexibility'), 'rigid');
    },
    [go, onOpenChange],
  );
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={count > 0 ? copy('plan.inbox.title', { count, n: formatCount(count) }) : copy('plan.inbox.title_none')}>
      <div className="space-y-4">
        <DecisionInbox decisions={decisions} onAnswer={answer} onAcknowledge={onAcknowledge} engineName={engineName} policiesHref="/settings/policies" />
        {problems.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-sm font-[600] text-ink">{copy('plan.inbox.problems')}</h3>
            <ul className="space-y-2">
              {problems.map((n) => (
                <NoticeRow key={n.id} notice={n} onFix={(fix: Fix) => runFix(fix)} />
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

// ---- the frame ----------------------------------------------------------------------------------------------------------------------------

export function StepFrame({ step, title, children, notes, primary, continueDisabledReason, onContinue, className }: StepFrameProps) {
  useActiveDraftLookup();
  const go = useGo();
  const { draft, planApi, saveNow } = useWizard();
  const { plan, phase } = planApi;
  const states = useMemo(() => stepStates(plan), [plan]);
  const next = neighbour(step, 1);
  const prev = neighbour(step, -1);
  const [inbox, setInbox] = useState(false);
  // A field that holds a value the browser can already see is invalid blocks Continue with its reason, like any other disabled control (2.8).
  const fieldErrors = useFieldErrors();
  const blockedReason = continueDisabledReason ?? (fieldErrors.length > 0 ? copy('plan.settings.fix_first', { count: fieldErrors.length }) : undefined);

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: draft?.name || copy('plan.frame.title'), state: copy('ui.screens.draft') },
    { label: stepLabel(step) },
  ]);

  // Margin notes: the page's own object may be rebuilt on every render, so the rail gets one that changes only when its text does.
  const latest = useRef(notes);
  latest.current = notes;
  const notesKey = notes ? JSON.stringify([notes.about, (notes.noticed ?? []).map((n) => [n.id, n.text, n.href]), notes.unsure?.text, notes.unsure?.useThisLabel]) : '';
  const stableNotes = useMemo<MarginNotes | null>(() => {
    if (!latest.current) return null;
    const source = latest.current;
    return {
      about: source.about,
      noticed: source.noticed?.map((n) => ({ ...n, onFocus: () => latest.current?.noticed?.find((x) => x.id === n.id)?.onFocus?.() })),
      unsure: source.unsure ? { ...source.unsure, onUseThis: () => latest.current?.unsure?.onUseThis() } : null,
    };
  }, [notesKey]);
  useMarginNotes(stableNotes);

  const doContinue = useCallback(() => {
    if (blockedReason || !next) return;
    if (onContinue && onContinue() === false) return;
    go(stepHref(next));
  }, [blockedReason, next, onContinue, go]);
  const continueRef = useRef(doContinue);
  continueRef.current = doContinue;
  const stableContinue = useCallback(() => continueRef.current(), []);
  usePrimaryAction(!primary && next && !blockedReason ? stableContinue : null);

  const goPrev = useCallback(() => {
    if (prev) go(stepHref(prev));
  }, [prev, go]);
  const goNext = useCallback(() => {
    if (next) go(stepHref(next));
  }, [next, go]);
  const goPrevRef = useRef(goPrev);
  goPrevRef.current = goPrev;
  const goNextRef = useRef(goNext);
  goNextRef.current = goNext;
  const shortcuts = useMemo(
    () => ({
      prev: { id: 'wizard-prev', keys: 'alt+arrowleft', description: 'ui.keys.prev', scope: 'ui.keys.scope.wizard', handler: () => goPrevRef.current(), allowInTextField: true },
      next: { id: 'wizard-next', keys: 'alt+arrowright', description: 'ui.keys.next', scope: 'ui.keys.scope.wizard', handler: () => goNextRef.current(), allowInTextField: true },
      save: { id: 'wizard-save', keys: 'ctrl+s', description: 'ui.keys.save', scope: 'ui.keys.scope.wizard', handler: () => void saveNow(), allowInTextField: true },
    }),
    [saveNow],
  );
  usePageShortcut(shortcuts.prev);
  usePageShortcut(shortcuts.next);
  usePageShortcut(shortcuts.save);

  // Undo and Redo of settings (4.4). Outside text fields only: inside one, Ctrl+Z keeps undoing what was typed. The order the chords are listed in decides
  // nothing: the map does not match `ctrl+z` for `ctrl+shift+z` (a chord without Shift is not the chord with it).
  const history = useHistory();
  const historyRef = useRef(history);
  historyRef.current = history;
  const historyShortcuts = useMemo(() => {
    const idle = () => !isTextField(document.activeElement);
    return {
      undo: { id: 'wizard-undo', keys: 'ctrl+z', description: 'ui.keys.undo', scope: 'ui.keys.scope.wizard', when: () => idle() && historyRef.current.undoCount > 0, handler: () => historyRef.current.undo() },
      redo: { id: 'wizard-redo', keys: 'ctrl+shift+z', description: 'ui.keys.redo', scope: 'ui.keys.scope.wizard', when: () => idle() && historyRef.current.redoCount > 0, handler: () => historyRef.current.redo() },
      redoY: { id: 'wizard-redo-y', keys: 'ctrl+y', description: 'ui.keys.redo', scope: 'ui.keys.scope.wizard', when: () => idle() && historyRef.current.redoCount > 0, handler: () => historyRef.current.redo() },
    };
  }, []);
  usePageShortcut(historyShortcuts.undo);
  usePageShortcut(historyShortcuts.redo);
  usePageShortcut(historyShortcuts.redoY);

  // A Sentence slot or a notice that points at a control of another step arrives with `#field`: focus it once the page has drawn it.
  useEffect(() => {
    const field = decodeURIComponent(window.location.hash.replace(/^#/, ''));
    if (!field || step === 'overview') return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      if (focusPlanField(step as StepId | 'review', field)) window.clearInterval(timer);
      else if (tries >= 20) {
        // The page draws no control for it (yet): land on the question the step asks, not nowhere.
        window.clearInterval(timer);
        const heading = document.querySelector<HTMLElement>('[data-step-frame] h1');
        heading?.setAttribute('tabindex', '-1');
        heading?.focus({ preventScroll: true });
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [step]);

  const defaultPrimary = next ? (
    <Button variant="primary" onClick={doContinue} disabledReason={blockedReason} data-primary-action="continue">
      {copy('plan.frame.continue_to', { step: stepLabel(next) })}
    </Button>
  ) : null;

  return (
    <div className={cn('flex min-h-full flex-col', className)} data-step-frame={step} data-new-step="">
      <span className="sr-only" aria-hidden="true">
        {SCREEN_ID[step]}
      </span>
      <header className="content-gutter space-y-3 border-b border-line bg-surface-1 py-3">
        <div className="mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-3">
          <DraftHeader step={step} />
          {step === 'overview' ? null : <StepperNav current={step} states={states} go={go} draftId={draft?.id} pending={!plan && phase === 'updating'} />}
        </div>
      </header>
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] flex-1 space-y-6 pb-8 pt-6">
        <DraftElsewhereBanner />
        <ConflictBanner />
        <h1 className="page-title">{title}</h1>
        <ErrorSummary errors={fieldErrors} />
        {children}
      </div>
      <SentenceBar step={step} go={go} primary={primary ?? defaultPrimary} openInbox={() => setInbox(true)} />
      <InboxSheet open={inbox} onOpenChange={setInbox} go={go} />
    </div>
  );
}

/** The names of the steps that are still open, for pages that summarise the journey (the overview, the review). */
export function stepNames(steps: readonly WizardStepId[]): string {
  return formatList(steps.map(stepLabel));
}
