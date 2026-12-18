// What the CABS-flex pages decide, with no React in it: the words for a kind, a status and a stage; reading a peptide as the person typed it; the request the form
// makes; and the numbers a finished study offers to the charts (the fluctuation profile, the stretches that move most, the models, the contacts, the hot spots).
// @copy-sections: results.cabs
import type { CabsKind, CabsPreset, CabsResidue, CabsResult, CabsStage, CabsStatus, CabsStudy, CabsStudyBody, JobEstimateDoc } from '../../shared/api';
import { CABS_STAGES } from '../../shared/api';
import { copy } from '../../shared/messages';
import type { BarRow, ContactPair, ProfileBand, ProfilePoint } from '../../shared/study-charts';
import { stretchesAbove } from '../../shared/study-charts';
import { formatDecimal, formatPercent, quantile } from '../../shared/lib';
import type { FlagName } from '../../shared/shell';
import type { StateKind } from '../../shared/ui';

export const KINDS: readonly CabsKind[] = ['flex', 'peptide', 'dock'];

export function kindWord(kind: CabsKind | string): string {
  switch (kind) {
    case 'flex':
      return copy('results.cabs.kind.flex');
    case 'peptide':
      return copy('results.cabs.kind.peptide');
    case 'dock':
      return copy('results.cabs.kind.dock');
    default:
      return String(kind);
  }
}

export function kindGives(kind: CabsKind): string {
  return kind === 'flex' ? copy('results.cabs.kind.flex_gives') : kind === 'peptide' ? copy('results.cabs.kind.peptide_gives') : copy('results.cabs.kind.dock_gives');
}

export function kindNeeds(kind: CabsKind): string {
  return kind === 'flex' ? copy('results.cabs.kind.flex_needs') : kind === 'peptide' ? copy('results.cabs.kind.peptide_needs') : copy('results.cabs.kind.dock_needs');
}

export function kindFlag(kind: CabsKind): FlagName {
  return kind === 'flex' ? 'cabs_flex' : kind === 'peptide' ? 'cabs_peptide' : 'cabs_dock';
}

export function isKind(value: unknown): value is CabsKind {
  return value === 'flex' || value === 'peptide' || value === 'dock';
}

export interface StatusView {
  kind: StateKind;
  word: string;
  /** The study is still moving: the pages ask for it again until it settles. */
  live: boolean;
}

export function statusView(status: CabsStatus | string): StatusView {
  switch (status) {
    case 'queued':
      return { kind: 'queued', word: copy('results.cabs.status.queued'), live: true };
    case 'running':
      return { kind: 'running', word: copy('results.cabs.status.running'), live: true };
    case 'done':
      return { kind: 'done', word: copy('results.cabs.status.done'), live: false };
    case 'failed':
      return { kind: 'failure', word: copy('results.cabs.status.failed'), live: false };
    case 'cancelled':
      return { kind: 'stopped', word: copy('results.cabs.status.cancelled'), live: false };
    case 'interrupted':
      return { kind: 'stopped', word: copy('results.cabs.status.interrupted'), live: false };
    default:
      // A status this interface does not know is shown as the server wrote it, never as one it does know.
      return { kind: 'info', word: String(status), live: false };
  }
}

export function stageWord(stage: CabsStage | string): string {
  switch (stage) {
    case 'setup':
      return copy('results.cabs.stage.setup');
    case 'build':
      return copy('results.cabs.stage.build');
    case 'sampling':
      return copy('results.cabs.stage.sampling');
    case 'cluster':
      return copy('results.cabs.stage.cluster');
    case 'reconstruct':
      return copy('results.cabs.stage.reconstruct');
    case 'analyse':
      return copy('results.cabs.stage.analyse');
    default:
      return String(stage);
  }
}

export function stageDetail(stage: CabsStage | string): string {
  switch (stage) {
    case 'setup':
      return copy('results.cabs.stage.setup_detail');
    case 'build':
      return copy('results.cabs.stage.build_detail');
    case 'sampling':
      return copy('results.cabs.stage.sampling_detail');
    case 'cluster':
      return copy('results.cabs.stage.cluster_detail');
    case 'reconstruct':
      return copy('results.cabs.stage.reconstruct_detail');
    case 'analyse':
      return copy('results.cabs.stage.analyse_detail');
    default:
      return '';
  }
}

export function presetWord(preset: CabsPreset | string | null | undefined): string {
  switch (preset) {
    case 'quick':
      return copy('results.cabs.preset.quick');
    case 'standard':
      return copy('results.cabs.preset.standard');
    case 'thorough':
      return copy('results.cabs.preset.thorough');
    default:
      return preset ? String(preset) : '';
  }
}

