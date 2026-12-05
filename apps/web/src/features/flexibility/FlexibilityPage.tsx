// NEW.FLEX (UX_SPEC 5.5, route /screens/new/flexibility, owner W7): "How may the molecules move?" It answers owner directive 2
// before Start: the headline, the mode cards, the rules for the set, the distribution against each engine's limit, what each
// engine will do, the Decisions that need a person, the ledger of every molecule, the fixed `Not sampled` panel and the short
// Chemistry panel. Everything here is a view over the server's Plan and audit (U1, L2, L11); each edit is a merge patch of the
// one draft, and only RigidAcknowledgement may make the mode rigid (U3).
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { asAppError, enginesQuery, type Decision } from '../../shared/api';
import { FlexHeadline, FreezeAssistant, RigidAcknowledgement, type FreezeApplyRequest, type RigidAcknowledgementResult } from '../../shared/chem';
import { decodeFilters, encodeFilters, formatCount, isRangeFilter } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { DecisionInbox, SoftLink, answerChange, flexDefaultOf, flexLabelText, flexValueText, focusPlanField, planField, settingMeta, stepHref, StepFrame, useDecisionActions, useFlexibilityDefaultsFor, useHistory, useWizard, type DecisionOption, type DraftChange, type PatchMeta } from '../../shared/plan';
import { useFeature, useSearchFocus, useUiStore } from '../../shared/shell';
import { Banner, Button, EmptyState, ErrorPanel, Progress, Skeleton, useToast } from '../../shared/ui';
import { fetchAudit, postRulePreview, postWhatIf, type LedgerQuery } from './api';
import { AuditDrawer, auditKey } from './AuditDrawer';
import { Distribution, type DistributionEngine } from './Distribution';
import { addPattern, applyFreeze, chooseCustom, gninaInput, removePattern, resetAll, setOption, switchBackToFlexible } from './draftChanges';
import { EnginesPanel, type GninaFile } from './EnginesPanel';
import { collectAudit, download } from './exportAudit';
import { Ledger } from './Ledger';
import { ModeCards } from './ModeCards';
import { auditFailed, auditRunning, auditSampled, bandsOf, flexDecisions, histogramOf, ligandParam, openFlexDecisions, optionsOf, perBondOf, readOnlyOf, selectedEngines } from './model';
import { ChemistryPanel, NotSampled, SampledAudit } from './Panels';
import { RulesPanel } from './RulesPanel';
import { useUnderstood } from './understood';

type Mode = 'flexible' | 'custom' | 'rigid';
type Policy = 'skip_and_list' | 'fail_visibly';

interface AckTarget {
  scope: { kind: 'set' } | { kind: 'molecule'; name: string };
  molecules: number;
  decision?: Decision;
  option?: DecisionOption;
}

/** The freeze assistant for one molecule and one engine: it reads the audit itself, so any surface can open it. */
function AssistantHost({ planId, ligand, engine, canFreezeBond, onApply, onClose }: { planId: string; ligand: string; engine: string; canFreezeBond: boolean; onApply: (request: FreezeApplyRequest) => void; onClose: () => void }) {
  const q = useQuery({ queryKey: auditKey(planId, ligand), queryFn: ({ signal }) => fetchAudit(planId, ligand, signal), retry: false });
  return (
    <FreezeAssistant
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      ligand={ligand}
      engine={engine}
      audit={q.data ?? null}
      whatIf={(body) => postWhatIf(planId, ligand, body)}
      previewRule={(rule) => postRulePreview(planId, rule)}
      canFreezeBond={canFreezeBond}
      onApply={onApply}
    />
  );
}

