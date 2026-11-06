// Export audit (UX_SPEC 5.5): the audit of the set as one JSON document, the ledger exactly as the server sent it (never
// recomputed here) with the facts that must travel with it: the plan, the mode, the rigid-body stamp (U10), the limits with
// their source and date (U12) and the `Not sampled` text (FX-15). The contract has no set-level audit endpoint yet, so the
// ledger is read page by page, which a person can stop; INTEGRATION_NOTES asks for the endpoint.
import type { Plan } from '../../shared/api';
import { copy } from '../../shared/messages';
import { fetchLedgerPage, type LedgerRow } from './api';

/** The largest page the contract allows (1.4). */
const EXPORT_PAGE = 1000;

export interface AuditExport {
  schema: 1;
  kind: 'ligandry.flex.audit';
  plan_id: string;
  plan_hash: string;
  exported_at: string;
  /** `rigid_body` when the person chose rigid bodies: the stamp travels with every export (U10, HT06). */
  stamp: Plan['flexibility']['stamp'];
  mode: Plan['flexibility']['mode'];
  headline: string;
  not_sampled: string;
  options: Plan['flexibility']['options'] | null;
  limits: Plan['flexibility']['limits'] | null;
  audit: Plan['flexibility']['audit'];
  /** Selected names only when the person selected some; otherwise every molecule. */
  selection: string[] | null;
  ligands: LedgerRow[];
}

export async function collectAudit(plan: Plan, selection: ReadonlySet<string>, onProgress: (done: number, total: number) => void, signal: AbortSignal, now: () => Date = () => new Date()): Promise<AuditExport> {
  const rows: LedgerRow[] = [];
  let cursor: string | undefined;
  let total = 0;
  for (;;) {
    const page = await fetchLedgerPage(plan.plan_id, { status: 'all', q: '', sort: '', filter: '' }, cursor, signal, EXPORT_PAGE);
    total = Math.max(total, page.total);
    for (const row of page.rows) if (selection.size === 0 || selection.has(row.name)) rows.push(row);
    onProgress(rows.length, selection.size > 0 ? selection.size : total);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return {
    schema: 1,
    kind: 'ligandry.flex.audit',
    plan_id: plan.plan_id,
    plan_hash: plan.plan_hash,
    exported_at: now().toISOString(),
    stamp: plan.flexibility.stamp ?? null,
    mode: plan.flexibility.mode,
    headline: plan.flexibility.headline_plain,
    not_sampled: copy('flex.not_sampled.body'),
    options: plan.flexibility.options ?? null,
    limits: plan.flexibility.limits ?? null,
    audit: plan.flexibility.audit,
    selection: selection.size > 0 ? [...selection] : null,
    ligands: rows,
  };
}

/** Hands the document to the browser as a download. */
export function download(doc: AuditExport): void {
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ligandry-flex-audit-${doc.plan_id}.json`;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
