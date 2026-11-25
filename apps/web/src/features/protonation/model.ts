import { formatPercent } from '../../shared/lib';
import { API_ORIGIN, toAppError } from '../../shared/api';
import { copyCode } from '../../shared/messages';

export const label = (key: string, values?: Record<string, string | number>) =>
  copyCode('plan', 'protonation', key, values);
export const apiRoot = API_ORIGIN + '/api/protonation';
export const quercetin = 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12';
export type Search = { analysis?: string; library?: string; draft?: string; from?: 'sketch' };
export type Change = {
  atom: number;
  element: string;
  site?: string | null;
  before_h: number;
  after_h: number;
  before_q: number;
  after_q: number;
};
export type State = {
  id: string;
  smiles: string;
  supplied: boolean;
  charge: number;
  changes: Change[];
  populations: (number | null)[];
};
export type Basis = 'model' | 'reference37' | 'titration25';
export type Macro = { from_charge: number; to_charge: number; pka: number; source?: string; sd?: number };
export type Analysis = {
  id: string;
  name: string;
  parent_smiles: string;
  supplied_id: string;
  ph: number;
  points: number[];
  range: { lower: number; upper: number; step: number };
  states: State[];
  coverage: number[];
  returned: number[];
  rejected: number;
  state_cap: number;
  source?: { library_id: string; ligand: string } | null;
  method: {
    predictor: string; version: string; model: string; rdkit: string; torch: string;
    population_basis?: { id: Basis; raw_macro: Macro[]; conditional_ph?: number; reference?: { url: string } };
  };
  /** `hbond`: the server found this hydroxyl hydrogen-bonded to a neighbouring carbonyl (absent in analyses saved before it was measured). */
  site_pkas: { atom: number; element: string; site?: string | null; kind: 'acid' | 'base'; pka: number; hbond?: boolean }[];
  macro: Macro[];
  reference?: {
    name: string;
    pka: number;
    sd: number;
    from_charge: number;
    to_charge: number;
    conditions: string;
    url: string;
  } | null;
};
export type Input = {
  structure?: string;
  name: string;
  format?: 'smiles' | 'mol';
  library_id?: string;
  ligand?: string;
  ph: number;
  lower: number;
  upper: number;
  step: number;
};
export type Saved = { id: string; name: string };
export const pathFor = (id: string) => apiRoot + '/analyses/' + encodeURIComponent(id);
export async function request<T>(url: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(
    url,
    payload === undefined
      ? { signal }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal,
        },
  );
  const doc = await response.json();
  if (!response.ok) throw toAppError(response.status, doc, API_ORIGIN);
  return doc as T;
}
export function percent(value: number | null) {
  if (value == null) return label('unreported');
  if (value > 0 && value < 0.0001) return '<0.01%';
  return formatPercent(value, 2);
}
export function charge(q: number) {
  return q > 0 ? '+' + q : String(q).replace('-', '−');
}
export function siteName(c: Pick<Change, 'atom' | 'element' | 'site'>) {
  return c.site ?? label('atom', { element: c.element, atom: c.atom });
}
export function stateName(s: State) {
  if (s.supplied) return label('supplied');
  return (
    s.changes
      .map((c) =>
        label(c.after_h < c.before_h ? 'loss' : c.after_h > c.before_h ? 'gain' : 'charge_at', {
          site: siteName(c),
        }),
      )
      .join(', ') || label('alternative')
  );
}
export function ordered(doc: Analysis, index: number) {
  return [...doc.states].sort((a, b) => (b.populations[index] ?? -1) - (a.populations[index] ?? -1));
}
export function defaultIds(doc: Analysis, index: number) {
  return [...new Set([doc.supplied_id, ordered(doc, index)[0]!.id])];
}
export const inputClass = 'w-full rounded-2 border border-line bg-surface px-3 py-2 text-ink';

/**
 * The one case the page warns about on its own: the singly deprotonated structure the model prefers gives up the hydrogen of a hydroxyl that the
 * server found hydrogen-bonded to a neighbouring carbonyl. Such a hydroxyl is usually the least acidic one (chrysin: 7-OH 7.15, 5-OH 12.04), so the
 * model's preference is the part of its answer most likely to be wrong. Null when the preferred site is not such a hydroxyl, when the server
 * did not flag any, or when no singly deprotonated structure has a reported share at this pH.
 */
export function hbondCaution(doc: Pick<Analysis, 'states' | 'site_pkas'>, index: number): { site: string; share: number } | null {
  const flagged = new Set(doc.site_pkas.filter((x) => x.kind === 'acid' && x.hbond).map((x) => x.atom));
  if (flagged.size === 0) return null;
  const monoanions = doc.states.filter((s) => s.charge === -1 && s.populations[index] != null);
  const total = monoanions.reduce((sum, s) => sum + (s.populations[index] ?? 0), 0);
  if (monoanions.length === 0 || total <= 0) return null;
  const lead = monoanions.reduce((a, b) => ((b.populations[index] ?? 0) > (a.populations[index] ?? 0) ? b : a));
  const change = lead.changes.find((c) => flagged.has(c.atom));
  return change ? { site: siteName(change), share: (lead.populations[index] ?? 0) / total } : null;
}
