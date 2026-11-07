// FlexAuditPanel (UX_SPEC 5.6, owner W7): the content of the per-molecule drawer, five tabs: Bonds, Counts, Starting
// shape, Engines, File. It lives here, not in the feature, because two screens show it: NEW.FLEX opens it as a sheet
// (`?ligand=`) and the finished screen's MOLECULE page shows it in place. It prints the server's FlexAudit and asks the
// server for every effect (what-if); it counts nothing itself (U1). On a finished screen `readOnly` removes every change.
import { useId, useMemo, useState, type ReactNode } from 'react';
import { TIMES, formatAbsolute, formatCount, formatDecimal } from '../lib';
import { copy, copyCode, hasCopy } from '../messages';
import { Button, EngineChip, StatusPill, Tabs, Tag, cn, type StateKind } from '../ui';
import { FocusSafeFigure as Figure } from './FocusSafeFigure';
import { BondList } from './BondList';
import { engineName } from './engines';
import { DrawingLegend, MoleculeDrawing, drawingSummary } from './MoleculeDrawing';
import { parseOverride, remedyLabel, signedDecimal } from './reasons';
import { useAsync } from './use-async';
import { bondKey, type AuditChange, type AuditFlag, type BondKey, type FlexAudit, type FlexibilityOptionsPatch, type Limits, type QualityBands, type WhatIf, type WhatIfIn } from './types';

export type AuditTab = 'bonds' | 'counts' | 'shape' | 'engines' | 'file';
export const AUDIT_TABS: readonly AuditTab[] = ['bonds', 'counts', 'shape', 'engines', 'file'];

export interface FlexAuditPanelProps {
  audit: FlexAudit;
  /** Defaults to the audit's own molecule name. */
  name?: string;
  tab?: AuditTab;
  onTabChange?: (tab: AuditTab) => void;
  /** The selected engines, for the limits; defaults to every engine the audit speaks about. */
  engines?: readonly string[];
  /** The caution band of the engine description (`quality_bands`). */
  bands?: QualityBands | null;
  /** Source and date of each printed limit (U12): the engine description's `limits`. */
  limitInfo?: Record<string, Pick<Limits, 'source' | 'checked_at' | 'engine_version'>>;
  /** A finished screen: nothing here changes (FX-11, U13). */
  readOnly?: boolean;
  /** Capability `bond_freeze`. */
  canFreezeBond?: boolean;
  /** The server can build the pattern for `Keep every bond like this fixed` (no endpoint does yet). */
  canFreezeLike?: boolean;
  /** Expert controls on. */
  expert?: boolean;
  onChange?: (change: AuditChange) => void;
  /** POST .../whatif (7.6). Without it the what-if rows are not drawn. */
  whatIf?: (body: WhatIfIn) => Promise<WhatIf>;
  /** Opens the freeze-to-fit assistant for an engine the molecule is over. */
  onOpenAssistant?: (engine: string) => void;
  /** Makes GNINA read the prepared PDBQT (FX-16). */
  onUsePdbqtForGnina?: () => void;
  /** Takes the person to the open Decision of a blocking flag. */
  onDecide?: (decisionId: string) => void;
  /** Flags the person has read; the flag itself never leaves (I13, U5). */
  understood?: ReadonlySet<string>;
  onUnderstand?: (key: string) => void;
  className?: string;
}

const SEVERITY_KIND: Record<AuditFlag['severity'], StateKind> = { block: 'decision', warn: 'heads_up', info: 'info', invalid: 'invalid', fail: 'failure' };

export const flagKey = (flag: Pick<AuditFlag, 'code' | 'engine'>) => `${flag.code}:${flag.engine ?? ''}`;

function flagText(flag: AuditFlag): string {
  if (flag.text) return flag.text;
  const params = Object.fromEntries(Object.entries(flag.values).map(([k, v]) => [k, v]));
  const id = `flex.${flag.code}.text`;
  return hasCopy(id) ? copyCode('flex', flag.code, 'text', params) : flag.code;
}

