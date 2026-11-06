// FreezeAssistant (UX_SPEC 5.7, owner W7): "freeze bonds so this molecule fits". It PROPOSES and never applies: every
// proposal is a diff with a live counter, every number in it comes from POST .../whatif (the page counts nothing), the
// order is the server's (polar-H, symmetric tops, esters, bonds that move at most 3 heavy atoms, side chains), backbone
// bonds are never suggested and a backbone bond chosen by hand shows `This changes the molecule's overall shape.` first.
// When a class is not enough it says so and offers the next one instead of reaching further. One click applies.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { keyboardMap } from '../lib';
import { copy } from '../messages';
import { Button, Sheet, StatusPill, cn } from '../ui';
import { FocusSafeFigure as Figure } from './FocusSafeFigure';
import { BondList } from './BondList';
import { engineName } from './engines';
import { MoleculeDrawing } from './MoleculeDrawing';
import { signed } from './reasons';
import { useAsync } from './use-async';
import { bondKey, type AuditBond, type BondKey, type FlexAudit, type FreezeRule, type RulePreview, type WhatIf, type WhatIfIn } from './types';

export interface FreezeApplyRequest {
  /** `ligand`: this molecule only; `set`: every molecule matching the rule. */
  scope: 'ligand' | 'set';
  rules: FreezeRule[];
  /** What was applied, in the server's words (`OH and NH hydrogens (polar-H)`). */
  label: string;
}

export interface FreezeAssistantPanelProps {
  ligand: string;
  /** The engine whose limit the molecule must fit (an engine id). */
  engine: string;
  audit: FlexAudit | null;
  /** The server computes every count: POST /api/plan/{id}/ligands/{name}/whatif (7.6). Pure; the assistant never writes. */
  whatIf: (body: WhatIfIn) => Promise<WhatIf>;
  /** POST /api/plan/rules/preview (7.7), for `412 bonds in 188 molecules`. */
  previewRule?: (rule: FreezeRule) => Promise<RulePreview>;
  /** Capability `bond_freeze`: without it the choosing of single bonds is hidden and only the rules remain. */
  canFreezeBond: boolean;
  onApply: (request: FreezeApplyRequest) => void;
  onCancel: () => void;
  /** Keep undo and redo bound to the keyboard while this is open. */
  active?: boolean;
}

interface Snapshot {
  suggestion: number | null;
  picks: BondKey[];
}
const EMPTY: Snapshot = { suggestion: null, picks: [] };

