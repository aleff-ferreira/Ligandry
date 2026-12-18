// CABS-flex over the API (API_CONTRACT 10A): what the component offers, the estimate of a study, the studies and what each one found.
// The generated contract types the documents loosely (a study's headline, a result's models are open objects), so this module gives
// them the shapes the worker writes (ligandry/cabs_worker.py `normalise`), and the pages read these types and never the open ones.
import { queryOptions } from '@tanstack/react-query';
import type { components } from '../../../../../packages/api-client/schema';
import { api, fetchText, unwrap } from './client';
import { STALE, keys } from './keys';
import { requestJson } from './raw';

export type CabsKind = 'flex' | 'peptide' | 'dock';
export type CabsStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
export type CabsPreset = 'quick' | 'standard' | 'thorough';
export type CabsMode = 'flexible' | 'rigid' | 'plddt' | 'unleashed';
export type CabsStudyBody = components['schemas']['CabsStudyIn'];

export const CABS_KINDS: readonly CabsKind[] = ['flex', 'peptide', 'dock'];
export const CABS_PRESETS: readonly CabsPreset[] = ['quick', 'standard', 'thorough'];
/** Stages of a study in the order the worker runs them (`ligandry/cabs_worker.py STAGES`). */
export const CABS_STAGES = ['setup', 'build', 'sampling', 'cluster', 'reconstruct', 'analyse'] as const;
export type CabsStage = (typeof CABS_STAGES)[number];

/** A fix the server offers beside a refusal (`kind: install` with a component). */
export interface ServerFix {
  id: string;
  label: string;
  kind: string;
  component?: string | null;
  to?: string | null;
}

export interface CabsCitation {
  authors?: string;
  title?: string;
  journal?: string;
  doi?: string;
}

export interface CabsCapabilities {
  installed: boolean;
  ready: boolean;
  reason: { code: string; title: string; cause?: string | null } | null;
  fixes: ServerFix[];
  engine: 'supervisor' | 'toolchain' | 'none';
  hosted: boolean;
  kinds: string[];
  presets: string[];
  modes: string[];
  citation: CabsCitation;
  /** The tools the models are rebuilt and relaxed with (cg2all, OpenMM), each with what it was used for: cited beside CABS-flex. */
  also_cite?: (CabsCitation & { for?: string })[];
  versions: Record<string, unknown> | null;
  modeller: boolean;
  cyclic: boolean;
}

// ---- the estimate (ligandry/estimate.py) ----------------------------------------------------------------------------------------
export type EstimateEvidence = 'measured' | 'calibrated' | 'estimated';

export interface EstimateStage {
  id: string;
  label: string;
  seconds: number;
  resource: string;
  threads?: number;
  /** The memory of the GPU the stage holds, when it holds any (API_CONTRACT 8.18). */
  vram_mib?: number;
}

export interface JobEstimateDoc {
  kind: string;
  title: string;
  summary: string;
  seconds: { low: number; typical: number; high: number };
  evidence: EstimateEvidence;
  stages: EstimateStage[];
  hardware: {
    gpu: { needed: boolean; device: string | null; vram_mib: number | null; gpu_seconds: number } | null;
    cpu: { threads: number; core_seconds: number } | null;
    memory_mib: number | null;
    disk_mib: number | null;
  };
  /** `money` is null until the owner has set prices (`LIGANDRY_COST_*`): the card then says the job is not priced, and never guesses a figure. `basis` names what was added up. */
  cost: { gpu_hours: number; cpu_core_hours: number; energy_kwh: number; money: { amount: number; currency: string; basis?: string } | null };
  notes?: string[];
  warnings?: string[];
  parts?: Partial<JobEstimateDoc>[];
}

// ---- studies --------------------------------------------------------------------------------------------------------------------
export interface CabsTargetRef {
  id: string;
  name?: string | null;
  sha256?: string | null;
}

export interface CabsSizes {
  receptor_residues?: number;
  peptide_residues?: number;
  residues?: number;
  chains?: number;
  snapshots?: number;
  mc_cycles?: number;
}

export interface CabsHeadline {
  models?: number;
  rmsf_median_A?: number | null;
  rmsf_max_A?: number | null;
  ca_rmsd_max_A?: number | null;
  hotspots?: string[];
  interface_residues?: number | null;
}

export interface CabsStudy {
  id: string;
  kind: CabsKind;
  name: string;
  status: CabsStatus;
  stage: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  job_id: string | null;
  target: CabsTargetRef | null;
  chains: string[];
  peptide: { sequence: string; secondary_structure?: string | null; cyclic?: boolean; disulfides?: number[][] } | null;
  preset: string | null;
  sizes: CabsSizes;
  estimate_seconds: number | null;
  total_seconds: number | null;
  error: { code?: string; title?: string; cause?: string | null } | null;
  headline: CabsHeadline | null;
}

export interface CabsStudyDocument extends CabsStudy {
  plan: Record<string, unknown>;
  estimate: JobEstimateDoc | null;
  notes: string[];
  notices: string[];
  versions: Record<string, unknown> | null;
  timings: Record<string, number> | null;
  input: { structure?: string | null } | null;
}

export interface CabsResidue {
  chain: string;
  number: number;
  icode: string;
  name: string;
  label: string;
  rmsf_A: number | null;
  ss?: string;
  peptide?: boolean;
}

export interface CabsModel {
  n: number;
  file: string;
  ca_rmsd_to_input_A?: number;
  ca_rmsd_to_first_A?: number;
  radius_of_gyration_A?: number;
  cluster_size?: number;
  cluster_fraction?: number;
  end_to_end_A?: number;
  interface_residues?: number;
  contacts?: number;
  closest_A?: number | null;
  peptide_rmsd_to_first_A?: number;
}

