// Query option factories (no React): one place for paths, keys and stale times (UX_SPEC 10.5). Types come from the
// generated contract (packages/api-client/schema.d.ts); names follow docs/API_CONTRACT.md.
import { queryOptions } from '@tanstack/react-query';
import type { components } from '../../../../../packages/api-client/schema';
import { api, fetchText, unwrap } from './client';
import { STALE, keys } from './keys';
import { PAGE_SIZE, ROW_CAP, followCursor } from './paging';

export type Schemas = components['schemas'];
export type SystemDoc = Schemas['SystemDoc'];
export type Features = Schemas['Features'];
export type StatusDoc = Schemas['StatusDoc'];
export type HomeDoc = Schemas['HomeDoc'];
export type SettingsDoc = Schemas['SettingsDoc'];
export type SettingsPatch = Schemas['SettingsPatch'];
export type AppearanceSettings = Schemas['AppearanceSettings'];
export type NetworkDoc = Schemas['NetworkDoc'];
export type RunRow = Schemas['RunRow'];
export type RunDoc = Schemas['RunDoc'];
export type Draft = Schemas['Draft'];
export type EngineDoc = Schemas['EngineDoc'];
export type EngineState = Schemas['EngineState'];
export type ComponentDoc = Schemas['ComponentDoc'];
export type SampleDoc = Schemas['SampleDoc'];
export type ReceptorSummary = Schemas['ReceptorSummary'];
export type ReceptorDoc = Schemas['ReceptorDoc'];
export type ReceptorChoices = Schemas['ReceptorChoices'];
export type BoxSuggestIn = Schemas['BoxSuggestIn'];
export type BoxSuggestOut = Schemas['BoxSuggestOut'];
export type BoxCheckIn = Schemas['BoxCheckIn'];
export type BoxCheckDoc = Schemas['BoxCheckDoc'];
export type BoxDoc = Schemas['BoxDoc'];
export type BoxIn = Schemas['BoxIn'];
export type BoxSource = Schemas['BoxSource'];
export type PocketSaveIn = Schemas['PocketSaveIn'];
export type PocketsDoc = Schemas['PocketsDoc'];
export type SavedPocket = Schemas['SavedPocket'];
export type ReferenceOut = Schemas['ReferenceOut'];
export type LibrarySummary = Schemas['LibrarySummary'];
export type LibraryEnvelope = Schemas['LibraryEnvelope'];
export type LigandRow = Schemas['LigandRow'];
export type LibraryProblem = Schemas['LibraryProblem'];
export type MappingIn = Schemas['MappingIn'];
export type FilterPreviewIn = Schemas['FilterPreviewIn'];
export type FilterPreviewOut = Schemas['FilterPreviewOut'];
export type KmersIn = Schemas['KmersIn'];
export type KmersPreview = Schemas['KmersPreview'];
export type LookupIn = Schemas['LookupIn'];
export type LookupOut = Schemas['LookupOut'];
export type SelectionIn = Schemas['SelectionIn'];
export type LigandPatchIn = Schemas['LigandPatchIn'];
export type StorageBrowse = Schemas['StorageBrowse'];
export type StoragePickIn = Schemas['StoragePickIn'];
export type LigandResultRow = Schemas['LigandResultRow'];
export type RankingDoc = Schemas['RankingDoc'];
export type RankingIn = Schemas['RankingIn'];
export type ExportIn = Schemas['ExportIn'];
export type Health = Schemas['Health'];
export type Fix = Schemas['Fix'];
export type Notice = Schemas['Notice'];
export type Decision = Schemas['Decision'];
export type Figure = Schemas['Figure'];
export type Evidence = Schemas['Evidence'];
export type InstallState = Schemas['InstallState'];
export type GpuInfo = Schemas['GpuInfo'];
export type Job = Schemas['Job'];
export type MessagesOut = Schemas['MessagesOut'];
export type ConsensusPresetsDoc = Schemas['ConsensusPresetsDoc'];
export type PoliciesDoc = Schemas['PoliciesDoc'];
export type Policy = Schemas['Policy'];
export type PreflightDoc = Schemas['PreflightDoc'];
export type PreflightCheck = Schemas['PreflightCheck'];
export type ProfileDoc = Schemas['ProfileDoc'];
export type Profile = Schemas['Profile'];
export type InstallPlan = Schemas['InstallPlan'];
export type DoctorReport = Schemas['DoctorReport'];
export type EngineSchema = Schemas['EngineSchema'];
export type Plan = Schemas['Plan'];
export type FlexAudit = Schemas['FlexAudit'];
export type ResultRow = Schemas['ResultRow'];
export type ResultsSummary = Schemas['ResultsSummary'];
export type LigandDetail = Schemas['LigandDetail'];
export type PoseListDoc = Schemas['PoseListDoc'];
export type PoseRow = Schemas['PoseRow'];
export type RecordDoc = Schemas['RecordDoc'];
export type ReceiptsDoc = Schemas['ReceiptsDoc'];
export type Receipt = Schemas['Receipt'];
export type LedgerDoc = Schemas['LedgerDoc'];
export type LedgerRow = Schemas['LedgerRow'];
export type CompareDoc = Schemas['CompareDoc'];
export type CompareRow = Schemas['CompareRow'];
export type ExportDoc = Schemas['ExportDoc'];
export type CampaignSummary = Schemas['CampaignSummaryOut'];
export type CampaignDetail = Schemas['CampaignDetailOut'];
export type CampaignIn = Schemas['CampaignIn'];
export type CampaignPreflightIn = Schemas['CampaignPreflightIn'];
export type RescoreIn = Schemas['RescoreIn'];
export type RescoreRecord = Schemas['RescoreRecordOut'];

