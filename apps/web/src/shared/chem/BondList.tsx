// BondList (UX_SPEC 5.6, owner W7): the keyboard and screen-reader interface of the drawing. Every bond is a row with its
// state, its reason in words and its remedy; the bonds that rotate nothing are collapsed and counted. Arrow keys move
// between rows (one tab stop for the whole list), focusing or hovering a row highlights the bond in the drawing, and a
// remedy button appears only where the server says the reason can change (`overridable`).
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { formatCount } from '../lib';
import { copy, copyCode } from '../messages';
import { Button, cn } from '../ui';
import { BondSample, bondLook } from './MoleculeDrawing';
import { parseOverride, reasonText, reasonTitle, remedyLabel, stateWord } from './reasons';
import { bondKey, type AuditBond, type AuditChange, type AuditCounts, type BondFilter, type BondKey } from './types';

export interface BondListProps {
  name: string;
  bonds: readonly AuditBond[];
  /** The server's own counts for the filter chips; without them the chips count the rows of the list. */
  counts?: Pick<AuditCounts, 'free' | 'frozen' | 'cut'> | null;
  /** kcal/mol per free bond, from the audit, for the polar-H explanation. */
  perBond?: number | null;
  highlighted?: BondKey | null;
  onHighlight?: (key: BondKey | null) => void;
  selected?: BondKey | null;
  onSelect?: (key: BondKey) => void;
  /** A finished screen: flexibility settings are read-only (FX-11, U13). */
  readOnly?: boolean;
  /** Capability `bond_freeze`: without it the per-bond controls are hidden and only the rules remain. */
  canFreezeBond?: boolean;
  /** `Keep every bond like this fixed` needs the server to build the pattern from the bond's surroundings; until it can, the
   *  control is shown disabled with its reason (0.6: a gated control is never hidden and never fake). */
  canFreezeLike?: boolean;
  /** Expert controls on (Settings, Advanced). */
  expert?: boolean;
  onChange?: (change: AuditChange) => void;
  /** The freeze assistant's tick boxes: a bond ticked here is proposed, never applied. */
  pick?: { picked: ReadonlySet<BondKey>; onToggle: (bond: AuditBond) => void } | null;
  className?: string;
}

interface RowAction {
  id: string;
  label: string;
  change: AuditChange | null;
  /** The control is shown, disabled, and says why. */
  disabledReason?: string;
  /** Text shown instead of a button. */
  note?: string;
}

/** What a person may do about one bond. The server decides what is changeable; this only turns its tokens into buttons. */
export function actionsFor(bond: AuditBond, flags: { readOnly: boolean; canFreezeBond: boolean; expert: boolean; canFreezeLike?: boolean }): RowAction[] {
  if (flags.readOnly) return [];
  const out: RowAction[] = [];
  const token = bond.overridable;
  if (bond.state === 'free') {
    if (flags.canFreezeBond) {
      out.push({ id: 'freeze', label: copy('flex.remedy.freeze_bond'), change: { kind: 'freeze_bond', bond } });
      out.push({
        id: 'freeze_like',
        label: copy('flex.remedy.freeze_like'),
        change: flags.canFreezeLike ? { kind: 'freeze_like', bond } : null,
        disabledReason: flags.canFreezeLike ? undefined : copy('ui.state.gated'),
      });
    }
  }
  if (bond.state === 'frozen' && bond.reason === 'user') {
    if (flags.canFreezeBond) out.push({ id: 'unfreeze', label: copy('flex.remedy.unfreeze_bond'), change: { kind: 'unfreeze_bond', bond } });
    return out;
  }
  if (token && token !== 'unfreeze') {
    const label = remedyLabel(token);
    if (!label) {
      out.push({ id: `unknown:${token}`, label: '', change: null, note: copy('flex.remedy.not_available') });
    } else if (token === 'ring_opening' && !flags.expert) {
      out.push({ id: token, label, change: null, note: copy('flex.remedy.expert_only') });
    } else {
      const { option, value } = parseOverride(token);
      out.push({ id: token, label, change: { kind: 'option', option, value, bond } });
    }
  }
  return out;
}

/** One grid for the header and every row. Wide: bond, state, why, what you can do. Narrow (a phone, a gallery cell): the bond and its
 *  state on one line, the reason and the remedy under them, so nothing is squeezed into a one-word column (2.10, WCAG 1.4.10). */
const ROW_GRID = 'grid-cols-[auto_minmax(0,1fr)] @xl:grid-cols-[7.5rem_9rem_minmax(0,1fr)_minmax(0,15rem)]';

