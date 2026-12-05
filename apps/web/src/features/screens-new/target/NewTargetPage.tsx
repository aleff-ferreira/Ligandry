// NEW.TARGET (UX_SPEC 4.1, route /screens/new/target): choose, fetch or upload a protein target, inspect the Target
// Report, and resolve any cofactor/hetero Decisions. Renders inside StepFrame over the shared wizard draft & Plan.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  API_ORIGIN,
  UPLOAD_HEADERS,
  api,
  asAppError,
  jobQuery,
  keys,
  networkQuery,
  receptorQuery,
  receptorsQuery,
  settingsQuery,
  toAppError,
  unwrap,
  type AppError,
  type ReceptorChoices,
  type ReceptorDoc,
} from '../../../shared/api';
import { formatCount, formatHash } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { DecisionInbox, FRAME_STEPS, SoftLink, StepFrame, planField, stepHref, useDecisionActions, useEngineNames, useWizard, applyReceptorChoices } from '../../../shared/plan';
import type { MarginNotes } from '../../../shared/shell';
import { Button, ChoiceCardGroup, ErrorPanel, FileDrop, Select, Skeleton, Tag, TextField } from '../../../shared/ui';
import { heteroDecisionFor } from './heteroDecision';
import { TargetReport } from './TargetReport';
import { normalizeReceptor, targetDecisionsOf } from './model';

type SourceKind = "upload" | "pdb" | "example" | "saved" | "picker";

const PDB_ID_RE =
  /^(?:[A-Za-z0-9]{4}|(?:[Aa][Ff]-)?(?:[OPQopq][0-9][A-Za-z0-9]{3}[0-9]|[A-NR-Za-nr-z][0-9](?:[A-Za-z][A-Za-z0-9]{2}[0-9]){1,2})(?:-[Ff][0-9]+(?:-model_v[0-9]+)?)?)$/;

async function uploadReceptorFile(file: File): Promise<ReceptorDoc> {
  const form = new FormData();
  // AC-NEW.TARGET-05: browser upload sends the binary File and display filename only, never a server path.
  form.append("file", file, file.name);
  form.append("name", file.name);
  const res = await fetch(`${API_ORIGIN}/api/receptors`, {
    method: "POST",
    credentials: "include",
    headers: UPLOAD_HEADERS,
    body: form,
  });
  const body: unknown = await res.json().catch(() => null);
  // A refusal is the server's own error object (T-NOT-PROTEIN, T-EMPTY ...): read as one it keeps its title, what it affected and its fix (F156).
  if (!res.ok || !body || typeof body !== "object" || "error" in body) {
    throw toAppError(res.status, body, API_ORIGIN);
  }
  return body as ReceptorDoc;
}