// ---- the header: counts, the torsional term, the limits --------------------------------------------------------------------
function AuditHeader({ audit, name, engines, bands, limitInfo }: { audit: FlexAudit; name: string; engines: readonly string[]; bands: QualityBands | null | undefined; limitInfo: FlexAuditPanelProps['limitInfo'] }) {
  const c = audit.counts;
  const basis = `audit:${audit.safe_name}`;
  const cautionAbove = audit.flags.some((f) => f.code === 'HIGH_TORSIONS');
  const confirmed = audit.engine_confirmed ? Object.entries(audit.engine_confirmed) : [];
  return (
    <header className="space-y-3" data-audit-header="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="mono text-lg font-[600] text-ink">{name}</h2>
        <span className="inline-flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-1 border border-ink px-2 py-0.5 font-[600] text-ink" data-audit-free="">
            {copy('flex.badge.free_bonds', { count: c.free })}
          </span>
          <Tag>{copyCode('flex', 'audit.source', audit.source.kind)}</Tag>
          <span className="mono text-xs text-ink-3">{copy('flex.audit.versions', { meeko: audit.options.meeko, rdkit: audit.options.rdkit })}</span>
        </span>
      </div>
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-ink-2" data-audit-counts-line="">
        {c.rdkit_strict === null ? (
          <span>{copy('flex.audit.rdkit_none')}</span>
        ) : (
          <span className="inline-flex items-baseline gap-1">
            {copy('flex.audit.rdkit')} <Figure figure={{ state: 'value', value: c.rdkit_strict }} kind="count" basis={`${basis}:rdkit_strict`} />
          </span>
        )}
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-baseline gap-1">
          {copy('flex.audit.wrote')} <Figure figure={{ state: c.free === 0 ? 'zero' : 'value', value: c.free }} kind="count" basis={`${basis}:branch`} />
        </span>
        <span aria-hidden="true">·</span>
        {confirmed.length === 0 ? (
          <span>{audit.engine_confirmed === null ? copy('flex.audit.confirmed_later') : copy('flex.audit.confirmed_none')}</span>
        ) : (
          confirmed.map(([engine, value]) => (
            <span key={engine} className="inline-flex items-baseline gap-1" data-confirmed={engine}>
              {value.value === null ? (
                copy('flex.badge.not_reported', { engine: engineName(engine) })
              ) : (
                <>
                  {engineName(engine)} {copy('flex.audit.confirmed')}{' '}
                  <Figure figure={{ state: value.basis === 'estimated' ? 'estimated' : 'value', value: value.value }} kind="count" basis={value.source ?? `engine:${engine}`} />
                  {value.basis === 'estimated' ? <span className="text-xs">({copy('flex.badge.estimated')})</span> : null}
                </>
              )}
            </span>
          ))
        )}
      </p>
      <p className="flex flex-wrap items-baseline gap-x-1 gap-y-1 text-sm text-ink-2" data-audit-penalty="">
        <span>{copy('flex.audit.penalty')}</span>
        <span className="inline-flex items-baseline">
          +<Figure figure={{ state: audit.penalty_kcal.total === 0 ? 'zero' : 'value', value: audit.penalty_kcal.total, unit: 'kcal/mol' }} kind="energy" where="popover" basis={`${basis}:penalty`} />
        </span>
        <span>
          {copy('flex.audit.penalty_for')} ({formatCount(c.free)} {TIMES} {formatDecimal(audit.penalty_kcal.per_free_bond, 4)})
        </span>
      </p>
      <ul className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-2 p-0 text-sm" aria-label={copy('flex.engine_tab.limits')}>
        {engines
          .filter((e) => audit.limits[e])
          .map((engine) => {
            const lim = audit.limits[engine];
            if (!lim) return null;
            const kind: StateKind = lim.ok === null ? 'not_available' : lim.ok ? 'ok' : 'heads_up';
            const word = lim.ok === null ? copy('flex.audit.limit_unknown', { engine: engineName(engine) }) : lim.ok ? copy('flex.audit.limit_ok', { engine: engineName(engine) }) : copy('flex.audit.limit_over', { engine: engineName(engine) });
            const info = limitInfo?.[engine];
            return (
              <li key={engine} className="inline-flex flex-wrap items-center gap-2" data-limit={engine}>
                <EngineChip engine={engine} />
                {lim.max_torsions === null ? null : <Figure figure={{ state: 'value', value: lim.max_torsions }} kind="count" basis={`probe:${info?.source ?? 'engine'}:${info?.checked_at ?? 'undated'}`} />}
                <StatusPill kind={kind} word={word} />
              </li>
            );
          })}
        {bands ? (
          <li className="inline-flex items-center gap-2" data-caution="">
            <Figure figure={{ state: 'value', value: bands.caution_torsions }} kind="count" basis={`bands:${bands.source}`} />
            <StatusPill kind={cautionAbove ? 'heads_up' : 'ok'} word={cautionAbove ? copy('flex.audit.caution_above') : copy('flex.audit.caution_ok')} />
          </li>
        ) : null}
      </ul>
    </header>
  );
}

