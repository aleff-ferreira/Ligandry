// The five parts of a figure's provenance popover (UX_SPEC 6.4), asked of the server when the popover opens:
// GET /api/runs/{id}/results/{ligand}/explain?field=<engine>.<key> (API_CONTRACT 8.12).
import type { ProvenanceParts } from "../../entities/figure";
import { fetchText } from "../../shared/api";

interface ExplainDoc {
  what?: string;
  how?: string;
  how_sure?: string;
  compare_with?: string;
  compare?: string;
  /** The contract describes an object with a `text`; the server sends the sentence itself. Both are read. */
  source?: string | { text?: string } | null;
}

export async function fetchExplain(runId: string, ligand: string, field: string): Promise<Partial<ProvenanceParts>> {
  const path = `/api/runs/${encodeURIComponent(runId)}/results/${encodeURIComponent(ligand)}/explain?field=${encodeURIComponent(field)}`;
  const doc = JSON.parse(await fetchText(path)) as ExplainDoc;
  return {
    what: doc.what,
    how: doc.how,
    how_sure: doc.how_sure,
    compare: doc.compare_with ?? doc.compare,
    source: typeof doc.source === "string" ? doc.source : doc.source?.text,
  };
}
