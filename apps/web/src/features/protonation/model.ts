import '../../shared/messages/domains/plan';
import { API_ORIGIN, toAppError } from '../../shared/api';
import { copy } from '../../shared/messages';

export const label = (key: string, values?: Record<string, string | number>) =>
  copy('plan.protonation.' + key, values);
export const apiRoot = API_ORIGIN + '/api/protonation';
export const quercetin = 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12';
export type Search = { analysis?: string; library?: string; draft?: string };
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
  method: { predictor: string; version: string; model: string; rdkit: string; torch: string };
  site_pkas: { atom: number; element: string; site?: string | null; kind: 'acid' | 'base'; pka: number }[];
  macro: { from_charge: number; to_charge: number; pka: number }[];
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
  return new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 }).format(value);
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
