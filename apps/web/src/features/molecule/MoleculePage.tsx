// MOLECULE (UX_SPEC 6.4, route /screens/$id/results/$ligand): per-molecule scores, tabbed Pose & 3D ViewerShell,
// honest Energy breakdown (AC-MOLECULE-02), distance-only Contacts (AC-MOLECULE-04), and read-only FlexAuditPanel (FX-11).
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  asAppError,
  energyQuery,
  fetchText,
  poseContactsQuery,
  poseMetaQuery,
  posesQuery,
  resultQuery,
  resultSummaryQuery,
  resultsQuery,
  runQuery,
} from "../../shared/api";
import { engineName, PocketDiagram2D } from "../../shared/chem";
import { announce, formatCount, formatDecimal } from "../../shared/lib";
import { PoseLandscape } from "./PoseLandscape";
import { poseLandscape } from "./poseLandscape";
import { FlagTag, naTzOfEngines } from "../../shared/flags";
import { copy } from "../../shared/messages";
import { ScreenRoute } from "../../shared/run-state";
import { useBreadcrumb, usePageShortcut } from "../../shared/shell";
import {
  Banner,
  Button,
  EngineChip,
  ErrorPanel,
  Figure,
  RigidStamp,
  Skeleton,
  Tabs,
  Tag,
  controlKindWord,
  type FigureProps,
} from "../../shared/ui";
import { ViewerShell, type ViewerPoseOverlay } from "../../shared/viewer";
import { ReferenceLigandOverlay, type ReferenceLigand } from "./ReferenceLigandOverlay";
import { FlexTab } from "./FlexTab";
import { FrozenCheckLine } from "./FrozenCheckLine";
import { frozenCheckView } from "./frozenCheck";
import { poseRolesForViewer } from "./poseRoles";
import { contactPairsForViewer, residuePairs, selectedPoseContacts } from "./poseContacts";
import { pocketGeometry } from "./pocketGeometry";
import { StageSlot, useStageHost } from "./StageSlot";
import { ValidityPanel } from "./ValidityPanel";
import { energyReasonOf, energyRowsOf } from "./energyTerms";
import { EngineScores, ScoreCardView } from "./EngineScores";
import { fetchExplain } from "./explain";
import { invalidOf, legacyScoreCards, NA_TZ_CAPTURE, type EngineCell, type ScoreFigure } from "./engineScores";
import {
  complexUrlOf,
  hasNaTz,
  normalizePoses,
  type EnginePoses,
  type FigureLike,
  type NormalizedPose,
  type PoseChecksSummary,
} from "./poseList";

const CONTACT_CUTOFFS = [3.5, 4.0, 4.5] as const;

function describeInteraction(kind?: string | null): {
  label: string;
  tone: "strong" | "neutral";
} {
  switch (kind) {
    case "metal_coordination":
      return {
        label: copy("results.molecule.interaction.metal_coordination"),
        tone: "strong",
      };
    case "hbond":
      return {
        label: copy("results.molecule.interaction.hbond"),
        tone: "strong",
      };
    case "salt_bridge":
      return {
        label: copy("results.molecule.interaction.salt_bridge"),
        tone: "strong",
      };
    case "pi_stacking":
      return {
        label: copy("results.molecule.interaction.pi_stacking"),
        tone: "strong",
      };
    case "halogen_bond":
      return {
        label: copy("results.molecule.interaction.halogen_bond"),
        tone: "strong",
      };
    case "steric_clash":
      return {
        label: copy("results.molecule.interaction.steric_clash"),
        tone: "strong",
      };
    case "hydrophobic":
      return {
        label: copy("results.molecule.interaction.hydrophobic"),
        tone: "neutral",
      };
    default:
      return {
        label: copy("results.molecule.interaction.proximity"),
        tone: "neutral",
      };
  }
}

function describeStructuralMotif(motifId: string): string {
  switch (motifId) {
    case "nitro_aromatic":
      return copy("results.molecule.motif.nitro_aromatic");
    case "michael_acceptor":
      return copy("results.molecule.motif.michael_acceptor");
    case "aldehyde":
      return copy("results.molecule.motif.aldehyde");
    case "acyl_or_sulfonyl_halide":
      return copy("results.molecule.motif.acyl_or_sulfonyl_halide");
    case "epoxide_or_aziridine":
      return copy("results.molecule.motif.epoxide_or_aziridine");
    case "disulfide":
      return copy("results.molecule.motif.disulfide");
    case "hydrazine":
      return copy("results.molecule.motif.hydrazine");
    default:
      return motifId;
  }
}

/**
 * The pose as the viewer reads it. An SDF is passed as it is, bond block and all: the server builds its bond orders from the
 * molecule's own template (UX_SPEC 6.5), and the viewer draws them. Only the first record is kept; PDB and PDBQT poses are
 * passed through (their bonds are then drawn from distances, as single, and the viewer says so).
 */
function poseForViewer(text: string): string {
  if (text.includes("ATOM  ") || text.includes("HETATM")) return text;
  return text.split("$$$$")[0] ?? text;
}

/**
 * The route component. Both names come from the route: a page that took a fixture's (`run-finished`, `benznidazole`) when the route named none asked the
 * server for a molecule nobody chose (N088). Keyed by the screen, so nothing chosen on one screen's molecule is carried to another's.
 */
export function MoleculePage() {
  const { ligand } = useParams({ strict: false }) as { ligand?: string };
  return (
    <ScreenRoute>
      {(id) => (ligand ? <Molecule key={id} id={id} ligand={ligand} /> : <Navigate to="/screens/$id/results" params={{ id }} replace />)}
    </ScreenRoute>
  );
}