/** `[i, j, frequency, in_input]`: indices into `residues`; `in_input` is 1 when the pair touches in the input structure. */
export type CabsContactPair = [number, number, number, number];

export interface CabsResult {
  schema: number;
  kind: CabsKind;
  versions: Record<string, unknown>;
  input: { sha256: string | null; residues: number | null; chains: string[] | null };
  settings: Record<string, unknown>;
  command: string[] | null;
  timings_s: Record<string, number>;
  total_s: number;
  residues: CabsResidue[];
  rmsf: { min: number; median: number; mean: number; max: number };
  models: CabsModel[];
  contacts: { cutoff_A: number; min_separation: number; models: number; pairs: CabsContactPair[] } | null;
  docking: {
    peptide_chains: string[];
    receptor_chains: string[];
    per_model: { n: number; receptor_residues: string[]; pairs: [string, string, number][] }[];
    hotspots: { label: string; fraction: number }[];
  } | null;
  /** A docking only: every snapshot of every replica against the top model. Null (with a notice) when the saved trajectory could not be read. */
  landscape?: DockingLandscape | null;
  files: { name: string; kind: string; bytes: number }[];
  notices: string[];
}

/** `[peptide C-alpha RMSD to the top model in angstroms, interaction energy, replica]`. */
export type LandscapePoint = [number, number, number];

export interface DockingLandscape {
  snapshots: number;
  replicas: number;
  /** CABS-flex's own energy unit (`CABS interaction energy, lower is tighter`): it is not kcal/mol and is never printed as if it were. */
  unit: string;
  /** At most about 2,000: always the lowest energies, the rest evenly spread over the run. */
  points: LandscapePoint[];
  best: { energy: number; peptide_rmsd_A: number };
  /** Of the `lowest` lowest-energy snapshots, the fraction within 3 and 5 angstroms of the top model (0 to 1), and their median RMSD. */
  funnel: { lowest: number; within_3A: number; within_5A: number; median_rmsd_A: number };
  energy_range: [number, number];
  /** Each model of the study on the same axes: its RMSD to the top model and the energy of the snapshot nearest to it. */
  models: { n: number; peptide_rmsd_A: number; energy: number }[];
}

export interface CabsList {
  studies: CabsStudy[];
  total: number;
}

export interface CabsFilter {
  kind?: CabsKind;
  status?: string;
  target_id?: string;
  limit?: number;
}

export const cabsCapabilitiesQuery = () =>
  queryOptions({
    queryKey: keys.cabsCapabilities(),
    queryFn: async () => unwrap(await api.GET('/api/cabs/capabilities')) as unknown as CabsCapabilities,
    staleTime: STALE.system,
  });

export const cabsStudiesQuery = (filter: CabsFilter = {}) =>
  queryOptions({
    queryKey: keys.cabsStudies({ ...filter }),
    queryFn: async () => unwrap(await api.GET('/api/cabs/studies', { params: { query: filter } })) as unknown as CabsList,
    staleTime: STALE.live,
  });

export const cabsStudyQuery = (id: string) =>
  queryOptions({
    queryKey: keys.cabsStudy(id),
    queryFn: async () => unwrap(await api.GET('/api/cabs/studies/{study_id}', { params: { path: { study_id: id } } })) as unknown as CabsStudyDocument,
    staleTime: STALE.live,
  });

export const cabsResultQuery = (id: string) =>
  queryOptions({
    queryKey: keys.cabsResult(id),
    queryFn: async () => unwrap(await api.GET('/api/cabs/studies/{study_id}/result', { params: { path: { study_id: id } } })) as unknown as CabsResult,
    // A finished study's result never changes; a deleted one is read again only by a reload.
    staleTime: Infinity,
  });

/** The address of a file of a study's results (`models/model_01.pdb`, `ensemble.pdb`, `rmsf.tsv`); a download is asked for with `download`. */
export function cabsFileUrl(studyId: string, name: string, download = false): string {
  const path = name.split('/').map(encodeURIComponent).join('/');
  return `/api/cabs/studies/${encodeURIComponent(studyId)}/files/${path}${download ? '?download=1' : ''}`;
}

export const cabsFileTextQuery = (studyId: string, name: string, enabled = true) =>
  queryOptions({
    queryKey: keys.cabsFile(studyId, name),
    queryFn: () => fetchText(cabsFileUrl(studyId, name)),
    staleTime: Infinity,
    enabled,
  });

/** What a study would take, before anything starts. The body is the study's own; the server answers 422 with the field it refuses. */
export async function estimateCabsStudy(body: CabsStudyBody, signal?: AbortSignal): Promise<JobEstimateDoc> {
  const result = await requestJson<JobEstimateDoc>('POST', '/api/cabs/estimate', body, { signal });
  return result.data;
}

export interface CabsStarted {
  job_id: string;
  events_url: string;
  study_id: string;
  study: CabsStudy;
}

/** The estimate of the screen a plan would start (`POST /api/runs/estimate`, same body as `POST /api/runs`): nothing starts. */
export async function estimateRun(body: { plan_id: string; name?: string }, signal?: AbortSignal): Promise<JobEstimateDoc> {
  // The generated contract types the body of this route as the legacy fields only, though it takes the same `{ plan_id, name? }` as `POST /api/runs` (API_CONTRACT 8.18): plain fetch, same error mapping.
  const result = await requestJson<JobEstimateDoc>('POST', '/api/runs/estimate', body, { signal });
  return result.data;
}
