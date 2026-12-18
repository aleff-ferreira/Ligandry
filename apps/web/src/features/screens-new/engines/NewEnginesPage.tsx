// NEW.ENGINES (UX_SPEC 4.4, route /screens/new/engines, "How should we dock?"): one card per engine in the fixed order, with
// effort presets, Fine-tuning generated from each engine's schema, a concrete seed, the hardware and, with two or more engines,
// how to combine their results. Engine facts, limits, presets and forms come from `GET /api/engines`, `GET
// /api/engines/{id}/schema` and the Plan; the page holds none of them (L2). Owner: W6.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { asAppError, consensusPresetsQuery, engineSchemaQuery, enginesQuery, type EngineDoc } from '../../../shared/api';
import { normalizePresets, normalizeSchema } from '../../../shared/form';
import { formatList } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { DecisionInbox, NaTzPanel, SoftLink, StepFrame, canSelectEngine, focusPlanField, openDecisions, useDecisionActions, useWizard, type PatchMeta } from '../../../shared/plan';
import { useFeature, useFixRunner, type MarginNotes } from '../../../shared/shell';
import { Button, EmptyState, ErrorPanel, Skeleton } from '../../../shared/ui';
import { EngineCard } from './EngineCard';
import { devicesQuery, editEngine, isReady, isUsed, readDevices, readyEnginesChange, recommendedFirst, sortEngines, type DraftEngine } from './engineModel';
import { CombineEngines, Hardware, Repeatability } from './Sections';

function EngineCardContainer({ engine, recommended }: { engine: EngineDoc; recommended: boolean }) {
  const { draft, patch, planApi } = useWizard();
  const { applyFix } = useDecisionActions();
  const runFix = useFixRunner(applyFix);
  const schemaQuery = useQuery({ ...engineSchemaQuery(engine.id), enabled: canSelectEngine(engine) });
  const schema = useMemo(() => (schemaQuery.data ? normalizeSchema(schemaQuery.data) : null), [schemaQuery.data]);
  const presets = useMemo(() => {
    const own = normalizePresets(engine.presets);
    return own.length > 0 ? own : (schema?.presets ?? []);
  }, [engine.presets, schema]);
  const planEngine = planApi.plan?.engines.find((e) => e.id === engine.id);
  // An engine the draft does not list yet is added with the preset it recommends (Balanced), not the first of its list (Fast triage).
  const onEdit = (mutate: (entry: DraftEngine) => DraftEngine, meta?: PatchMeta) => patch((d) => editEngine(d, engine.id, mutate, recommendedFirst(presets)), meta);
  return (
    <EngineCard
      engine={engine}
      draftEngine={draft?.engines?.find((e) => e.id === engine.id)}
      planEngine={planEngine}
      planCurrent={planApi.phase === 'ready'}
      schema={schema}
      presets={presets}
      onEdit={onEdit}
      onFix={runFix}
      recommended={recommended}
      noDraft={!draft}
    />
  );
}