/** The capability flags of UX_SPEC 11.5. The contract names the object `features` (1.7); the current server still
 *  sends it as `capabilities` (a boolean record) with the host tokens in `capability_tokens`. Both are read. */
export function featuresOf(system: Pick<SystemDoc, 'features' | 'capabilities'> | null | undefined): Features {
  if (!system) return {};
  if (system.features) return system.features;
  const c = system.capabilities;
  if (c && !Array.isArray(c)) return c;
  return {};
}

export const healthQuery = () =>
  queryOptions({
    queryKey: keys.health(),
    queryFn: async () => unwrap(await api.GET('/api/health')),
    staleTime: STALE.live,
    retry: false,
  });

export const systemQuery = () =>
  queryOptions({
    queryKey: keys.system(),
    queryFn: async () => unwrap(await api.GET('/api/system')),
    staleTime: STALE.system,
  });

export const statusQuery = (refetchInterval: number | false) =>
  queryOptions({
    queryKey: keys.status(),
    queryFn: async () => unwrap(await api.GET('/api/status')),
    staleTime: STALE.live,
    refetchInterval,
  });

// Only the authenticated AmazôniaWorks gateway serves this snapshot.
// The desktop service and its OpenAPI schema do not expose worker topology.
export interface ComputePool {
  checked: number | null;
  ready: number;
  total: number;
  nodes: {
    name: string;
    online: boolean;
    cpu_threads?: number;
    ram_mib?: number;
    gpus: { index: number; name: string; memory_mib: number; ready: boolean }[];
  }[];
}

export const computePoolQuery = () =>
  queryOptions({
    queryKey: keys.computePool(),
    queryFn: async ({ signal }): Promise<ComputePool> => JSON.parse(await fetchText('/api/compute-pool', { signal })) as ComputePool,
    enabled: import.meta.env.VITE_LIGANDRY_HOSTED === '1',
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
  });

export const homeQuery = () =>
  queryOptions({
    queryKey: keys.home(),
    queryFn: async () => unwrap(await api.GET('/api/home')),
    staleTime: STALE.live,
  });

/** Every Needs-attention item that is not snoozed (`GET /api/home/attention`): the notices bell lists all of them, so its number and its list agree. Home lists three. */
export type AttentionList = Schemas['AttentionListOut'];
export type AttentionItem = Schemas['AttentionItem'];