// ---- flags ----------------------------------------------------------------------------------------------------------------
function FlagCards({ flags, readOnly, understood, onUnderstand, onDecide }: { flags: readonly AuditFlag[]; readOnly: boolean; understood: ReadonlySet<string>; onUnderstand: (key: string) => void; onDecide?: (id: string) => void }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="space-y-2" data-audit-flags="">
      <h3 id={titleId} className="text-sm font-[600] text-ink">
        {copy('flex.audit.flags')}
      </h3>
      {flags.length === 0 ? <p className="text-sm text-ink-2">{copy('flex.audit.no_flags')}</p> : null}
      <ul className="m-0 grid list-none gap-2 p-0">
        {flags.map((flag) => {
          const key = flagKey(flag);
          const read = understood.has(key);
          const todo = hasCopy(`flex.${flag.code}.todo`) ? copyCode('flex', flag.code, 'todo') : null;
          return (
            <li key={key} className="space-y-1 rounded-2 border border-line-2 bg-surface-1 p-3" data-flag={flag.code} data-severity={flag.severity} data-understood={read || undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill kind={SEVERITY_KIND[flag.severity]} word={copyCode('flex', 'audit.severity', flag.severity)} />
                <span className="mono text-xs text-ink-2">{flag.code}</span>
                {flag.engine ? <EngineChip engine={flag.engine} /> : null}
              </div>
              <p className="text-ink">{flagText(flag)}</p>
              {todo && (flag.severity === 'invalid' || flag.severity === 'fail') ? <p className="text-sm text-ink-2">{todo}</p> : null}
              {flag.severity === 'block' && flag.decision_id ? (
                <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
                  <span>{copy('flex.audit.flag_decision_open')}</span>
                  {onDecide && !readOnly ? (
                    <Button size="sm" onClick={() => onDecide(flag.decision_id as string)}>
                      {copy('flex.audit.flag_decide')}
                    </Button>
                  ) : null}
                </p>
              ) : null}
              {flag.severity === 'warn' ? (
                read ? (
                  <p className="text-sm text-ink-2" role="status">
                    {copy('flex.audit.understood')}
                  </p>
                ) : (
                  <Button size="sm" aria-label={`${copy('flex.audit.understand')} ${flag.code}`} onClick={() => onUnderstand(key)}>
                    {copy('flex.audit.understand')}
                  </Button>
                )
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---- what-if ----------------------------------------------------------------------------------------------------------------
function WhatIfRow({ token, audit, whatIf, shown, onToggleShow }: { token: string; audit: FlexAudit; whatIf: (body: WhatIfIn) => Promise<WhatIf>; shown: boolean; onToggleShow: (keys: ReadonlySet<BondKey> | null) => void }) {
  const { option, value } = parseOverride(token);
  const label = remedyLabel(token) ?? token;
  const result = useAsync<WhatIf>(`whatif:${audit.safe_name}:${audit.options_hash}:${token}`, () => whatIf({ changes: { [option]: value } as FlexibilityOptionsPatch }));
  let body: ReactNode;
  if (result.state === 'loading') body = <span className="text-ink-2">{copy('flex.whatif.working')}</span>;
  else if (result.state === 'error') body = <span className="text-ink-2">{copy('flex.whatif.failed', { reason: result.message })}</span>;
  else {
    const w = result.data;
    const over = Object.entries(w.fits).filter(([, f]) => f.after === false && f.before !== false);
    const lead = w.delta_free === 0 ? `${label}: ${copy('flex.whatif.same')}` : `${copy('flex.whatif.line', { change: label, before: formatCount(w.before.free), after: formatCount(w.after.free) })}, ${w.delta_free > 0 ? copy('flex.whatif.harder') : copy('flex.whatif.easier')}`;
    const term = w.penalty_delta_kcal !== 0 ? `, ${copy('flex.whatif.term', { term: signedDecimal(w.penalty_delta_kcal, 1) })}` : '';
    const warn = over.map(([engine]) => `. ${copy('flex.whatif.over', { engine: engineName(engine) })}`).join('');
    body = (
      <>
        <span className="text-ink">{`${lead}${term}${warn}`}</span>
        {w.bonds_affected.length > 0 ? (
          <Button size="sm" pressed={shown} onClick={() => onToggleShow(shown ? null : new Set(w.bonds_affected.map((b) => bondKey(b.a, b.b))))}>
            {shown ? copy('flex.whatif.hide_bonds') : copy('flex.whatif.show_bonds')}
          </Button>
        ) : null}
      </>
    );
  }
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" data-whatif={token}>
      {body}
    </li>
  );
}

function WhatIfRows({ audit, whatIf, preview, onPreview }: { audit: FlexAudit; whatIf: (body: WhatIfIn) => Promise<WhatIf>; preview: string | null; onPreview: (token: string | null, keys: ReadonlySet<BondKey> | null) => void }) {
  const tokens = useMemo(() => {
    const seen: string[] = [];
    for (const b of audit.bonds) {
      const t = b.overridable;
      if (t && t !== 'unfreeze' && t !== 'ring_opening' && remedyLabel(t) && !seen.includes(t)) seen.push(t);
    }
    return seen;
  }, [audit.bonds]);
  if (tokens.length === 0) return null;
  return (
    <section className="space-y-2" aria-label={copy('flex.whatif.title')} data-whatif-rows="">
      <h3 className="text-sm font-[600] text-ink">{copy('flex.whatif.title')}</h3>
      <ul className="m-0 grid list-none gap-2 p-0">
        {tokens.map((token) => (
          <WhatIfRow key={token} token={token} audit={audit} whatIf={whatIf} shown={preview === token} onToggleShow={(keys) => onPreview(keys ? token : null, keys)} />
        ))}
      </ul>
    </section>
  );
}

// ---- tabs --------------------------------------------------------------------------------------------------------------------
function LiveCounters({ audit, engines }: { audit: FlexAudit; engines: readonly string[] }) {
  const rows = engines.filter((e) => audit.limits[e] && audit.limits[e]?.max_torsions !== null);
  if (rows.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 text-sm" data-live-counters="">
      {rows.map((e) => {
        const lim = audit.limits[e];
        if (!lim || lim.max_torsions === null) return null;
        return (
          <li key={e} className="inline-flex items-center gap-2">
            <EngineChip engine={e} />
            <Figure figure={{ state: lim.free === 0 ? 'zero' : 'value', value: lim.free }} kind="count" basis={`audit:${audit.safe_name}:branch`} />
            <span aria-hidden="true">/</span>
            <Figure figure={{ state: 'value', value: lim.max_torsions }} kind="count" basis={`probe:${e}`} />
          </li>
        );
      })}
    </ul>
  );
}

function BondsTab({ audit, name, props }: { audit: FlexAudit; name: string; props: FlexAuditPanelProps }) {
  const [highlight, setHighlight] = useState<BondKey | null>(null);
  const [selected, setSelected] = useState<BondKey | null>(null);
  const [outline, setOutline] = useState<{ token: string; keys: ReadonlySet<BondKey> } | null>(null);
  const engines = props.engines ?? Object.keys(audit.limits);
  const atoms = useMemo(() => new Map(audit.bonds.map((b) => [bondKey(b.a, b.b), b.atoms] as const)), [audit.bonds]);
  const hot = highlight ?? selected;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)]">
        <MoleculeDrawing
          drawing={audit.drawing}
          name={name}
          mode="audit"
          size={300}
          legend={false}
          summary={drawingSummary(name, audit.counts)}
          highlight={hot}
          highlightLabel={hot ? (atoms.get(hot) ?? null) : null}
          selected={selected}
          outlined={outline?.keys ?? null}
          onBondHover={setHighlight}
          onBondSelect={(key) => setSelected((s) => (s === key ? null : key))}
        />
        <div className="min-w-0 space-y-3">
          <LiveCounters audit={audit} engines={engines} />
          {audit.drawing ? <DrawingLegend plain={audit.drawing.bonds.some((b) => b.state === 'plain')} /> : null}
        </div>
      </div>
      <BondList
        name={name}
        bonds={audit.bonds}
        counts={audit.counts}
        perBond={audit.penalty_kcal.per_free_bond}
        highlighted={highlight}
        onHighlight={setHighlight}
        selected={selected}
        onSelect={(key) => setSelected((s) => (s === key ? null : key))}
        readOnly={props.readOnly}
        canFreezeBond={props.canFreezeBond}
        canFreezeLike={props.canFreezeLike}
        expert={props.expert}
        onChange={props.onChange}
      />
      {props.whatIf && !props.readOnly ? <WhatIfRows audit={audit} whatIf={props.whatIf} preview={outline?.token ?? null} onPreview={(token, keys) => setOutline(token && keys ? { token, keys } : null)} /> : null}
    </div>
  );
}

function CountsTab({ audit }: { audit: FlexAudit }) {
  const c = audit.counts;
  const basis = `audit:${audit.safe_name}`;
  const fig = (value: number | null, suffix: string, kind: 'count' = 'count') =>
    value === null ? <Figure figure={{ state: 'not_applicable', reason: copy('flex.audit.rdkit_none') }} basis={`${basis}:${suffix}`} /> : <Figure figure={{ state: value === 0 ? 'zero' : 'value', value }} kind={kind} basis={`${basis}:${suffix}`} />;
  const head: [string, number | null, string, string][] = [
    [copy('flex.counts.rdkit'), c.rdkit_strict, 'rdkit_strict', copy('flex.counts.rdkit_meaning')],
    [copy('flex.counts.written'), c.free, 'branch', copy('flex.counts.written_meaning')],
    [copy('flex.counts.torsdof'), c.torsdof, 'torsdof', copy('flex.counts.torsdof_meaning')],
  ];
  const split: [string, number][] = [
    [copy('flex.counts.skeleton'), c.skeleton],
    [copy('flex.counts.polar_h'), c.polar_h],
    [copy('flex.counts.symmetric_top'), c.symmetric_top],
    [copy('flex.counts.ester'), c.ester],
    [copy('flex.counts.other_extra'), c.other_extra],
    [copy('flex.counts.released_amide'), c.released_amide],
    [copy('flex.counts.ring_torsions'), c.ring_torsions],
  ];
  const others: [string, number][] = [
    [copy('flex.counts.frozen'), c.frozen],
    [copy('flex.counts.cut'), c.cut],
    [copy('flex.counts.merged_h'), c.merged_h],
    [copy('flex.counts.atoms'), c.atoms],
  ];
  return (
    <div className="space-y-5" data-audit-counts="">
      <p className="text-sm text-ink-2">{copy('flex.counts.lead')}</p>
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-line-2 text-xs uppercase tracking-[0.02em] text-ink-3">
            <th scope="col" className="py-2 pr-3 font-[500]">{copy('flex.counts.col.what')}</th>
            <th scope="col" className="py-2 pr-3 font-[500]">{copy('flex.counts.col.number')}</th>
            <th scope="col" className="py-2 font-[500]">{copy('flex.counts.col.meaning')}</th>
          </tr>
        </thead>
        <tbody>
          {head.map(([label, value, suffix, meaning]) => (
            <tr key={suffix} className="border-b border-line align-top last:border-0" data-count-row={suffix}>
              <th scope="row" className="py-2 pr-3 font-[500] text-ink">{label}</th>
              <td className="py-2 pr-3">{fig(value, suffix)}</td>
              <td className="py-2 text-ink-2">{meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {c.torsdof !== null && c.torsdof !== c.free ? (
        <p className="rounded-2 border border-line-2 bg-surface-2 p-3 text-sm text-ink" data-torsdof-differs="">
          {copy('flex.counts.torsdof_differs', { torsdof: c.torsdof, free: c.free })}
        </p>
      ) : null}
      <section className="space-y-2" aria-label={copy('flex.counts.split')}>
        <h3 className="text-sm font-[600] text-ink">{copy('flex.counts.split')}</h3>
        <table className="w-full border-collapse text-left text-sm">
          <tbody>
            {split.map(([label, value]) => (
              <tr key={label} className="border-b border-line last:border-0">
                <th scope="row" className="py-1.5 pr-3 font-[400] text-ink-2">{label}</th>
                <td className="py-1.5">{fig(value, `class:${label}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <BudgetBar audit={audit} />
      </section>
      <table className="w-full border-collapse text-left text-sm">
        <tbody>
          {others.map(([label, value]) => (
            <tr key={label} className="border-b border-line last:border-0">
              <th scope="row" className="py-1.5 pr-3 font-[400] text-ink-2">{label}</th>
              <td className="py-1.5">{fig(value, `other:${label}`)}</td>
            </tr>
          ))}
          <tr className="border-b border-line last:border-0">
            <th scope="row" className="py-1.5 pr-3 font-[400] text-ink-2">{copy('flex.counts.bond_total')}</th>
            <td className="py-1.5">{fig(audit.bonds.length + c.merged_h, 'bonds')}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** A peptide's free bonds by where they sit (backbone, side chain, polar-H, ring). Drawn only when the listed bonds add up
 *  to the written count, so a partial list never contradicts the server's number (U1). */
function BudgetBar({ audit }: { audit: FlexAudit }) {
  const free = audit.bonds.filter((b) => b.state === 'free');
  const parts: { id: string; label: string; n: number }[] = [
    { id: 'backbone', label: copy('flex.counts.budget_backbone'), n: free.filter((b) => b.backbone).length },
    { id: 'side', label: copy('flex.counts.budget_side_chain'), n: free.filter((b) => !b.backbone && b.reason === 'skeleton').length },
    { id: 'polar', label: copy('flex.counts.budget_polar_h'), n: free.filter((b) => b.reason === 'polar_h').length },
    { id: 'ring', label: copy('flex.counts.budget_ring'), n: free.filter((b) => b.reason === 'ring_opened').length },
  ];
  const listed = free.length;
  const other = listed - parts.reduce((t, p) => t + p.n, 0);
  if (listed === 0 || listed !== audit.counts.free || !free.some((b) => b.backbone)) return null;
  if (other > 0) parts.push({ id: 'other', label: copy('flex.counts.budget_other'), n: other });
  const used = parts.filter((p) => p.n > 0);
  return (
    <div className="space-y-1" data-budget-bar="">
      <p className="text-xs text-ink-3">{copy('flex.counts.budget')}</p>
      <div role="img" aria-label={`${copy('flex.counts.budget_label')}: ${used.map((p) => `${p.label} ${formatCount(p.n)}`).join(', ')}`} className="flex h-3 w-full overflow-hidden rounded-pill border border-line-2">
        {used.map((p, i) => (
          <div key={p.id} className={cn('h-full', i % 2 === 0 ? 'bg-ink' : 'bg-ink-3')} style={{ width: `${(p.n / listed) * 100}%` }} title={`${p.label} ${formatCount(p.n)}`} />
        ))}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 p-0 text-xs text-ink-2">
        {used.map((p) => (
          <li key={p.id} className="inline-flex items-baseline gap-1">
            {p.label}
            <Figure figure={{ state: 'value', value: p.n }} kind="count" basis={`audit:${audit.safe_name}:bond-list`} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ShapeTab({ audit }: { audit: FlexAudit }) {
  return (
    <div className="space-y-3 text-ink" data-audit-shape="">
      <h3 className="text-sm font-[600]">{copy('flex.shape.title')}</h3>
      <p>{copy('flex.shape.source', { conformer: audit.source.conformer })}</p>
      <p className="text-ink-2">{copy('flex.shape.keeps')}</p>
      <p className="text-ink-2">{copy('flex.shape.not_sampled')}</p>
    </div>
  );
}

function readsSentence(file: string, engine: string): string {
  const name = engineName(engine);
  if (file === 'pdbqt') return copy('flex.engines.reads.pdbqt', { engine: name });
  if (file === 'sdf') return copy('flex.engines.reads.sdf', { engine: name });
  if (file === 'smiles') return copy('flex.engines.reads.smiles', { engine: name });
  return copy('flex.engines.reads.pdb', { engine: name });
}

const HONOUR: Record<string, { kind: StateKind; word: () => string }> = {
  honoured: { kind: 'ok', word: () => copy('flex.engine_tab.honoured') },
  changed: { kind: 'heads_up', word: () => copy('flex.engine_tab.changed') },
  'n/a': { kind: 'not_available', word: () => copy('flex.engine_tab.na') },
};

function EnginesTab({ audit, engines, limitInfo, props }: { audit: FlexAudit; engines: readonly string[]; limitInfo: FlexAuditPanelProps['limitInfo']; props: FlexAuditPanelProps }) {
  const rows = engines.filter((e) => audit.engines[e]);
  return (
    <div className="space-y-4" data-audit-engines="">
      <h3 className="text-sm font-[600] text-ink">{copy('flex.engine_tab.title')}</h3>
      {rows.map((engine) => {
        const row = audit.engines[engine];
        const lim = audit.limits[engine];
        if (!row) return null;
        const honour = HONOUR[row.honours] ?? HONOUR['n/a'];
        const info = limitInfo?.[engine];
        const basis = `probe:${info?.source ?? 'engine'}:${info?.checked_at ?? 'undated'}`;
        return (
          <section key={engine} className="space-y-2 rounded-2 border border-line-2 bg-surface-1 p-3" data-engine-row={engine}>
            <div className="flex flex-wrap items-center gap-2">
              <EngineChip engine={engine} full />
              {honour ? <StatusPill kind={honour.kind} word={honour.word()} /> : null}
              {row.basis === 'estimated' ? <Tag>{copy('flex.engine_tab.estimated', { engine: engineName(engine) })}</Tag> : null}
            </div>
            <p className="text-ink">{row.detail}</p>
            <p className="text-sm text-ink-2">{readsSentence(row.reads_file, engine)}</p>
            {props.onUsePdbqtForGnina && row.reads_file === 'sdf' && !props.readOnly ? (
              <Button size="sm" onClick={props.onUsePdbqtForGnina}>
                {copy('flex.gnina.switch')}
              </Button>
            ) : null}
            {lim ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                {(
                  [
                    [copy('flex.engine_tab.free_of'), lim.free, lim.max_torsions],
                    [copy('flex.engine_tab.atoms_of'), lim.atoms, lim.max_atoms],
                    [copy('flex.engine_tab.types_of'), lim.atom_types, lim.max_atom_types],
                  ] as [string, number, number | null][]
                ).map(([label, value, max]) => (
                  <div key={label} className="contents">
                    <dt className="text-ink-3">{label}</dt>
                    <dd className="inline-flex flex-wrap items-baseline gap-1">
                      <Figure figure={{ state: value === 0 ? 'zero' : 'value', value }} kind="count" basis={`audit:${audit.safe_name}`} />
                      {max === null ? (
                        <span className="text-ink-2">{copy('flex.engine_tab.no_limit')}</span>
                      ) : (
                        <>
                          <span aria-hidden="true">/</span>
                          <Figure figure={{ state: 'value', value: max }} kind="count" basis={basis} />
                        </>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {info ? (
              <p className="text-xs text-ink-3" data-limit-source="">
                {copyCode('flex', 'limit.source', info.source)}
                {info.checked_at ? `. ${copy('flex.engine_tab.checked', { date: formatAbsolute(info.checked_at) })}` : ''}
              </p>
            ) : null}
            {lim && lim.ok === false && props.onOpenAssistant && !props.readOnly ? (
              <Button size="sm" onClick={() => props.onOpenAssistant?.(engine)}>
                {copy('flex.decision.over_limit.freeze')}
              </Button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function FileTab({ audit, name }: { audit: FlexAudit; name: string }) {
  const [show, setShow] = useState(false);
  const f = audit.file;
  return (
    <div className="space-y-3" data-audit-file="">
      <h3 className="text-sm font-[600] text-ink">{copy('flex.file.title')}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-ink-3">{copy('flex.file.format')}</dt>
        <dd className="mono">{f.format ?? '-'}</dd>
        <dt className="text-ink-3">{copy('flex.file.hash')}</dt>
        <dd className="mono break-all" data-file-hash="">{f.sha256 ?? '-'}</dd>
        <dt className="text-ink-3">{copy('flex.file.versions')}</dt>
        <dd className="mono">{copy('flex.audit.versions', { meeko: audit.options.meeko, rdkit: audit.options.rdkit })}</dd>
      </dl>
      <p>
        <a href={f.audit_url} className="text-sm">
          {copy('flex.file.json')}
        </a>
      </p>
      {f.head && f.head.length > 0 ? (
        <>
          <Button size="sm" aria-expanded={show} onClick={() => setShow((v) => !v)}>
            {show ? copy('flex.file.hide') : copy('flex.file.show')}
          </Button>
          {show ? (
            <pre className="mono panel-scroll max-h-72 rounded-2 border border-line-2 bg-inset p-3 text-xs" role="region" tabIndex={0} aria-label={copy('flex.file.head_label', { name })} data-file-head="">
              {f.head.map((line, i) => (
                <span key={i} className={cn('block', line.startsWith('BRANCH') && 'border-l-2 border-ink pl-2 font-[700]')} data-branch={line.startsWith('BRANCH') || undefined}>
                  {line}
                </span>
              ))}
            </pre>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-ink-2">{copy('flex.file.none')}</p>
      )}
    </div>
  );
}

export function FlexAuditPanel(props: FlexAuditPanelProps) {
  const { audit, className } = props;
  const name = props.name ?? audit.ligand;
  const [innerTab, setInnerTab] = useState<AuditTab>('bonds');
  const [innerUnderstood, setInnerUnderstood] = useState<ReadonlySet<string>>(new Set());
  const tab = props.tab ?? innerTab;
  const understood = props.understood ?? innerUnderstood;
  const engines = props.engines ?? Object.keys(audit.limits);
  const understand = (key: string) => {
    if (props.onUnderstand) props.onUnderstand(key);
    else setInnerUnderstood((s) => new Set([...s, key]));
  };
  const setTab = (next: string) => {
    const t = next as AuditTab;
    if (props.onTabChange) props.onTabChange(t);
    else setInnerTab(t);
  };

  return (
    <div className={cn('space-y-5', className)} data-flex-audit-panel={audit.safe_name}>
      <AuditHeader audit={audit} name={name} engines={engines} bands={props.bands} limitInfo={props.limitInfo} />
      <FlagCards flags={audit.flags} readOnly={props.readOnly ?? false} understood={understood} onUnderstand={understand} onDecide={props.onDecide} />
      {!audit.prep.ok ? (
        <p className="rounded-2 border border-line-2 bg-surface-2 p-3 text-sm text-ink" role="status" data-prep-failed="">
          {copy('flex.audit.not_prepared')} {audit.prep.error ?? ''}
        </p>
      ) : null}
      <Tabs
        label={copy('flex.audit.tabs')}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'bonds', label: copy('flex.tab.bonds'), content: <BondsTab audit={audit} name={name} props={props} /> },
          { value: 'counts', label: copy('flex.tab.counts'), content: <CountsTab audit={audit} /> },
          { value: 'shape', label: copy('flex.tab.shape'), content: <ShapeTab audit={audit} /> },
          { value: 'engines', label: copy('flex.tab.engines'), content: <EnginesTab audit={audit} engines={engines} limitInfo={props.limitInfo} props={props} /> },
          { value: 'file', label: copy('flex.tab.file'), content: <FileTab audit={audit} name={name} /> },
        ]}
      />
    </div>
  );
}
