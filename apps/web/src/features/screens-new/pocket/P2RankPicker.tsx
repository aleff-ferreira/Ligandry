import "../../../shared/messages/domains/plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_ORIGIN, UPLOAD_HEADERS, toAppError } from "../../../shared/api";
import { copy } from "../../../shared/messages";
import { SoftLink } from "../../../shared/plan";
import { Button } from "../../../shared/ui";

type Pocket = { id: string; rank: number; probability: number; residues: string[] };
type Prediction = { available: boolean; scanned: boolean; pockets: Pocket[] };

async function request(receptorId: string, method: "GET" | "POST"): Promise<Prediction> {
  const url = API_ORIGIN + "/api/receptors/" + encodeURIComponent(receptorId) + "/pockets/p2rank";
  const response = await fetch(url, { method, headers: method === "POST" ? UPLOAD_HEADERS : undefined });
  const data = await response.json();
  if (!response.ok) throw toAppError(response.status, data, API_ORIGIN);
  return data;
}

export function P2RankPicker({ receptorId, revision, fitting, onFit }: {
  receptorId: string; revision: number; fitting: boolean; onFit: (id: string) => void;
}) {
  const client = useQueryClient();
  const key = ["p2rank-pockets", receptorId, revision];
  const status = useQuery({ queryKey: key, queryFn: () => request(receptorId, "GET"), retry: false });
  const prediction = useMutation({
    mutationFn: () => request(receptorId, "POST"),
    onSuccess: (doc) => client.setQueryData(key, doc),
  });
  const doc = status.data;
  const error = prediction.error ?? status.error;
  if (!doc && !error) return null;
  return (
    <section aria-label={copy("plan.pocket.p2rank_title")} className="space-y-2">
      <h3 className="font-semibold">{copy("plan.pocket.p2rank_title")}</h3>
      <p className="text-sm text-ink-2">{copy("plan.pocket.p2rank_help")}</p>
      {error ? <p role="alert">{error.message}</p> : null}
      {doc && !doc.available && !doc.scanned ? (
        <SoftLink href="/engines">{copy("plan.pocket.p2rank_install")}</SoftLink>
      ) : null}
      {doc?.available && !doc.scanned ? (
        <Button loading={prediction.isPending} onClick={() => prediction.mutate()}>
          {copy(prediction.isPending ? "plan.pocket.p2rank_running" : "plan.pocket.p2rank_run")}
        </Button>
      ) : null}
      {doc?.scanned && doc.pockets.length === 0 ? <p role="status">{copy("plan.pocket.p2rank_empty")}</p> : null}
      {doc?.pockets.length ? (
        <ol className="space-y-2">
          {doc.pockets.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong>{copy("plan.pocket.p2rank_rank", { rank: p.rank, probability: Math.round(100 * p.probability) })}</strong>
                <p className="text-sm text-ink-2">{p.residues.join(", ")}</p>
              </div>
              <Button size="sm" disabledReason={fitting ? copy("plan.pocket.fitting") : undefined} onClick={() => onFit(p.id)}>{copy("plan.pocket.fit_selection")}</Button>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
