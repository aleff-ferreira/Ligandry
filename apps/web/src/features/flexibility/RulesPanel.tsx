// Rules for the whole set (UX_SPEC 5.4, owner W7): collapsed by default, the header says how many are changed. Every row
// shows what it does, what it costs and what changing it would do to THIS set, which the server works out
// (POST /api/plan/rules/preview). Flexibility controls are never inside Advanced (U6): only the Expert rows wait for the
// Expert switch. The panel writes nothing itself: each choice is handed to the page, which edits the draft.
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { formatCount } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { engineName, signed, type FlexibilityOptions, type FreezeRule, type RulePreview } from '../../shared/chem';
import { WhyNot, planField } from '../../shared/plan';
import { Button, ProvenanceChip, SegmentedControl, TextField, cn } from '../../shared/ui';
import { postRulePreview } from './api';

type Option = 'amides' | 'macrocycles' | 'polar_h_rotors' | 'symmetric_tops' | 'esters';

interface RuleRow {
  option: Option;
  /** The two values, the default first (5.4). The words come from the catalogue under `flex.rules.<option>.<value>`. */
  values: readonly [string, string];
  /** `pdbqt`: the engines that read the prepared PDBQT; `adg`: AutoDock-GPU only (5.4 last column). */
  engines: 'pdbqt' | 'adg';
}

const ROWS: readonly RuleRow[] = [
  { option: 'amides', values: ['frozen', 'flexible'], engines: 'pdbqt' },
  { option: 'macrocycles', values: ['open', 'rigid'], engines: 'adg' },
  { option: 'polar_h_rotors', values: ['flexible', 'frozen'], engines: 'pdbqt' },
  { option: 'symmetric_tops', values: ['flexible', 'frozen'], engines: 'pdbqt' },
  { option: 'esters', values: ['flexible', 'frozen'], engines: 'pdbqt' },
];

type Verb = 'release' | 'freeze' | 'open' | 'keep' | 'allow' | 'stop';
const VERB: Record<string, Record<string, Verb>> = {
  amides: { flexible: 'release', frozen: 'freeze' },
  macrocycles: { open: 'open', rigid: 'keep' },
  polar_h_rotors: { flexible: 'release', frozen: 'freeze' },
  symmetric_tops: { flexible: 'release', frozen: 'freeze' },
  esters: { flexible: 'release', frozen: 'freeze' },
  macrocycle_allow_aromatic_cut: { true: 'allow', false: 'stop' },
};

export interface RulesPanelProps {
  planId: string | null;
  /** What the draft changed (`draft.flexibility`): a row with a value here wears `changed by you` and a Reset. */
  options: Partial<FlexibilityOptions>;
  /** The options in force, full, from the plan (`plan.flexibility.options`). */
  effective: Partial<FlexibilityOptions> | null;
  /** The server's list of rules that differ from their defaults; its length is the `(3 changed)` of the header. */
  changed: readonly string[] | null;
  expert: boolean;
  /** kcal/mol per free bond, for the polar-H text, from an audit or the engine description. */
  perBond: number | null;
  /** The remedy of MACRO_KEPT_RIGID is only offered where that flag exists, or where it is already on. */
  showAromaticCut: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSet: (option: string, value: string | boolean | { min_ring_size: number } | null) => void;
  onAddPattern: (rule: FreezeRule) => void;
  onRemovePattern: (index: number) => void;
  onReset: () => void;
  /** Why no rule can be changed now, in words (the feature is off, or the screen exists). One line says it; each control is disabled. */
  disabledReason?: string;
}

function previewLine(preview: RulePreview, option: string, value: string): string[] {
  const verb = VERB[option]?.[value];
  const lines = [copy('flex.rules.preview.line', { verb: verb ? copyCode('flex', 'rules.verb', verb) : '', delta: signed(preview.free_delta.total), molecules: formatCount(preview.matches.molecules) })];
  const moves = Object.entries(preview.over_limit_change)
    .map(([engine, c]) => (c.after > c.before ? copy('flex.rules.preview.over', { count: c.after - c.before, engine: engineName(engine) }) : c.after < c.before ? copy('flex.rules.preview.under', { count: c.before - c.after, engine: engineName(engine) }) : null))
    .filter((t): t is string => t !== null);
  lines.push(...(moves.length > 0 ? moves : [copy('flex.rules.preview.none_over')]));
  return lines;
}

function Preview({ planId, option, value, enabled }: { planId: string | null; option: string; value: string | boolean; enabled: boolean }) {
  const q = useQuery({
    queryKey: ['flex', 'rule-preview', planId, option, value],
    queryFn: ({ signal }) => postRulePreview(planId as string, { kind: 'option', option, value }, signal),
    enabled: enabled && planId !== null,
    staleTime: 30_000,
    retry: false,
  });
  return (
    <p className="text-sm text-ink-2" data-rule-preview={`${option}=${String(value)}`}>
      <span className="font-[500] text-ink">{copy('flex.rules.preview.label')}: </span>
      {q.isPending ? copy('flex.rules.preview.working') : q.error ? copy('flex.rules.preview.failed', { reason: q.error instanceof Error ? q.error.message : String(q.error) }) : q.data ? previewLine(q.data, option, String(value)).join(' ') : null}
    </p>
  );
}