export const attentionQuery = () =>
  queryOptions({
    queryKey: keys.attention(),
    queryFn: async () => unwrap(await api.GET('/api/home/attention')),
    staleTime: STALE.live,
  });

export const networkQuery = () =>
  queryOptions({
    queryKey: keys.network(),
    queryFn: async () => unwrap(await api.GET('/api/network')),
    staleTime: STALE.system,
  });

export const settingsQuery = () =>
  queryOptions({
    queryKey: keys.settings(),
    queryFn: async () => unwrap(await api.GET('/api/settings')),
    staleTime: STALE.catalogue,
  });

/** The server's own defaults (`GET /api/defaults`, contract 4.25): each setting's value, unit, range, band, choices, and the sentences about why and where from. */
export type DefaultsDoc = components['schemas']['DefaultsDoc'];
export type SettingDefault = components['schemas']['SettingDefault'];

export const defaultsQuery = () =>
  queryOptions({
    queryKey: keys.defaults(),
    queryFn: async () => unwrap(await api.GET('/api/defaults')),
    // A default changes with a release, not while the page is open.
    staleTime: Infinity,
    retry: 1,
  });

export const policiesQuery = () =>
  queryOptions({
    queryKey: keys.policies(),
    queryFn: async () => unwrap(await api.GET('/api/settings/policies')),
    staleTime: STALE.catalogue,
  });

export const messagesQuery = () =>
  queryOptions({
    queryKey: keys.messages(),
    queryFn: async () => unwrap(await api.GET('/api/messages')),
    staleTime: STALE.catalogue,
  });

export const enginesQuery = () =>
  queryOptions({
    queryKey: keys.engines(),
    queryFn: async () => unwrap(await api.GET('/api/engines')),
    staleTime: STALE.system,
  });

export const engineQuery = (id: string) =>
  queryOptions({
    queryKey: keys.engine(id),
    queryFn: async () => unwrap(await api.GET('/api/engines/{id}', { params: { path: { id } } })),
    staleTime: STALE.system,
  });

export const componentsQuery = () =>
  queryOptions({
    queryKey: keys.components(),
    queryFn: async () => unwrap(await api.GET('/api/components')),
    staleTime: STALE.system,
  });

export const runsQuery = () =>
  queryOptions({
    queryKey: keys.runs(),
    queryFn: async () => unwrap(await api.GET('/api/runs')),
    staleTime: STALE.live,
    select: (data): RunRow[] => (Array.isArray(data) ? data : data.rows),
  });

export const runQuery = (id: string) =>
  queryOptions({
    queryKey: keys.run(id),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}', { params: { path: { id } } })),
    staleTime: STALE.live,
  });

/** The rows of a list answer: a page, or the bare list that some routes still send. */
const rowsOf = <Row>(data: Row[] | { rows: Row[] }): Row[] => (Array.isArray(data) ? data : data.rows);

/**
 * The drafts that are not started yet, as the server pages them, followed to the cap. A started draft is kept beside its screen, read-only
 * (`GET /api/drafts` answers both), and the screen is the row that stands for it, so only `status=draft` is asked for (F185, F262).
 */
export const draftsPageQuery = () =>
  queryOptions({
    queryKey: keys.drafts(),
    queryFn: async () => {
      const get = async (cursor?: string) => unwrap(await api.GET('/api/drafts', { params: { query: { status: 'draft', limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } } }));
      return followCursor(await get(), get, ROW_CAP.lists);
    },
    staleTime: STALE.live,
  });

export const draftsQuery = () =>
  queryOptions({
    ...draftsPageQuery(),
    // Whatever the cache holds, a page of every status or a list left by something else, only the drafts that can still be edited are rows.
    select: (data): Draft[] => rowsOf(data).filter((d) => d.status === 'draft'),
  });

export const samplesQuery = () =>
  queryOptions({
    queryKey: keys.samples(),
    queryFn: async () => unwrap(await api.GET('/api/samples')),
    staleTime: STALE.catalogue,
    select: (data): SampleDoc[] => data.samples,
  });

