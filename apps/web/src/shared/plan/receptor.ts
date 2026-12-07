// Tolerant reader for ReceptorDoc across both the contract server (API_CONTRACT 5.2) and fake-api fixtures. It lives in shared/plan because the settings
// tray reads the receptor's choices from any step. Holds no scientific threshold or default of its own (AC-NEW-01, L2).
import type { Decision, Notice, ReceptorDoc } from '../api';

export interface NormalizedChain {
  id: string;
  kind: 'protein' | 'nucleic' | 'other';
  residues: number;
  keep: boolean;
  gaps: { after: number; before: number; missing: number }[];
}

export interface NormalizedHetero {
  key: string;
  resname: string;
  chain: string | null;
  count: number;
  atoms: number;
  category: 'additive' | 'cofactor' | 'ion' | 'metal' | 'ligand' | 'unknown' | 'water';
  roleLabel: string | null;
  roleGuess: boolean;
  defaultChoice: 'remove' | null;
  choice: 'keep' | 'remove' | null;
  decisionId: string | null;
  perEngineText: string | null;
}

export interface NormalizedReceptor {
  id: string;
  name: string;
  filename: string;
  format: string;
  sha256: string;
  atoms: number;
  hydrogens: number;
  hydrogensState: 'present' | 'absent' | 'partial';
  models: number;
  modelChosen: number;
  chains: NormalizedChain[];
  /** How many atoms have alternate positions (`altlocs.atoms`). */
  altlocCount: number;
  /** The server's policy for them: `highest_occupancy`, or the label of one position (`A`, `B`, ...; any label that is in the file). */
  altlocChoice: string;
  /** The labels of the alternate positions in the file, as the server lists them; empty when it names none. */
  altlocLabels: string[];
  waterCount: number;
  waterChoice: 'remove' | 'keep' | 'selected';
  additives: NormalizedHetero[];
  otherHetero: NormalizedHetero[];
  nonstandard: { resname: string; count: number; mapping: string | null; choice: 'map' | 'remove' | null }[];
  histidines: { id: string; fromFile: string | null; propka: string | null; choice: 'HID' | 'HIE' | 'HIP' | null; nearPocket: boolean }[];
  disulfideCount: number;
  /** The pH the receptor was prepared with, as the server states it; null when the document carries none (a default is never filled in here). */
  ph: number | null;
  phUsed: boolean;
  flexibilityText: string | null;
  prepared: { ready: boolean; sha256: string | null; actions: string[]; keptHeteroVerified: boolean } | null;
  prepareJobId: string | null;
  preparedState: 'none' | 'running' | 'done' | 'failed' | 'stale';
  preparedError: string | null;
  /** The notices the server holds for this receptor (`ReceptorDoc.notices`): what the analysis found and what the preparation did, such as a histidine kept off a metal. */
  notices: Notice[];
}

const NOTICE_SEVERITIES = ['info', 'heads_up', 'decision', 'blocker', 'failure', 'invalid'];

/** The notices of a receptor document, each completed with the fields a row needs (a fake-api fixture may leave some out); anything that is not a notice is dropped. */
function normalizeNotices(raw: unknown): Notice[] {
  if (!Array.isArray(raw)) return [];
  const out: Notice[] = [];
  for (const n of raw as Record<string, unknown>[]) {
    if (!n || typeof n !== 'object' || typeof n.title !== 'string') continue;
    const code = typeof n.code === 'string' ? n.code : typeof n.id === 'string' ? n.id : '';
    if (!code) continue;
    out.push({
      id: typeof n.id === 'string' ? n.id : code,
      code,
      severity: (NOTICE_SEVERITIES.includes(String(n.severity)) ? n.severity : 'info') as Notice['severity'],
      title: n.title,
      cause: typeof n.cause === 'string' ? n.cause : null,
      effect: typeof n.effect === 'string' ? n.effect : null,
      raw: typeof n.raw === 'string' ? n.raw : null,
      subject: (n.subject ?? null) as Notice['subject'],
      fixes: Array.isArray(n.fixes) ? (n.fixes as Notice['fixes']) : [],
      evidence: (n.evidence ?? null) as Notice['evidence'],
      persistent: Boolean(n.persistent),
      group: typeof n.group === 'string' ? n.group : null,
    });
  }
  return out;
}

