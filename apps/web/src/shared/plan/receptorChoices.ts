// The Target step's settings are choices of the receptor (`PATCH /api/receptors/{id}`), not edits of the draft, so the draft's history does not hold
// them. They get a small history of their own (UX_SPEC 4.4): each change is recorded with the request that puts the previous value back (`Restore 7.4`),
// kept for the window, listed by the settings tray, and applied through the very request the controls use. Nothing here decides anything about
// chemistry: it carries the values the server sent and sends them back (L2, L11).
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { AppError, api, keys, unwrap, type ReceptorChoices, type ReceptorDoc } from '../api';
import { formatDecimal } from '../lib';
import { copy } from '../messages';
import { normalizeReceptor, type NormalizedReceptor } from './receptor';
import { wizard } from './store';

function isReceptorDoc(v: unknown): v is ReceptorDoc {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as Record<string, unknown>).id === 'string' &&
    typeof (v as Record<string, unknown>).etag === 'string'
  );
}

function choicesSignature(raw: ReceptorDoc | undefined): string | null {
  if (!raw) return null;
  const rec = raw as unknown as Record<string, unknown>;
  if ('choices' in rec && rec.choices !== undefined) {
    return JSON.stringify(rec.choices);
  }
  const n = normalizeReceptor(raw);
  return JSON.stringify({
    chains: n.chains.filter((c) => c.keep).map((c) => c.id),
    model: n.modelChosen,
    altloc: n.altlocChoice,
    waters: n.waterChoice,
    ph: n.ph,
    additives: n.additives.map((a) => [a.key, a.chain, a.choice]),
    otherHetero: n.otherHetero.map((h) => [h.key, h.chain, h.choice]),
    nonstandard: n.nonstandard.map((ns) => [ns.resname, ns.choice]),
    histidines: n.histidines.map((h) => [h.id, h.choice]),
  });
}

/** The one request that changes a receptor's choices, with its ETag; the cached document and the Plan follow the answer. */
export async function patchReceptorChoices(queryClient: QueryClient, receptorId: string, choices: ReceptorChoices): Promise<ReceptorDoc> {
  const cached = queryClient.getQueryData<ReceptorDoc & { etag?: string }>(keys.receptor(receptorId));
  const sendPatch = async (etag: string | undefined) => {
    const header = (etag ? { 'If-Match': etag } : {}) as { 'If-Match': string };
    return unwrap(await api.PATCH('/api/receptors/{id}', { params: { path: { id: receptorId }, header }, body: choices }));
  };
  try {
    const doc = await sendPatch(cached?.etag);
    queryClient.setQueryData(keys.receptor(doc.id), doc);
    wizard.refreshPlan();
    return doc;
  } catch (err) {
    if (err instanceof AppError && err.status === 412) {
      const current = err.current;
      if (isReceptorDoc(current)) {
        queryClient.setQueryData(keys.receptor(receptorId), current);
        const cachedChoices = (cached as unknown as Record<string, unknown> | undefined)?.choices;
        const currentChoices = (current as unknown as Record<string, unknown>).choices;
        const sameChoices =
          cachedChoices !== undefined || currentChoices !== undefined
            ? JSON.stringify(cachedChoices) === JSON.stringify(currentChoices)
            : cached !== undefined && choicesSignature(cached) === choicesSignature(current);
        if (sameChoices) {
          const retryDoc = await sendPatch(current.etag);
          queryClient.setQueryData(keys.receptor(retryDoc.id), retryDoc);
          wizard.refreshPlan();
          return retryDoc;
        }
      }
      void queryClient.invalidateQueries({ queryKey: keys.receptor(receptorId) });
    }
    throw err;
  }
}

/** The label of the button that puts a previous value back: a number reads as it is (`Restore 7.4`), words are quoted (`Restore “Remove”`). */
export function restoreLabel(from: string): string {
  return copy('plan.target.report.restore', { value: /^[\d.\-−]/.test(from) ? from : `“${from}”` });
}

// ---- what a change was, and what undoes it -----------------------------------------------------------------------------------------------------

const keepOrRemove = (choice: 'keep' | 'remove' | 'selected' | null | undefined): string =>
  choice === 'keep'
    ? copy('plan.target.report.hetero_keep')
    : choice === 'selected'
      ? copy('plan.target.report.waters_selected')
      : choice === 'remove'
        ? copy('plan.target.report.hetero_remove')
        : copy('plan.target.report.hetero_unanswered');

export interface DescribedChange {
  /** Names the setting for the row that offers Restore: `ph`, `waters`, `hetero:GOL`. */
  key: string;
  label: string;
  from: string;
  to: string;
}