/** The targets as the server pages them (200 by default), followed to the cap: a list of them is searched in the browser, so it holds them all (F188). */
export const receptorsPageQuery = () =>
  queryOptions({
    queryKey: keys.receptors(),
    queryFn: async () => {
      const get = async (cursor?: string) => unwrap(await api.GET('/api/receptors', { params: { query: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } } }));
      return followCursor(await get(), get, ROW_CAP.lists);
    },
    staleTime: STALE.catalogue,
  });

export const receptorsQuery = () =>
  queryOptions({
    ...receptorsPageQuery(),
    select: (data): ReceptorSummary[] => rowsOf(data),
  });

export const receptorQuery = (id: string) =>
  queryOptions({
    queryKey: keys.receptor(id),
    queryFn: async () => unwrap(await api.GET('/api/receptors/{id}', { params: { path: { id } } })),
    staleTime: STALE.catalogue,
  });

export const librariesQuery = () =>
  queryOptions({
    queryKey: keys.libraries(),
    queryFn: async () => unwrap(await api.GET('/api/libraries')),
    staleTime: STALE.catalogue,
    select: (data): LibrarySummary[] => (Array.isArray(data) ? data : data.rows),
  });

export const libraryQuery = (
  id: string,
  page: {
    cursor?: string;
    limit?: number;
    offset?: number;
    q?: string;
    filter?: string;
    sort?: string;
    selection?: 'all' | 'selected' | 'controls' | 'problems';
  } = {},
) =>
  queryOptions({
    queryKey: keys.library(id, page),
    queryFn: async () => unwrap(await api.GET('/api/libraries/{id}', { params: { path: { id }, query: page } })),
    staleTime: STALE.catalogue,
  });

export const libraryProblemsQuery = (
  id: string,
  page: { cursor?: string; limit?: number; q?: string } = {},
) =>
  queryOptions({
    queryKey: keys.libraryProblems(id, page),
    queryFn: async () =>
      unwrap(await api.GET('/api/libraries/{id}/problems', { params: { path: { id }, query: { ...page, format: 'json' } } })),
    staleTime: STALE.catalogue,
  });

export const installCurrentQuery = () =>
  queryOptions({
    queryKey: keys.installCurrent(),
    queryFn: async () => unwrap(await api.GET('/api/install/current')),
    staleTime: STALE.live,
  });

export const consensusPresetsQuery = () =>
  queryOptions({
    queryKey: keys.consensusPresets(),
    queryFn: async () => unwrap(await api.GET('/api/consensus/presets')),
    staleTime: STALE.catalogue,
  });

export const jobQuery = (id: string, refetchInterval: number | false = false) =>
  queryOptions({
    queryKey: keys.job(id),
    queryFn: async () => unwrap(await api.GET('/api/jobs/{id}', { params: { path: { id } } })),
    staleTime: STALE.live,
    refetchInterval,
  });

export const preflightQuery = () =>
  queryOptions({
    queryKey: keys.preflight(),
    queryFn: async () => unwrap(await api.GET('/api/preflight')),
    staleTime: STALE.live,
  });

export const profilesQuery = () =>
  queryOptions({
    queryKey: keys.profiles(),
    queryFn: async () => unwrap(await api.GET('/api/profiles')),
    staleTime: STALE.system,
  });

export const installQuery = (id: string, refetchInterval: number | false = false) =>
  queryOptions({
    queryKey: keys.install(id),
    queryFn: async () => unwrap(await api.GET('/api/install/{id}', { params: { path: { id } } })),
    staleTime: STALE.live,
    refetchInterval,
  });

export const engineSchemaQuery = (id: string) =>
  queryOptions({
    queryKey: keys.engineSchema(id),
    queryFn: async () => unwrap(await api.GET('/api/engines/{id}/schema', { params: { path: { id } } })),
    staleTime: STALE.catalogue,
  });