function Counter({ before, after, max, fitsNow, name, engine, basis, labelId }: { before: number | null; after: number | null; max: number | null; fitsNow: boolean | null; name: string; engine: string; basis: string; labelId: string }) {
  if (before === null || after === null) return <p className="text-sm text-ink-2">{copy('flex.assistant.loading')}</p>;
  const meterText = max === null ? copy('flex.assistant.unlimited', { engine: engineName(engine) }) : `${after} / ${max}`;
  const ratio = max && max > 0 ? Math.min(1, after / max) : 0;
  return (
    <div className="space-y-2" data-assistant-counter="">
      <p className="text-sm text-ink-2" id={labelId}>
        {copy('flex.assistant.counter', { name, engine: engineName(engine) })}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-lg font-[600]">
        <Figure figure={{ state: 'value', value: before }} kind="count" basis={basis} />
        <span aria-hidden="true">→</span>
        <Figure figure={{ state: 'value', value: after }} kind="count" basis={basis} />
        {max !== null ? (
          <>
            <span aria-hidden="true">/</span>
            <Figure figure={{ state: 'value', value: max }} kind="count" basis={`probe:${engine}`} />
          </>
        ) : null}
        {fitsNow === null ? null : fitsNow ? <StatusPill kind="ok" word={copy('flex.assistant.fits')} /> : <StatusPill kind="heads_up" word={copy('flex.assistant.over')} />}
      </div>
      {max !== null ? (
        <div
          role="meter"
          aria-labelledby={labelId}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={Math.min(after, max)}
          aria-valuetext={`${meterText}${fitsNow === null ? '' : ` ${fitsNow ? copy('flex.assistant.fits') : copy('flex.assistant.over')}`}`}
          className="h-2 w-full overflow-hidden rounded-pill border border-line-2 bg-inset"
          data-meter=""
        >
          <div className={cn('h-full', fitsNow === false ? 'bg-ink-3' : 'bg-ink')} style={{ width: `${ratio * 100}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/** The body of the assistant, usable inline (the gallery) or inside the sheet. */
export function FreezeAssistantPanel({ ligand, engine, audit, whatIf, previewRule, canFreezeBond, onApply, onCancel, active = true }: FreezeAssistantPanelProps) {
  const [history, setHistory] = useState<{ past: Snapshot[]; present: Snapshot; future: Snapshot[] }>({ past: [], present: EMPTY, future: [] });
  const [scope, setScope] = useState<'ligand' | 'set'>('ligand');
  const [pendingBackbone, setPendingBackbone] = useState<AuditBond | null>(null);
  const [showList, setShowList] = useState(false);
  const uid = useId();
  const { present } = history;
  const bondsByKey = useMemo(() => new Map((audit?.bonds ?? []).map((b) => [bondKey(b.a, b.b), b] as const)), [audit]);

  const base = useAsync<WhatIf>(`base:${ligand}:${engine}`, () => whatIf({ changes: {} }));
  const suggestions = base.state === 'ready' ? base.data.suggestions : [];
  const suggestion = suggestions.find((s) => s.order === present.suggestion) ?? null;

  const rules: FreezeRule[] = useMemo(() => {
    const out: FreezeRule[] = [];
    if (suggestion) out.push(suggestion.rule);
    for (const key of present.picks) {
      const bond = bondsByKey.get(key);
      if (bond && audit) out.push({ kind: 'pair', ligand, a: bond.a, b: bond.b, input_sha: audit.source.input_sha });
    }
    return out;
  }, [suggestion, present.picks, bondsByKey, audit, ligand]);

  const proposal = useAsync<WhatIf>(rules.length > 0 ? `proposal:${ligand}:${engine}:${JSON.stringify(rules)}` : null, () => whatIf({ changes: {}, freeze: rules }), 250);

  const setRule = suggestion && suggestion.rule.kind !== 'pair' && present.picks.length === 0 ? suggestion.rule : null;
  const setPreview = useAsync<RulePreview>(setRule && previewRule ? `rule:${JSON.stringify(setRule)}` : null, () => (setRule && previewRule ? previewRule(setRule) : Promise.reject(new Error('no preview'))));
  const setAllowed = setRule !== null && previewRule !== undefined;
  const effectiveScope = setAllowed ? scope : 'ligand';

  const commit = (next: Snapshot) => setHistory((h) => ({ past: [...h.past, h.present], present: next, future: [] }));
  const undo = () =>
    setHistory((h) => {
      const prev = h.past[h.past.length - 1];
      return prev ? { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] } : h;
    });
  const redo = () =>
    setHistory((h) => {
      const next = h.future[0];
      return next ? { past: [...h.past, h.present], present: next, future: h.future.slice(1) } : h;
    });

  // Undo and redo are the editors' keys of 2.7 (box editor, freeze assistant); they are bound only while this is open.
  const undoRef = useRef(undo);
  const redoRef = useRef(redo);
  undoRef.current = undo;
  redoRef.current = redo;
  useEffect(() => {
    if (!active) return;
    const offUndo = keyboardMap.register({ id: 'freeze.undo', keys: 'ctrl+z', description: 'ui.keys.undo', scope: 'ui.keys.scope.editors', handler: (e) => { e.preventDefault(); undoRef.current(); } });
    const offRedo = keyboardMap.register({ id: 'freeze.redo', keys: 'ctrl+shift+z', description: 'ui.keys.redo', scope: 'ui.keys.scope.editors', handler: (e) => { e.preventDefault(); redoRef.current(); } });
    return () => {
      offUndo();
      offRedo();
    };
  }, [active]);

  const toggleBond = (bond: AuditBond) => {
    const key = bondKey(bond.a, bond.b);
    if (present.picks.includes(key)) {
      commit({ ...present, picks: present.picks.filter((k) => k !== key) });
      return;
    }
    if (bond.backbone) {
      setPendingBackbone(bond);
      return;
    }
    commit({ ...present, picks: [...present.picks, key] });
  };

  const whatBefore = base.state === 'ready' ? base.data.before.free : null;
  const baseFit = base.state === 'ready' ? base.data.fits[engine] : undefined;
  const showing = rules.length > 0 && proposal.state === 'ready' ? proposal.data : base.state === 'ready' ? base.data : null;
  const fit = showing ? showing.fits[engine] : undefined;
  const after = rules.length > 0 && proposal.state !== 'ready' ? null : (fit?.free_after ?? null);
  const notEnough = rules.length > 0 && proposal.state === 'ready' ? proposal.data.not_enough : null;
  const picked = new Set<BondKey>(present.picks);
  const basis = `whatif:${ligand}`;
  const canApply = rules.length > 0 && proposal.state === 'ready';
  const label = suggestion?.label ?? (present.picks.length > 0 ? present.picks.map((k) => bondsByKey.get(k)?.atoms ?? k).join(', ') : '');

  const apply = (request: FreezeApplyRequest) => onApply(request);

  return (
    <div className="space-y-5" data-freeze-assistant="" data-ligand={ligand}>
      {base.state === 'error' ? <p className="text-sm text-ink-2" role="alert">{copy('flex.assistant.failed', { reason: base.message })}</p> : null}
      <Counter before={whatBefore} after={after} max={fit?.max ?? baseFit?.max ?? null} fitsNow={fit ? fit.after : null} name={ligand} engine={engine} basis={basis} labelId={`${uid}-counter`} />

      {notEnough ? (
        <div className="space-y-1 rounded-2 border border-line-2 bg-surface-2 p-3 text-sm" role="status" data-not-enough="">
          <p className="text-ink">{copy('flex.assistant.not_enough', { what: label, count: notEnough.still_over_by })}</p>
          <p className="text-ink-2">{copy('flex.assistant.next_class', { label: notEnough.next_class })}</p>
        </div>
      ) : null}

      <section aria-labelledby={`${uid}-sg`} className="space-y-2">
        <h3 id={`${uid}-sg`} className="text-sm font-[600] text-ink">
          {copy('flex.assistant.suggestions')}
        </h3>
        {base.state === 'loading' ? <p className="text-sm text-ink-2">{copy('flex.assistant.loading')}</p> : null}
        <ol className="space-y-2">
          {suggestions.map((s) => {
            const previewing = present.suggestion === s.order;
            const none = !s.applies || s.delta_free === 0;
            return (
              <li key={s.order} className="rounded-2 border border-line-2 bg-surface-1 p-3" data-suggestion={s.order} data-previewing={previewing || undefined}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-baseline gap-2">
                    <span className="num text-ink-3">{s.order}</span>
                    <span className="font-[500] text-ink">{s.label}</span>
                    <span className="num text-ink-2">{signed(s.delta_free)}</span>
                    <span className="text-sm text-ink-2">
                      {s.fits[engine] ? copy('flex.assistant.fits') : copy('flex.assistant.over')}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      pressed={previewing}
                      aria-label={`${previewing ? copy('flex.assistant.previewing') : copy('flex.assistant.preview')} ${s.label}`}
                      disabledReason={none ? copy('flex.assistant.applies_to_nothing') : undefined}
                      onClick={() => commit({ ...present, suggestion: previewing ? null : s.order })}
                    >
                      {previewing ? copy('flex.assistant.previewing') : copy('flex.assistant.preview')}
                    </Button>
                    {!none ? (
                      <Button size="sm" aria-label={`${copy('flex.assistant.apply')} ${s.label}`} onClick={() => apply({ scope: effectiveScope, rules: [s.rule], label: s.label })} data-suggestion-apply={s.order}>
                        {copy('flex.assistant.apply')}
                      </Button>
                    ) : null}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {canFreezeBond && audit ? (
        <section className="space-y-2">
          <p className="text-sm text-ink-2">{copy('flex.assistant.manual')}</p>
          {audit.drawing ? (
            <MoleculeDrawing
              drawing={audit.drawing}
              name={ligand}
              mode="audit"
              size={200}
              legend={false}
              selected={null}
              onBondSelect={(key) => {
                const bond = bondsByKey.get(key);
                if (bond && bond.state === 'free') toggleBond(bond);
              }}
            />
          ) : null}
          <div>
            <Button size="sm" aria-expanded={showList} onClick={() => setShowList((v) => !v)}>
              {copy('flex.bonds.list_label', { name: ligand })}
            </Button>
          </div>
          {showList ? <BondList name={ligand} bonds={audit.bonds} counts={audit.counts} perBond={audit.penalty_kcal.per_free_bond} canFreezeBond readOnly={false} pick={{ picked, onToggle: toggleBond }} /> : null}
          {pendingBackbone ? (
            <div className="space-y-2 rounded-2 border-2 border-ink p-3" role="alertdialog" aria-label={copy('flex.assistant.backbone_warning')} data-backbone-warning="">
              <p className="font-[500] text-ink">{copy('flex.assistant.backbone_warning')}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={() => setPendingBackbone(null)}>
                  {copy('flex.assistant.cancel')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    const key = bondKey(pendingBackbone.a, pendingBackbone.b);
                    commit({ ...present, picks: [...present.picks, key] });
                    setPendingBackbone(null);
                  }}
                >
                  {copy('flex.assistant.backbone_confirm')}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <p className="text-sm text-ink-2" data-no-hook="">{copy('flex.assistant.no_hook')}</p>
      )}

      <fieldset className="space-y-2 border-0 p-0">
        <legend className="mb-1 text-sm font-[600] text-ink">{copy('flex.assistant.scope')}</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name={`scope-${ligand}`} className="mt-1" checked={effectiveScope === 'ligand'} onChange={() => setScope('ligand')} />
          <span>{copy('flex.assistant.scope_one')}</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name={`scope-${ligand}`} className="mt-1" checked={effectiveScope === 'set'} disabled={!setAllowed} onChange={() => setScope('set')} aria-describedby={setAllowed ? undefined : `${uid}-scope-why`} />
          <span>
            {setPreview.state === 'ready' ? copy('flex.assistant.scope_set', { bonds: setPreview.data.matches.bonds, molecules: setPreview.data.matches.molecules }) : copy('flex.assistant.scope_set', { bonds: '…', molecules: '…' })}
            {!setAllowed ? (
              <span id={`${uid}-scope-why`} className="block text-ink-2">
                {copy('flex.assistant.scope_set_needs_rule')}
              </span>
            ) : null}
          </span>
        </label>
      </fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={undo} disabledReason={history.past.length === 0 ? copy('flex.assistant.nothing_to_undo') : undefined}>
            {copy('flex.assistant.undo')}
          </Button>
          <Button size="sm" onClick={redo} disabledReason={history.future.length === 0 ? copy('flex.assistant.nothing_to_redo') : undefined}>
            {copy('flex.assistant.redo')}
          </Button>
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <Button onClick={onCancel}>{copy('flex.assistant.cancel')}</Button>
          <Button
            variant="primary"
            disabledReason={canApply ? undefined : copy('flex.assistant.choose_first')}
            onClick={() => apply({ scope: effectiveScope, rules, label })}
            data-assistant-apply=""
          >
            {effectiveScope === 'set' ? copy('flex.assistant.apply_set') : copy('flex.assistant.apply_one')}
          </Button>
        </span>
      </div>
    </div>
  );
}

export interface FreezeAssistantProps extends Omit<FreezeAssistantPanelProps, 'onCancel' | 'active'> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The right-hand sheet of 5.7: opened from the over-limit card, the drawer or the ledger. */
export function FreezeAssistant({ open, onOpenChange, ...panel }: FreezeAssistantProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={copy('flex.assistant.title', { name: panel.ligand, engine: engineName(panel.engine) })}>
      {open ? <FreezeAssistantPanel {...panel} onCancel={() => onOpenChange(false)} /> : null}
    </Sheet>
  );
}