/** The choices that put the receptor back as it is now, for the keys `choices` touches. Null when nothing it touches can be put back by a request. */
export function inverseChoices(receptor: NormalizedReceptor, choices: ReceptorChoices): ReceptorChoices | null {
  const out: ReceptorChoices = {};
  if (choices.ph !== undefined && receptor.ph !== null) out.ph = receptor.ph;
  if (choices.waters !== undefined) out.waters = receptor.waterChoice;
  if (choices.model !== undefined) out.model = receptor.modelChosen;
  // The server takes any label that is in the file; the generated type names only the first two.
  if (choices.altloc !== undefined) out.altloc = receptor.altlocChoice as ReceptorChoices['altloc'];
  if (choices.chains !== undefined) out.chains = receptor.chains.filter((c) => c.keep).map((c) => c.id);
  if (choices.hetero) {
    const previous: Record<string, 'keep' | 'remove'> = {};
    for (const key of Object.keys(choices.hetero)) {
      const was = [...receptor.additives, ...receptor.otherHetero].find((h) => h.key === key)?.choice;
      // An answer that was not given yet cannot be put back by this request (it names only keep and remove): such a change is not offered a Restore.
      if (was === 'keep' || was === 'remove') previous[key] = was;
    }
    if (Object.keys(previous).length === Object.keys(choices.hetero).length && Object.keys(previous).length > 0) out.hetero = previous;
  }
  const touched = Object.keys(choices).filter((k) => (choices as Record<string, unknown>)[k] !== undefined);
  return touched.length > 0 && Object.keys(out).length === touched.length ? out : null;
}

/** One line for a change of one setting; changes of several things at once (or of a setting this does not name) are not described. */
export function describeChoices(receptor: NormalizedReceptor, choices: ReceptorChoices): DescribedChange | null {
  const keys_ = Object.keys(choices).filter((k) => (choices as Record<string, unknown>)[k] !== undefined);
  if (keys_.length !== 1) return null;
  if (choices.ph !== undefined && receptor.ph !== null) return { key: 'ph', label: copy('plan.target.report.ph'), from: formatDecimal(receptor.ph, 1), to: formatDecimal(choices.ph, 1) };
  if (choices.waters !== undefined) return { key: 'waters', label: copy('plan.target.report.waters'), from: keepOrRemove(receptor.waterChoice), to: keepOrRemove(choices.waters) };
  if (choices.model !== undefined) return { key: 'model', label: copy('plan.target.report.models'), from: String(receptor.modelChosen), to: String(choices.model) };
  if (choices.altloc !== undefined) return { key: 'altloc', label: copy('plan.target.report.altlocs'), from: receptor.altlocChoice, to: choices.altloc };
  if (choices.hetero && Object.keys(choices.hetero).length === 1) {
    const [key, to] = Object.entries(choices.hetero)[0] as [string, 'keep' | 'remove'];
    const group = [...receptor.additives, ...receptor.otherHetero].find((h) => h.key === key);
    return { key: `hetero:${key}`, label: group?.resname ?? key, from: keepOrRemove(group?.choice), to: keepOrRemove(to) };
  }
  return null;
}

// ---- the step-local history ------------------------------------------------------------------------------------------------------------------------

export interface ReceptorEdit {
  id: number;
  receptorId: string;
  key: string;
  label: string;
  from: string;
  to: string;
  /** Puts the previous value back by the same request; recorded as an edit of its own, so it can be put back too. */
  restore: () => void;
}

const MAX_EDITS = 20;
let edits: readonly ReceptorEdit[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function recordReceptorEdit(edit: Omit<ReceptorEdit, 'id'>): void {
  edits = [{ ...edit, id: nextId++ }, ...edits].slice(0, MAX_EDITS);
  emit();
}

/** The recorded edits of one receptor, newest first. */
export function useReceptorEdits(receptorId: string | null | undefined): readonly ReceptorEdit[] {
  const all = useSyncExternalStore(subscribe, () => edits, () => edits);
  return receptorId ? all.filter((e) => e.receptorId === receptorId) : [];
}

/** For tests and sign-out. */
export function clearReceptorEdits(): void {
  edits = [];
  emit();
}

/**
 * Changes a receptor's choices through the one request, and records the change with what undoes it. The record is made when the server accepted the
 * change (a refused one changed nothing); its `restore` applies the inverse the same way, measured against the receptor the server answered with.
 */
export async function applyReceptorChoices(queryClient: QueryClient, receptor: NormalizedReceptor, choices: ReceptorChoices, options: { afterRestore?: () => void } = {}): Promise<ReceptorDoc> {
  const described = describeChoices(receptor, choices);
  const inverse = inverseChoices(receptor, choices);
  const doc = await patchReceptorChoices(queryClient, receptor.id, choices);
  if (described && inverse) {
    const after = normalizeReceptor(doc);
    recordReceptorEdit({
      receptorId: receptor.id,
      key: described.key,
      label: described.label,
      from: described.from,
      to: described.to,
      // A cofactor's answer is also a Decision of the draft: the page says how to put that back too, once the receptor has its previous choice again.
      restore: () => void applyReceptorChoices(queryClient, after, inverse).then(() => options.afterRestore?.()),
    });
  }
  return doc;
}