export const doctorReportQuery = () =>
  queryOptions({
    queryKey: keys.doctorReport(),
    queryFn: async () => unwrap(await api.GET('/api/doctor/report')),
    staleTime: STALE.live,
  });

export const draftQuery = (id: string) =>
  queryOptions({
    queryKey: keys.draft(id),
    queryFn: async () => unwrap(await api.GET('/api/drafts/{id}', { params: { path: { id } } })),
    staleTime: STALE.live,
  });

export const planQuery = (id: string) =>
  queryOptions({
    queryKey: keys.plan(id),
    queryFn: async () => unwrap(await api.GET('/api/plan/{id}', { params: { path: { id } } })),
    staleTime: STALE.live,
  });

export const planLigandsQuery = (id: string, page: { cursor?: string; limit?: number } = {}) =>
  queryOptions({
    queryKey: keys.planLigands(id, page),
    queryFn: async () => unwrap(await api.GET('/api/plan/{id}/ligands', { params: { path: { id }, query: page } })),
    staleTime: STALE.live,
  });

export const planLigandAuditQuery = (id: string, name: string) =>
  queryOptions({
    queryKey: keys.planLigandAudit(id, name),
    queryFn: async () => unwrap(await api.GET('/api/plan/{id}/ligands/{name}/audit', { params: { path: { id, name } } })),
    staleTime: STALE.live,
  });

/**
 * The results table of a screen. Without a limit the server returns the legacy flat result list, so a page is always asked for; and a caller that names
 * no `limit` and no `cursor` wants the list: it is followed through `next_cursor` up to the cap (the best rows first), so a screen of thousands of molecules
 * is not read as its first thousand (F202). A caller that names either one gets that page and nothing else.
 */
export const resultsQuery = (id: string, query: { cursor?: string; limit?: number; sort?: string; filter?: string; q?: string } = {}) =>
  queryOptions({
    queryKey: keys.results(id, query, query.sort),
    queryFn: async () => {
      const get = async (cursor?: string) =>
        unwrap(await api.GET('/api/runs/{id}/results', { params: { path: { id }, query: { ...query, limit: query.limit ?? PAGE_SIZE, ...(cursor ? { cursor } : {}) } } }));
      const first = await get();
      if (query.limit !== undefined || query.cursor !== undefined || !('rows' in first)) return first;
      return followCursor(first, async (cursor) => {
        const page = await get(cursor);
        return 'rows' in page ? page : { ...first, rows: [], next_cursor: null };
      }, ROW_CAP.results);
    },
    staleTime: STALE.live,
  });

export const resultSummaryQuery = (id: string) =>
  queryOptions({
    queryKey: keys.resultSummary(id),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}/results/summary', { params: { path: { id } } })),
    staleTime: STALE.live,
  });

export const resultQuery = (id: string, ligand: string) =>
  queryOptions({
    queryKey: keys.result(id, ligand),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}/results/{ligand}', { params: { path: { id, ligand } } })),
    staleTime: STALE.live,
  });

export const posesQuery = (id: string, ligand: string) =>
  queryOptions({
    queryKey: keys.poses(id, ligand),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}/results/{ligand}/poses', { params: { path: { id, ligand } } })),
    staleTime: STALE.live,
  });

/**
 * The molecule's audit after the run (API_CONTRACT 7.13): the FlexAudit with `engine_confirmed` and the measured `frozen_verified` filled in. The molecule document
 * carries only the address (`urls.flex`), never the audit, and the route measures the frozen bonds over the molecule's poses, so a page asks for it when it shows it.
 * A molecule that came as a PDBQT was never audited: the route still answers, with empty `counts` and `bonds` and no drawing.
 */
export const resultFlexQuery = (id: string, ligand: string) =>
  queryOptions({
    queryKey: keys.resultFlex(id, ligand),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}/results/{ligand}/flex', { params: { path: { id, ligand } } })),
    staleTime: STALE.catalogue,
    retry: false,
  });