export function FlexibilityPage() {
  const { draft, loading, patch: patchDraft, planApi } = useWizard();
  const { plan, phase, error: planError } = planApi;
  // FX-11, U13: once the screen exists these settings are read-only. The one gate is here, so that no control, however it
  // is reached, can edit a draft that was already started; each control also says why it is disabled, in words.
  const { locked: started, screenId } = readOnlyOf(draft);
  const patch = useCallback(
    (change: DraftChange, meta?: PatchMeta) => {
      if (!started) patchDraft(change, meta);
    },
    [started, patchDraft],
  );
  const lockedReason = started ? copy('flex.page.read_only_short') : undefined;
  const { answer } = useDecisionActions();
  const enginesDocs = useQuery(enginesQuery()).data ?? [];
  const fixedShape = useFeature('fixed_shape_mode');
  const flexAudit = useFeature('flex_audit');
  const bondFreeze = useFeature('bond_freeze');
  const expert = useUiStore((s) => s.expertControls);
  const navigate = useNavigate();
  const toast = useToast();
  const search = useRouterState({ select: (s) => s.location.search });
  const ligand = ligandParam(search);
  const understood = useUnderstood(draft?.id ?? null);
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchFocus(useCallback(() => searchRef.current?.focus(), []));

  const [rulesOpen, setRulesOpen] = useState(false);
  const [ack, setAck] = useState<AckTarget | null>(null);
  const [assistant, setAssistant] = useState<{ ligand: string; engine: string } | null>(null);
  const [query, setQuery] = useState<LedgerQuery>({ status: 'all', q: '', sort: '', filter: '' });
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState<{ done: number; total: number } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportController = useRef<AbortController | null>(null);
  // The line `The rules are back at their defaults. Undo` stays for a few seconds after a reset, and its Undo is the history's own: it shows only while that reset is the step Undo would take back.
  const [undo, setUndo] = useState<{ label: string } | null>(null);
  const history = useHistory();
  // Where the focus goes when the drawer closes (WCAG 2.4.3): back to the row of the molecule that was open, unless the drawer
  // closed to send the person somewhere (a Decision, the rules), and then there.
  const [restoreFocus, setRestoreFocus] = useState<string | null>(null);
  const openedRef = useRef<string | null>(null);
  const afterClose = useRef<'ledger' | 'decisions' | 'rules'>('ledger');
  useEffect(() => {
    if (ligand) {
      openedRef.current = ligand;
      afterClose.current = 'ledger';
      return;
    }
    const name = openedRef.current;
    openedRef.current = null;
    if (!name) return;
    const target = afterClose.current;
    afterClose.current = 'ledger';
    if (target === 'ledger') {
      setRestoreFocus(name);
      return;
    }
    // The dialog gives the focus back on the next tick; the person's destination comes after it.
    const timer = window.setTimeout(() => focusPlanField('flexibility', target), 0);
    return () => window.clearTimeout(timer);
  }, [ligand]);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 8_000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const options = optionsOf(draft);
  const engines = useMemo(() => selectedEngines(plan, enginesDocs), [plan, enginesDocs]);
  const bands = useMemo(() => bandsOf(plan, enginesDocs), [plan, enginesDocs]);
  const mode: Mode = plan?.flexibility?.mode ?? options.mode ?? 'flexible';
  const decisions = flexDecisions(plan);
  const open = openFlexDecisions(plan);
  const running = auditRunning(plan);
  const planId = plan?.plan_id ?? null;

  const setLigand = useCallback(
    (name: string | null) => {
      void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, ligand: name ?? undefined })) as never });
    },
    [navigate],
  );
  const goTo = useCallback(
    (ref: { step: string; field: string }) => {
      if (ref.step === 'flexibility' && focusPlanField('flexibility', ref.field)) return;
      void navigate({ to: stepHref(ref.step as never) as never, hash: ref.field });
    },
    [navigate],
  );

  // ---- edits: every one is a merge patch of the draft -----------------------------------------------------------------------------
  const reset = () => {
    const meta = settingMeta({ step: 'flexibility', id: 'flexibility:all', label: copy('flex.rules.title'), from: copy('flex.rules.history.changed', { count: plan?.flexibility?.changed_from_defaults?.length ?? 0 }), to: copy('flex.rules.history.defaults'), reset: true });
    setUndo({ label: meta.label ?? '' });
    patch(resetAll(), meta);
    toast(copy('flex.mode.reset_done'));
  };
  const onFlexible = () => {
    if (mode !== 'flexible' || (plan?.flexibility?.changed_from_defaults?.length ?? 0) > 0) reset();
  };
  const onCustom = () => {
    patch(chooseCustom());
    setRulesOpen(true);
  };
  // The defaults the Plan cannot name by itself (the ring opening, the patterns) are the server's: asked while the rules are open and one of those differs.
  const flexKeys = plan?.flexibility?.changed_from_defaults ?? [];
  const flexNow = (plan?.flexibility?.options ?? {}) as Record<string, unknown>;
  const flexDefaults = useFlexibilityDefaultsFor(plan, rulesOpen);
  // What a rule is now, as the person sees it: their own choice, else the default it is at (the Plan's value until they have chosen).
  const ruleNow = (option: string): unknown => (options as Record<string, unknown>)[option] ?? flexDefaultOf(option, flexNow[option], flexKeys, flexDefaults) ?? flexNow[option];
  // Every edit of a rule is one step of Undo, named by what changed (`Amide bonds: Frozen to Rotate`); putting a rule back says what it went back to.
  const ruleMeta = (option: string, to: unknown, reset: boolean): PatchMeta => {
    const back = reset && option !== 'ring_opening' ? flexDefaultOf(option, flexNow[option], flexKeys, flexDefaults) : to;
    return settingMeta({ step: 'flexibility', id: `flexibility:${option}`, label: flexLabelText(option), from: flexValueText(option, ruleNow(option)), to: back === undefined ? copy('ui.setting.col_default') : flexValueText(option, back), reset });
  };
  const patternMeta = (to: number): PatchMeta => settingMeta({ step: 'flexibility', id: 'flexibility:freeze', label: flexLabelText('freeze'), from: copy('flex.rules.pattern.count', { count: options.freeze?.length ?? 0 }), to: copy('flex.rules.pattern.count', { count: to }) });
  const onRule = (option: string, value: string | boolean | { min_ring_size: number } | null) => patch(setOption(mode, option, value), ruleMeta(option, value, value === null));
  const onApplyFreeze = (target: { ligand: string }, request: FreezeApplyRequest) => {
    patch((d) => applyFreeze(d, mode, target.ligand, request.rules, request.scope));
    setAssistant(null);
  };
  const onAnswer = (decision: Decision, option: DecisionOption) => {
    if (decision.kind === 'over_limit' && option.id === 'freeze') {
      const name = decision.affects.ligand_names?.[0];
      const engine = decision.affects.engines[0];
      if (name && engine) setAssistant({ ligand: name, engine });
      else setQuery((q) => ({ ...q, status: 'needs_you' }));
      return;
    }
    answer(decision, option);
  };
  const onAcknowledge = (decision: Decision, option: DecisionOption) => {
    const names = decision.affects.ligand_names;
    setAck({ scope: names && names.length === 1 ? { kind: 'molecule', name: names[0] as string } : { kind: 'set' }, molecules: decision.affects.ligands, decision, option });
  };
  const onAcknowledged = (result: RigidAcknowledgementResult) => {
    const target = ack;
    setAck(null);
    if (target?.decision && target.option) {
      const { decision, option } = target;
      patch((d) => ({ ...answerChange(d, decision, option), acks: [...(d.acks ?? []), result.ack] }));
    } else {
      patch((d) => ({ flexibility: result.patch, acks: [...(d.acks ?? []), result.ack] }));
    }
  };

  const startExport = async () => {
    if (!plan) return;
    const controller = new AbortController();
    exportController.current = controller;
    setExportError(null);
    setExporting({ done: 0, total: 0 });
    try {
      download(await collectAudit(plan, selection, (done, total) => setExporting({ done, total }), controller.signal));
      toast(copy('flex.export.done'));
    } catch (error) {
      if (!controller.signal.aborted) setExportError(asAppError(error).title);
    } finally {
      setExporting(null);
    }
  };

  // ---- the distribution filters the ledger ----------------------------------------------------------------------------------------
  const activeRange = useMemo(() => {
    const f = decodeFilters(query.filter).filters.find((x) => isRangeFilter(x) && x.field === 'free');
    return f && isRangeFilter(f) && f.min !== null && f.max !== null ? { from: f.min, to: f.max } : null;
  }, [query.filter]);
  const onBrush = (range: { from: number; to: number } | null) => setQuery((q) => ({ ...q, filter: range ? encodeFilters([{ field: 'free', min: range.from, max: range.to }]) : '' }));
  const onQuery = useCallback((next: Partial<LedgerQuery>) => setQuery((q) => ({ ...q, ...next })), []);

  // ---- what the page shows --------------------------------------------------------------------------------------------------------
  const rigidAvailable = fixedShape.enabled && flexAudit.enabled;
  const protein = useMemo(() => {
    const withSentence = engines.filter((e) => e.protein?.sentence);
    const distinct = [...new Set(withSentence.map((e) => e.protein?.sentence as string))];
    return distinct.length <= 1 ? distinct : withSentence.map((e) => `${e.name}: ${e.protein?.sentence}`);
  }, [engines]);
  const distributionEngines: DistributionEngine[] = engines.map((e) => ({ id: e.id, name: e.name, max: e.limits?.max_torsions ?? null, source: e.limits?.source ?? null, checkedAt: e.limits?.checked_at ?? null }));
  const gnina: GninaFile | null = (() => {
    const g = engines.find((e) => e.id === 'gnina');
    if (!g || !plan?.flexibility?.gnina_input) return null;
    return { effective: plan.flexibility.gnina_input.effective, reason: plan.flexibility.gnina_input.reason, chosen: options.gnina_input === 'pdbqt' };
  })();
  const perBond = perBondOf(plan, enginesDocs);
  const changedRules = plan?.flexibility?.changed_from_defaults ?? null;
  const showAromaticCut = (plan?.notices ?? []).some((n) => n.code === 'MACRO_KEPT_RIGID');
  // Only an answer the run carries out counts as an answer: a plan made before the third one was taken away reads as not answered.
  const answered = draft?.over_limit_remainder ?? plan?.flexibility?.audit?.remaining_policy ?? null;
  const remainder: Policy | null = answered === 'skip_and_list' || answered === 'fail_visibly' ? answered : null;

  const continueReason = open.length > 0 ? copy('plan.DECISIONS_OPEN.title', { count: open.length }) : running ? copy('flex.page.continue_audit') : undefined;
  // The frame keeps the margin rail still until its text changes, so a fresh object each render is fine (StepFrame).
  const notes = {
    about: copy('flex.page.notes.about'),
    noticed: open.slice(0, 3).map((d) => ({ id: d.id, text: d.question })),
    unsure: mode === 'flexible' ? null : { text: copy('flex.page.notes.unsure'), useThisLabel: copy('ui.action.use_this'), onUseThis: mode === 'rigid' ? () => patch(switchBackToFlexible()) : onFlexible },
  };

  let body;
  if (loading) {
    body = <Skeleton lines={6} label={copy('ui.state.loading')} />;
  } else if (!draft || (plan && plan.molecules === null)) {
    body = (
      <EmptyState
        illustration="no-molecules"
        sentence={copy('flex.page.locked')}
        action={
          <Link to={stepHref('molecules') as never} className="no-underline">
            <Button variant="primary">{copy('flex.page.locked_action')}</Button>
          </Link>
        }
      />
    );
  } else if (!plan) {
    body = planError ? <ErrorPanel error={planError} actions={<Button size="sm" onClick={planApi.refresh}>{copy('ui.action.try_again')}</Button>} /> : <Skeleton lines={6} label={copy('flex.page.computing')} />;
  } else {
    const audit = plan.flexibility.audit;
    body = (
      <>
        <FlexHeadline
          tokens={plan.flexibility.headline}
          plain={plan.flexibility.headline_plain}
          onSlot={goTo}
          stamp={plan.flexibility.stamp === 'rigid_body'}
          protein={protein}
          shape={plan.molecules ? { kind: plan.molecules.shape, seed: plan.molecules.shape_seed } : null}
          updating={phase === 'updating'}
        />
        {auditFailed(plan) || !flexAudit.enabled ? (
          <Banner kind="blocker" title={copy('plan.E_WORKER_UNAVAILABLE.title')}>
            {copy('flex.page.no_audit')}
          </Banner>
        ) : null}
        {running ? (
          <Progress label={copy('plan.auditing.title', { n: formatCount(audit.audited), total: formatCount(audit.of) })} fraction={audit.of > 0 ? audit.audited / audit.of : null} detail={copy('flex.page.audit_progress', { done: formatCount(audit.audited), total: formatCount(audit.of) })} />
        ) : null}

        {started ? (
          <Banner kind="info" title={copy('flex.bonds.read_only')} actions={screenId ? <SoftLink href={`/screens/${screenId}`}>{copy('flex.page.open_screen')}</SoftLink> : undefined} />
        ) : null}

        <ModeCards
          mode={mode}
          rigidAvailable={rigidAvailable}
          rigidWhyNot={copy('ui.state.gated')}
          molecules={plan.molecules?.selected ?? null}
          onFlexible={onFlexible}
          onCustom={onCustom}
          onRigid={() => setAck({ scope: { kind: 'set' }, molecules: plan.molecules?.selected ?? 0 })}
          onSwitchBack={() => patch(switchBackToFlexible())}
          busy={phase === 'updating'}
          lockedReason={lockedReason}
        />
        {undo && history.undoEntry?.label === undo.label ? (
          <p className="flex flex-wrap items-center gap-3 text-sm text-ink-2" role="status" data-undo="">
            {copy('flex.mode.reset_done')}
            <Button
              size="sm"
              onClick={() => {
                history.undo();
                setUndo(null);
              }}
            >
              {copy('ui.action.undo')}
            </Button>
          </p>
        ) : null}

        <RulesPanel
          planId={planId}
          options={options}
          effective={plan.flexibility.options ?? null}
          changed={changedRules}
          expert={expert}
          perBond={perBond}
          showAromaticCut={showAromaticCut}
          open={rulesOpen}
          onOpenChange={setRulesOpen}
          onSet={onRule}
          defaults={flexDefaults}
          onAddPattern={(rule) => patch((d) => addPattern(d, mode, rule), patternMeta((options.freeze?.length ?? 0) + 1))}
          onRemovePattern={(i) => patch((d) => removePattern(d, i), patternMeta(Math.max(0, (options.freeze?.length ?? 0) - 1)))}
          onReset={reset}
          disabledReason={lockedReason ?? (flexAudit.enabled ? undefined : copy('ui.state.gated'))}
        />

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <Distribution histogram={histogramOf(plan)} engines={distributionEngines} caution={bands?.caution_torsions ?? null} active={activeRange} onFilter={onBrush} basis={`plan:${plan.plan_id}`} updating={phase === 'updating'} />
          <EnginesPanel engines={engines} perEngine={plan.flexibility.per_engine} gnina={gnina} onGninaPdbqt={(on) => patch(gninaInput(on))} disabledReason={lockedReason} updating={phase === 'updating'} />
        </div>

        <section className="space-y-3" aria-labelledby="flex-needs-you" data-needs-you-section="" {...planField('flexibility', 'decisions')}>
          <h2 id="flex-needs-you" className="text-md font-[600] text-ink">
            {copy('flex.needs.title', { count: open.length })}
          </h2>
          <DecisionInbox decisions={started ? [] : decisions} onAnswer={onAnswer} onAcknowledge={onAcknowledge} engineName={(id) => engines.find((e) => e.id === id)?.name ?? id} policiesHref="/settings/policies" emptyText={copy('flex.needs.none')} />
        </section>

        {auditSampled(plan) ? <SampledAudit plan={plan} engines={engines} value={remainder} onChange={(value) => patch({ over_limit_remainder: value })} disabledReason={lockedReason ?? (flexAudit.enabled ? undefined : copy('ui.state.gated'))} /> : null}

        {exportError ? <Banner kind="failure" title={copy('flex.export.failed', { reason: exportError })} onDismiss={() => setExportError(null)} /> : null}
        <Ledger
          planId={plan.plan_id}
          engines={engines}
          query={query}
          onQuery={onQuery}
          auditing={running}
          onOpen={setLigand}
          selection={selection}
          onSelection={setSelection}
          onExport={() => void startExport()}
          exporting={exporting}
          onCancelExport={() => exportController.current?.abort()}
          searchRef={searchRef}
          understood={understood.all}
          restoreFocusTo={restoreFocus}
          onFocusRestored={() => setRestoreFocus(null)}
        />

        <NotSampled />
        <ChemistryPanel plan={plan} />
      </>
    );
  }

  return (
    <StepFrame step="flexibility" title={copy('flex.page.title')} notes={notes} continueDisabledReason={continueReason}>
      <div className="space-y-6" data-flexibility-page="" data-mode={mode}>
        {body}
      </div>
      {plan ? (
        <AuditDrawer
          planId={plan.plan_id}
          ligand={ligand}
          onClose={() => setLigand(null)}
          engines={engines}
          bands={bands}
          mode={mode}
          draft={draft}
          patch={patch}
          canFreezeBond={bondFreeze.enabled}
          expert={expert}
          onDecide={() => {
            afterClose.current = 'decisions';
          }}
          onOpenAssistant={(name, engine) => setAssistant({ ligand: name, engine })}
          onOpenRules={() => {
            afterClose.current = 'rules';
            setRulesOpen(true);
          }}
          onGninaPdbqt={() => patch(gninaInput(true))}
          understood={understood.all}
          onUnderstand={understood.add}
          readOnly={started}
        />
      ) : null}
      {plan && assistant ? <AssistantHost planId={plan.plan_id} ligand={assistant.ligand} engine={assistant.engine} canFreezeBond={bondFreeze.enabled} onApply={(request) => onApplyFreeze(assistant, request)} onClose={() => setAssistant(null)} /> : null}
      <RigidAcknowledgement open={ack !== null} onOpenChange={(o) => (o ? undefined : setAck(null))} molecules={ack?.molecules ?? 0} scope={ack?.scope ?? { kind: 'set' }} onAcknowledge={onAcknowledged} />
    </StepFrame>
  );
}