// ---- the study's progress -------------------------------------------------------------------------------------------------------
export type StageState = 'done' | 'running' | 'pending';

export interface StageRow {
  id: CabsStage;
  seconds: number;
  state: StageState;
  /** How far through this stage the study is, 0 to 1 (1 for a stage that is done, 0 for one that has not started). */
  fraction: number;
}

/**
 * The stages of a study with where it stands in each. The server reports one number, the overall progress weighted by the estimate of each stage, and which stage
 * it is in; the stage's own share follows from the weights, so a stage that takes long moves the bar for as long as it does.
 */
export function stageRows(estimate: JobEstimateDoc | null, current: string | null, overall: number | null, finished = false): StageRow[] {
  const seconds = new Map((estimate?.stages ?? []).map((s) => [s.id, Math.max(0, s.seconds)]));
  const total = [...seconds.values()].reduce((a, b) => a + b, 0) || CABS_STAGES.length;
  const done = (overall ?? 0) * total;
  const at = current ? CABS_STAGES.indexOf(current as CabsStage) : -1;
  let before = 0;
  return CABS_STAGES.map((id, i): StageRow => {
    const weight = seconds.get(id) ?? total / CABS_STAGES.length;
    const start = before;
    before += weight;
    if (finished) return { id, seconds: weight, state: 'done', fraction: 1 };
    if (at < 0) return { id, seconds: weight, state: overall ? (done >= before ? 'done' : done > start ? 'running' : 'pending') : 'pending', fraction: overall ? Math.min(1, Math.max(0, (done - start) / (weight || 1))) : 0 };
    if (i < at) return { id, seconds: weight, state: 'done', fraction: 1 };
    if (i === at) return { id, seconds: weight, state: 'running', fraction: Math.min(1, Math.max(0, (done - start) / (weight || 1))) };
    return { id, seconds: weight, state: 'pending', fraction: 0 };
  });
}

// ---- the peptide as it is typed ---------------------------------------------------------------------------------------------------
export const AMINO_ACIDS = 'ACDEFGHIKLMNPQRSTVWY';

export interface SequenceReading {
  /** The residues, upper case, with spaces, numbers of lines and a FASTA header taken out. */
  sequence: string;
  /** The first characters that are not one of the twenty standard amino acids, with their position (from 1) in `sequence`. */
  invalid: { position: number; char: string }[];
}

/** A sequence as people paste it: a FASTA header, line breaks and spaces are dropped, case is ignored. Anything else that is not an amino acid is reported, never removed. */
export function readSequence(text: string): SequenceReading {
  const body = text
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('>'))
    .join('')
    .replace(/\s+/g, '')
    .toUpperCase();
  const invalid: SequenceReading['invalid'] = [];
  [...body].forEach((char, i) => {
    if (!AMINO_ACIDS.includes(char)) invalid.push({ position: i + 1, char });
  });
  return { sequence: body, invalid };
}

export const SECONDARY_LETTERS = 'CHET';

export type SecondaryProblem = 'length' | 'letters' | null;

/** The optional secondary-structure string: one letter (C coil, H helix, E strand, T turn) for each residue. */
export function readSecondary(text: string, residues: number): { value: string; problem: SecondaryProblem } {
  const value = text.replace(/\s+/g, '').toUpperCase();
  if (value === '') return { value, problem: null };
  if ([...value].some((c) => !SECONDARY_LETTERS.includes(c))) return { value, problem: 'letters' };
  return { value, problem: value.length === residues ? null : 'length' };
}

/** `3-12, 5-9` as pairs of residue numbers; null when the text is not a list of such pairs (an empty text is an empty list). */
export function readDisulfides(text: string): number[][] | null {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  const out: number[][] = [];
  for (const part of trimmed.split(/[,;]/)) {
    const found = /^\s*(\d+)\s*[-:–]\s*(\d+)\s*$/.exec(part);
    if (!found) return null;
    out.push([Number(found[1]), Number(found[2])]);
  }
  return out;
}

// ---- the request ----------------------------------------------------------------------------------------------------------------
export interface Restraint {
  a: string;
  b: string;
  distance: number;
  weight: number;
  kind: 'ca' | 'sc';
}

