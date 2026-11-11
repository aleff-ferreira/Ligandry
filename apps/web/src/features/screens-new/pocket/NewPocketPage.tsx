// NEW.POCKET (UX_SPEC 4.2, route /screens/new/pocket): six ways to define the search box, zero silent default box,
// 3D wireframe box with keyboard nudging and undo/redo, Å + grid-point readout, and live server box checks.
// Owner: W5, milestone M2.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  API_ORIGIN,
  AppError,
  UPLOAD_HEADERS,
  api,
  asAppError,
  fetchText,
  keys,
  receptorQuery,
  toAppError,
  unwrap,
  type BoxCheckDoc,
  type BoxSource,
  type PocketsDoc,
} from "../../../shared/api";
import {
  formatBytes,
  formatCount,
  formatDecimal,
  formatPercent,
} from "../../../shared/lib";
import { copy } from "../../../shared/messages";
import {
  Disclosure,
  NoticeRow,
  PriceTag,
  SoftLink,
  StepFrame,
  planField,
  stepHref,
  useEngineNames,
  useWizard,
} from "../../../shared/plan";
import {
  useFeature,
  useFixRunner,
  usePageShortcut,
  type MarginNotes,
} from "../../../shared/shell";
import {
  Banner,
  Button,
  Checkbox,
  ChoiceCardGroup,
  EvidenceChip,
  FileDrop,
  NumberField,
  ResidueInput,
  Select,
  Slider,
  StatusPill,
  Tag,
  TextField,
  parseResidues,
  useToast,
  type ChoiceCardOption,
  type StateKind,
} from "../../../shared/ui";
import { ViewerShell, type ViewerBox } from "../../../shared/viewer";
import {
  computeGridReadout,
  extractHeteroOptions,
  extractSavedPockets,
  initialWayFromSource,
  isValidBox,
  readDraftBox,
  type PocketWay,
} from "./model";

const ENGINE_STATUS_KIND: Record<
  "ok" | "warn" | "blocked" | "ignores_box",
  StateKind
> = {
  ok: "ok",
  warn: "heads_up",
  blocked: "blocker",
  ignores_box: "info",
};

