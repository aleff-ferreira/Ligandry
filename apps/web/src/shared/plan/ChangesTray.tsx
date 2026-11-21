// The settings tray (UX_SPEC 4.7: "every default is visible ... and resets with one click"; 4.4 "Reset"): a compact list, reachable from
// every step, of the settings that differ from their recommended defaults, each with what it was and what it is, a Reset of its own, and
// Reset all. Undo and Redo take the last settings change back and forward (Ctrl+Z and Ctrl+Shift+Z outside text fields). Everything it
// lists is read from the draft, the engine descriptions and the Plan: the page invents no default (L2).
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Redo2, RotateCcw, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Draft, EngineDoc } from '../api';
import { engineSchemaQuery, enginesQuery, receptorQuery, type ReceptorChoices } from '../api';
import { normalizeSchema, type NormalizedSchema } from '../form';
import { announce } from '../lib';
import { copy, copyCode } from '../messages';
import { Button, Popover, ResetButton } from '../ui';
import { collectChanges, composeResets, settingMeta, type SettingChange } from './changes';
import { useFlexibilityDefaultsFor } from './WhatIf';
import { useDefaults } from './defaults';
import { isUsed } from './engineEdits';
import { useHistory, useWizard } from './hooks';
import { stepHref, type WizardStepId } from './model';
import { applyReceptorChoices, restoreLabel, useReceptorEdits } from './receptorChoices';
import { normalizeReceptor } from './receptor';
import { SoftLink } from './SoftLink';

const engineReady = (doc: EngineDoc): boolean => doc.state === 'ready' || (doc.state === undefined && doc.installed);

/** The settings that differ from their defaults, from the draft, the engine descriptions, their schemas and the Plan. */
export function useSettingChanges(open = false): { changes: SettingChange[]; draft: Draft | null; receptorId: string | null } {
  const { draft, planApi } = useWizard();
  const defaults = useDefaults();
  const queryClient = useQueryClient();
  // The default of a Flexibility option that the Plan cannot tell by itself (a three-valued option, the patterns) is the server's too: asked only while the tray is open.
  const flexDefaults = useFlexibilityDefaultsFor(planApi.plan, open);
  const receptorId = draft?.target?.receptor_id ?? null;
  const receptorDoc = useQuery({ ...receptorQuery(receptorId ?? ''), enabled: Boolean(receptorId) });
  const receptor = useMemo(() => (receptorDoc.data ? normalizeReceptor(receptorDoc.data) : null), [receptorDoc.data]);
  const engines = useQuery(enginesQuery());
  const list = engines.data;
  const usedIds = (draft?.engines ?? []).filter(isUsed).map((e) => e.id);
  const readyIds = usedIds.filter((id) => list?.some((e) => e.id === id && engineReady(e)));
  const results = useQueries({ queries: readyIds.map((id) => engineSchemaQuery(id)) });
  const stamp = results.map((r) => r.dataUpdatedAt).join('|');
  const schemas = useMemo(() => {
    const out: Record<string, NormalizedSchema | null> = {};
    readyIds.forEach((id, i) => {
      const data = results[i]?.data;
      out[id] = data ? normalizeSchema(data) : null;
    });
    return out;
    // `stamp` changes when any schema arrives.
  }, [readyIds.join('|'), stamp]);
  const changes = useMemo(
    () => collectChanges({ draft, plan: planApi.plan, engines: list ?? [], schemas, defaults, receptor, flexDefaults, applyChoices: (choices: ReceptorChoices) => receptor && void applyReceptorChoices(queryClient, receptor, choices) }),
    [draft, planApi.plan, list, schemas, defaults.doc, receptor, flexDefaults],
  );
  return { changes, draft, receptorId };
}

const stepName = (step: string): string => copyCode('ui', 'new_wizard.step', step);

function EntryRow({ change, onReset, onClose }: { change: SettingChange; onReset: (change: SettingChange) => void; onClose: () => void }) {
  return (
    <li className="space-y-1 border-t border-line py-2 first:border-t-0" data-change={change.id}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-[500] text-ink">
          {change.group ? <span className="text-ink-3">{change.group} · </span> : null}
          {change.label}
        </span>
        <span className="flex items-center gap-1">
          {change.reset || change.action ? <ResetButton onReset={() => onReset(change)} label={copy('plan.settings.reset_entry', { label: change.label })} to={change.from ? copy('ui.setting.reset_to', { value: change.from }) : undefined} /> : null}
          <SoftLink href={`${stepHref(change.step)}#${encodeURIComponent(change.field)}`} onClick={onClose} className="text-xs text-ink-2 underline underline-offset-2">
            {copy('plan.settings.open_step', { step: stepName(change.step) })}
          </SoftLink>
        </span>
      </div>
      {change.from || change.to ? (
        <p className="quantity flex flex-wrap items-baseline gap-x-2 text-sm">
          {change.from ? <span className="text-ink-3 line-through">{change.from}</span> : null}
          {change.from ? <span aria-hidden="true">→</span> : null}
          {change.from ? <span className="sr-only">{copy('ui.setting.became')}</span> : null}
          <span className="text-ink">{change.to}</span>
        </p>
      ) : null}
    </li>
  );
}