export interface CabsForm {
  kind: CabsKind;
  name: string;
  targetId: string;
  /** The chains of the target to use; null is all of its protein chains. */
  chains: string[] | null;
  sequence: string;
  secondary: string;
  cyclic: boolean;
  disulfides: string;
  /** A saved pocket of the target whose residues the peptide should touch, or '' for no hint. */
  site: string;
  preset: CabsPreset;
  mode: string;
  replicas: number | null;
  annealing: number | null;
  cycles: number | null;
  steps: number | null;
  temperatureFrom: number | null;
  temperatureTo: number | null;
  seed: number | null;
  models: number | null;
  minimize: boolean;
  restraints: Restraint[];
}

export const EMPTY_FORM: CabsForm = {
  kind: 'flex',
  name: '',
  targetId: '',
  chains: null,
  sequence: '',
  secondary: '',
  cyclic: false,
  disulfides: '',
  site: '',
  preset: 'standard',
  mode: '',
  replicas: null,
  annealing: null,
  cycles: null,
  steps: null,
  temperatureFrom: null,
  temperatureTo: null,
  seed: null,
  models: null,
  minimize: true,
  restraints: [],
};

/** What is still missing before a study can be priced or started: the thing to ask for, or null. */
export function missingInput(form: CabsForm): 'target' | 'sequence' | 'peptide_problem' | 'site_residues' | null {
  if ((form.kind === 'flex' || form.kind === 'dock') && !form.targetId) return 'target';
  if (form.kind === 'peptide' || form.kind === 'dock') {
    const read = readSequence(form.sequence);
    if (read.sequence.length === 0) return 'sequence';
    if (read.invalid.length > 0 || readSecondary(form.secondary, read.sequence.length).problem || readDisulfides(form.disulfides) === null) return 'peptide_problem';
  }
  return null;
}