export function normalizeReceptor(raw: ReceptorDoc): NormalizedReceptor {
  const rec = raw as unknown as Record<string, unknown>;
  const chainsRaw = Array.isArray(rec.chains) ? (rec.chains as Record<string, unknown>[]) : [];
  const chains: NormalizedChain[] = chainsRaw.map((c) => ({
    id: String(c.id ?? 'A'),
    kind: c.kind === 'nucleic' || c.kind === 'other' ? c.kind : 'protein',
    residues: typeof c.residues === 'number' ? c.residues : 0,
    keep: typeof c.keep === 'boolean' ? c.keep : c.kind !== 'nucleic' && c.kind !== 'other',
    gaps: Array.isArray(c.gaps)
      ? (c.gaps as Record<string, unknown>[]).map((g) => ({
          after: Number(g.after ?? 0),
          before: Number(g.before ?? 0),
          missing: Number(g.missing ?? 0),
        }))
      : [],
  }));

  // Waters: number in fake-api, {count, choice} in contract
  let waterCount = 0;
  let waterChoice: 'remove' | 'keep' | 'selected' = 'remove';
  if (typeof rec.waters === 'number') {
    waterCount = rec.waters;
  } else if (rec.waters && typeof rec.waters === 'object') {
    const w = rec.waters as Record<string, unknown>;
    waterCount = typeof w.count === 'number' ? w.count : 0;
    waterChoice = w.choice === 'keep' ? 'keep' : w.choice === 'selected' ? 'selected' : 'remove';
  }

  // Alternate positions: the contract (5.2) and the server send `{atoms, policy, near_pocket, labels}`; the fake API sent a list of the atoms, or `{count, choice}`.
  // The policy is `highest_occupancy` or the label of one position; the server accepts any label that is in the file, so it is not narrowed to A and B.
  const choicesRaw = rec.choices && typeof rec.choices === 'object' ? (rec.choices as Record<string, unknown>) : null;
  const altRaw = rec.altlocs && typeof rec.altlocs === 'object' && !Array.isArray(rec.altlocs) ? (rec.altlocs as Record<string, unknown>) : null;
  const altlocCount = Array.isArray(rec.altlocs) ? rec.altlocs.length : typeof altRaw?.atoms === 'number' ? altRaw.atoms : typeof altRaw?.count === 'number' ? altRaw.count : 0;
  const altlocChoice = [altRaw?.policy, altRaw?.choice, choicesRaw?.altloc].find((v): v is string => typeof v === 'string' && v !== '') ?? 'highest_occupancy';
  const altlocLabels = Array.isArray(altRaw?.labels) ? altRaw.labels.filter((l): l is string => typeof l === 'string' && l !== '') : [];

  // Hetero groups
  const heteroRaw = Array.isArray(rec.hetero) ? (rec.hetero as Record<string, unknown>[]) : [];
  const additives: NormalizedHetero[] = [];
  const otherHetero: NormalizedHetero[] = [];
  for (const h of heteroRaw) {
    const resname = String(h.resname ?? h.code ?? 'HET');
    const kind = String(h.category ?? h.kind ?? 'unknown');
    if (kind === 'water' || resname === 'HOH' || resname === 'WAT') {
      if (waterCount === 0 && typeof h.copies === 'number') waterCount = h.copies;
      continue;
    }
    const perEngineArr = Array.isArray(h.per_engine) ? (h.per_engine as { text?: string }[]) : [];
    const perEngineText = perEngineArr.map((e) => e.text).filter(Boolean).join(' · ') || null;
    const defaultChoice = h.default === 'remove' ? 'remove' : null;
    const item: NormalizedHetero = {
      key: String(h.key ?? resname),
      resname,
      chain: typeof h.chain === 'string' ? h.chain : null,
      count: typeof h.count === 'number' ? h.count : typeof h.copies === 'number' ? h.copies : 1,
      atoms: typeof h.atoms === 'number' ? h.atoms : 0,
      category: (['additive', 'cofactor', 'ion', 'metal', 'ligand', 'unknown'].includes(kind) ? kind : 'unknown') as NormalizedHetero['category'],
      roleLabel: typeof h.role_label === 'string' ? h.role_label : null,
      roleGuess: h.role_source === 'guess',
      defaultChoice,
      choice: h.choice === 'keep' || h.choice === 'remove' ? h.choice : defaultChoice,
      decisionId: typeof h.decision_id === 'string' ? h.decision_id : null,
      perEngineText,
    };
    if (item.category === 'additive' || item.defaultChoice === 'remove') {
      additives.push(item);
    } else {
      otherHetero.push(item);
    }
  }

  // Disulfides: number in fake-api, array in contract
  const disulfideCount = typeof rec.disulfides === 'number' ? rec.disulfides : Array.isArray(rec.disulfides) ? rec.disulfides.length : 0;

  // Hydrogens state
  const hRaw = String(rec.hydrogens_state ?? 'absent');
  const hydrogensState: 'present' | 'absent' | 'partial' =
    hRaw === 'present' ? 'present' : hRaw === 'partial' ? 'partial' : 'absent';

  const ph = typeof rec.ph === 'number' ? rec.ph : null;
  const phUsed = typeof rec.ph_used === 'boolean' ? rec.ph_used : hydrogensState !== 'present';

  // Non-standard residues
  const nsRaw = Array.isArray(rec.nonstandard_residues) ? (rec.nonstandard_residues as Record<string, unknown>[]) : [];
  const nonstandard = nsRaw.map((n) => ({
    resname: String(n.resname ?? ''),
    count: typeof n.count === 'number' ? n.count : 1,
    mapping: typeof n.mapping === 'string' ? n.mapping : null,
    choice: (n.choice === 'map' || n.choice === 'remove' ? n.choice : null) as 'map' | 'remove' | null,
  }));

  // Histidines
  const hisRaw = Array.isArray(rec.histidines) ? (rec.histidines as Record<string, unknown>[]) : [];
  const histidines = hisRaw.map((h) => ({
    id: String(h.id ?? ''),
    fromFile: typeof h.from_file === 'string' ? h.from_file : null,
    propka: typeof h.propka === 'string' ? h.propka : null,
    choice: (h.choice === 'HID' || h.choice === 'HIE' || h.choice === 'HIP' ? h.choice : null) as 'HID' | 'HIE' | 'HIP' | null,
    nearPocket: Boolean(h.near_pocket),
  }));

  // Flexibility
  const flexObj = rec.flexibility && typeof rec.flexibility === 'object' ? (rec.flexibility as Record<string, unknown>) : null;
  const flexibilityText = typeof flexObj?.text === 'string' ? flexObj.text : null;

  // Prepared
  const prepObj = rec.prepared && typeof rec.prepared === 'object' ? (rec.prepared as Record<string, unknown>) : null;
  const prepared = prepObj
    ? {
        ready: Boolean(prepObj.sha256 || prepObj.ok || prepObj.state === 'done'),
        sha256: typeof prepObj.sha256 === 'string' ? prepObj.sha256 : null,
        actions: Array.isArray(prepObj.actions) ? (prepObj.actions as string[]) : [],
        keptHeteroVerified: Boolean(prepObj.kept_hetero_verified),
      }
    : null;
  const prepJobObj = rec.prepare_job && typeof rec.prepare_job === 'object' ? (rec.prepare_job as Record<string, unknown>) : null;
  const prepStateObj = rec.prepared_state && typeof rec.prepared_state === 'object' ? (rec.prepared_state as Record<string, unknown>) : null;
  const rawPrepState = typeof prepStateObj?.state === 'string' ? prepStateObj.state : null;
  const preparedState: NormalizedReceptor['preparedState'] =
    rawPrepState === 'running' || rawPrepState === 'done' || rawPrepState === 'failed' || rawPrepState === 'stale' || rawPrepState === 'none'
      ? rawPrepState
      : prepared?.ready
        ? 'done'
        : 'none';
  const prepareJobId =
    typeof prepJobObj?.job_id === 'string'
      ? prepJobObj.job_id
      : typeof prepStateObj?.job_id === 'string' && preparedState === 'running'
        ? prepStateObj.job_id
        : null;
  const preparedError = typeof prepStateObj?.error === 'string' ? prepStateObj.error : null;

  return {
    id: String(rec.id ?? ''),
    name: String(rec.name ?? rec.filename ?? ''),
    filename: String(rec.filename ?? rec.name ?? ''),
    format: String(rec.format ?? 'pdb'),
    sha256: String(rec.sha256 ?? ''),
    atoms: typeof rec.atoms === 'number' ? rec.atoms : 0,
    hydrogens: typeof rec.hydrogens === 'number' ? rec.hydrogens : 0,
    hydrogensState,
    models: typeof rec.models === 'number' ? rec.models : 1,
    modelChosen: typeof rec.model_chosen === 'number' ? rec.model_chosen : 1,
    chains,
    altlocCount,
    altlocChoice,
    altlocLabels,
    waterCount,
    waterChoice,
    additives,
    otherHetero,
    nonstandard,
    histidines,
    disulfideCount,
    ph,
    phUsed,
    flexibilityText,
    prepared,
    prepareJobId,
    preparedState,
    preparedError,
    notices: normalizeNotices(rec.notices),
  };
}

export function targetDecisionsOf(decisions: readonly Decision[] | undefined): Decision[] {
  if (!decisions) return [];
  return decisions.filter((d) => {
    const subj = (d as unknown as { subject?: { kind?: string } }).subject;
    return d.kind === 'hetero_group' || d.kind === 'nonstandard_residue' || subj?.kind === 'target' || subj?.kind === 'receptor';
  });
}