/** The energy terms of the best pose (API_CONTRACT 9.4): `{ available: true, terms, torsional_breakdown, score_with_term, score_without_term }` or `{ available: false, reason }`. */
export interface EnergyDoc {
  available: boolean;
  engine?: string;
  reason?: string | null;
  pose_id?: string;
  run?: number;
  terms?: Record<string, Figure>;
  torsional_breakdown?: { free_bonds?: number; per_bond_kcal?: number; total_kcal?: number; text?: string } | null;
  score_with_term?: Figure;
  score_without_term?: Figure;
}

/**
 * The terms are their own route: the molecule document carries only the address (`urls.energy`). No retry: GNINA answers 200 with `available: false`.
 * Without `pose` the route answers for the best pose of AutoDock-GPU; a page that shows another pose asks for that pose (`pose_id`, and its `engine`), so the terms it
 * prints belong to the pose on screen (F177).
 */
export const energyQuery = (id: string, ligand: string, pose?: { poseId?: string | null; engine?: string | null }) =>
  queryOptions({
    queryKey: keys.energy(id, ligand, pose?.poseId ?? undefined, pose?.engine ?? undefined),
    queryFn: async (): Promise<EnergyDoc> => {
      const path = '/api/runs/' + encodeURIComponent(id) + '/results/' + encodeURIComponent(ligand) + '/energy';
      const query = new URLSearchParams();
      if (pose?.engine) query.set('engine', pose.engine);
      if (pose?.poseId) query.set('pose_id', pose.poseId);
      const suffix = query.toString();
      return JSON.parse(await fetchText(suffix ? `${path}?${suffix}` : path)) as EnergyDoc;
    },
    staleTime: STALE.live,
    retry: false,
  });

export type PoseContactsDoc = Pick<Schemas['ContactsDoc'], 'pose_id' | 'cutoff_A' | 'residues'> & {
  pairs?: Array<Record<string, unknown>>;
};

export const poseContactsQuery = (runId: string, ligand: string, poseId: string, cutoff: number) =>
  queryOptions({
    queryKey: keys.poseContacts(runId, ligand, poseId, cutoff),
    queryFn: async (): Promise<PoseContactsDoc> => {
      const path = '/api/runs/' + encodeURIComponent(runId) + '/results/' + encodeURIComponent(ligand) + '/contacts';
      const query = new URLSearchParams({ pose_id: poseId, cutoff_A: String(cutoff) });
      return JSON.parse(await fetchText(path + '?' + query)) as PoseContactsDoc;
    },
    staleTime: STALE.catalogue,
    retry: false,
  });

export type PoseMeta = Schemas['PoseMeta'];
export type BondRoles = Schemas['BondRoles'];
export type FrozenCheck = Schemas['FrozenCheck'];

/**
 * One pose's metadata (API_CONTRACT 9.2, `?meta=1`), above all `bond_roles`: the audit's plan for the molecule's bonds placed on
 * this pose's own atoms, or the server's reason in words why it cannot be. `url` is the pose's own address from the pose list.
 */
export const poseMetaQuery = (id: string, poseId: string, url: string) =>
  queryOptions({
    queryKey: keys.poseMeta(id, poseId),
    queryFn: async (): Promise<PoseMeta> => JSON.parse(await fetchText(`${url}${url.includes('?') ? '&' : '?'}meta=1`)) as PoseMeta,
    staleTime: STALE.live,
  });

export type ValidityDoc = Schemas['ValidityDoc'];
export type PoseValidity = Schemas['PoseValidity'];
export type ValidityCheck = Schemas['ValidityCheck'];
export type ValidityReference = Schemas['ValidityReference'];

/** The published physical-plausibility checks on a molecule's poses (API_CONTRACT 9.6). A diagnostic: it never changes a rank. No retry: a missing
 * component or a timeout is not fixed by asking again, and the checks themselves can take a few seconds. */
export const validityQuery = (id: string, ligand: string, scope: 'top' | 'all' = 'top') =>
  queryOptions({
    queryKey: keys.validity(id, ligand, scope),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}/results/{ligand}/validity', { params: { path: { id, ligand }, query: { scope } } })),
    staleTime: STALE.catalogue,
    retry: false,
  });