export function ChangesTray({ step, className }: { step: WizardStepId; className?: string }) {
  const { patch } = useWizard();
  const [open, setOpen] = useState(false);
  const { changes, draft, receptorId } = useSettingChanges(open);
  const receptorEdits = useReceptorEdits(receptorId);
  const history = useHistory();
  const count = changes.length;
  const can = (c: SettingChange) => Boolean(c.reset || c.action);
  const here = changes.filter((c) => c.step === step && can(c));
  const resettable = changes.filter(can);
  const title = copy('plan.settings.tray_title');

  const resetMany = (list: SettingChange[]) => {
    // The receptor's choices are requests of their own, each one recorded and restorable; the rest is one step of the draft's history.
    for (const c of list) c.action?.();
    const delta = draft ? composeResets(list, draft) : null;
    if (delta) patch(delta, { step, label: copy('plan.settings.reset_label', { count: list.length }) });
    announce(copy('plan.settings.reset_done', { count: list.length }), { politeness: 'polite' });
  };
  const resetOne = (change: SettingChange) => {
    if (change.action) return change.action();
    if (!draft || !change.reset) return;
    const delta = composeResets([change], draft);
    if (!delta) return;
    patch(delta, settingMeta({ step: change.step, id: change.id, label: change.label, from: change.to, to: change.from || copy('ui.setting.col_default'), reset: true }));
  };

  const byStep = new Map<string, SettingChange[]>();
  for (const c of changes) byStep.set(c.step, [...(byStep.get(c.step) ?? []), c]);

  return (
    <Popover
      label={title}
      side="top"
      align="start"
      open={open}
      onOpenChange={setOpen}
      className="max-h-[min(34rem,70vh)] w-[min(34rem,calc(100vw-2*var(--gutter)))] overflow-y-auto"
      trigger={
        <Button icon={<ListChecks size={16} />} className={className} data-changes-tray={count} aria-haspopup="dialog" aria-label={count > 0 ? copy('plan.settings.tray_button', { count }) : copy('plan.settings.tray_none_label')}>
          <span className="max-sm:sr-only">{count > 0 ? copy('plan.settings.tray_short', { count }) : copy('plan.settings.tray_button_none')}</span>
          {count > 0 ? (
            <span className="num sm:hidden" aria-hidden="true">
              {count}
            </span>
          ) : null}
        </Button>
      }
    >
      <div className="space-y-3" data-changes-body="">
        <h2 className="text-md font-[600] text-ink">{title}</h2>
        {count === 0 ? <p className="text-ink-2" data-changes-none="">{copy('plan.settings.tray_none')}</p> : <p className="text-sm text-ink-2">{copy('plan.settings.tray_intro')}</p>}

        {history.undoEntry || history.redoEntry ? (
          <div className="flex flex-wrap items-center gap-2" data-history="">
            {history.undoEntry ? (
              <Button size="sm" onClick={history.undo} icon={<Undo2 size={14} />} title={copy('plan.settings.undo_what', { what: history.undoEntry.label })} aria-keyshortcuts="Control+Z" data-undo="">
                {copy('plan.settings.undo')}
              </Button>
            ) : null}
            {history.redoEntry ? (
              <Button size="sm" onClick={history.redo} icon={<Redo2 size={14} />} title={copy('plan.settings.redo_what', { what: history.redoEntry.label })} aria-keyshortcuts="Control+Shift+Z" data-redo="">
                {copy('plan.settings.redo')}
              </Button>
            ) : null}
            <span className="min-w-0 flex-1 text-xs text-ink-3" data-history-label="">
              {history.undoEntry ? copy('plan.settings.undo_what', { what: history.undoEntry.label }) : copy('plan.settings.redo_what', { what: history.redoEntry?.label ?? '' })}
            </span>
          </div>
        ) : null}

        {[...byStep.entries()].map(([id, list]) => (
          <section key={id} aria-label={stepName(id)} className="space-y-0">
            <h3 className="legend pb-1">{stepName(id)}</h3>
            <ul>
              {list.map((c) => (
                <EntryRow key={c.id} change={c} onReset={resetOne} onClose={() => setOpen(false)} />
              ))}
            </ul>
          </section>
        ))}

        {receptorEdits.length > 0 ? (
          <section aria-label={copy('plan.settings.recent_target')} className="space-y-1" data-recent-target="">
            <h3 className="legend pb-1">{copy('plan.settings.recent_target')}</h3>
            <p className="text-xs text-ink-3">{copy('plan.settings.recent_target_intro')}</p>
            <ul>
              {receptorEdits.slice(0, 5).map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-line py-2 first:border-t-0" data-receptor-edit={e.key}>
                  <span className="quantity text-sm">
                    <span className="font-[500] text-ink">{e.label}</span> <span className="text-ink-3 line-through">{e.from}</span> <span aria-hidden="true">→</span> <span className="sr-only">{copy('ui.setting.became')}</span> <span className="text-ink">{e.to}</span>
                  </span>
                  <Button size="sm" variant="ghost" onClick={e.restore} icon={<Undo2 size={14} />}>
                    {restoreLabel(e.from)}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {resettable.length > 0 ? (
          <footer className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <Button variant="primary" size="sm" onClick={() => resetMany(resettable)} icon={<RotateCcw size={14} />} data-reset-all="">
              {copy('plan.settings.reset_all')}
            </Button>
            {here.length > 0 && here.length < resettable.length ? (
              <Button size="sm" onClick={() => resetMany(here)} data-reset-step="">
                {copy('plan.settings.reset_step')}
              </Button>
            ) : null}
          </footer>
        ) : null}
      </div>
    </Popover>
  );
}