export function NewTargetPage() {
  const queryClient = useQueryClient();
  const { draft, loading: draftLoading, patch, planApi } = useWizard();
  const { plan } = planApi;
  const { answer } = useDecisionActions();
  const engineName = useEngineNames(plan);

  const receptors = useQuery(receptorsQuery());
  const settings = useQuery(settingsQuery());
  const network = useQuery(networkQuery());

  const activeReceptorId = draft?.target?.receptor_id ?? null;
  const activeReceptorQuery = useQuery({
    ...receptorQuery(activeReceptorId ?? ""),
    enabled: Boolean(activeReceptorId),
  });

  const [source, setSource] = useState<SourceKind>("saved");
  const userPickedSource = useRef(false);
  const [chosenFiles, setChosenFiles] = useState<File[]>([]);
  const [pdbCode, setPdbCode] = useState("");
  const [pickerRoot, setPickerRoot] = useState("");
  const [prepJobId, setPrepJobId] = useState<string | null>(null);
  const [prepError, setPrepError] = useState<AppError | null>(null);
  const finishingJobRef = useRef<string | null>(null);

  useEffect(() => {
    setPrepJobId(null);
    setPrepError(null);
    finishingJobRef.current = null;
  }, [activeReceptorId]);

  useEffect(() => {
    if (
      !userPickedSource.current &&
      receptors.data &&
      receptors.data.length === 0 &&
      !activeReceptorId
    ) {
      setSource("upload");
    }
  }, [receptors.data, activeReceptorId]);

  const uploadRoots = settings.data?.storage.upload_roots ?? [];
  const effectiveRoot = pickerRoot || uploadRoots[0]?.id || "";
  const browseQuery = useQuery({
    queryKey: ["storage-browse", effectiveRoot],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/storage/browse", {
          params: { query: { root: effectiveRoot } },
        }),
      ),
    enabled: source === "picker" && Boolean(effectiveRoot),
  });

  const offline =
    Boolean(settings.data?.network.work_offline) ||
    network.data?.online === false;
  const pdbPrivacyOff = settings.data?.privacy.pdb_fetch === false;
  const pdbDisabledReason = offline
    ? copy("plan.target.offline_reason")
    : pdbPrivacyOff
      ? copy("plan.target.pdb_privacy_off")
      : undefined;

  const selectReceptor = (id: string, doc?: ReceptorDoc) => {
    if (doc) {
      queryClient.setQueryData(keys.receptor(id), doc);
    }
    void queryClient.invalidateQueries({ queryKey: keys.receptors() });
    patch({ target: { receptor_id: id } });
  };

  const uploadMutation = useMutation({
    mutationFn: async (files: File[]) => {
      const first = files[0];
      if (!first) throw new Error("No file chosen");
      return uploadReceptorFile(first);
    },
    onSuccess: (doc) => {
      selectReceptor(doc.id, doc);
    },
  });

  const uploadError = uploadMutation.error ? asAppError(uploadMutation.error) : null;

  const pdbMutation = useMutation({
    mutationFn: async (code: string) =>
      unwrap(
        await api.POST("/api/receptors", {
          body: { pdb_id: code.trim().toUpperCase() },
        }),
      ),
    onSuccess: (doc) => {
      selectReceptor(doc.id, doc);
    },
  });

  const pickMutation = useMutation({
    mutationFn: async (entryName: string) => {
      const doc = unwrap(
        await api.POST("/api/storage/pick", {
          body: { as: "receptor", root: effectiveRoot, path: entryName },
        }),
      );
      return doc as ReceptorDoc;
    },
    onSuccess: (doc) => {
      selectReceptor(doc.id, doc);
    },
  });

  // A receptor choice is one request, and a recorded edit: the same path serves the controls here, the Reset of the settings tray and every Restore.
  const patchChoicesMutation = useMutation({
    mutationFn: async ({ choices, afterRestore }: { choices: ReceptorChoices; afterRestore?: () => void }) => {
      if (!activeReceptorId || !activeReceptorQuery.data) throw new Error('No active target');
      return applyReceptorChoices(queryClient, normalizeReceptor(activeReceptorQuery.data), choices, { afterRestore });
    },
  });

  const prepareMutation = useMutation({
    mutationFn: async () => {
      if (!activeReceptorId) throw new Error("No active target");
      return unwrap(
        await api.POST("/api/receptors/{id}/prepare", {
          params: { path: { id: activeReceptorId } },
          body: {},
        }),
      );
    },
    onMutate: () => {
      setPrepError(null);
      finishingJobRef.current = null;
    },
    onSuccess: (res) => {
      const obj = res as unknown as Record<string, unknown>;
      if (obj && typeof obj === "object" && "id" in obj && "etag" in obj) {
        setPrepJobId(null);
        if (activeReceptorId) {
          queryClient.setQueryData(keys.receptor(activeReceptorId), res as ReceptorDoc);
        }
        planApi.refresh();
        return;
      }
      if (obj && typeof obj === "object" && typeof obj.job_id === "string") {
        setPrepJobId(obj.job_id);
      }
    },
  });

  const normalized = useMemo(
    () =>
      activeReceptorQuery.data
        ? normalizeReceptor(activeReceptorQuery.data)
        : null,
    [activeReceptorQuery.data],
  );

  const activePrepJobId =
    prepJobId ??
    (normalized?.preparedState === "running" ? normalized.prepareJobId : null);

  const prepJobQuery = useQuery({
    ...jobQuery(activePrepJobId ?? ""),
    enabled: Boolean(activePrepJobId),
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      return status === "finished" || status === "failed" || status === "cancelled"
        ? false
        : 500;
    },
  });

  useEffect(() => {
    if (!activePrepJobId) return;
    if (prepJobQuery.error) {
      setPrepError(asAppError(prepJobQuery.error));
      setPrepJobId(null);
      if (activeReceptorId) {
        void queryClient.invalidateQueries({ queryKey: keys.receptor(activeReceptorId) });
      }
      return;
    }
    const job = prepJobQuery.data;
    if (!job || job.job_id !== activePrepJobId) return;
    if (job.status !== "finished" && job.status !== "failed" && job.status !== "cancelled") return;
    if (finishingJobRef.current === activePrepJobId) return;
    finishingJobRef.current = activePrepJobId;
    if (job.status === "failed") {
      setPrepError(
        job.error
          ? toAppError(500, { error: job.error }, API_ORIGIN)
          : asAppError(new Error(normalized?.preparedError ?? "Preparing the protein failed.")),
      );
    } else {
      setPrepError(null);
    }
    void (async () => {
      if (activeReceptorId) {
        await queryClient.invalidateQueries({ queryKey: keys.receptor(activeReceptorId) });
        await activeReceptorQuery.refetch();
      }
      planApi.refresh();
      setPrepJobId(null);
    })();
  }, [activePrepJobId, prepJobQuery.data, prepJobQuery.error, activeReceptorId, queryClient, activeReceptorQuery, planApi, normalized?.preparedError]);

  const isPrepRunning = Boolean(activePrepJobId) || normalized?.preparedState === "running";

  const stepDecisions = useMemo(
    () => targetDecisionsOf(plan?.decisions),
    [plan?.decisions],
  );

  const notes = useMemo<MarginNotes>(() => {
    const noticed = (normalized?.otherHetero ?? []).map((h) => ({
      id: `het-${h.key}-${h.chain ?? ""}`,
      text: h.chain
        ? copy("plan.target.report.hetero_chain", { resname: h.resname, chain: h.chain, count: formatCount(h.count) })
        : `${h.resname} ×${formatCount(h.count)}`,
      href: "#hetero",
    }));
    return {
      about: copy("plan.target.about"),
      noticed,
      unsure: null,
    };
  }, [normalized?.otherHetero]);

  const exampleTarget = (receptors.data ?? []).find((t) => t.is_example);

  const sourceOptions = useMemo(() => {
    const base = [
      {
        value: "saved",
        title: copy("plan.target.source.saved"),
        consequence: copy("plan.target.source.saved_consequence"),
      },
      {
        value: "upload",
        title: copy("plan.target.source.upload"),
        consequence: copy("plan.target.source.upload_consequence"),
      },
      {
        value: "pdb",
        title: copy("plan.target.source.pdb"),
        consequence: copy("plan.target.source.pdb_consequence"),
        disabledReason: pdbDisabledReason,
        mark: pdbDisabledReason ? (
          <Globe size={14} aria-hidden="true" data-offline-globe="" />
        ) : undefined,
      },
      {
        value: "example",
        title: copy("plan.target.source.example"),
        consequence: copy("plan.target.source.example_consequence"),
      },
    ];
    if (uploadRoots.length > 0) {
      base.push({
        value: "picker",
        title: copy("plan.target.source.picker"),
        consequence: copy("plan.target.source.picker_consequence"),
      });
    }
    return base;
  }, [pdbDisabledReason, uploadRoots.length]);

  // The Keep and Remove buttons change the receptor's own choices, and the receptor holds the answer to its Decisions (F230): the draft keeps none. An answer that an
  // earlier version of this page left on the draft is taken back here, so that it cannot be laid over the choice.
  const onHeteroDecision = (
    heteroKey: string,
    _choice: "keep" | "remove",
    decisionId: string | null,
  ) => {
    const match = heteroDecisionFor(stepDecisions, heteroKey, decisionId);
    if (match && draft?.decisions?.[match.id]) {
      patch({ decisions: { [match.id]: null } });
    }
  };

  const pdbTrimmed = pdbCode.trim();
  const pdbValid = PDB_ID_RE.test(pdbTrimmed);

  return (
    <StepFrame
      step="target"
      title={copy("plan.target.title")}
      notes={notes}
      continueDisabledReason={
        activeReceptorId ? undefined : copy("plan.target.missing_continue")
      }
    >
      <div className="space-y-6" data-new-target="">
        <div {...planField("target", "receptor_id")}>
          <ChoiceCardGroup
            legend={copy("plan.target.source_legend")}
            value={source}
            onChange={(v) => {
              userPickedSource.current = true;
              setSource(v as SourceKind);
            }}
            options={sourceOptions}
          />
        </div>

        {/* Source panel */}
        {source === "upload" ? (
          <div className="space-y-3">
            {uploadError ? (
              <ErrorPanel
                error={uploadError}
                actions={
                  <>
                    {/* The server's way out of its refusal (the Molecules step for a small molecule) is a button, not only words */}
                    {uploadError.fixes.map((fix) => {
                      const step = FRAME_STEPS.find((s) => s === fix.to);
                      return fix.kind === "navigate" && step ? (
                        <SoftLink key={fix.id} href={stepHref(step)} className="no-underline">
                          <Button size="sm">{fix.label}</Button>
                        </SoftLink>
                      ) : null;
                    })}
                    {/* Again is for a request that got no answer or a server that failed; a refusal of this file repeats */}
                    {chosenFiles.length > 0 && (uploadError.isNetwork || uploadError.status >= 500) ? (
                      <Button
                        size="sm"
                        onClick={() => uploadMutation.mutate(chosenFiles)}
                      >
                        {copy("ui.action.try_again")}
                      </Button>
                    ) : null}
                  </>
                }
              />
            ) : null}
            <FileDrop
              label={copy("ui.targets.add")}
              accept=".pdb,.ent,.cif,.mmcif,.pdbqt,.gz"
              formats=".pdb, .ent, .cif, .mmcif, .pdbqt, .gz"
              chosen={chosenFiles}
              disabledReason={
                uploadMutation.isPending
                  ? copy("plan.target.uploading")
                  : undefined
              }
              onFiles={(files) => {
                setChosenFiles(files);
                if (files.length > 0) uploadMutation.mutate(files);
              }}
            />
          </div>
        ) : null}

        {source === "pdb" ? (
          <form
            className="space-y-3 panel p-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pdbValid && !pdbDisabledReason)
                pdbMutation.mutate(pdbTrimmed);
            }}
          >
            {pdbMutation.error ? (
              <ErrorPanel error={asAppError(pdbMutation.error)} />
            ) : null}
            <TextField
              label={copy("plan.target.pdb_label")}
              help={copy("plan.target.pdb_help")}
              value={pdbCode}
              onChange={(e) => setPdbCode(e.target.value)}
              maxLength={28}
              mono
              error={
                pdbTrimmed.length > 0 && !pdbValid
                  ? copy("plan.target.pdb_invalid")
                  : undefined
              }
              disabled={Boolean(pdbDisabledReason)}
            />
            <Button
              type="submit"
              variant="primary"
              loading={pdbMutation.isPending}
              disabledReason={
                pdbDisabledReason ??
                (pdbMutation.isPending
                  ? copy("plan.target.pdb_fetching")
                  : !pdbValid
                    ? copy("plan.target.pdb_invalid")
                    : undefined)
              }
            >
              {copy("plan.target.pdb_fetch")}
            </Button>
          </form>
        ) : null}

        {source === 'example' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 panel p-4">
            <div className="space-y-0.5">
              <p className="font-[600] text-ink">
                {exampleTarget?.name ?? "tr.pdb"}
              </p>
              <p className="text-sm text-ink-2">
                {copy("plan.target.source.example_consequence")}
              </p>
            </div>
            <Button
              variant="primary"
              onClick={() => selectReceptor(exampleTarget?.id ?? "tgt-tr")}
              data-select-example-target=""
            >
              {copy("plan.target.use_example")}
            </Button>
          </div>
        ) : null}

        {source === "saved" ? (
          draftLoading || receptors.isPending ? (
            <Skeleton lines={3} label={copy("ui.state.loading")} />
          ) : receptors.error ? (
            <ErrorPanel
              error={asAppError(receptors.error)}
              actions={
                <Button size="sm" onClick={() => void receptors.refetch()}>
                  {copy("ui.action.try_again")}
                </Button>
              }
            />
          ) : (receptors.data ?? []).length === 0 ? (
            <p className="rounded-2 border border-dashed border-line-2 p-4 text-sm text-ink-2">
              {copy("plan.target.no_saved")}
            </p>
          ) : (
            <ul className="space-y-2" data-saved-targets="">
              {(receptors.data ?? []).map((t) => {
                const active = activeReceptorId === t.id;
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => selectReceptor(t.id)}
                      aria-pressed={active}
                      className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-2 border px-4 py-3 text-left ${active ? "border-ink bg-surface-2" : "border-line-2 bg-surface-1 hover:bg-hover"}`}
                      data-target-choice={t.id}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-[600] text-ink">{t.name}</span>
                        {t.is_example ? (
                          <Tag>{copy("ui.breadcrumb.state.example")}</Tag>
                        ) : null}
                        {t.sha256 ? (
                          <span className="mono text-xs text-ink-3">
                            {formatHash(t.sha256)}
                          </span>
                        ) : null}
                      </div>
                      <span className="num text-xs text-ink-2">
                        {copy("ui.targets.chains", {
                          count: t.chains?.length ?? 0,
                        })}{" "}
                        ·{" "}
                        {copy("ui.targets.atoms", {
                          count: formatCount(t.atoms),
                        })}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}

        {source === 'picker' && uploadRoots.length > 0 ? (
          <div className="space-y-3 panel p-4" data-storage-picker="receptor">
            <Select
              label={copy("plan.target.picker_root")}
              value={effectiveRoot}
              options={uploadRoots.map((r) => ({ value: r.id, label: r.path }))}
              onChange={setPickerRoot}
            />
            {pickMutation.error ? (
              <ErrorPanel error={asAppError(pickMutation.error)} />
            ) : null}
            {browseQuery.isPending ? (
              <Skeleton lines={3} label={copy("ui.state.loading")} />
            ) : (browseQuery.data?.entries ?? []).filter(
                (e) => e.kind === "file",
              ).length === 0 ? (
              <p className="text-sm text-ink-2">
                {copy("plan.target.picker_empty")}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {(browseQuery.data?.entries ?? [])
                  .filter((e) => e.kind === "file")
                  .map((entry) => (
                    <li
                      key={entry.name}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2 border border-line px-3 py-2 text-sm"
                    >
                      <span className="mono text-ink">{entry.name}</span>
                      <Button
                        size="sm"
                        loading={pickMutation.isPending}
                        disabledReason={
                          pickMutation.isPending
                            ? copy("plan.target.uploading")
                            : undefined
                        }
                        onClick={() => pickMutation.mutate(entry.name)}
                      >
                        {copy("plan.target.picker_pick")}
                      </Button>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        ) : null}

        {/* Step-scoped Plan Decisions */}
        {stepDecisions.length > 0 ? (
          <section
            aria-label={copy("plan.target.decisions")}
            className="space-y-3"
          >
            <h2 className="text-md font-[600] text-ink">
              {copy("plan.target.decisions")}
            </h2>
            <DecisionInbox
              decisions={stepDecisions}
              onAnswer={answer}
              engineName={engineName}
              policiesHref="/settings/policies"
            />
          </section>
        ) : null}

        {/* Target Report */}
        {activeReceptorId ? (
          activeReceptorQuery.isPending ? (
            <Skeleton lines={5} label={copy("ui.state.loading")} />
          ) : activeReceptorQuery.error ? (
            <ErrorPanel
              error={asAppError(activeReceptorQuery.error)}
              actions={
                <Button
                  size="sm"
                  onClick={() => void activeReceptorQuery.refetch()}
                >
                  {copy("ui.action.try_again")}
                </Button>
              }
            />
          ) : normalized ? (
            <div className="space-y-4">
              {patchChoicesMutation.error ? (
                <ErrorPanel error={asAppError(patchChoicesMutation.error)} />
              ) : null}
              {prepareMutation.error ? (
                <ErrorPanel error={asAppError(prepareMutation.error)} />
              ) : null}
              {prepError ? (
                <ErrorPanel error={prepError} />
              ) : normalized.preparedState === "failed" && normalized.preparedError ? (
                <ErrorPanel error={asAppError(new Error(normalized.preparedError))} />
              ) : null}
              <TargetReport
                receptor={normalized}
                onPatchChoices={(choices, options) => patchChoicesMutation.mutate({ choices, afterRestore: options?.afterRestore })}
                onHeteroDecision={onHeteroDecision}
                onPrepare={() => prepareMutation.mutate()}
                preparing={prepareMutation.isPending || isPrepRunning}
              />
            </div>
          ) : null
        ) : null}
      </div>
    </StepFrame>
  );
}