const isTerminal = (bond: AuditBond) => bond.reason === 'terminal' || (bond.trivial && bond.state !== 'free');

export function BondList({ name, bonds, counts, perBond, highlighted = null, onHighlight, selected = null, onSelect, readOnly = false, canFreezeBond = false, canFreezeLike = false, expert = false, onChange, pick = null, className }: BondListProps) {
  const [filter, setFilter] = useState<BondFilter>('all');
  const [showTerminal, setShowTerminal] = useState(false);
  const [active, setActive] = useState<BondKey | null>(null);
  const refs = useRef(new Map<BondKey, HTMLButtonElement>());

  const rows = useMemo(
    () =>
      bonds.map((bond) => ({
        bond,
        key: bondKey(bond.a, bond.b),
        terminal: isTerminal(bond),
      })),
    [bonds],
  );
  const matching = rows.filter((r) => filter === 'all' || r.bond.state === filter);
  const terminalRows = matching.filter((r) => r.terminal);
  const mainRows = matching.filter((r) => !r.terminal);
  const visible = showTerminal ? [...mainRows, ...terminalRows] : mainRows;
  const firstKey = visible[0]?.key ?? null;
  // A bond picked in the drawing comes into view in the list (the list is the interface; the drawing is its picture).
  useEffect(() => {
    if (selected) refs.current.get(selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const roving = active !== null && visible.some((r) => r.key === active) ? active : firstKey;

  const chip = (state: 'free' | 'frozen' | 'cut') => {
    const n = counts ? counts[state] : rows.filter((r) => r.bond.state === state).length;
    return (
      <button
        key={state}
        type="button"
        aria-pressed={filter === state}
        onClick={() => setFilter(filter === state ? 'all' : state)}
        className={cn('inline-flex h-7 items-center gap-1.5 rounded-pill border px-3 text-sm font-[500]', filter === state ? 'border-ink bg-surface-3 text-ink' : 'border-line-2 text-ink-2 hover:bg-hover')}
        data-bond-filter={state}
      >
        <BondSample look={state} width={22} />
        <span className="num">{copyCode('flex', 'bonds.filter', state, { count: formatCount(n) })}</span>
      </button>
    );
  };

  const move = (event: KeyboardEvent<HTMLButtonElement>, key: BondKey) => {
    const at = visible.findIndex((r) => r.key === key);
    let next = at;
    if (event.key === 'ArrowDown') next = Math.min(visible.length - 1, at + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, at - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = visible.length - 1;
    else return;
    event.preventDefault();
    const target = visible[next];
    if (target) refs.current.get(target.key)?.focus();
  };

  const renderRow = (row: (typeof rows)[number]) => {
    const { bond, key } = row;
    const isRoving = roving === key;
    const look = bondLook(bond.state, bond.reason);
    // The control that cannot work yet is shown on the bond the person picked, not on every row of a 62-bond list.
    const actions = actionsFor(bond, { readOnly, canFreezeBond, expert, canFreezeLike }).filter((a) => a.id !== 'freeze_like' || a.change !== null || selected === key);
    const hot = highlighted === key || selected === key;
    const ticked = pick?.picked.has(key) ?? false;
    return (
      <div
        key={key}
        role="row"
        tabIndex={-1}
        data-bond-row={key}
        data-state={bond.state}
        data-reason={bond.reason}
        data-highlight={hot ? 'true' : undefined}
        className={cn('grid items-start gap-x-3 gap-y-1 border-b border-line py-2 last:border-0', ROW_GRID, hot && 'row-selected')}
        onMouseEnter={onHighlight ? () => onHighlight(key) : undefined}
        onMouseLeave={onHighlight ? () => onHighlight(null) : undefined}
        onFocus={() => {
          setActive(key);
          onHighlight?.(key);
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onHighlight?.(null);
        }}
      >
        <div role="rowheader" className="whitespace-nowrap font-[500]">
          <span className="inline-flex items-center gap-2">
            {pick && bond.state === 'free' ? (
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={ticked}
                aria-label={copy('flex.assistant.pick', { atoms: bond.atoms })}
                tabIndex={isRoving ? 0 : -1}
                onChange={() => pick.onToggle(bond)}
                data-pick={key}
              />
            ) : null}
            <button
              type="button"
              ref={(el) => {
                if (el) refs.current.set(key, el);
                else refs.current.delete(key);
              }}
              tabIndex={isRoving ? 0 : -1}
              className="mono rounded-1 px-1 text-left hover:bg-hover"
              aria-current={selected === key ? 'true' : undefined}
              onClick={() => onSelect?.(key)}
              onKeyDown={(e) => move(e, key)}
              data-bond-button={key}
            >
              {bond.atoms}
            </button>
          </span>
        </div>
        <div role="cell">
          <span className="inline-flex flex-wrap items-center gap-1.5 whitespace-nowrap">
            <BondSample look={look} width={26} />
            <span>{stateWord(bond.state)}</span>
            {bond.backbone ? <span className="rounded-1 border border-line-2 px-1 text-xs text-ink-2">{copy('flex.bonds.backbone')}</span> : null}
          </span>
        </div>
        <div role="cell" className="col-span-2 @xl:col-span-1">
          <span className="font-[500] text-ink">{reasonTitle(bond)}</span>
          <span className="block text-sm text-ink-2">{reasonText(bond, perBond)}</span>
        </div>
        <div role="cell" className="col-span-2 @xl:col-span-1">
          {readOnly ? null : actions.length === 0 ? (
            bond.state === 'free' ? null : <span className="text-sm text-ink-2">{copy('flex.bonds.never')}</span>
          ) : (
            <span className="flex flex-col items-start gap-1">
              {actions.map((a) =>
                a.change || a.disabledReason ? (
                  <Button
                    key={a.id}
                    size="sm"
                    tabIndex={isRoving ? 0 : -1}
                    aria-label={`${a.label} ${bond.atoms}`}
                    disabledReason={a.disabledReason}
                    onClick={() => (a.change ? onChange?.(a.change) : undefined)}
                    data-bond-action={a.id}
                    className="max-w-full whitespace-normal text-left"
                  >
                    {a.label}
                  </Button>
                ) : (
                  <span key={a.id} className="text-sm text-ink-2">
                    {a.label ? `${a.label}. ` : ''}
                    {a.note}
                  </span>
                ),
              )}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className={cn('@container w-full min-w-0 max-w-full space-y-3', className)} aria-label={copy('flex.bonds.list_label', { name })} data-bond-list="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-md font-[600] text-ink">{copy('flex.bonds.title', { count: formatCount(rows.length) })}</h3>
        <div role="group" aria-label={copy('flex.bonds.filter.label')} className="flex min-w-0 flex-wrap gap-2">
          {chip('free')}
          {chip('frozen')}
          {chip('cut')}
        </div>
      </div>
      {readOnly ? <p className="text-sm text-ink-2" data-read-only="">{copy('flex.bonds.read_only')}</p> : null}
      {rows.length === 0 ? (
        <p className="text-sm text-ink-2">{copy('flex.bonds.no_bonds')}</p>
      ) : (
        <>
          <p className="text-xs text-ink-3">{copy('flex.bonds.hint')}</p>
          <div className="panel-scroll max-h-[28rem]">
            <div role="table" aria-label={copy('flex.bonds.caption', { name })} className="text-base">
              <div role="rowgroup">
                <div role="row" className={cn('sr-only @xl:not-sr-only items-end gap-x-3 border-b border-line-2 py-2 text-xs uppercase tracking-[0.02em] text-ink-3 @xl:grid', ROW_GRID)}>
                  <div role="columnheader" className="font-[500]">{copy('flex.bonds.col.bond')}</div>
                  <div role="columnheader" className="font-[500]">{copy('flex.bonds.col.state')}</div>
                  <div role="columnheader" className="font-[500]">{copy('flex.bonds.col.why')}</div>
                  <div role="columnheader" className="font-[500]">{copy('flex.bonds.col.change')}</div>
                </div>
              </div>
              <div role="rowgroup">
                {mainRows.length === 0 && terminalRows.length === 0 ? (
                  <div role="row">
                    <div role="cell" className="py-3 text-sm text-ink-2">
                      {copy('flex.bonds.empty')}
                    </div>
                  </div>
                ) : null}
                {mainRows.map(renderRow)}
                {terminalRows.length > 0 ? (
                  <div role="row" data-terminal-toggle="" className="py-2">
                    <div role="cell">
                      <button
                        type="button"
                        aria-expanded={showTerminal}
                        className="inline-flex items-center gap-2 rounded-1 px-1 text-sm text-ink-2 underline underline-offset-2 hover:text-ink"
                        onClick={() => setShowTerminal((v) => !v)}
                      >
                        <span>{copy('flex.bonds.terminal', { count: terminalRows.length })}</span>
                        <span>{showTerminal ? copy('flex.bonds.terminal_hide') : copy('flex.bonds.terminal_show')}</span>
                      </button>
                    </div>
                  </div>
                ) : null}
                {showTerminal ? terminalRows.map(renderRow) : null}
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