function Molecule({ id, ligand }: { id: string; ligand: string }) {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState("pose");
  // The pose on show is part of the page's address (`?pose=`), so a link copied from the viewer opens the same pose.
  const [selectedPoseId, setSelectedPoseId] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("pose"),
  );
  const selectPose = (poseId: string) => {
    setSelectedPoseId(poseId);
    const params = new URLSearchParams(window.location.search);
    params.set("pose", poseId);
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}?${params.toString()}${window.location.hash}`,
    );
  };
  const [comparePoseId, setComparePoseId] = useState<string | null>(null);
  const [reference, setReference] = useState<{ runId: string; ligand: string; input: ReferenceLigand | null } | null>(null);
  const referenceInput = reference?.runId === id && reference.ligand === ligand ? reference.input : null;
  const [peptide, setPeptide] = useState<{ runId: string; ligand: string; input: ReferenceLigand | null } | null>(null);
  const peptideInput = peptide?.runId === id && peptide.ligand === ligand ? peptide.input : null;
  const [showInducedBackbone, setShowInducedBackbone] = useState(true);
  const [contactCutoff, setContactCutoff] = useState<number>(4.0);
  const [selectedContactResidue, setSelectedContactResidue] = useState<
    string | null
  >(null);
  // Who is in front: the residue under the pointer in the view, the table or the map, and the residue that was picked. Each of the three
  // says it to the other two; the camera goes to a residue picked in the table or the map (`look`), and stays where it is for one picked in the view.
  const [hoverResidue, setHoverResidue] = useState<string | null>(null);
  const [look, setLook] = useState<{ residue: string; nonce: number } | null>(null);
  const stageHost = useStageHost();
  const stageOn = useRef(false);
  const [receptorText, setReceptorText] = useState<string | null>(null);
  const [rawPoseModel, setRawPoseModel] = useState<string | null>(null);
  const [poseText, setPoseText] = useState<string | null>(null);
  const [comparePoseModel, setComparePoseModel] = useState<string | null>(null);
  const [inducedComplexText, setInducedComplexText] = useState<string | null>(
    null,
  );
  const [structureLoading, setStructureLoading] = useState(false);

  const run = useQuery(runQuery(id));
  const mol = useQuery(resultQuery(id, ligand));
  const poses = useQuery(posesQuery(id, ligand));
  const resultsList = useQuery({ ...resultsQuery(id, {}), retry: false });
  const summary = useQuery({ ...resultSummaryQuery(id), retry: false });

  useBreadcrumb([
    { label: copy("ui.screens.title"), href: "/screens" },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy("ui.results_page.title"), href: `/screens/${id}/results` },
    { label: ligand },
  ]);

  const rankedLigands = useMemo(() => {
    const rows =
      (resultsList.data as { rows?: Array<{ ligand?: string }> } | undefined)
        ?.rows ?? [];
    return rows
      .map((r) => r.ligand)
      .filter(
        (name): name is string => typeof name === "string" && name.length > 0,
      );
  }, [resultsList.data]);

  const currentRankIdx = useMemo(
    () => rankedLigands.indexOf(ligand),
    [rankedLigands, ligand],
  );
  const prevLigand =
    currentRankIdx > 0 ? (rankedLigands[currentRankIdx - 1] ?? null) : null;
  const nextLigand =
    currentRankIdx >= 0 && currentRankIdx < rankedLigands.length - 1
      ? (rankedLigands[currentRankIdx + 1] ?? null)
      : null;

  const prevMolShortcut = useMemo(
    () =>
      prevLigand
        ? {
            id: "molecule.prev",
            keys: "k",
            description: "ui.keys.molecule_prev",
            scope: "ui.keys.scope.outside_text",
            handler: () =>
              void navigate({
                to: "/screens/$id/results/$ligand",
                params: { id, ligand: prevLigand },
              }),
          }
        : null,
    [prevLigand, navigate, id],
  );

  const nextMolShortcut = useMemo(
    () =>
      nextLigand
        ? {
            id: "molecule.next",
            keys: "j",
            description: "ui.keys.molecule_next",
            scope: "ui.keys.scope.outside_text",
            handler: () =>
              void navigate({
                to: "/screens/$id/results/$ligand",
                params: { id, ligand: nextLigand },
              }),
          }
        : null,
    [nextLigand, navigate, id],
  );

  usePageShortcut(prevMolShortcut);
  usePageShortcut(nextMolShortcut);

  const rawPoses = poses.data as
    | (typeof poses.data & {
        /** The first design of the list, one flat array; the real server sends `engines` (see poseList.ts). */
        poses?: Array<Omit<NormalizedPose, "engineIndex"> & { engineIndex?: number }>;
        receptor_url?: string;
        box?: {
          center: [number, number, number];
          size: [number, number, number];
        } | null;
        cross_engine_rmsd_A?: Record<string, FigureLike>;
        interaction_consensus?: {
          engines?: string[];
          cutoff_A?: number;
          conserved_residues?: number;
          residues?: Array<{
            residue: string;
            engines_count: number;
            total_engines: number;
            primary_interaction?: string;
            min_distance_A: number;
            by_engine: Record<
              string,
              { primary: string; kinds?: string[]; min_distance_A: number }
            >;
          }>;
          ifp_tanimoto?: Record<string, FigureLike>;
        } | null;
      })
    | undefined;
  const poseList: NormalizedPose[] = useMemo(
    () =>
      rawPoses?.poses?.map((p) => ({ ...p, engineIndex: p.engineIndex ?? p.rank })) ??
      normalizePoses(
        rawPoses?.engines as unknown as Record<string, EnginePoses> | undefined,
        (poseId) => `/api/runs/${encodeURIComponent(id)}/poses/${encodeURIComponent(poseId)}`,
      ),
    [rawPoses, id],
  );

  // How decisive rank 1 is: only AutoDock-GPU's run energies are read this way (one search, many starts, one scale). The distance to rank 1
  // is the symmetry-corrected one when the server measured it for every pose (the file-order distance reads a flipped symmetric group as a
  // different binding mode), and the page says which of the two it used.
  const landscape = useMemo(() => {
    const search = poseList.filter((p) => p.engine === "autodock-gpu");
    const symmetric = search.length > 0 && search.every((p) => typeof p.rmsd_symmetry_to_best?.value === "number");
    return poseLandscape(
      search.map((p) => ({ energy: p.score?.value ?? null, rmsdToBest: (symmetric ? p.rmsd_symmetry_to_best : p.rmsd_to_best)?.value ?? null })),
      symmetric ? "symmetry" : "file_order",
    );
  }, [poseList]);

  const defaultPoseId = Object.values(rawPoses?.engines ?? {}).find((engine) => engine.best_pose_id)?.best_pose_id;
  const effectivePose =
    poseList.find((p) => p.pose_id === selectedPoseId) ??
    poseList.find((p) => p.pose_id === defaultPoseId) ??
    poseList[0] ?? null;

  // The energy terms are those of the pose on show, like every other tab (F177). They are asked for once the poses are known, so the best pose is not read first for nothing.
  const energy = useQuery({
    ...energyQuery(id, ligand, effectivePose ? { poseId: effectivePose.pose_id, engine: effectivePose.engine } : undefined),
    enabled: !poses.isPending,
  });

  const comparePose = useMemo(
    () =>
      comparePoseId && comparePoseId !== effectivePose?.pose_id
        ? (poseList.find((p) => p.pose_id === comparePoseId) ?? null)
        : null,
    [poseList, comparePoseId, effectivePose?.pose_id],
  );

  // Which of the molecule's bonds the audit left free, frozen or cut, placed on this pose's atoms by the server (never copied by index).
  const metaUrl = effectivePose
    ? (effectivePose.url ?? `/api/runs/${encodeURIComponent(id)}/poses/${encodeURIComponent(effectivePose.pose_id)}`)
    : "";
  const poseMeta = useQuery({
    ...poseMetaQuery(id, effectivePose?.pose_id ?? "", metaUrl),
    enabled: Boolean(effectivePose),
    retry: false,
  });
  const poseContacts = useQuery({
    ...poseContactsQuery(id, ligand, effectivePose?.pose_id ?? "", contactCutoff),
    // The 3D view draws the contacts too, so the Pose tab asks for them as well.
    enabled: Boolean(effectivePose && (activeTab === "contacts" || activeTab === "pose")),
  });
  const measured = useMemo(
    () => effectivePose && poseContacts.data?.pose_id === effectivePose.pose_id
      ? selectedPoseContacts(poseContacts.data)
      : null,
    [effectivePose, poseContacts.data],
  );

  const contactPairs = useMemo(
    () => (effectivePose && poseContacts.data?.pose_id === effectivePose.pose_id ? contactPairsForViewer(poseContacts.data) : []),
    [effectivePose, poseContacts.data],
  );
  // The map of the pocket lays the pose on its plane and the residues round it where they are, from the same files the view draws.
  const poseFile = rawPoseModel ?? poseText;
  const geometry = useMemo(
    () => (activeTab === "contacts" && receptorText && poseFile && contactPairs.length > 0 ? pocketGeometry(poseFile, receptorText, contactPairs) : null),
    [activeTab, receptorText, poseFile, contactPairs],
  );
  // A pick is in front only while the pairs it was made among are there: under another cutoff it may have none.
  const pickedStillHere = selectedContactResidue !== null && contactPairs.some((p) => p.residue === selectedContactResidue);
  const spot = hoverResidue ?? (pickedStillHere ? selectedContactResidue : null);
  const poseOnShow = effectivePose?.pose_id ?? null;
  const viewerContacts = useMemo(
    () => (poseOnShow && contactPairs.length > 0 ? { pose: poseOnShow, pairs: contactPairs, spot } : null),
    [poseOnShow, contactPairs, spot],
  );
  // A residue that was in front when the rows it was in were replaced (another pose, another cutoff) is in front no longer, and
  // a residue picked among the contacts of one pose is not picked among those of another pose or another molecule.
  useEffect(() => setHoverResidue(null), [poseOnShow, contactCutoff]);
  useEffect(() => setSelectedContactResidue(null), [poseOnShow, ligand]);
  /** A residue picked (or put down again) in the view, the table or the map. */
  const pickResidue = (residue: string | null, where: "view" | "table" | "map") => {
    const next = residue && residue !== selectedContactResidue ? residue : null;
    setSelectedContactResidue(next);
    // The row under the pointer is a new one after a pick, and the old one never says that the pointer has left it.
    setHoverResidue(null);
    if (!next) return;
    if (where !== "view") setLook((was) => ({ residue: next, nonce: (was?.nonce ?? 0) + 1 }));
    const pairs = contactPairs.filter((p) => p.residue === next);
    if (pairs.length > 0) {
      announce(copy("ui.viewer.contact_spot", { residue: next, count: formatCount(pairs.length), distance: formatDecimal(Math.min(...pairs.map((p) => p.distance)), 2) }));
    }
  };

  const { roles: rolesInput, movedBonds } = poseRolesForViewer(
    poseMeta.isPending,
    poseMeta.data?.bond_roles ?? null,
  );
  // What the engine did with the plan on this pose, measured by the server (I11); nothing is said while it is still loading.
  const frozenCheck = effectivePose ? frozenCheckView(poseMeta.isPending, poseMeta.data?.frozen_check ?? null) : null;

  useEffect(() => {
    const recUrl =
      rawPoses?.receptor_url ?? `/api/runs/${encodeURIComponent(id)}/receptor`;
    const poseUrl =
      effectivePose?.url ??
      (effectivePose
        ? `/api/runs/${encodeURIComponent(id)}/poses/${encodeURIComponent(effectivePose.pose_id)}`
        : null);
    const cmpUrl =
      comparePose?.url ??
      (comparePose
        ? `/api/runs/${encodeURIComponent(id)}/poses/${encodeURIComponent(comparePose.pose_id)}`
        : null);
    // An induced-fit pose (Boltz-2, DynamicBind) is drawn from its complex: the protein the model predicted and the pose in ONE PDB, the
    // ligand as HETATM. The pose route serves SDF unless asked otherwise, and a PDB followed by an SDF is read as a PDB that has no ligand,
    // so the two texts are never joined (F216).
    const complexUrl = effectivePose && showInducedBackbone ? complexUrlOf(effectivePose) : null;
    let active = true;
    setStructureLoading(true);
    void Promise.all([
      fetchText(recUrl).catch(() => null),
      poseUrl ? fetchText(poseUrl).catch(() => null) : Promise.resolve(null),
      cmpUrl ? fetchText(cmpUrl).catch(() => null) : Promise.resolve(null),
      complexUrl ? fetchText(complexUrl).catch(() => null) : Promise.resolve(null),
    ])
      .then(([rec, pose, cmp, complex]) => {
        if (!active) return;
        setReceptorText(rec);
        const firstModel = pose ? (pose.split("$$$$")[0] ?? pose) : null;
        setRawPoseModel(firstModel);
        setPoseText(pose ? poseForViewer(pose) : null);
        setComparePoseModel(cmp ? (cmp.split("$$$$")[0] ?? cmp) : null);
        setInducedComplexText(complex);
      })
      .finally(() => {
        if (active) setStructureLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    id,
    rawPoses?.receptor_url,
    effectivePose,
    comparePose,
    showInducedBackbone,
  ]);

  const combinedPdbText = useMemo(() => {
    if (!receptorText && !poseText) return null;
    return [receptorText, poseText].filter(Boolean).join("\n");
  }, [receptorText, poseText]);

  const overlayStructure = rawPoseModel ?? poseText;
  const viewerPoses: ViewerPoseOverlay[] = [
    ...(receptorText && overlayStructure && effectivePose
      ? [
          {
            id: effectivePose.pose_id,
            label: copy("results.molecule.reference_rank", { rank: formatCount(effectivePose.rank) }),
            // The complex of an induced-fit pose, else the pose alone (its bond roles count the atoms of that SDF, not of the complex).
            structureText: inducedComplexText ?? overlayStructure,
            engine: effectivePose.engine,
            roles: inducedComplexText ? null : rolesInput,
          },
        ]
      : []),
    ...(receptorText && comparePose && comparePoseModel
      ? [
          {
            id: comparePose.pose_id,
            label: copy("results.molecule.reference_rank", { rank: formatCount(comparePose.rank) }),
            structureText: comparePoseModel,
            engine: comparePose.engine,
            tint: comparePose.engine === effectivePose?.engine ? "comparison" as const : undefined,
          },
        ]
      : []),
  ];
  if (receptorText && referenceInput) {
    viewerPoses.push({ id: "local-reference-ligand", label: referenceInput.name,
      structureText: referenceInput.model, tint: "reference" });
  }
  if (receptorText && peptideInput) {
    viewerPoses.push({ id: "local-reference-peptide", label: peptideInput.name,
      structureText: peptideInput.model, tint: "peptide" });
  }
  // The 3D view is rendered here, whichever tab shows it and whether or not the molecule's own numbers have come: it goes into the
  // host the tabs share (`StageSlot`), so going to another tab, or to the next molecule, does not make the view again.
  if (effectivePose || combinedPdbText) stageOn.current = true;
  const stage =
    stageOn.current && stageHost
      ? createPortal(
          <ViewerShell
            structureText={receptorText ?? rawPoseModel ?? combinedPdbText}
            box={rawPoses?.box ?? null}
            poses={viewerPoses.length > 0 ? viewerPoses : undefined}
            loading={structureLoading}
            movedBonds={effectivePose ? movedBonds : undefined}
            contacts={viewerContacts}
            onResidueHover={setHoverResidue}
            onResidueClick={(residue) => pickResidue(residue, "view")}
            look={look}
          />,
          stageHost,
        )
      : null;

  if (mol.isPending) {
    // The numbers of the molecule are not here yet, and the numbers of the one before it are not its: the page says so with a skeleton
    // and keeps the view, which has the same protein and takes the next molecule in when it has come.
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-molecule-detail={ligand}>
        <span className="sr-only">MOLECULE</span>
        {/* The view is the second child here as it is in the page itself: React keeps it, and its canvas, when the numbers come. */}
        {stage}
        <h1 className="page-title">{ligand}</h1>
        <Skeleton lines={6} label={copy("ui.state.loading")} />
        {stageOn.current ? <StageSlot host={stageHost} /> : null}
      </div>
    );
  }

  if (mol.error || !mol.data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6">
        <span className="sr-only">MOLECULE</span>
        <ErrorPanel
          error={asAppError(mol.error)}
          actions={
            <Button
              variant="primary"
              size="sm"
              onClick={() => void mol.refetch()}
            >
              {copy("ui.action.try_again")}
            </Button>
          }
        />
      </div>
    );
  }

  const data = mol.data as typeof mol.data & {
    stamp?: string | null;
    invalid?: "ENGINE_DISAGREES" | "FROZEN_MOVED" | "POSE_OUTSIDE_BOX" | null;
    heavy_atoms?: number | null;
    formal_charge?: number | null;
    protonation?: {
      parent?: string | null;
      label?: string | null;
      probability?: number | null;
      ph?: number | null;
    } | null;
    ligand_efficiency?: FigureLike | null;
    lle?: FigureLike | null;
    chemotype?: {
      cluster_id: number;
      cluster_size: number;
      is_rep: boolean;
      representative: string;
      similarity_to_rep?: number;
      protomer_count?: number;
      is_protomer_group?: boolean;
    } | null;
    medchem?: {
      heavy_atoms?: number;
      mw: number;
      logp: number;
      tpsa: number;
      hbd: number;
      hba: number;
      rotatable_bonds: number;
      aromatic_rings: number;
      fsp3: number;
      lipinski_passes: number;
      veber_ok: boolean;
      qed_estimate: number;
      qed_figure?: FigureLike | null;
      alerts?: Array<{ id: string; category: string }>;
    } | null;
    sar_neighbors?: Array<{
      ligand: string;
      rank?: number | null;
      tanimoto: number;
      score?: number | null;
      delta_score?: number | null;
      sali?: number | null;
      favorable_vs_current?: boolean | null;
      is_cliff?: boolean;
      engine?: string | null;
      score_figure?: FigureLike | null;
      delta_figure?: FigureLike | null;
    }>;
    scores?: Record<string, FigureLike>;
    explain?: Record<string, FigureProps["provenance"]>;
    energy_terms?: Array<{ term: string; value: FigureLike }>;
    contacts?: Array<{
      residue: string;
      atoms: string;
      distance_A: number;
      interaction?: string | null;
    }>;
  };
  // What each engine reported for this molecule (API_CONTRACT 8.11 `engines`), in the order the server lists them (the main engine first). The
  // first design of the document sent a `scores` map keyed by column instead; one that still does is read as it was.
  const engineCells = (data.engines ?? {}) as unknown as Record<string, EngineCell>;
  const engineIds = Object.keys(engineCells);
  const mainEngine = engineIds[0] ?? null;
  const legacyScores =
    data.scores && !Array.isArray(data.scores) && Object.keys(data.scores).length > 0
      ? (data.scores as Record<string, ScoreFigure>)
      : null;
  // Whether the score the efficiencies derive from was declared not valid: the document's own code, else the main engine's verdict.
  const mainCell = mainEngine ? engineCells[mainEngine] : undefined;
  const scoreInvalid: string | null = data.invalid ?? invalidOf(mainCell, mainCell?.score);
  const runNotices = run.data?.notices;

  const crossRmsdEntries = Object.entries(rawPoses?.cross_engine_rmsd_A ?? {});
  // Why the pose shown is the one the page opens on, in the server's own sentence (GN-RANK: GNINA lists its poses by CNN score, the page shows
  // the one with the best Vina score), and the engines that have such a sentence.
  const poseChoices = Object.entries((rawPoses?.engines ?? {}) as unknown as Record<string, EnginePoses>).flatMap(([engine, group]) =>
    typeof group.pose_choice?.text === "string" && group.pose_choice.text ? [[engine, group.pose_choice.text] as const] : [],
  );
  const choiceEngines = new Set(poseChoices.map(([engine]) => engine));
  const naTzColumn = hasNaTz(poseList);

  const poseTabContent = (
    <div className="space-y-4">
      {poses.isPending && !stageOn.current ? (
        <Skeleton lines={3} label={copy("results.molecule.pose_loading")} />
      ) : effectivePose || combinedPdbText || stageOn.current ? (
        <StageSlot host={stageHost} />
      ) : (
        <Banner kind="info" title={copy("results.molecule.pose_unavailable")} />
      )}
      {receptorText && effectivePose && (
        <div className="grid gap-3 lg:grid-cols-2" key={JSON.stringify([id, ligand])}>
          <ReferenceLigandOverlay reference={referenceInput}
            onChange={(input) => setReference({ runId: id, ligand, input })} />
          <ReferenceLigandOverlay kind="peptide" reference={peptideInput}
            onChange={(input) => setPeptide({ runId: id, ligand, input })} />
        </div>
      )}
      {frozenCheck ? <FrozenCheckLine view={frozenCheck} /> : null}
      <section className="space-y-3 panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-[600] text-ink">
            {copy("ui.molecule_page.poses")}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
            {crossRmsdEntries.map(([pair, fig]) => (
              <span
                key={pair}
                className="inline-flex items-center gap-1.5 rounded-2 border border-line bg-surface-2 px-2.5 py-1"
              >
                <span>
                  {copy("results.molecule.cross_engine_rmsd", {
                    pair: pair.replace(":", " · "),
                  })}
                </span>
                <Figure
                  figure={fig}
                  basis={fig.basis ?? `cross_rmsd:${pair}`}
                  kind="distance"
                />
              </span>
            ))}
            {effectivePose?.backbone_rmsd_A ? (
              <span className="inline-flex items-center gap-1.5 rounded-2 border border-line bg-surface-2 px-2.5 py-1">
                <span>{copy("results.molecule.backbone_rmsd")}</span>
                <Figure
                  figure={effectivePose.backbone_rmsd_A}
                  basis={
                    effectivePose.backbone_rmsd_A.basis ??
                    `bb_rmsd:${effectivePose.pose_id}`
                  }
                  kind="distance"
                />
              </span>
            ) : null}
            {effectivePose?.pocket_backbone_rmsd_A ? (
              <span className="inline-flex items-center gap-1.5 rounded-2 border border-line bg-surface-2 px-2.5 py-1">
                <span>{copy("results.molecule.pocket_rmsd")}</span>
                <Figure
                  figure={effectivePose.pocket_backbone_rmsd_A}
                  basis={
                    effectivePose.pocket_backbone_rmsd_A.basis ??
                    `pocket_rmsd:${effectivePose.pose_id}`
                  }
                  kind="distance"
                />
              </span>
            ) : null}
            {typeof effectivePose?.plddt_mean === "number" ? (
              <Tag tone="strong">
                {copy("results.molecule.plddt_mean", {
                  value: formatDecimal(effectivePose.plddt_mean, 1),
                })}
              </Tag>
            ) : null}
            {typeof effectivePose?.checks?.passed_count === "number" &&
            typeof effectivePose?.checks?.total_checks === "number" ? (
              <Tag tone={effectivePose.checks.passed ? "strong" : "neutral"}>
                {copy("results.molecule.geometry_checks", {
                  passed: formatCount(effectivePose.checks.passed_count),
                  total: formatCount(effectivePose.checks.total_checks),
                })}
              </Tag>
            ) : null}
            {effectivePose?.protein_url ? (
              <Button
                size="sm"
                variant={showInducedBackbone ? "primary" : "secondary"}
                onClick={() => setShowInducedBackbone((prev) => !prev)}
              >
                {copy("results.molecule.induced_backbone")}
              </Button>
            ) : null}
          </div>
        </div>
        {poses.isPending ? (
          <p role="status" className="text-sm text-ink-2">{copy("results.molecule.pose_loading")}</p>
        ) : poses.error ? (
          <ErrorPanel error={asAppError(poses.error)} actions={
            <Button size="sm" onClick={() => void poses.refetch()}>{copy("ui.action.try_again")}</Button>
          } />
        ) : poseList.length === 0 ? (
          <p className="text-sm text-ink-2">
            {copy("results.molecule.pose_unavailable")}
          </p>
        ) : (
          <>
          {landscape ? <PoseLandscape view={landscape} /> : null}
          {poseChoices.map(([engine, text]) => (
            <p key={engine} className="text-sm text-ink-2" data-pose-choice={engine}>
              {text}
            </p>
          ))}
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">
                {copy("ui.molecule_page.poses")}
              </caption>
              <thead>
                <tr className="border-b border-line-2 text-left legend">
                  <th scope="col" className="py-2 pr-3">
                    {copy("ui.molecule_page.col.pose_rank")}
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    {copy("ui.molecule_page.col.pose_engine")}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy("ui.molecule_page.col.pose_score")}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy("ui.molecule_page.col.pose_rmsd")}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy("ui.molecule_page.col.pose_cluster")}
                  </th>
                  {naTzColumn ? (
                    <th scope="col" className="py-2 pr-3">
                      {copy("results.molecule.col_na_tz")}
                    </th>
                  ) : null}
                  <th scope="col" className="py-2 text-right">
                    {copy("results.molecule.pose_select")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {poseList.map((p: NormalizedPose) => {
                  const isCurrent = effectivePose?.pose_id === p.pose_id;
                  const isComparing = comparePose?.pose_id === p.pose_id;
                  const sameEngine = poseList.filter((q) => q.engine === p.engine).length;
                  return (
                    <tr
                      key={p.pose_id}
                      className="border-b border-line last:border-0"
                      data-pose={p.pose_id}
                    >
                      <th
                        scope="row"
                        className="num py-2 pr-3 text-left font-[500]"
                      >
                        {formatCount(p.rank)}
                        {p.engineIndex !== p.rank ? (
                          <span className="block text-xs font-[400] text-ink-3" data-pose-number={p.engineIndex}>
                            {copy("results.molecule.pose_number", { n: formatCount(p.engineIndex) })}
                          </span>
                        ) : null}
                      </th>
                      <td className="py-2 pr-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <EngineChip engine={p.engine} full />
                          {p.is_best && sameEngine > 1 ? (
                            <span data-pose-tag="best">
                              <Tag tone="strong">
                                {choiceEngines.has(p.engine) ? copy("results.molecule.pose_best_vina") : copy("results.molecule.pose_best")}
                              </Tag>
                            </span>
                          ) : null}
                          {p.is_engine_top && choiceEngines.has(p.engine) ? (
                            <span data-pose-tag="engine_top">
                              <Tag>{copy("results.molecule.pose_engine_top", { engine: engineName(p.engine) })}</Tag>
                            </span>
                          ) : null}
                          {p.in_box === false ? (
                            <span data-pose-tag="outside_box">
                              <Tag>{copy("results.molecule.pose_outside_box")}</Tag>
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <Figure
                          figure={p.score}
                          basis={p.score.basis ?? `pose:${p.pose_id}`}
                        />
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <Figure
                          figure={p.rmsd_to_best}
                          basis={p.rmsd_to_best.basis ?? `rmsd:${p.pose_id}`}
                          kind="distance"
                        />
                      </td>
                      <td className="num py-2 pr-3 text-right text-ink-2">
                        {typeof p.cluster_size === "number"
                          ? formatCount(p.cluster_size)
                          : null}
                      </td>
                      {naTzColumn ? (
                        <td className="py-2 pr-3" data-pose-na-tz={p.na_tz ? (p.na_tz.captured ? "captured" : p.na_tz.near ? "near" : "far") : undefined}>
                          {p.na_tz ? (
                            typeof p.na_tz.min_distance_A === "number" ? (
                              <Tag tone={p.na_tz.captured ? "strong" : "neutral"}>
                                {p.na_tz.captured
                                  ? copy("results.molecule.na_tz_captured", { distance: formatDecimal(p.na_tz.min_distance_A, 2) })
                                  : p.na_tz.near
                                    ? copy("results.molecule.na_tz_near", { distance: formatDecimal(p.na_tz.min_distance_A, 2) })
                                    : copy("results.molecule.na_tz_far", { distance: formatDecimal(p.na_tz.min_distance_A, 2) })}
                              </Tag>
                            ) : null
                          ) : null}
                        </td>
                      ) : null}
                      <td className="py-2 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant={isCurrent ? "primary" : "secondary"}
                            onClick={() => selectPose(p.pose_id)}
                          >
                            {copy("results.molecule.pose_select")}
                          </Button>
                          {!isCurrent && poseList.length > 1 ? (
                            <Button
                              size="sm"
                              variant={isComparing ? "primary" : "ghost"}
                              onClick={() =>
                                setComparePoseId(isComparing ? null : p.pose_id)
                              }
                            >
                              {isComparing
                                ? copy("results.molecule.pose_comparing")
                                : copy("results.molecule.pose_compare")}
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>
    </div>
  );

  // The terms come from their own route on the real server (see energyTerms.ts); a document that carries them itself still wins.
  const energyTerms: Array<{ term: string; value: FigureLike }> =
    data.energy_terms && data.energy_terms.length > 0
      ? data.energy_terms
      : energyRowsOf(energy.data);
  const energyDoc = energy.data;
  const energyMaxAbs = Math.max(
    1,
    ...energyTerms.map((item) =>
      typeof item.value.value === "number" && Number.isFinite(item.value.value)
        ? Math.abs(item.value.value)
        : 0,
    ),
  );
  const energyWithout = energyDoc?.score_without_term?.value;
  const energyTabContent =
    energyTerms.length > 0 ? (
      <section className="space-y-3 panel p-5">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line-2 text-left legend">
              <th scope="col" className="py-2 pr-3">
                {copy("results.molecule.col_term")}
              </th>
              <th scope="col" className="py-2 text-right">
                {copy("results.molecule.col_value")}
              </th>
            </tr>
          </thead>
          <tbody>
            {energyTerms.map((item) => {
              const rawVal =
                typeof item.value.value === "number" &&
                Number.isFinite(item.value.value)
                  ? item.value.value
                  : null;
              const pct =
                rawVal !== null
                  ? Math.min(
                      100,
                      Math.round((Math.abs(rawVal) / energyMaxAbs) * 100),
                    )
                  : 0;
              return (
                <tr
                  key={item.term}
                  className="border-b border-line last:border-0"
                >
                  <th
                    scope="row"
                    className="py-2 pr-3 text-left font-[500] text-ink"
                  >
                    <div className="space-y-1">
                      <div>{item.term}</div>
                      {rawVal !== null && pct > 0 ? (
                        <div
                          className="h-1.5 w-36 overflow-hidden rounded-pill bg-inset"
                          aria-hidden="true"
                        >
                          <div
                            className={
                              rawVal <= 0
                                ? "h-full rounded-pill bg-ok"
                                : "h-full rounded-pill bg-warn"
                            }
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      ) : null}
                    </div>
                  </th>
                  <td className="py-2 text-right align-top">
                    <Figure
                      figure={item.value}
                      basis={item.value.basis ?? `energy:${item.term}`}
                      kind="energy"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {energyDoc?.torsional_breakdown?.text ? (
          <p className="text-sm text-ink-2" data-energy-torsional="">
            {copy("results.molecule.energy_torsional", { text: energyDoc.torsional_breakdown.text })}
            {typeof energyWithout === "number" && Number.isFinite(energyWithout)
              ? ` ${copy("results.molecule.energy_without_torsion", { value: formatDecimal(energyWithout, 2) })}`
              : ""}
          </p>
        ) : null}
        {typeof energyDoc?.run === "number" ? (
          <p className="text-xs text-ink-3">{copy("results.molecule.energy_source_run", { run: energyDoc.run })}</p>
        ) : energyDoc?.pose_id ? (
          <p className="text-xs text-ink-3">{copy("results.molecule.energy_source", { pose: energyDoc.pose_id })}</p>
        ) : null}
      </section>
    ) : energy.isPending ? (
      <Skeleton lines={3} label={copy("results.molecule.energy_loading")} />
    ) : (
      <Banner
        kind="info"
        title={copy("results.molecule.energy_unavailable", {
          reason: energyReasonOf(energyDoc) ?? copy("results.reason.no_breakdown"),
        })}
      />
    );

  const filteredContacts = effectivePose
    ? measured?.residues ?? []
    : (data.contacts ?? []).filter((c) => c.distance_A <= contactCutoff);
  const plif = rawPoses?.interaction_consensus ?? null;
  const plifEngines = plif?.engines ?? [];
  const plifResidues = plif?.residues ?? [];
  const plifTanimotoEntries = Object.entries(plif?.ifp_tanimoto ?? {});
  const conservedResidues = new Set(
    plifResidues.filter((r) => r.engines_count >= 2).map((r) => r.residue),
  );
  const activeContactResidue =
    selectedContactResidue &&
    filteredContacts.some((c) => c.residue === selectedContactResidue)
      ? selectedContactResidue
      : null;
  // A residue picked lists every pair of its atoms with the pose's, nearest first, where the server sent them; else the row it has.
  const picked = activeContactResidue
    ? effectivePose && poseContacts.data?.pose_id === effectivePose.pose_id
      ? residuePairs(poseContacts.data, activeContactResidue)
      : []
    : [];
  const displayedContacts = activeContactResidue
    ? picked.length > 0
      ? picked
      : filteredContacts.filter((c) => c.residue === activeContactResidue)
    : filteredContacts;
  // A row is the pair of atoms it shows: a pick that narrows the table to one residue keeps that residue's first row, and with it the focus.
  const rowKeys = new Map<(typeof displayedContacts)[number], string>();
  const rowsSeen = new Map<string, number>();
  for (const c of displayedContacts) {
    const base = `${c.residue}|${c.atoms}`;
    const again = rowsSeen.get(base) ?? 0;
    rowsSeen.set(base, again + 1);
    rowKeys.set(c, again === 0 ? base : `${base}#${again}`);
  }
  // The view, the map and the table are one investigation when there is a pose to look at: the view stands beside them.
  const together = Boolean(effectivePose && stageOn.current);
  const contactsTabContent = (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex-1">
          <Banner
            kind="info"
            title={copy("results.molecule.contacts_honesty", { cutoff: formatDecimal(contactCutoff, 1) })}
          />
        </div>
        {effectivePose || data.contacts?.length ? (
          <div className="flex items-center gap-1.5 text-xs text-ink-2">
            <span>{copy("results.molecule.cutoff_label")}</span>
            {CONTACT_CUTOFFS.map((opt) => (
              <Button
                key={opt}
                size="sm"
                variant={contactCutoff === opt ? "primary" : "secondary"}
                onClick={() => setContactCutoff(opt)}
              >
                {`${formatDecimal(opt, 1)} Å`}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {effectivePose ? (
        <h2 className="text-md font-[600] text-ink">{copy("results.molecule.contacts_for_pose", { rank: effectivePose.rank })}</h2>
      ) : null}
      <div className={together ? "grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-start" : "space-y-4"}>
        {together ? (
          <div className="min-w-0 lg:sticky lg:top-4">
            <StageSlot host={stageHost} />
          </div>
        ) : null}
        <div className="min-w-0 space-y-4">
          {measured?.zinc.length ? (
            <section className="panel space-y-2 p-5" data-zinc-donors="">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-[600] text-ink">{copy("results.molecule.zinc_distances")}</h3>
                <Tag>{copy("results.molecule.zinc_donor_label")}</Tag>
              </div>
              <dl className="space-y-2 text-sm">
                {measured.zinc.map(({ site, atoms }) => (
                  <div key={site} className="flex flex-wrap items-baseline gap-2">
                    <dt className="mono text-ink">{site}</dt>
                    <dd className="num text-ink-2">{atoms.map(({ label, distance }) => label + " " + formatDecimal(distance, 2) + " Å").join(" · ")}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          {measured?.zincNonDonors.length ? (
            <section className="panel border-l-4 border-l-danger space-y-2 p-5" data-zinc-non-donors="">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-[600] text-ink">{copy("results.molecule.zinc_non_donor_title")}</h3>
                <Tag tone="strong">{copy("results.molecule.zinc_non_donor_label")}</Tag>
              </div>
              <p className="text-xs text-ink-2">{copy("results.molecule.zinc_non_donor_note")}</p>
              <dl className="space-y-2 text-sm">
                {measured.zincNonDonors.map(({ site, atoms }) => (
                  <div key={site} className="flex flex-wrap items-baseline gap-2">
                    <dt className="mono text-ink">{site}</dt>
                    <dd className="num font-[500] text-ink">
                      {atoms.map(({ label, distance }) => `${label} ${formatDecimal(distance, 2)} Å`).join(" · ")}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          {filteredContacts.length > 0 ? (
            <PocketDiagram2D
              ligandName={data.ligand}
              geometry={geometry}
              contacts={filteredContacts}
              conservedResidues={conservedResidues}
              selectedResidue={activeContactResidue}
              onSelectResidue={(residue) => pickResidue(residue, "map")}
              previewResidue={hoverResidue}
              onPreviewResidue={setHoverResidue}
            />
          ) : null}
          {effectivePose && poseContacts.isPending ? (
            <Skeleton lines={3} label={copy("ui.state.loading")} />
          ) : effectivePose && poseContacts.error ? (
            <ErrorPanel error={asAppError(poseContacts.error)} />
          ) : displayedContacts.length > 0 ? (
            <section className="panel p-5">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-line-2 text-left legend">
                    <th scope="col" className="py-2 pr-3">
                      {copy("results.molecule.col_residue")}
                    </th>
                    <th scope="col" className="py-2 pr-3">
                      {copy("results.molecule.col_atom")}
                    </th>
                    <th scope="col" className="py-2 pr-3">
                      {copy("results.molecule.col_interaction")}
                    </th>
                    <th scope="col" className="py-2 text-right">
                      {copy("results.molecule.col_distance")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {displayedContacts.map((c) => {
                    const inter = describeInteraction(c.interaction);
                    return (
                      <tr
                        key={rowKeys.get(c)}
                        className="border-b border-line last:border-0 data-[spot]:bg-hover"
                        data-contact-row={c.residue}
                        data-spot={spot === c.residue ? "" : undefined}
                        onPointerEnter={() => setHoverResidue(c.residue)}
                        onPointerLeave={() => setHoverResidue(null)}
                      >
                        <th
                          scope="row"
                          className="mono py-2 pr-3 text-left font-[500] text-ink"
                        >
                          <button
                            type="button"
                            className="-mx-1 rounded-1 px-1 text-left underline-offset-2 hover:underline"
                            aria-pressed={activeContactResidue === c.residue}
                            onClick={() => pickResidue(c.residue, "table")}
                            onFocus={() => setHoverResidue(c.residue)}
                            onBlur={() => setHoverResidue(null)}
                          >
                            {c.residue}
                          </button>
                        </th>
                        <td className="mono py-2 pr-3 text-ink-2">{c.atoms}</td>
                        <td className="py-2 pr-3">
                          <Tag tone={inter.tone}>{inter.label}</Tag>
                        </td>
                        <td className="num py-2 text-right text-ink-2">
                          {formatDecimal(c.distance_A, 2)} Å
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          ) : (
            <p className="panel p-5 text-sm text-ink-2">
              {copy("results.molecule.contacts_unavailable")}
            </p>
          )}
        </div>
      </div>
      {plifResidues.length > 0 && plifEngines.length > 1 ? (
        <section
          className="space-y-3 panel p-5"
          data-plif-matrix=""
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-[600] text-ink">
                {copy("results.molecule.plif_title")}
              </h2>
              <p className="text-xs text-ink-3">
                {copy("results.molecule.plif_subtitle")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
              {typeof plif?.conserved_residues === "number" ? (
                <Tag tone="strong">
                  {copy("results.molecule.plif_conserved", {
                    count: formatCount(plif.conserved_residues),
                  })}
                </Tag>
              ) : null}
              {plifTanimotoEntries.map(([pair, fig]) => (
                <span
                  key={pair}
                  className="inline-flex items-center gap-1.5 rounded-2 border border-line bg-surface-2 px-2.5 py-1"
                >
                  <span>
                    {copy("results.molecule.plif_tanimoto", {
                      pair: pair.replace(":", " · "),
                    })}
                  </span>
                  <Figure
                    figure={fig}
                    basis={fig.basis ?? `plif_tanimoto:${pair}`}
                    kind="decimal"
                  />
                </span>
              ))}
            </div>
          </div>
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-line-2 text-left legend">
                  <th scope="col" className="py-2 pr-3">
                    {copy("results.molecule.col_residue")}
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    {copy("results.molecule.plif_col_support")}
                  </th>
                  {plifEngines.map((engId) => (
                    <th key={engId} scope="col" className="py-2 pr-3">
                      <EngineChip engine={engId} />
                    </th>
                  ))}
                  <th scope="col" className="py-2 text-right">
                    {copy("results.molecule.col_distance")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {plifResidues.map((resRow) => {
                  const isFullConsensus =
                    resRow.engines_count === resRow.total_engines;
                  return (
                    <tr
                      key={resRow.residue}
                      className="border-b border-line last:border-0"
                      data-plif-residue={resRow.residue}
                    >
                      <th
                        scope="row"
                        className="mono py-2 pr-3 text-left font-[500] text-ink"
                      >
                        {resRow.residue}
                      </th>
                      <td className="py-2 pr-3">
                        <Tag tone={isFullConsensus ? "strong" : "neutral"}>
                          {`${formatCount(resRow.engines_count)}/${formatCount(resRow.total_engines)}`}
                        </Tag>
                      </td>
                      {plifEngines.map((engId) => {
                        const cell = resRow.by_engine[engId];
                        if (!cell) {
                          return (
                            <td
                              key={engId}
                              className="py-2 pr-3 text-xs text-ink-3"
                            >
                              {copy("results.molecule.plif_none")}
                            </td>
                          );
                        }
                        const inter = describeInteraction(cell.primary);
                        return (
                          <td key={engId} className="py-2 pr-3">
                            <span className="inline-flex items-center gap-1.5">
                              <Tag tone={inter.tone}>{inter.label}</Tag>
                              <span className="num text-xs text-ink-3">{`${formatDecimal(cell.min_distance_A, 2)} Å`}</span>
                            </span>
                          </td>
                        );
                      })}
                      <td className="num py-2 text-right text-ink-2">{`${formatDecimal(resRow.min_distance_A, 2)} Å`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );

  const mc = data.medchem ?? null;
  const sarRows = data.sar_neighbors ?? [];
  const motifAlerts = mc?.alerts ?? [];
  const medchemProps: Array<{ key: string; label: string; value: string }> = mc
    ? [
        {
          key: "mw",
          label: copy("results.molecule.prop_mw"),
          value: formatDecimal(mc.mw, 2),
        },
        {
          key: "logp",
          label: copy("results.molecule.prop_logp"),
          value: formatDecimal(mc.logp, 2),
        },
        {
          key: "tpsa",
          label: copy("results.molecule.prop_tpsa"),
          value: formatDecimal(mc.tpsa, 1),
        },
        {
          key: "hbd",
          label: copy("results.molecule.prop_hbd"),
          value: formatCount(mc.hbd),
        },
        {
          key: "hba",
          label: copy("results.molecule.prop_hba"),
          value: formatCount(mc.hba),
        },
        {
          key: "rotb",
          label: copy("results.molecule.prop_rotb"),
          value: formatCount(mc.rotatable_bonds),
        },
        {
          key: "arom",
          label: copy("results.molecule.prop_arom"),
          value: formatCount(mc.aromatic_rings),
        },
        {
          key: "fsp3",
          label: copy("results.molecule.prop_fsp3"),
          value: formatDecimal(mc.fsp3, 2),
        },
      ]
    : [];

  const medchemTabContent = mc ? (
    <div className="space-y-4" data-medchem-panel="">
      <section
        className="space-y-4 panel p-5"
        data-medchem-props=""
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-[600] text-ink">
              {copy("results.molecule.medchem_title")}
            </h2>
            <p className="text-xs text-ink-3">
              {copy("results.molecule.medchem_subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone={mc.lipinski_passes >= 3 ? "strong" : "neutral"}>
              {copy("results.molecule.lipinski_badge", {
                passed: formatCount(mc.lipinski_passes),
              })}
            </Tag>
            <Tag tone={mc.veber_ok ? "strong" : "neutral"}>
              {mc.veber_ok
                ? copy("results.molecule.veber_ok")
                : copy("results.molecule.veber_outside")}
            </Tag>
          </div>
        </div>
        <dl className="grid gap-3 sm:grid-cols-4">
          {medchemProps.map((prop) => (
            <div
              key={prop.key}
              className="rounded-2 border border-line bg-surface-2 p-3"
              data-medchem-prop={prop.key}
            >
              <dt className="text-xs text-ink-3">{prop.label}</dt>
              <dd className="num mt-1 text-base font-[600] text-ink">
                {prop.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section
        className="space-y-3 panel p-5"
        data-medchem-motifs=""
      >
        <h2 className="text-base font-[600] text-ink">
          {copy("results.molecule.motifs_title")}
        </h2>
        <Banner kind="info" title={copy("results.molecule.motifs_honesty")} />
        {motifAlerts.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {motifAlerts.map((alertItem) => (
              <Tag key={alertItem.id} tone="neutral">
                {describeStructuralMotif(alertItem.id)}
              </Tag>
            ))}
          </div>
        ) : (
          <p className="text-sm text-ink-2">
            {copy("results.molecule.motifs_none")}
          </p>
        )}
      </section>

      <section
        className="space-y-3 panel p-5"
        data-sar-neighbors=""
      >
        <div>
          <h2 className="text-base font-[600] text-ink">
            {copy("results.molecule.sar_title")}
          </h2>
          <p className="text-xs text-ink-3">
            {copy("results.molecule.sar_subtitle")}
          </p>
        </div>
        {sarRows.length > 0 ? (
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-line-2 text-left legend">
                  <th scope="col" className="py-2 pr-3">
                    {copy("results.molecule.sar_col_analog")}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy("results.molecule.sar_col_tanimoto")}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy("results.molecule.sar_col_score")}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    {copy("results.molecule.sar_col_delta")}
                  </th>
                  <th scope="col" className="py-2 text-right">
                    {copy("results.molecule.sar_col_sali")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sarRows.map((nb) => (
                  <tr
                    key={nb.ligand}
                    className="border-b border-line last:border-0"
                    data-sar-analog={nb.ligand}
                  >
                    <th scope="row" className="py-2 pr-3 text-left font-[500]">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to="/screens/$id/results/$ligand"
                          params={{ id, ligand: nb.ligand }}
                          className="inline-flex min-h-6 min-w-6 items-center font-[500] text-accent underline-offset-2 hover:underline"
                        >
                          {nb.ligand}
                        </Link>
                        {typeof nb.rank === "number" ? (
                          <span className="num text-xs text-ink-3">{`#${formatCount(nb.rank)}`}</span>
                        ) : null}
                        {nb.is_cliff ? (
                          <Tag tone="strong">
                            {copy("results.molecule.sar_cliff_badge")}
                          </Tag>
                        ) : null}
                      </div>
                    </th>
                    <td className="num py-2 pr-3 text-right text-ink-2">
                      {formatDecimal(nb.tanimoto, 2)}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {nb.score_figure ? (
                        <Figure
                          figure={nb.score_figure}
                          basis={
                            nb.score_figure.basis ?? `sar_score:${nb.ligand}`
                          }
                        />
                      ) : (
                        <span className="text-xs text-ink-3">
                          {copy("results.molecule.plif_none")}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {nb.delta_figure ? (
                        <Figure
                          figure={nb.delta_figure}
                          basis={
                            nb.delta_figure.basis ?? `sar_delta:${nb.ligand}`
                          }
                        />
                      ) : (
                        <span className="text-xs text-ink-3">
                          {copy("results.molecule.plif_none")}
                        </span>
                      )}
                    </td>
                    <td className="num py-2 text-right font-[500] text-ink">
                      {typeof nb.sali === "number"
                        ? formatDecimal(nb.sali, 2)
                        : copy("results.molecule.plif_none")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-ink-2">
            {copy("results.molecule.sar_empty")}
          </p>
        )}
      </section>
    </div>
  ) : (
    <p className="text-sm text-ink-2">{copy("ui.state.no_data")}</p>
  );

  // The flags of this molecule as the server lists them: the audit's codes and, for a top pose held by a TZ pseudo-atom, ADG-NA-TZ-CAPTURE.
  const flags: string[] = Array.isArray(data.flags) ? (data.flags as unknown[]).filter((f): f is string => typeof f === "string") : [];
  const formatCharge = (q: number) => (q > 0 ? `+${q}` : q < 0 ? `−${Math.abs(q)}` : "0");
  const isChargedProtomer = typeof data.formal_charge === "number" && data.formal_charge !== 0;

  const summaryDoc = summary.data as
    | {
        hit_gated?: boolean;
        hit_names?: string[];
        hit_gate?: { gated?: boolean; reason?: string | null; auc?: number | null; auc_threshold?: number | null } | null;
        found?: {
          hit_gated?: boolean;
          hit_names?: string[];
          hit_gate?: { gated?: boolean; reason?: string | null; auc?: number | null; auc_threshold?: number | null } | null;
        };
      }
    | undefined;
  const rawMol = data as typeof data & {
    is_hit?: boolean;
    hit_gated?: boolean;
    hit_gate?: { gated?: boolean; reason?: string | null; auc?: number | null; auc_threshold?: number | null } | null;
    engines?: Record<string, {
      receptor_mode?: string | null;
      cofactors_excluded?: boolean | null;
      excluded_cofactors?: string[] | null;
      waters_excluded?: boolean | null;
    }>;
  };
  const hitGate = rawMol.hit_gate ?? summaryDoc?.found?.hit_gate ?? summaryDoc?.hit_gate ?? null;
  const isHitGated = Boolean(
    rawMol.hit_gated ?? summaryDoc?.found?.hit_gated ?? summaryDoc?.hit_gated ?? hitGate?.gated,
  );
  const hitNames = summaryDoc?.found?.hit_names ?? summaryDoc?.hit_names ?? [];
  const isHit = !isHitGated && !data.control && Boolean(rawMol.is_hit ?? hitNames.includes(data.ligand));

  const cofactorExcludedEngines = (() => {
    const map = new Map<string, { cofactors: string[]; excluded: boolean }>();
    for (const [eng, cell] of Object.entries(rawMol.engines ?? {})) {
      if (cell?.cofactors_excluded || cell?.waters_excluded || (cell?.receptor_mode && cell.receptor_mode !== "holo" && cell.receptor_mode !== "not_used")) {
        map.set(eng, {
          cofactors: Array.isArray(cell.excluded_cofactors) ? cell.excluded_cofactors : [],
          excluded: Boolean(cell.cofactors_excluded || cell.waters_excluded),
        });
      }
    }
    for (const [eng, engPoses] of Object.entries(rawPoses?.engines ?? {})) {
      const ext = engPoses as typeof engPoses & {
        cofactors_excluded?: boolean | null;
        excluded_cofactors?: string[] | null;
        waters_excluded?: boolean | null;
        receptor_mode?: string | null;
      };
      if (ext?.cofactors_excluded || ext?.waters_excluded || (ext?.receptor_mode && ext.receptor_mode !== "holo" && ext.receptor_mode !== "not_used")) {
        const prev = map.get(eng);
        map.set(eng, {
          cofactors: Array.isArray(ext.excluded_cofactors) ? ext.excluded_cofactors : (prev?.cofactors ?? []),
          excluded: Boolean(ext?.cofactors_excluded || ext?.waters_excluded || prev?.excluded),
        });
      }
    }
    return [...map.entries()];
  })();

  const pairedClashEngines = (() => {
    const clashes: Array<{ engine: string; checks: string[] }> = [];
    for (const [eng, engPoses] of Object.entries(rawPoses?.engines ?? {})) {
      const ext = engPoses as typeof engPoses & { checks_frame?: string; frame?: string };
      const enginePaired = ext.checks_frame === "paired_receptor" || ext.frame === "paired_receptor";
      const failed = new Set<string>();
      for (const p of engPoses.poses ?? []) {
        const extPose = p as typeof p & {
          checks_frame?: string | null;
          checks?: PoseChecksSummary | null;
        };
        const posePaired = extPose.checks_frame === "paired_receptor" || enginePaired;
        if (!posePaired) continue;
        const chk = extPose.checks;
        if (!chk) continue;
        const poseFailed: string[] = [];
        if (chk.intermolecular_clash_free === false) poseFailed.push("intermolecular_clash");
        if (chk.intramolecular_clash_free === false) poseFailed.push("intramolecular_clash");
        if (chk.bond_lengths_ok === false) poseFailed.push("bond_lengths");
        if (chk.in_box === false) poseFailed.push("in_box");
        if (chk.plausible === false) {
          for (const f of chk.failed_checks ?? []) poseFailed.push(f);
        }
        if (chk.passed === false && poseFailed.length === 0) {
          poseFailed.push("geometry_checks");
        }
        for (const f of poseFailed) failed.add(f);
      }
      if (failed.size > 0) clashes.push({ engine: eng, checks: [...failed] });
    }
    return clashes;
  })();

  return (
    <div
      className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6"
      data-molecule-detail={data.ligand}
    >
      <span className="sr-only">MOLECULE</span>
      {stage}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{data.ligand}</h1>
          {isHit ? (
            <span data-hit-badge="">
              <Tag tone="strong">{copy("results.grid.hit_badge")}</Tag>
            </span>
          ) : null}
          {currentRankIdx >= 0 ? (
            <Tag>
              {copy("results.molecule.rank_of", {
                rank: formatCount(currentRankIdx + 1),
                total: formatCount(rankedLigands.length),
              })}
            </Tag>
          ) : null}
          {data.control ? (
            <Tag tone="strong">
              {copy("ui.results_page.control", { kind: controlKindWord(data.control) })}
            </Tag>
          ) : null}
          {data.stamp === "rigid_body" || data.flex?.mode === "rigid" ? (
            <RigidStamp />
          ) : null}
          {typeof data.heavy_atoms === "number" ? (
            <Tag>
              {copy("results.molecule.heavy_atoms_badge", {
                count: formatCount(data.heavy_atoms),
              })}
            </Tag>
          ) : null}
          {typeof data.formal_charge === "number" ? (
            <span data-molecule-charge={String(data.formal_charge)}>
              <Tag tone={isChargedProtomer ? "strong" : "neutral"}>
                {copy("results.molecule.charge_badge", {
                  charge: formatCharge(data.formal_charge),
                })}
              </Tag>
            </span>
          ) : null}
          {data.protonation?.label ? (
            <Tag>
              {copy("results.molecule.protonation_badge", {
                label: data.protonation.label,
              })}
            </Tag>
          ) : null}
          {data.chemotype ? (
            <Tag
              tone={
                data.chemotype.is_rep && data.chemotype.cluster_size > 1
                  ? "strong"
                  : "neutral"
              }
            >
              {data.chemotype.is_rep
                ? data.chemotype.is_protomer_group
                  ? copy("results.molecule.chemotype_protomer_rep_badge", {
                      id: formatCount(data.chemotype.cluster_id),
                      size: formatCount(data.chemotype.cluster_size),
                    })
                  : copy("results.molecule.chemotype_rep_badge", {
                      id: formatCount(data.chemotype.cluster_id),
                      size: formatCount(data.chemotype.cluster_size),
                    })
                : copy("results.molecule.chemotype_member_badge", {
                    id: formatCount(data.chemotype.cluster_id),
                    rep: data.chemotype.representative,
                  })}
            </Tag>
          ) : null}
          {flags.map((code) => (
            <span key={code} data-molecule-flag={code}>
              <FlagTag
                code={code}
                ligand={data.ligand}
                naTz={naTzOfEngines(engineCells)}
                tone={code === NA_TZ_CAPTURE || code === "ENGINE_DISAGREES" || code === "FROZEN_MOVED" ? "strong" : "neutral"}
              />
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {currentRankIdx >= 0 ? (
            <>
              <Button
                size="sm"
                disabledReason={
                  prevLigand ? undefined : copy("results.molecule.at_first")
                }
                onClick={() => {
                  if (prevLigand)
                    void navigate({
                      to: "/screens/$id/results/$ligand",
                      params: { id, ligand: prevLigand },
                    });
                }}
              >
                {copy("results.molecule.prev")}
              </Button>
              <Button
                size="sm"
                disabledReason={
                  nextLigand ? undefined : copy("results.molecule.at_last")
                }
                onClick={() => {
                  if (nextLigand)
                    void navigate({
                      to: "/screens/$id/results/$ligand",
                      params: { id, ligand: nextLigand },
                    });
                }}
              >
                {copy("results.molecule.next")}
              </Button>
            </>
          ) : null}
          {effectivePose ? (
            <Link
              to="/screens/$id/rescore"
              params={{ id }}
              search={{ ligand: data.ligand, engine: effectivePose.engine, pose: effectivePose.engineIndex }}
              className="no-underline"
            >
              <Button size="sm" variant="secondary">{copy("ui.rescore_page.open_btn")}</Button>
            </Link>
          ) : null}
          <Link
            to="/screens/$id/results"
            params={{ id }}
            className="no-underline"
          >
            <Button size="sm">{copy("ui.molecule_page.back")}</Button>
          </Link>
        </div>
      </div>

      {isHitGated ? (
        <div data-testid="hit-gated-banner" data-hit-gated="true">
          <Banner kind="heads_up" title={copy("results.grid.hit_gated_title")}>
            {hitGate?.reason ?? null}
          </Banner>
        </div>
      ) : null}

      {cofactorExcludedEngines.length > 0 ? (
        <div data-molecule-cofactor-warning="">
          <Banner kind="heads_up" title={copy("results.molecule.cofactor_banner_title")}>
            {copy("results.molecule.cofactor_banner_body", {
              engines: cofactorExcludedEngines.map(([eng]) => engineName(eng)).join(", "),
              cofactors:
                [...new Set(cofactorExcludedEngines.flatMap(([, info]) => info.cofactors))].join(", ") ||
                (cofactorExcludedEngines.some(([, info]) => info.excluded)
                  ? copy("results.molecule.cofactor_waters_detail")
                  : copy("results.molecule.cofactor_apo_detail")),
            })}
          </Banner>
        </div>
      ) : null}

      {pairedClashEngines.length > 0 ? (
        <div data-molecule-paired-clash-warning="">
          <Banner kind="failure" title={copy("results.molecule.paired_clash_banner_title")}>
            {copy("results.molecule.paired_clash_banner_body", {
              engines: pairedClashEngines.map((e) => engineName(e.engine)).join(", "),
              checks: [...new Set(pairedClashEngines.flatMap((e) => e.checks))].join(", "),
            })}
          </Banner>
        </div>
      ) : null}

      <section className="space-y-4 panel p-5" data-molecule-scores="">
        <h2 className="text-base font-[600] text-ink">
          {copy("ui.molecule_page.scores")}
        </h2>
        {legacyScores ? (
          <dl className="grid gap-4 sm:grid-cols-3">
            {legacyScoreCards(legacyScores, data.explain, scoreInvalid).map((card) => (
              <ScoreCardView key={card.id} card={card} runId={id} ligand={data.ligand} showEngine />
            ))}
          </dl>
        ) : (
          engineIds.map((engine) => (
            <EngineScores
              key={engine}
              runId={id}
              ligand={data.ligand}
              engine={engine}
              cell={engineCells[engine] ?? {}}
              runNotices={runNotices}
            />
          ))
        )}
        {data.ligand_efficiency || data.lle || mc?.qed_figure ? (
        <dl className="grid gap-4 sm:grid-cols-3">
          {data.ligand_efficiency ? (
            <div
              className="flex flex-col justify-between space-y-2 rounded-2 border border-line bg-surface-2 p-3.5"
              data-metric="ligand_efficiency"
            >
              <dt className="flex items-center gap-2 text-xs font-[600] text-ink">
                <span>{copy("results.molecule.le_label")}</span>
                {isChargedProtomer ? (
                  <Tag>{copy("results.molecule.charged_metric_tag")}</Tag>
                ) : null}
              </dt>
              <dd className="space-y-1">
                <div className="text-base font-[600]">
                  <Figure
                    figure={data.ligand_efficiency}
                    basis={data.ligand_efficiency.basis ?? `le:${data.ligand}`}
                    kind="decimal"
                    invalid={scoreInvalid}
                    explain={mainEngine ? () => fetchExplain(id, data.ligand, `${mainEngine}.ligand_efficiency`) : undefined}
                  />
                </div>
                <p className="text-xs text-ink-3">
                  {copy("results.molecule.le_hint")}
                </p>
                {isChargedProtomer && typeof data.formal_charge === "number" ? (
                  <p className="text-xs text-ink-2" data-charged-le-caution="">
                    {copy("results.molecule.le_charged_caution", {
                      charge: formatCharge(data.formal_charge),
                    })}
                  </p>
                ) : null}
              </dd>
            </div>
          ) : null}
          {data.lle ? (
            <div
              className="flex flex-col justify-between space-y-2 rounded-2 border border-line bg-surface-2 p-3.5"
              data-metric="lle"
            >
              <dt className="flex items-center gap-2 text-xs font-[600] text-ink">
                <span>{copy("results.molecule.lle_label")}</span>
                {isChargedProtomer ? (
                  <Tag>{copy("results.molecule.charged_metric_tag")}</Tag>
                ) : null}
              </dt>
              <dd className="space-y-1">
                <div className="text-base font-[600]">
                  <Figure
                    figure={data.lle}
                    basis={data.lle.basis ?? `lle:${data.ligand}`}
                    kind="decimal"
                    invalid={scoreInvalid}
                    explain={mainEngine ? () => fetchExplain(id, data.ligand, `${mainEngine}.lle`) : undefined}
                  />
                </div>
                <p className="text-xs text-ink-3">
                  {copy("results.molecule.lle_hint")}
                </p>
                {isChargedProtomer && typeof data.formal_charge === "number" ? (
                  <p className="text-xs text-ink-2" data-charged-lle-caution="">
                    {copy("results.molecule.lle_charged_caution", {
                      charge: formatCharge(data.formal_charge),
                    })}
                  </p>
                ) : null}
              </dd>
            </div>
          ) : null}
          {mc?.qed_figure ? (
            <div
              className="flex flex-col justify-between space-y-2 rounded-2 border border-line bg-surface-2 p-3.5"
              data-metric="qed_estimate"
            >
              <dt className="flex items-center gap-2 text-xs font-[600] text-ink">
                <span>{copy("results.molecule.qed_label")}</span>
              </dt>
              <dd className="space-y-1">
                <div className="text-base font-[600]">
                  <Figure
                    figure={mc.qed_figure}
                    basis={mc.qed_figure.basis ?? `qed:${data.ligand}`}
                    kind="decimal"
                    decimals={2}
                  />
                </div>
                <p className="text-xs text-ink-3">
                  {copy("results.molecule.qed_hint")}
                </p>
              </dd>
            </div>
          ) : null}
        </dl>
        ) : null}
      </section>

      <Tabs
        label={copy("ui.molecule_page.title")}
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          {
            value: "pose",
            label: copy("results.molecule.tab_pose"),
            content: poseTabContent,
          },
          {
            value: "checks",
            label: copy("results.validity.tab"),
            content: (
              <ValidityPanel
                id={id}
                ligand={ligand}
                selectedPoseId={effectivePose?.pose_id}
              />
            ),
          },
          {
            value: "energy",
            label: copy("results.molecule.tab_energy"),
            content: energyTabContent,
          },
          {
            value: "contacts",
            label: copy("results.molecule.tab_contacts"),
            content: contactsTabContent,
          },
          {
            value: "medchem",
            label: copy("results.molecule.tab_medchem"),
            content: medchemTabContent,
          },
          {
            value: "flex",
            label: copy("results.molecule.tab_flex"),
            content: <FlexTab id={id} ligand={ligand} />,
          },
        ]}
      />
    </div>
  );
}