export function NewPocketPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { draft, patch, planApi } = useWizard();
  const { plan } = planApi;
  const engineName = useEngineNames(plan);
  const runFix = useFixRunner();

  const pocketScanFeature = useFeature("pocket_scan");
  const redockFeature = useFeature("redock_check");

  const receptorId = draft?.target?.receptor_id ?? null;
  const receptor = useQuery({
    ...receptorQuery(receptorId ?? ""),
    enabled: Boolean(receptorId),
  });

  const structureQuery = useQuery({
    queryKey: ["receptor-structure", receptorId, "cleaned"],
    queryFn: async () =>
      fetchText(
        `/api/receptors/${encodeURIComponent(receptorId ?? "")}/structure?view=cleaned`,
      ),
    enabled: Boolean(receptorId),
    retry: false,
  });

  const heteroOptions = useMemo(
    () => extractHeteroOptions(receptor.data),
    [receptor.data],
  );
  const savedPockets = useMemo(
    () => extractSavedPockets(receptor.data),
    [receptor.data],
  );

  const draftBox = readDraftBox(
    draft?.pocket?.box ??
      (draft?.pocket as { center?: number[]; size?: number[] } | undefined),
  );
  const draftSource = draft?.pocket?.source ?? null;
  const spacing = draft?.pocket?.spacing ?? 0.375;
  const padding = draft?.pocket?.padding ?? 4;
  const referenceFileId = draft?.pocket?.reference_file_id ?? null;

  const [way, setWay] = useState<PocketWay | null>(() =>
    initialWayFromSource(draftSource),
  );
  const [selectedHetero, setSelectedHetero] = useState<string>("");
  const [residueText, setResidueText] = useState<string>("");
  const [keepCube, setKeepCube] = useState<boolean>(false);
  const [refFiles, setRefFiles] = useState<File[]>([]);
  const [refMeta, setRefMeta] = useState<{
    name: string;
    atoms: number;
  } | null>(null);
  const [saveName, setSaveName] = useState<string>("");
  const [scanResult, setScanResult] = useState<PocketsDoc | null>(null);

  // Coordinate draft state when typing incomplete numbers before all 6 are valid:
  const [cx, setCx] = useState<number | null>(
    draftBox ? draftBox.center[0] : null,
  );
  const [cy, setCy] = useState<number | null>(
    draftBox ? draftBox.center[1] : null,
  );
  const [cz, setCz] = useState<number | null>(
    draftBox ? draftBox.center[2] : null,
  );
  const [sx, setSx] = useState<number | null>(
    draftBox ? draftBox.size[0] : null,
  );
  const [sy, setSy] = useState<number | null>(
    draftBox ? draftBox.size[1] : null,
  );
  const [sz, setSz] = useState<number | null>(
    draftBox ? draftBox.size[2] : null,
  );

  // Sync local coordinate fields when the draft's box updates externally (for example, loading a draft or undo/redo):
  const prevBoxKey = useRef<string>("");
  useEffect(() => {
    const key = draftBox
      ? `${draftBox.center.join(",")}|${draftBox.size.join(",")}`
      : "none";
    if (prevBoxKey.current !== key) {
      prevBoxKey.current = key;
      setCx(draftBox ? draftBox.center[0] : null);
      setCy(draftBox ? draftBox.center[1] : null);
      setCz(draftBox ? draftBox.center[2] : null);
      setSx(draftBox ? draftBox.size[0] : null);
      setSy(draftBox ? draftBox.size[1] : null);
      setSz(draftBox ? draftBox.size[2] : null);
    }
  }, [draftBox]);

  useEffect(() => {
    if (!way && draftSource?.way) {
      setWay(initialWayFromSource(draftSource));
    }
  }, [way, draftSource]);

  useEffect(() => {
    if (!selectedHetero && heteroOptions[0]) {
      setSelectedHetero(heteroOptions[0].key);
    }
  }, [selectedHetero, heteroOptions]);

  // Undo / Redo stack for box edits:
  const [history, setHistory] = useState<{
    past: ViewerBox[];
    future: ViewerBox[];
  }>({ past: [], future: [] });

  const commitBox = useCallback(
    (
      nextBox: ViewerBox,
      nextSource: BoxSource,
      extra: {
        pocketId?: string | null;
        refId?: string | null;
        pushHistory?: boolean;
      } = {},
    ) => {
      if (extra.pushHistory !== false && draftBox) {
        setHistory((h) => ({
          past: [...h.past.slice(-29), draftBox],
          future: [],
        }));
      }
      prevBoxKey.current = `${nextBox.center.join(",")}|${nextBox.size.join(",")}`;
      setCx(nextBox.center[0]);
      setCy(nextBox.center[1]);
      setCz(nextBox.center[2]);
      setSx(nextBox.size[0]);
      setSy(nextBox.size[1]);
      setSz(nextBox.size[2]);
      patch({
        pocket: {
          box: { center: [...nextBox.center], size: [...nextBox.size] },
          spacing,
          padding,
          source: nextSource,
          pocket_id: extra.pocketId !== undefined ? extra.pocketId : null,
          reference_file_id:
            extra.refId !== undefined ? extra.refId : referenceFileId,
        },
      });
    },
    [draftBox, padding, patch, referenceFileId, spacing],
  );

  const handleManualBoxEdit = useCallback(
    (
      nextCenter: [number | null, number | null, number | null],
      nextSize: [number | null, number | null, number | null],
    ) => {
      setCx(nextCenter[0]);
      setCy(nextCenter[1]);
      setCz(nextCenter[2]);
      setSx(nextSize[0]);
      setSy(nextSize[1]);
      setSz(nextSize[2]);
      const valid = isValidBox(nextCenter, nextSize);
      if (!valid) return;
      const wasComputed =
        draftSource &&
        draftSource.way !== "coordinates" &&
        draftSource.way !== "edited";
      const nextSource: BoxSource = wasComputed
        ? { way: "edited", detail: draftSource.detail }
        : draftSource?.way === "edited"
          ? draftSource
          : { way: "coordinates", detail: null };
      commitBox(valid, nextSource);
    },
    [commitBox, draftSource],
  );

  const undo = useCallback(() => {
    const prev = history.past[history.past.length - 1];
    if (!prev) return;
    const nextFuture = draftBox
      ? [draftBox, ...history.future]
      : history.future;
    setHistory({ past: history.past.slice(0, -1), future: nextFuture });
    prevBoxKey.current = `${prev.center.join(",")}|${prev.size.join(",")}`;
    setCx(prev.center[0]);
    setCy(prev.center[1]);
    setCz(prev.center[2]);
    setSx(prev.size[0]);
    setSy(prev.size[1]);
    setSz(prev.size[2]);
    patch({
      pocket: {
        box: { center: [...prev.center], size: [...prev.size] },
        spacing,
        padding,
        source: draftSource ?? { way: "edited", detail: null },
        pocket_id: null,
        reference_file_id: referenceFileId,
      },
    });
  }, [
    draftBox,
    draftSource,
    history.future,
    history.past,
    padding,
    patch,
    referenceFileId,
    spacing,
  ]);

  const redo = useCallback(() => {
    const next = history.future[0];
    if (!next) return;
    const nextPast = draftBox ? [...history.past, draftBox] : history.past;
    setHistory({ past: nextPast, future: history.future.slice(1) });
    prevBoxKey.current = `${next.center.join(",")}|${next.size.join(",")}`;
    setCx(next.center[0]);
    setCy(next.center[1]);
    setCz(next.center[2]);
    setSx(next.size[0]);
    setSy(next.size[1]);
    setSz(next.size[2]);
    patch({
      pocket: {
        box: { center: [...next.center], size: [...next.size] },
        spacing,
        padding,
        source: draftSource ?? { way: "edited", detail: null },
        pocket_id: null,
        reference_file_id: referenceFileId,
      },
    });
  }, [
    draftBox,
    draftSource,
    history.future,
    history.past,
    padding,
    patch,
    referenceFileId,
    spacing,
  ]);

  const undoShortcut = useMemo(
    () => ({
      id: "pocket.undo",
      keys: "ctrl+z",
      description: "ui.keys.pocket_undo",
      handler: (e: KeyboardEvent) => {
        if (history.past.length === 0) return;
        e.preventDefault();
        undo();
      },
    }),
    [history.past.length, undo],
  );
  const redoShortcut = useMemo(
    () => ({
      id: "pocket.redo",
      keys: "ctrl+shift+z",
      description: "ui.keys.pocket_redo",
      handler: (e: KeyboardEvent) => {
        if (history.future.length === 0) return;
        e.preventDefault();
        redo();
      },
    }),
    [history.future.length, redo],
  );
  usePageShortcut(undoShortcut);
  usePageShortcut(redoShortcut);

  // Live server box check (AC-NEW.POCKET-02):
  const enabledEngines = useMemo(
    () =>
      (draft?.engines ?? []).filter((e) => e.use !== false).map((e) => e.id),
    [draft?.engines],
  );
  const checkQuery = useQuery({
    queryKey: [
      "box-check",
      receptorId,
      draftBox?.center,
      draftBox?.size,
      spacing,
      enabledEngines,
      draft?.molecules?.library_id,
      referenceFileId,
    ],
    queryFn: async (): Promise<BoxCheckDoc | null> => {
      if (!receptorId || !draftBox) return null;
      try {
        return unwrap(
          await api.POST("/api/receptors/{id}/box/check", {
            params: { path: { id: receptorId } },
            body: {
              box: { center: [...draftBox.center], size: [...draftBox.size] },
              spacing,
              engines: enabledEngines.length > 0 ? enabledEngines : undefined,
              library_id: draft?.molecules?.library_id ?? undefined,
              reference_file_id: referenceFileId ?? undefined,
            },
          }),
        );
      } catch (err) {
        if (err instanceof AppError && err.status === 404) return null;
        throw err;
      }
    },
    enabled: Boolean(receptorId && draftBox),
    retry: false,
  });

  const [lastSuggest, setLastSuggest] = useState<{
    input: {
      mode: "ligand" | "residues" | "pocket" | "reference_file" | "blind";
      hetero_key?: string;
      residues?: string[];
      pocket_id?: string;
      reference_file_id?: string;
    };
    padding: number;
  } | null>(null);

  // Mutations for suggest, scan, reference upload, and save pocket:
  const suggestMutation = useMutation({
    mutationFn: async (input: {
      mode: "ligand" | "residues" | "pocket" | "reference_file" | "blind";
      hetero_key?: string;
      residues?: string[];
      pocket_id?: string;
      reference_file_id?: string;
    }) => {
      if (!receptorId) throw new Error("No receptor");
      return unwrap(
        await api.POST("/api/receptors/{id}/box/suggest", {
          params: { path: { id: receptorId } },
          body: {
            ...input,
            padding,
            cube: keepCube,
            spacing,
          },
        }),
      );
    },
    onSuccess: (res, input) => {
      setLastSuggest({ input, padding });
      const center = [
        res.box.center[0] ?? 0,
        res.box.center[1] ?? 0,
        res.box.center[2] ?? 0,
      ] as [number, number, number];
      const size = [
        res.box.size[0] ?? 10,
        res.box.size[1] ?? 10,
        res.box.size[2] ?? 10,
      ] as [number, number, number];
      commitBox({ center, size }, res.box.source);
      queryClient.setQueryData(
        [
          "box-check",
          receptorId,
          center,
          size,
          spacing,
          enabledEngines,
          draft?.molecules?.library_id,
          referenceFileId,
        ],
        res.check,
      );
    },
  });

  const scanMutation = useMutation({
    mutationFn: async () => {
      if (!receptorId) throw new Error("No receptor");
      const res = await fetch(
        `${API_ORIGIN}/api/receptors/${encodeURIComponent(receptorId)}/pockets?wait=1`,
        {
          method: "POST",
          headers: { ...UPLOAD_HEADERS, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      const json: unknown = await res.json();
      if (!res.ok) throw toAppError(res.status, json, API_ORIGIN);
      const unwrapped =
        json && typeof json === "object" && "data" in json
          ? (json as { data: PocketsDoc }).data
          : (json as PocketsDoc);
      return unwrapped;
    },
    onSuccess: (doc) => {
      setScanResult(doc);
    },
  });

  const uploadRefMutation = useMutation({
    mutationFn: async (file: File) => {
      if (!receptorId) throw new Error("No receptor");
      const fd = new FormData();
      fd.append("file", file, file.name);
      const res = await fetch(
        `${API_ORIGIN}/api/receptors/${encodeURIComponent(receptorId)}/reference`,
        {
          method: "POST",
          headers: UPLOAD_HEADERS,
          body: fd,
        },
      );
      const json: unknown = await res.json();
      if (!res.ok) throw toAppError(res.status, json, API_ORIGIN);
      const out = (
        json && typeof json === "object" && "data" in json
          ? (json as { data: Record<string, unknown> }).data
          : json
      ) as Record<string, unknown>;
      return {
        id: String(out.reference_file_id ?? out.id ?? ""),
        name: file.name,
        atoms: Number(out.atoms ?? 0),
      };
    },
    onSuccess: (ref) => {
      setRefMeta({ name: ref.name, atoms: ref.atoms });
      patch({
        pocket: {
          box: draft?.pocket?.box ?? null,
          spacing,
          padding,
          source: { way: "reference_file", detail: ref.name },
          pocket_id: null,
          reference_file_id: ref.id,
        },
      });
      suggestMutation.mutate({
        mode: "reference_file",
        reference_file_id: ref.id,
      });
    },
  });

  const savePocketMutation = useMutation({
    mutationFn: async () => {
      if (!receptorId || !draftBox || !saveName.trim())
        throw new Error("Missing box or name");
      return unwrap(
        await api.POST("/api/receptors/{id}/pockets/save", {
          params: { path: { id: receptorId } },
          body: {
            name: saveName.trim(),
            box: { center: [...draftBox.center], size: [...draftBox.size] },
            spacing,
          },
        }),
      );
    },
    onSuccess: (saved) => {
      setSaveName("");
      toast(copy("plan.pocket.saved_toast"));
      if (receptorId)
        void queryClient.invalidateQueries({
          queryKey: keys.receptor(receptorId),
        });
      patch({
        pocket: {
          box: draftBox
            ? { center: [...draftBox.center], size: [...draftBox.size] }
            : null,
          spacing,
          padding,
          source: draftSource ?? { way: "coordinates", detail: saved.name },
          pocket_id: saved.id,
          reference_file_id: referenceFileId,
        },
      });
    },
  });

  const firstGroup = heteroOptions[0] ?? null;
  const notes = useMemo<MarginNotes>(
    () => ({
      about: copy("plan.pocket.about"),
      unsure: firstGroup
        ? {
            text: copy("plan.pocket.unsure_ligand", { group: firstGroup.key }),
            useThisLabel: copy("plan.pocket.use_ligand", {
              group: firstGroup.key,
            }),
            onUseThis: () => {
              setWay("ligand");
              setSelectedHetero(firstGroup.key);
              suggestMutation.mutate({
                mode: "ligand",
                hetero_key: firstGroup.key,
              });
            },
          }
        : undefined,
    }),
    [firstGroup, suggestMutation],
  );

  const wayOptions = useMemo<ChoiceCardOption[]>(
    () => [
      {
        value: "ligand",
        title: copy("plan.pocket.way.ligand"),
        consequence: copy("plan.pocket.way.ligand_consequence"),
        recommended: heteroOptions.length > 0,
        disabledReason:
          heteroOptions.length === 0
            ? copy("plan.pocket.way.ligand_none")
            : undefined,
      },
      {
        value: "residues",
        title: copy("plan.pocket.way.residues"),
        consequence: copy("plan.pocket.way.residues_consequence"),
      },
      {
        value: "pocket",
        title: copy("plan.pocket.way.pocket"),
        consequence: copy("plan.pocket.way.pocket_consequence"),
        disabledReason: pocketScanFeature.reason,
        mark: <EvidenceChip evidence="unverified" showAll />,
      },
      {
        value: "reference_file",
        title: copy("plan.pocket.way.reference_file"),
        consequence: copy("plan.pocket.way.reference_consequence"),
      },
      {
        value: "coordinates",
        title: copy("plan.pocket.way.coordinates"),
        consequence: copy("plan.pocket.way.coordinates_consequence"),
      },
      {
        value: "blind",
        title: copy("plan.pocket.way.blind"),
        consequence: copy("plan.pocket.way.blind_consequence"),
      },
    ],
    [heteroOptions.length, pocketScanFeature.reason],
  );

  const parsedResidues = parseResidues(residueText);
  const grid = useMemo(
    () =>
      draftBox ? computeGridReadout(draftBox, spacing, checkQuery.data) : null,
    [draftBox, spacing, checkQuery.data],
  );
  const actionError =
    suggestMutation.error ??
    scanMutation.error ??
    uploadRefMutation.error ??
    savePocketMutation.error;
  const appErr = actionError ? asAppError(actionError) : null;

  const hasReferenceMolecule = Boolean(
    referenceFileId || heteroOptions.length > 0,
  );
  const redockDisabledReason = !hasReferenceMolecule
    ? copy("plan.pocket.trust_no_ref")
    : redockFeature.reason;

  return (
    <StepFrame
      step="pocket"
      title={copy("plan.pocket.title")}
      notes={notes}
      continueDisabledReason={
        draftBox ? undefined : copy("plan.pocket.continue_missing")
      }
    >
      <div className="space-y-6" data-new-pocket="">
        <span className="sr-only">NEW.POCKET</span>

        {!receptorId ? (
          <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
            <p className="text-sm text-ink-2">
              {copy("plan.pocket.no_target")}
            </p>
            <SoftLink
              href={stepHref("target")}
              className="inline-block no-underline"
            >
              <Button>{copy("plan.pocket.go_target")}</Button>
            </SoftLink>
          </section>
        ) : (
          <>
            {/* Saved pockets quick bar when present on the target */}
            {savedPockets.length > 0 ? (
              <section
                className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-4"
                data-saved-pockets=""
              >
                <h2 className="text-sm font-[600] text-ink">
                  {copy("plan.pocket.saved_pockets")}
                </h2>
                <div className="flex flex-wrap gap-2">
                  {savedPockets.map((sp) => (
                    <Button
                      key={sp.id}
                      size="sm"
                      onClick={() => {
                        setWay("coordinates");
                        commitBox(
                          { center: sp.center, size: sp.size },
                          { way: "coordinates", detail: sp.name },
                          { pocketId: sp.id },
                        );
                      }}
                    >
                      {copy("plan.pocket.use_saved", { name: sp.name })} · (
                      {sp.center.map((v) => formatDecimal(v, 2)).join(", ")}) ·{" "}
                      {sp.size.map((v) => formatDecimal(v, 2)).join(" × ")} Å
                    </Button>
                  ))}
                </div>
              </section>
            ) : null}

            {/* Six ways */}
            <section
              className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5"
              {...planField("pocket", "source")}
            >
              <ChoiceCardGroup
                legend={copy("plan.pocket.way_legend")}
                value={way}
                onChange={(v) => setWay(v as PocketWay)}
                options={wayOptions}
                recommendedLabel={copy("plan.decision.recommended")}
              />

              {way === "ligand" && heteroOptions.length > 0 ? (
                <div className="space-y-3 border-t border-line pt-4">
                  <Select
                    label={copy("plan.pocket.pick_group")}
                    value={selectedHetero}
                    onChange={setSelectedHetero}
                    options={heteroOptions.map((h) => ({
                      value: h.key,
                      label: h.label,
                    }))}
                  />
                  <Button
                    variant="primary"
                    loading={suggestMutation.isPending}
                    disabledReason={
                      suggestMutation.isPending
                        ? copy("plan.pocket.fitting")
                        : !selectedHetero
                          ? copy("plan.pocket.pick_group_placeholder")
                          : undefined
                    }
                    onClick={() =>
                      suggestMutation.mutate({
                        mode: "ligand",
                        hetero_key: selectedHetero,
                      })
                    }
                  >
                    {copy("plan.pocket.fit_selection")}
                  </Button>
                </div>
              ) : null}

              {way === "residues" ? (
                <div className="space-y-3 border-t border-line pt-4">
                  <ResidueInput value={residueText} onChange={setResidueText} />
                  <Button
                    variant="primary"
                    loading={suggestMutation.isPending}
                    disabledReason={
                      suggestMutation.isPending
                        ? copy("plan.pocket.fitting")
                        : parsedResidues.bad
                          ? copy("ui.residue.invalid", {
                              token: parsedResidues.bad,
                            })
                          : parsedResidues.tokens.length === 0
                            ? copy("ui.residue.help")
                            : undefined
                    }
                    onClick={() =>
                      suggestMutation.mutate({
                        mode: "residues",
                        residues: parsedResidues.tokens,
                      })
                    }
                  >
                    {copy("plan.pocket.fit_selection")}
                  </Button>
                </div>
              ) : null}

              {way === "pocket" && pocketScanFeature.enabled ? (
                <div
                  className="space-y-3 border-t border-line pt-4"
                  data-pocket-scan=""
                >
                  <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
                    <EvidenceChip evidence="unverified" showAll />
                    <span>{copy("plan.pocket.scan_unverified")}</span>
                  </div>
                  <Button
                    variant="primary"
                    loading={scanMutation.isPending}
                    disabledReason={
                      scanMutation.isPending
                        ? copy("plan.pocket.scan_running")
                        : undefined
                    }
                    onClick={() => scanMutation.mutate()}
                  >
                    {copy("plan.pocket.scan_run")}
                  </Button>
                  {scanResult?.pockets.length ? (
                    <ul className="space-y-2 pt-1">
                      {scanResult.pockets.map((p) => (
                        <li
                          key={p.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-2 border border-line bg-surface-2 px-3 py-2 text-sm"
                        >
                          <div className="space-y-1">
                            <span>
                              {copy("plan.pocket.scan_item", {
                                rank: formatCount(p.rank),
                                volume: formatDecimal(p.volume_A3, 0),
                                residues: formatCount(p.residues.length),
                              })}
                            </span>
                            {p.profile ? (
                              <div
                                className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2"
                                data-pocket-profile={p.id}
                              >
                                {p.profile.druggability_index != null ? (
                                  <Tag tone="strong">
                                    {copy(
                                      "plan.pocket.scan_profile_druggability",
                                      {
                                        score: formatDecimal(
                                          p.profile.druggability_index,
                                          2,
                                        ),
                                      },
                                    )}
                                  </Tag>
                                ) : null}
                                {p.profile.hydrophobic_fraction != null ? (
                                  <Tag>
                                    {copy(
                                      "plan.pocket.scan_profile_hydrophobic",
                                      {
                                        pct: formatPercent(
                                          p.profile.hydrophobic_fraction,
                                        ),
                                      },
                                    )}
                                  </Tag>
                                ) : null}
                                {p.profile.aromatic_count != null ? (
                                  <Tag>
                                    {copy("plan.pocket.scan_profile_aromatic", {
                                      n: formatCount(p.profile.aromatic_count),
                                    })}
                                  </Tag>
                                ) : null}
                                {p.profile.charged_count != null ? (
                                  <Tag>
                                    {copy("plan.pocket.scan_profile_charged", {
                                      n: formatCount(p.profile.charged_count),
                                    })}
                                  </Tag>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                          <Button
                            size="sm"
                            loading={suggestMutation.isPending}
                            disabledReason={
                              suggestMutation.isPending
                                ? copy("plan.pocket.fitting")
                                : undefined
                            }
                            onClick={() =>
                              suggestMutation.mutate({
                                mode: "pocket",
                                pocket_id: p.id,
                              })
                            }
                          >
                            {copy("plan.pocket.fit_selection")}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              {way === "reference_file" ? (
                <div className="space-y-3 border-t border-line pt-4">
                  <FileDrop
                    label={copy("plan.pocket.ref_upload")}
                    accept=".sdf,.mol2,.pdb"
                    formats={copy("plan.pocket.ref_formats")}
                    chosen={refFiles}
                    disabledReason={
                      uploadRefMutation.isPending
                        ? copy("plan.pocket.fitting")
                        : undefined
                    }
                    onFiles={(files) => {
                      const first = files[0];
                      if (!first) return;
                      setRefFiles([first]);
                      uploadRefMutation.mutate(first);
                    }}
                  />
                  {refMeta ? (
                    <p className="text-sm text-ink-2">
                      {copy("plan.pocket.ref_loaded", {
                        name: refMeta.name,
                        atoms: formatCount(refMeta.atoms),
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {way === "blind" ? (
                <div className="space-y-3 border-t border-line pt-4">
                  <Banner kind="heads_up" title={copy("plan.pocket.way.blind")}>
                    {copy("plan.pocket.blind_warning")}
                  </Banner>
                  <Button
                    variant="primary"
                    loading={suggestMutation.isPending}
                    disabledReason={
                      suggestMutation.isPending
                        ? copy("plan.pocket.fitting")
                        : undefined
                    }
                    onClick={() => suggestMutation.mutate({ mode: "blind" })}
                  >
                    {copy("plan.pocket.fit_selection")}
                  </Button>
                </div>
              ) : null}

              {appErr ? (
                <Banner kind="failure" title={appErr.title}>
                  {appErr.cause_text ? <p>{appErr.cause_text}</p> : null}
                </Banner>
              ) : null}
            </section>

            {/* 3D Structure & Wireframe Box Viewer */}
            <ViewerShell
              structureText={structureQuery.data}
              loading={structureQuery.isLoading}
              box={draftBox}
              cube={keepCube}
              spacing={spacing}
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              onUndo={undo}
              onRedo={redo}
              onBoxChange={(next) => {
                handleManualBoxEdit(next.center, next.size);
              }}
            />

            {/* Box coordinates, padding, fine-print spacing & grid readout */}
            {draftBox || way === "coordinates" ? (
              <section
                className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5"
                {...planField("pocket", "box")}
                data-pocket-box=""
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-[600] text-ink">
                    {copy("plan.pocket.box_heading")}
                  </h2>
                  {draftSource?.way === "edited" ? (
                    <span
                      className="text-xs font-[500] text-ink-2"
                      data-box-edited=""
                    >
                      {copy("plan.pocket.edited_note")}
                    </span>
                  ) : null}
                </div>
                <div className="rounded-2 border border-line bg-surface-2 px-3.5 py-2.5 text-xs text-ink-2">
                  <span className="font-[600] text-ink">
                    {copy("plan.pocket.guide_title")}:{" "}
                  </span>
                  <span>{copy("plan.pocket.guide_body")}</span>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <NumberField
                    label={copy("plan.pocket.center_x")}
                    value={cx}
                    decimals={2}
                    step={0.5}
                    unit="Å"
                    boundsFromServer={false}
                    onChange={(v) =>
                      handleManualBoxEdit([v, cy, cz], [sx, sy, sz])
                    }
                  />
                  <NumberField
                    label={copy("plan.pocket.center_y")}
                    value={cy}
                    decimals={2}
                    step={0.5}
                    unit="Å"
                    boundsFromServer={false}
                    onChange={(v) =>
                      handleManualBoxEdit([cx, v, cz], [sx, sy, sz])
                    }
                  />
                  <NumberField
                    label={copy("plan.pocket.center_z")}
                    value={cz}
                    decimals={2}
                    step={0.5}
                    unit="Å"
                    boundsFromServer={false}
                    onChange={(v) =>
                      handleManualBoxEdit([cx, cy, v], [sx, sy, sz])
                    }
                  />
                </div>

                <Checkbox
                  label={copy("plan.pocket.keep_cube")}
                  checked={keepCube}
                  onChange={(on) => {
                    setKeepCube(on);
                    if (on && sx !== null) {
                      handleManualBoxEdit([cx, cy, cz], [sx, sx, sx]);
                    }
                  }}
                />

                {keepCube ? (
                  <NumberField
                    label={copy("plan.pocket.size_cube")}
                    value={sx}
                    min={1}
                    decimals={2}
                    step={0.5}
                    unit="Å"
                    onChange={(v) =>
                      handleManualBoxEdit([cx, cy, cz], [v, v, v])
                    }
                  />
                ) : (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <NumberField
                      label={copy("plan.pocket.size_x")}
                      value={sx}
                      min={1}
                      decimals={2}
                      step={0.5}
                      unit="Å"
                      onChange={(v) =>
                        handleManualBoxEdit([cx, cy, cz], [v, sy, sz])
                      }
                    />
                    <NumberField
                      label={copy("plan.pocket.size_y")}
                      value={sy}
                      min={1}
                      decimals={2}
                      step={0.5}
                      unit="Å"
                      onChange={(v) =>
                        handleManualBoxEdit([cx, cy, cz], [sx, v, sz])
                      }
                    />
                    <NumberField
                      label={copy("plan.pocket.size_z")}
                      value={sz}
                      min={1}
                      decimals={2}
                      step={0.5}
                      unit="Å"
                      onChange={(v) =>
                        handleManualBoxEdit([cx, cy, cz], [sx, sy, v])
                      }
                    />
                  </div>
                )}

                {way === "ligand" ||
                way === "residues" ||
                way === "reference_file" ||
                way === "pocket" ? (
                  <div className="space-y-2">
                    <NumberField
                      label={copy("plan.pocket.padding")}
                      help={copy("plan.pocket.padding_help")}
                      value={padding}
                      min={0}
                      max={20}
                      step={0.5}
                      decimals={1}
                      unit="Å"
                      onChange={(v) => {
                        if (v === null) return;
                        patch({
                          pocket: {
                            ...(draft?.pocket ?? {
                              box: null,
                              spacing: 0.375,
                              source: null,
                              pocket_id: null,
                              reference_file_id: null,
                            }),
                            padding: v,
                          },
                        });
                      }}
                    />
                    {lastSuggest && lastSuggest.padding !== padding ? (
                      <Button
                        size="sm"
                        loading={suggestMutation.isPending}
                        disabledReason={
                          suggestMutation.isPending
                            ? copy("ui.state.loading")
                            : undefined
                        }
                        onClick={() =>
                          suggestMutation.mutate(lastSuggest.input)
                        }
                      >
                        {copy("plan.pocket.refit", {
                          padding: formatDecimal(padding, 1),
                        })}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                <Disclosure summary={copy("plan.pocket.fine_print")}>
                  <div className="pt-2" {...planField("pocket", "spacing")}>
                    <Slider
                      label={copy("plan.pocket.spacing")}
                      help={copy("plan.pocket.spacing_help")}
                      value={spacing}
                      min={0.1}
                      max={2}
                      step={0.025}
                      decimals={3}
                      unit="Å"
                      recommended={{ min: 0.25, max: 0.5 }}
                      engineDefault={0.375}
                      onChange={(v) => {
                        patch({
                          pocket: {
                            ...(draft?.pocket ?? {
                              box: null,
                              padding: 4,
                              source: null,
                              pocket_id: null,
                              reference_file_id: null,
                            }),
                            spacing: v,
                          },
                        });
                      }}
                    />
                  </div>
                </Disclosure>

                {/* AC-NEW.POCKET-04: Å and grid points always shown together */}
                {grid ? (
                  <div
                    className="space-y-1 border-t border-line pt-3 text-sm"
                    data-grid-readout=""
                  >
                    <p className="num font-[500] text-ink">
                      {copy("plan.pocket.readout_grid", {
                        ix: formatCount(grid.intervals[0]),
                        iy: formatCount(grid.intervals[1]),
                        iz: formatCount(grid.intervals[2]),
                        px: formatCount(grid.gridPoints[0]),
                        py: formatCount(grid.gridPoints[1]),
                        pz: formatCount(grid.gridPoints[2]),
                        spacing: formatDecimal(spacing, 3),
                        sx: formatDecimal(grid.snappedSize[0], 2),
                        sy: formatDecimal(grid.snappedSize[1], 2),
                        sz: formatDecimal(grid.snappedSize[2], 2),
                      })}
                    </p>
                    <p className="num text-xs text-ink-2">
                      {copy("plan.pocket.readout_volume", {
                        volume: formatDecimal(grid.volumeA3, 0),
                      })}
                      {checkQuery.data?.buried_fraction != null
                        ? ` · ${copy("plan.pocket.readout_buried", { pct: formatPercent(checkQuery.data.buried_fraction) })}`
                        : ""}
                      {checkQuery.data?.residues_inside
                        ? ` · ${copy("plan.pocket.readout_residues", { count: checkQuery.data.residues_inside.count })}`
                        : ""}
                    </p>
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* Live Box Checks, Per-Engine Limits & Map Cost (AC-NEW.POCKET-02) */}
            {draftBox ? (
              <section
                className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5"
                data-box-checks=""
              >
                <h2 className="text-base font-[600] text-ink">
                  {copy("plan.pocket.checks_heading")}
                </h2>

                {checkQuery.isLoading ? (
                  <p className="text-sm text-ink-2">
                    {copy("plan.pocket.checks_running")}
                  </p>
                ) : null}

                {checkQuery.data ? (
                  <>
                    {checkQuery.data.checks.length > 0 ? (
                      <ul className="space-y-2">
                        {checkQuery.data.checks.map((notice) => (
                          <NoticeRow
                            key={notice.id}
                            notice={notice}
                            onFix={(fix) => void runFix(fix)}
                          />
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-ink-2">
                        {copy("plan.pocket.checks_ok")}
                      </p>
                    )}

                    {Object.keys(checkQuery.data.per_engine).length > 0 ? (
                      <div className="space-y-2 border-t border-line pt-3">
                        <h3 className="text-sm font-[600] text-ink">
                          {copy("plan.pocket.engines_heading")}
                        </h3>
                        <ul className="flex flex-wrap gap-2">
                          {Object.entries(checkQuery.data.per_engine).map(
                            ([engId, info]) => {
                              const statusWord =
                                info.status === "ok"
                                  ? copy("plan.pocket.engine_ok")
                                  : info.status === "warn"
                                    ? copy("plan.pocket.engine_warn")
                                    : info.status === "blocked"
                                      ? copy("plan.pocket.engine_blocked")
                                      : copy("plan.pocket.engine_ignores");
                              return (
                                <li
                                  key={engId}
                                  className="flex items-center gap-2 rounded-2 border border-line bg-surface-2 px-2.5 py-1 text-xs"
                                >
                                  <span className="font-[500] text-ink">
                                    {engineName(engId)}
                                  </span>
                                  <StatusPill
                                    kind={ENGINE_STATUS_KIND[info.status]}
                                    word={statusWord}
                                  />
                                </li>
                              );
                            },
                          )}
                        </ul>
                      </div>
                    ) : null}

                    <div className="space-y-1 border-t border-line pt-3">
                      <h3 className="text-sm font-[600] text-ink">
                        {copy("plan.pocket.cost_heading")}
                      </h3>
                      <PriceTag
                        seconds={checkQuery.data.cost.autogrid_seconds}
                        diskBytes={checkQuery.data.cost.maps_bytes}
                        evidence={checkQuery.data.cost.evidence}
                        basis={checkQuery.data.cost.basis}
                      />
                      {checkQuery.data.cost.cached ? (
                        <p className="text-xs text-ink-3">
                          {copy("plan.pocket.cost_maps", {
                            size: formatBytes(checkQuery.data.cost.maps_bytes),
                          })}{" "}
                          · {copy("plan.pocket.cost_cached")}
                        </p>
                      ) : null}
                    </div>
                  </>
                ) : null}

                {/* Save named pocket */}
                <div className="flex flex-wrap items-end gap-3 border-t border-line pt-4">
                  <TextField
                    label={copy("plan.pocket.save_name")}
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    className="min-w-56 flex-1"
                  />
                  <Button
                    loading={savePocketMutation.isPending}
                    disabledReason={
                      savePocketMutation.isPending
                        ? copy("plan.pocket.saving")
                        : !saveName.trim()
                          ? copy("plan.pocket.save_name")
                          : undefined
                    }
                    onClick={() => savePocketMutation.mutate()}
                  >
                    {copy("plan.pocket.save_button")}
                  </Button>
                </div>
              </section>
            ) : null}

            {/* Trust check (re-dock reference molecule, gated behind redock_check) */}
            <section className="space-y-2 rounded-3 border border-line-2 bg-surface-1 p-5">
              <h2 className="text-sm font-[600] text-ink">
                {copy("plan.pocket.trust_heading")}
              </h2>
              <Checkbox
                label={copy("plan.pocket.trust_redock")}
                checked={Boolean(draft?.trust_checks?.redock)}
                disabledReason={redockDisabledReason}
                onChange={(on) =>
                  patch({
                    trust_checks: {
                      redock: on,
                      controls_first:
                        draft?.trust_checks?.controls_first ?? false,
                      pilot: draft?.trust_checks?.pilot ?? null,
                    },
                  })
                }
              />
            </section>
          </>
        )}
      </div>
    </StepFrame>
  );
}