function Row({ row, current, changed, perBond, planId, open, disabledReason, onSet }: { row: RuleRow; current: string | null; changed: boolean; perBond: number | null; planId: string | null; open: boolean; disabledReason?: string; onSet: RulesPanelProps['onSet'] }) {
  const other = row.values.find((v) => v !== current) ?? row.values[1];
  return (
    <div className="space-y-2 border-t border-line pt-3 first:border-0 first:pt-0" data-rule-row={row.option}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-[600] text-ink">{copyCode('flex', `rules.${row.option}`, 'title')}</h3>
        <span className="inline-flex items-center gap-2">
          {changed ? <ProvenanceChip kind="chosen" showAll onReset={disabledReason ? undefined : () => onSet(row.option, null)} /> : null}
          <SegmentedControl
            label={copyCode('flex', `rules.${row.option}`, 'title')}
            size="sm"
            value={current ?? ''}
            onChange={(v) => (disabledReason ? undefined : onSet(row.option, v))}
            options={row.values.map((v) => ({ value: v, label: copyCode('flex', `rules.${row.option}`, v), disabledReason }))}
          />
        </span>
      </div>
      <p className="text-sm text-ink-2">{copyCode('flex', `rules.${row.option}`, 'text', { per_bond: perBond === null ? '' : String(perBond) })}</p>
      <p className="text-xs text-ink-3">{copy('flex.rules.honoured_by', { engines: copyCode('flex', 'rules.engines', row.engines) })}</p>
      <Preview planId={planId} option={row.option} value={other} enabled={open} />
    </div>
  );
}

function PatternRow({ planId, patterns, onAdd, onRemove, disabledReason }: { planId: string | null; patterns: readonly FreezeRule[]; onAdd: (rule: FreezeRule) => void; onRemove: (index: number) => void; disabledReason?: string }) {
  const [text, setText] = useState('');
  const [committed, setCommitted] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setCommitted(text.trim()), 400);
    return () => window.clearTimeout(t);
  }, [text]);
  const rule: FreezeRule = { kind: 'smarts', smarts: committed, indices: [0, 1], scope: 'set', ligand: null, label: null };
  const q = useQuery({
    queryKey: ['flex', 'pattern-preview', planId, committed],
    queryFn: ({ signal }) => postRulePreview(planId as string, rule, signal),
    enabled: planId !== null && committed !== '',
    staleTime: 30_000,
    retry: false,
  });
  const preview = q.data;
  const valid = Boolean(preview && preview.valid_smarts && preview.matches.bonds > 0);
  let status: string | null = null;
  if (committed !== '' && q.isPending) status = copy('flex.rules.preview.working');
  else if (preview && !preview.valid_smarts) status = copy('flex.rules.pattern.invalid', { error: preview.error ?? '' });
  else if (preview && preview.matches.bonds === 0) status = copy('flex.rules.pattern.none');
  else if (preview) status = copy('flex.rules.pattern.matches', { bonds: formatCount(preview.matches.bonds), molecules: formatCount(preview.matches.molecules) });
  return (
    <div className="space-y-2 border-t border-line pt-3" data-rule-row="pattern">
      <h3 className="text-sm font-[600] text-ink">{copy('flex.rules.pattern.title')}</h3>
      <TextField label={copy('flex.rules.pattern.label')} help={copy('flex.rules.pattern.help')} value={text} onChange={(e) => setText(e.target.value)} mono disabled={Boolean(disabledReason)} />
      {status ? (
        <p className="text-sm text-ink-2" role="status" data-pattern-status={valid ? 'ok' : 'none'}>
          {status}
        </p>
      ) : null}
      <Button size="sm" disabledReason={disabledReason ?? (valid ? undefined : copy('flex.rules.pattern.why'))} onClick={() => { onAdd(rule); setText(''); }}>
        {copy('flex.rules.pattern.apply')}
      </Button>
      {patterns.length > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-sm">
          {patterns.map((p, i) =>
            p.kind === 'smarts' ? (
              <li key={`${p.smarts}-${i}`} className="flex flex-wrap items-center gap-2">
                <span>{copy('flex.rules.pattern.applied', { label: p.label ?? p.smarts })}</span>
                {disabledReason ? null : (
                  <Button size="sm" onClick={() => onRemove(i)} aria-label={`${copy('flex.rules.pattern.remove')}: ${p.smarts}`}>
                    {copy('flex.rules.pattern.remove')}
                  </Button>
                )}
              </li>
            ) : null,
          )}
        </ul>
      ) : null}
    </div>
  );
}

