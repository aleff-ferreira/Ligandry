import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "../../../shared/api";
import { copy } from "../../../shared/messages";
import { SoftLink } from "../../../shared/plan";
import { Button } from "../../../shared/ui";

// What P2Rank is available for and what it predicted for this preparation (API_CONTRACT 5.8a): the typed client's own documents.
const request = async (receptorId: string, method: "GET" | "POST") => {
  const init = { params: { path: { id: receptorId } } };
  return method === "GET"
    ? unwrap(await api.GET("/api/receptors/{id}/pockets/p2rank", init))
    : unwrap(await api.POST("/api/receptors/{id}/pockets/p2rank", init));
};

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
          {prediction.isPending ? copy("plan.pocket.p2rank_running") : copy("plan.pocket.p2rank_run")}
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