/** The published numbers the interface quotes beside a flag, recomputed from the authors' public data (API_CONTRACT 9.6). */
export const validityReferenceQuery = () =>
  queryOptions({
    queryKey: keys.validityReference(),
    queryFn: async () => unwrap(await api.GET('/api/validity/reference', {})),
    staleTime: STALE.system,
  });

/** The Problems ledger. Its rows are a page inside the document; the pages after the first are read the same way and put in it, up to the cap. */
export const runLedgerQuery = (id: string) =>
  queryOptions({
    queryKey: keys.runLedger(id),
    queryFn: async () => {
      const get = async (cursor?: string) => unwrap(await api.GET('/api/runs/{id}/ledger', { params: { path: { id }, query: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } } }));
      const doc = await get();
      return { ...doc, rows: await followCursor(doc.rows, async (cursor) => (await get(cursor)).rows, ROW_CAP.tables) };
    },
    staleTime: STALE.live,
  });

export const rankingQuery = (id: string) =>
  queryOptions({
    queryKey: keys.ranking(id),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}/ranking', { params: { path: { id } } })),
    staleTime: STALE.live,
  });

export const recordQuery = (id: string) =>
  queryOptions({
    queryKey: keys.record(id),
    queryFn: async () => unwrap(await api.GET('/api/runs/{id}/record', { params: { path: { id } } })),
    staleTime: STALE.live,
  });

/** The receipts of a screen, followed through `next_cursor` up to the cap; the summary is the server's count of all of them. */
export const receiptsQuery = (id: string) =>
  queryOptions({
    queryKey: keys.receipts(id),
    queryFn: async () => {
      const get = async (cursor?: string) => unwrap(await api.GET('/api/runs/{id}/receipts', { params: { path: { id }, query: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } } }));
      return followCursor(await get(), get, ROW_CAP.tables);
    },
    staleTime: STALE.live,
  });

export const compareQuery = (
  a: string,
  b: string,
  opts?: { mode?: 'screens' | 'engines' | 'replicates' | 'poses'; x?: string; y?: string },
) => {
  const mode = opts?.mode ?? 'screens';
  const x = opts?.x || undefined;
  const y = opts?.y || undefined;
  return queryOptions({
    queryKey: keys.compare(a, b, mode, x ?? '', y ?? ''),
    queryFn: async () => {
      const get = async (cursor?: string) =>
        unwrap(await api.GET('/api/compare', { params: { query: { a, b, mode, ...(x ? { x } : {}), ...(y ? { y } : {}), limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } } }));
      const doc = await get();
      // The table is a page inside the document (the summary, the movers and the plan diff are the server's, over all rows): the pages after the first fill it.
      return { ...doc, rows: await followCursor(doc.rows, async (cursor) => (await get(cursor)).rows, ROW_CAP.tables) };
    },
    staleTime: STALE.live,
  });
};

export const campaignsQuery = () =>
  queryOptions({
    queryKey: keys.campaigns(),
    queryFn: async () => unwrap(await api.GET('/api/campaigns')),
    staleTime: STALE.live,
    select: (data): CampaignSummary[] => data.rows,
  });

export const campaignQuery = (id: string) =>
  queryOptions({
    queryKey: keys.campaign(id),
    queryFn: async () => unwrap(await api.GET('/api/campaigns/{id}', { params: { path: { id } } })),
    staleTime: STALE.live,
  });

export const rescoresQuery = (id: string, ligand?: string) =>
  queryOptions({
    queryKey: keys.rescores(id, ligand),
    queryFn: async () =>
      unwrap(
        await api.GET('/api/runs/{id}/rescores', {
          params: { path: { id }, query: ligand ? { ligand } : {} },
        }),
      ),
    staleTime: STALE.live,
  });

export const exportJobQuery = (id: string) =>
  queryOptions({
    queryKey: keys.exportJob(id),
    queryFn: async () => unwrap(await api.GET('/api/exports/{id}', { params: { path: { id } } })),
    staleTime: STALE.live,
  });