export function RulesPanel({ planId, options, effective, changed, expert, perBond, showAromaticCut, open, onOpenChange, onSet, onAddPattern, onRemovePattern, onReset, disabledReason }: RulesPanelProps) {
  const bodyId = useId();
  const summary = changed === null ? null : changed.length === 0 ? copy('flex.rules.none_changed') : copy('flex.rules.changed', { count: changed.length });
  const valueOf = (option: string): string | null => {
    const v = (effective as Record<string, unknown> | null)?.[option] ?? (options as Record<string, unknown>)[option];
    return typeof v === 'string' ? v : typeof v === 'boolean' ? String(v) : null;
  };
  const isChanged = (option: string) => (options as Record<string, unknown>)[option] !== undefined;
  const patterns = (options.freeze ?? []).filter((r) => r.kind === 'smarts');
  const ringOpening = options.ring_opening ?? effective?.ring_opening ?? null;
  const ringValue = ringOpening === null ? 'off' : ringOpening.min_ring_size === 5 ? 'five' : 'six';
  return (
    <section className="rounded-3 border border-line-2 bg-surface-1" data-rules-panel="" {...planField('flexibility', 'rules')}>
      <h2 className="m-0">
        <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => onOpenChange(!open)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-3 px-5 py-3 text-left hover:bg-hover">
          <span className="text-md font-[600] text-ink">{copy('flex.rules.title')}</span>
          <span className="inline-flex items-center gap-2 text-sm text-ink-2">
            {summary}
            <ChevronDown size={16} aria-hidden="true" className={cn('transition-transform', open && 'rotate-180')} />
          </span>
        </button>
      </h2>
      {open ? (
        <div id={bodyId} className="space-y-4 px-5 pb-5" data-rules-body="">
          {disabledReason ? <WhyNot id={`${bodyId}-why`} reason={disabledReason} /> : null}
          {ROWS.map((row) => (
            <Row key={row.option} row={row} current={valueOf(row.option)} changed={isChanged(row.option)} perBond={perBond} planId={planId} open={open} disabledReason={disabledReason} onSet={onSet} />
          ))}
          {showAromaticCut || isChanged('macrocycle_allow_aromatic_cut') ? (
            <div className="space-y-2 border-t border-line pt-3" data-rule-row="macrocycle_allow_aromatic_cut">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-[600] text-ink">{copy('flex.rules.macrocycle_allow_aromatic_cut.title')}</h3>
                <SegmentedControl
                  label={copy('flex.rules.macrocycle_allow_aromatic_cut.title')}
                  size="sm"
                  value={valueOf('macrocycle_allow_aromatic_cut') ?? 'false'}
                  onChange={(v) => (disabledReason ? undefined : onSet('macrocycle_allow_aromatic_cut', v === 'true'))}
                  options={[
                    { value: 'false', label: copy('flex.rules.macrocycle_allow_aromatic_cut.false'), disabledReason },
                    { value: 'true', label: copy('flex.rules.macrocycle_allow_aromatic_cut.true'), disabledReason },
                  ]}
                />
              </div>
              <p className="text-sm text-ink-2">{copy('flex.rules.macrocycle_allow_aromatic_cut.text')}</p>
              <Preview planId={planId} option="macrocycle_allow_aromatic_cut" value={valueOf('macrocycle_allow_aromatic_cut') !== 'true'} enabled={open} />
            </div>
          ) : null}
          {expert ? (
            <>
              <PatternRow planId={planId} patterns={patterns} onAdd={onAddPattern} onRemove={(i) => onRemovePattern(i)} disabledReason={disabledReason} />
              <div className="space-y-2 border-t border-line pt-3" data-rule-row="ring_opening">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-[600] text-ink">{copy('flex.rules.ring_opening.title')}</h3>
                  <SegmentedControl
                    label={copy('flex.rules.ring_opening.title')}
                    size="sm"
                    value={ringValue}
                    onChange={(v) => (disabledReason ? undefined : onSet('ring_opening', v === 'off' ? null : { min_ring_size: v === 'five' ? 5 : 6 }))}
                    options={[
                      { value: 'off', label: copy('flex.rules.ring_opening.off'), disabledReason },
                      { value: 'six', label: copy('flex.rules.ring_opening.six'), disabledReason },
                      { value: 'five', label: copy('flex.rules.ring_opening.five'), disabledReason },
                    ]}
                  />
                </div>
                <p className="text-sm text-ink-2">{copy('flex.rules.ring_opening.text')}</p>
              </div>
            </>
          ) : (
            <p className="border-t border-line pt-3 text-xs text-ink-3">{copy('flex.rules.expert_note')}</p>
          )}
          {changed && changed.length > 0 ? (
            <div className="border-t border-line pt-3">
              <Button size="sm" onClick={onReset} data-rules-reset="" disabledReason={disabledReason}>
                {copy('flex.rules.reset')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
