// The calls NEW.FLEX makes beyond the draft and the Plan (API_CONTRACT 7.4 to 7.7): the ledger page, the audit of one
// molecule (which may answer 202 with a job while the server audits it on demand), the what-if and the rule preview.
import type { InfiniteData } from '@tanstack/react-query';
import { api, keys, unwrap, type Schemas } from '../../shared/api';
import type { FlexAudit, FreezeRule, RulePreview, WhatIf, WhatIfIn } from '../../shared/chem';

export type LedgerRow = Schemas['LedgerRow'];
export type LedgerPage = Schemas['PageOfLedgerRow'];
export type LedgerStatus = 'all' | 'needs_you' | 'rigid' | 'frozen_by_you' | 'flags' | 'failed';

export interface LedgerQuery {
  status: LedgerStatus;
  q: string;
  sort: string;
  filter: string;
}

export const LEDGER_PAGE = 100;

export const ledgerKey = (planId: string, query: LedgerQuery) => [...keys.planLigands(planId, { ...query }), 'infinite'] as const;

export async function fetchLedgerPage(planId: string, query: LedgerQuery, cursor: string | undefined, signal?: AbortSignal, limit: number = LEDGER_PAGE): Promise<LedgerPage> {
  return unwrap(
    await api.GET('/api/plan/{id}/ligands', {
      params: { path: { id: planId }, query: { cursor, limit, status: query.status === 'all' ? undefined : query.status, q: query.q || undefined, sort: query.sort || undefined, filter: query.filter || undefined } },
      signal,
    }),
  );
}

/**
 * A row as the contract defines it (7.4). A field the server left out is read as unknown (null, empty), never as zero or as a
 * default of the page: a molecule with no `audited` is not claimed to be audited, and a missing count is not a count (U2, L6).
 */
export function readRow(raw: Partial<LedgerRow> & Pick<LedgerRow, 'name'>): LedgerRow {
  return {
    name: raw.name,
    safe_name: raw.safe_name ?? raw.name,
    source: raw.source ?? 'smiles',
    atoms: raw.atoms ?? null,
    heavy_atoms: raw.heavy_atoms ?? null,
    free: raw.free ?? null,
    rdkit_strict: raw.rdkit_strict ?? null,
    torsdof: raw.torsdof ?? null,
    frozen: raw.frozen ?? null,
    flags: raw.flags ?? [],
    decision_ids: raw.decision_ids ?? [],
    engines: raw.engines ?? {},
    flex: raw.flex ?? null,
    prep: raw.prep ?? { seconds: null, ok: null, error: null },
    audited: raw.audited ?? true,
    audit_url: raw.audit_url ?? '',
  };
}

export const flattenLedger = (data: InfiniteData<LedgerPage> | undefined): LedgerRow[] => data?.pages.flatMap((p) => p.rows.map(readRow)) ?? [];

const JOB_POLL_MS = 1_500;
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('aborted', 'AbortError'));
    });
  });

/** The audit of one molecule. A 202 is a job: the server is auditing the molecule on demand, so poll it, then ask again (7.5). */
export async function fetchAudit(planId: string, name: string, signal?: AbortSignal): Promise<FlexAudit> {
  for (;;) {
    const result = await api.GET('/api/plan/{id}/ligands/{name}/audit', { params: { path: { id: planId, name } }, signal });
    const data = result.data as FlexAudit | Schemas['JobRef'] | undefined;
    if (result.response.status !== 202 && data && 'schema' in data) return data;
    if (!data || !('job_id' in data)) return unwrap(result) as FlexAudit;
    for (;;) {
      await wait(JOB_POLL_MS, signal);
      const job = unwrap(await api.GET('/api/jobs/{id}', { params: { path: { id: data.job_id } }, signal }));
      if (job.status === 'finished') break;
      if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.error?.title ?? job.status);
    }
  }
}

export async function postWhatIf(planId: string, name: string, body: WhatIfIn, signal?: AbortSignal): Promise<WhatIf> {
  return unwrap(await api.POST('/api/plan/{id}/ligands/{name}/whatif', { params: { path: { id: planId, name } }, body, signal }));
}

export type RuleRequest = FreezeRule | { kind: 'option'; option: string; value: unknown };

export async function postRulePreview(planId: string, rule: RuleRequest, signal?: AbortSignal): Promise<RulePreview> {
  return unwrap(await api.POST('/api/plan/rules/preview', { body: { plan_id: planId, rule }, signal }));
}