/** The sampling the person changed from the preset; the rest is left to the server's preset. */
function samplingOf(form: CabsForm): CabsStudyBody['sampling'] {
  const out: NonNullable<CabsStudyBody['sampling']> = {};
  if (form.annealing !== null) out.annealing = form.annealing;
  if (form.cycles !== null) out.cycles = form.cycles;
  if (form.steps !== null) out.steps = form.steps;
  if (form.replicas !== null) out.replicas = form.replicas;
  if (form.temperatureFrom !== null && form.temperatureTo !== null) out.temperature = [form.temperatureFrom, form.temperatureTo];
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The body of `POST /api/cabs/estimate` and `POST /api/cabs/studies` from the form; `siteResidues` are the residues of the chosen pocket, as `number:chain`. */
export function studyBody(form: CabsForm, siteResidues: string[] = []): CabsStudyBody {
  const body: CabsStudyBody = { kind: form.kind, preset: form.preset, minimize: form.minimize, models: form.models ?? 10, keep_raw: false };
  if (form.name.trim()) body.name = form.name.trim();
  if (form.kind !== 'peptide') {
    body.target_id = form.targetId;
    if (form.chains && form.chains.length > 0) body.chains = form.chains;
  }
  if (form.kind !== 'flex') {
    const read = readSequence(form.sequence);
    const secondary = readSecondary(form.secondary, read.sequence.length);
    body.peptide = {
      sequence: read.sequence,
      cyclic: form.cyclic,
      disulfides: readDisulfides(form.disulfides) ?? [],
      ...(secondary.value && !secondary.problem ? { secondary_structure: secondary.value } : {}),
    };
  }
  if (form.kind !== 'peptide' && form.mode) body.mode = form.mode as NonNullable<CabsStudyBody['mode']>;
  const sampling = samplingOf(form);
  if (sampling) body.sampling = sampling;
  if (form.seed !== null) body.seed = form.seed;
  if (form.restraints.length > 0) body.restraints = form.restraints;
  if (form.kind === 'dock' && siteResidues.length > 0) body.site = { residues: siteResidues, weight: 0.5 };
  return body;
}

/** The same request as one string, so a change of the form that changes nothing the server would see does not ask for the estimate again. */
export function bodyKey(body: CabsStudyBody): string {
  return JSON.stringify(body);
}

// ---- what a finished study offers the pages ---------------------------------------------------------------------------------------------------
/** The fluctuation of each residue as the profile chart wants it. */
export function profilePoints(result: CabsResult): ProfilePoint[] {
  return result.residues.map((r: CabsResidue) => ({ label: r.label, name: r.name, value: r.rmsf_A, ss: r.ss ?? null }));
}

export interface MobileStretch {
  from: number;
  to: number;
  label: string;
  /** The largest fluctuation in the stretch, in angstroms. */
  peak: number;
}

/** The share of positions that count as the most mobile: the top tenth. */
export const MOBILE_FRACTION = 0.9;

/** The stretches of residues that fluctuate in the top tenth of the chain, merged across a one-residue gap, longest first. */
export function mobileStretches(points: readonly ProfilePoint[]): MobileStretch[] {
  const cut = quantile(points.map((p) => p.value), MOBILE_FRACTION);
  if (cut === null) return [];
  return stretchesAbove(points.map((p) => p.value), cut)
    .map(({ from, to }) => ({
      from,
      to,
      label: from === to ? (points[from]?.label ?? '') : `${points[from]?.label ?? ''} to ${points[to]?.label ?? ''}`,
      peak: Math.max(...points.slice(from, to + 1).map((p) => p.value ?? 0)),
    }))
    .sort((a, b) => b.to - b.from - (a.to - a.from) || b.peak - a.peak);
}

export function bandsOf(stretches: readonly MobileStretch[], label: string): ProfileBand[] {
  return stretches.map((s) => ({ from: s.from, to: s.to, label: `${label}: ${s.label}` }));
}

/** Contact pairs as the map wants them (the worker's own arrays, typed). */
export function contactPairs(result: CabsResult): ContactPair[] {
  return (result.contacts?.pairs ?? []) as ContactPair[];
}

/** The receptor residues of a docking in the order of how many models hold them in the interface, as bars. */
export function hotspotRows(result: CabsResult, limit?: number): BarRow[] {
  const spots = result.docking?.hotspots ?? [];
  return (limit ? spots.slice(0, limit) : spots).map((h) => ({ id: h.label, label: h.label, value: h.fraction, display: formatPercent(h.fraction) }));
}

export function clusterRows(result: CabsResult): BarRow[] {
  return result.models
    .filter((m) => typeof m.cluster_size === 'number')
    .map((m) => ({
      id: String(m.n),
      label: copy('results.cabs.model.short', { n: m.n }),
      value: m.cluster_size ?? 0,
      display: m.cluster_fraction !== undefined ? `${m.cluster_size} · ${formatPercent(m.cluster_fraction)}` : String(m.cluster_size),
    }));
}

/** The span of the ramp the backbone is coloured with: from nothing to the largest fluctuation, rounded up so the loud end is a number a reader can say. */
export function rampRange(result: CabsResult): { min: number; max: number } {
  const max = result.rmsf?.max ?? Math.max(1, ...result.residues.map((r) => r.rmsf_A ?? 0));
  return { min: 0, max: Math.max(0.5, Math.ceil(max * 2) / 2) };
}

/** The peptide chain of a docked model, as a file of its own: the lines of the chains in `chains`, so the viewer draws it as sticks beside the receptor. */
export function chainsOnly(text: string, chains: readonly string[]): string {
  return text
    .split('\n')
    .filter((line) => (line.startsWith('ATOM') || line.startsWith('HETATM') || line.startsWith('TER')) && chains.includes(line.slice(21, 22).trim() || 'A'))
    .join('\n');
}

/** The two numbers a list of studies prints for a finished one, as words: `median 0.89 Å, up to 6.35 Å`. */
export function headlineWords(study: CabsStudy): string[] {
  const h = study.headline;
  if (!h || study.status !== 'done') return [];
  const out: string[] = [];
  if (typeof h.models === 'number') out.push(copy('results.cabs.headline.models', { count: h.models, n: h.models }));
  if (typeof h.rmsf_median_A === 'number') out.push(copy('results.cabs.headline.median', { value: formatDecimal(h.rmsf_median_A, 2) }));
  if (typeof h.rmsf_max_A === 'number') out.push(copy('results.cabs.headline.max', { value: formatDecimal(h.rmsf_max_A, 2) }));
  if (study.kind === 'dock' && typeof h.interface_residues === 'number') out.push(copy('results.cabs.headline.interface', { count: h.interface_residues, n: h.interface_residues }));
  if (study.kind === 'dock' && h.hotspots && h.hotspots.length > 0) out.push(copy('results.cabs.headline.hotspots', { list: h.hotspots.join(', ') }));
  return out;
}

/** The command CABS-flex was run with, as one line a person can read: the folders it ran in are named for what they were (`structure.pdb`, `work`), not by their paths. */
export function commandLine(command: readonly string[]): string {
  const out: string[] = ['CABSflex'];
  for (let i = 0; i < command.length; i += 1) {
    const arg = command[i] as string;
    out.push(/\s/.test(arg) ? `"${arg}"` : arg);
    if (arg === '-i' && i + 1 < command.length) {
      out.push('structure.pdb');
      i += 1;
    } else if (arg === '-w' && i + 1 < command.length) {
      out.push('work');
      i += 1;
    }
  }
  return out.join(' ');
}