export function NewEnginesPage() {
  const engines = useQuery(enginesQuery());
  const consensus = useQuery(consensusPresetsQuery());
  const devices = useQuery(devicesQuery());
  const { draft, patch, planApi } = useWizard();
  const { plan } = planApi;
  const { answer } = useDecisionActions();
  const replicates = useFeature('replicate_runs');
  const list = useMemo(() => sortEngines(engines.data ?? []), [engines.data]);
  const names = useMemo(() => new Map(list.map((e) => [e.id, e.name])), [list]);
  const nameOf = (id: string) => names.get(id) ?? id;
  const readyIds = list.filter(isReady).map((e) => e.id);
  const usedIds = (draft?.engines ?? []).filter(isUsed).map((e) => e.id);
  // With no draft yet, the recommendation is what is shown: the engines that are ready (4.4). It is written only by the first edit.
  const shownUsed = draft ? usedIds : readyIds;
  const stepDecisions = (plan?.decisions ?? []).filter((d) => d.step === 'engines');
  // The presets an engine offers: its own list, else its schema's (the card reads them the same way).
  const queryClient = useQueryClient();
  const presetsOf = (id: string) => {
    const own = normalizePresets(list.find((e) => e.id === id)?.presets);
    if (own.length > 0) return own;
    const schema = queryClient.getQueryData(engineSchemaQuery(id).queryKey);
    return schema ? normalizeSchema(schema).presets : [];
  };

  const notes = useMemo<MarginNotes>(() => {
    const noticed = (plan?.engines ?? []).flatMap((pe) =>
      (pe.rules ?? [])
        .filter((n) => n.severity !== 'info')
        .map((n) => ({ id: `${pe.id}:${n.id}`, text: n.title, href: `/screens/new/engines#${encodeURIComponent(pe.id)}`, onFocus: () => void focusPlanField('engines', pe.id) })),
    );
    const differs = readyIds.length > 0 && (readyIds.length !== usedIds.length || readyIds.some((id) => !usedIds.includes(id)));
    return {
      about: copy('plan.engines.about'),
      noticed,
      unsure:
        draft && differs
          ? {
              text: copy('plan.engines.unsure', { engines: formatList(readyIds.map(nameOf)) }),
              // A new draft lists no engine: the ready ones are added, not only switched (F161).
              onUseThis: () => patch((d) => readyEnginesChange(d, readyIds, presetsOf)),
            }
          : null,
    };
    // `nameOf` and `patch` are stable for a render; the notes change when the Plan or the choice does.
  }, [plan, list, readyIds.join('|'), usedIds.join('|'), draft?.id]);

  return (
    <StepFrame
      step="engines"
      title={copy('plan.engines.title')}
      notes={notes}
      continueDisabledReason={draft && shownUsed.length === 0 ? copy('plan.engines.none_selected') : undefined}
    >
      <div className="space-y-6" data-new-engines="">
        {!draft ? <p className="text-sm text-ink-2">{copy('plan.engines.no_draft')}</p> : null}

        {openDecisions(plan).some((d) => d.step === 'engines') ? (
          <section aria-label={copy('plan.engines.decisions')} className="space-y-3" data-engine-decisions="">
            <DecisionInbox decisions={stepDecisions} onAnswer={answer} engineName={nameOf} policiesHref="/settings/policies" showAnswered={false} />
          </section>
        ) : null}

        {/* The AutoDock4Zn NA-TZ retype: drawn only when supplied maps with TZ atoms meet molecules with atoms typed NA (API_CONTRACT 5.9a) */}
        <NaTzPanel />

        {engines.isPending ? (
          <Skeleton lines={6} label={copy('ui.state.loading')} />
        ) : engines.error ? (
          <ErrorPanel
            error={asAppError(engines.error)}
            actions={
              <Button size="sm" onClick={() => void engines.refetch()}>
                {copy('ui.action.try_again')}
              </Button>
            }
          />
        ) : list.length === 0 ? (
          <EmptyState sentence={copy('plan.engines.none')} action={<SoftLink href="/setup/check" className="no-underline"><Button variant="primary">{copy('plan.engines.set_up')}</Button></SoftLink>} />
        ) : (
          <div className="space-y-4">
            {list.map((engine) => (
              <EngineCardContainer key={engine.id} engine={engine} recommended={isReady(engine)} />
            ))}
          </div>
        )}

        {draft && shownUsed.length > 0 ? (
          <>
            <Repeatability draft={draft} plan={plan} patch={patch} replicatesEnabled={replicates.enabled} replicatesReason={replicates.reason} />
            <Hardware draft={draft} devices={readDevices(devices.data)} engines={list} patch={patch} />
            {shownUsed.length > 1 ? <CombineEngines draft={draft} presets={consensus.data?.presets ?? []} engineNames={nameOf} patch={patch} /> : null}
          </>
        ) : null}

      </div>
    </StepFrame>
  );
}
