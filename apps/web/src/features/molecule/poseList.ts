// The saved poses of one molecule as the molecule page reads them (API_CONTRACT 9.1). The server lists them per engine, each with the
// engine's own number (AutoDock-GPU: the LGA run; GNINA and the predictors: the place in the engine's file); the table shows them in an
// order of its own, and everything that must name a pose to the server (a rescoring, the checks) counts by the engine's number.
import type { FigureProps } from "../../shared/ui";

export type FigureLike = FigureProps["figure"];

export interface PoseChecksSummary {
  passed?: boolean;
  passed_count?: number;
  total_checks?: number;
  bond_lengths_ok?: boolean;
  intramolecular_clash_free?: boolean;
  intramolecular_clashes?: number;
  min_intra_distance_A?: number | null;
  intermolecular_clash_free?: boolean | null;
  intermolecular_clashes?: number;
  min_inter_distance_A?: number | null;
  in_box?: boolean | null;
  plausible?: boolean;
  failed_checks?: string[];
}

/** One pose's NA-TZ reading (API_CONTRACT 5.9a): the nearest atom typed NA to a TZ pseudo-atom of the AutoDock4Zn maps; only for a pose that has an NA atom. */
export interface PoseNaTz {
  min_distance_A: number | null;
  atom: number | null;
  n_na: number;
  captured: boolean;
  near: boolean;
}

export interface NormalizedPose {
  pose_id: string;
  /** The place in the table: AutoDock-GPU's runs are listed best score first, every other engine in the engine's own order. */
  rank: number;
  /** The engine's own number of the pose (AutoDock-GPU: the LGA run; GNINA: the place in its SDF). The pose route, the rescoring and the checks count by it. */
  engineIndex: number;
  engine: string;
  score: FigureLike;
  rmsd_to_best: FigureLike;
  /** The distance to the best pose with symmetric atoms matched, when the server measured it (`rmsd_to_best` is in file order and has no symmetry correction). */
  rmsd_symmetry_to_best?: FigureLike | null;
  cluster_size?: number | null;
  url?: string;
  backbone_rmsd_A?: FigureLike | null;
  pocket_backbone_rmsd_A?: FigureLike | null;
  plddt_mean?: number | null;
  protein_url?: string | null;
  /** The protein the model predicted and this pose in one PDB (ligand as HETATM); the page draws an induced-fit pose from it. */
  complex_url?: string | null;
  checks?: PoseChecksSummary | null;
  is_best?: boolean;
  is_engine_top?: boolean;
  in_box?: boolean | null;
  na_tz?: PoseNaTz | null;
}

export interface RawBackendPose {
  pose_id: string;
  index: number;
  run?: number | null;
  scores?: Record<string, FigureLike>;
  rmsd_to_best_A: FigureLike;
  rmsd_symmetry_to_best_A?: FigureLike | null;
  cluster?: { size?: number | null } | null;
  backbone_rmsd_A?: FigureLike | null;
  pocket_backbone_rmsd_A?: FigureLike | null;
  plddt_mean?: number | null;
  protein_url?: string | null;
  complex_url?: string | null;
  checks_frame?: string | null;
  checks?: PoseChecksSummary | null;
  is_best?: boolean;
  is_engine_top?: boolean;
  in_box?: boolean | null;
  na_tz?: PoseNaTz | null;
}

export interface PoseChoice {
  shown?: string | null;
  pose?: number | null;
  gnina_favourite?: number | null;
  id?: string | null;
  text?: string | null;
}

export interface EnginePoses {
  poses?: RawBackendPose[];
  best_pose_id?: string | null;
  engine_top_pose_id?: string | null;
  pose_choice?: PoseChoice | null;
  na_tz?: unknown;
}

/** The key of the pose's own score among its `scores` (the rest are terms and companions): energy, minimizedAffinity, score, affinity. */
const PRIMARY_SCORE_KEYS = ["energy", "minimizedAffinity", "score", "affinity"] as const;

export function primaryPoseScore(engine: string, poseId: string, scores: Record<string, FigureLike> | undefined): FigureLike {
  for (const key of PRIMARY_SCORE_KEYS) {
    const figure = scores?.[key];
    if (figure) return figure;
  }
  return Object.values(scores ?? {})[0] ?? { state: "missing" as const, basis: `pose:${poseId}:${engine}` };
}

/**
 * The poses of every engine, flat, in the order the table shows them. AutoDock-GPU's search is read best first and then by energy (the
 * server lists the runs by number); every other engine keeps the order of its file. `poseUrl` is the pose route of the run.
 */
export function normalizePoses(engines: Record<string, EnginePoses> | undefined, poseUrl: (poseId: string) => string): NormalizedPose[] {
  return Object.entries(engines ?? {}).flatMap(([engId, group]) => {
    const rows = group.poses ?? [];
    const energy = (p: RawBackendPose): number => primaryPoseScore(engId, p.pose_id, p.scores).value ?? Infinity;
    const ordered =
      engId === "autodock-gpu"
        ? [...rows].sort(
            (a, b) =>
              Number(b.pose_id === group.best_pose_id) - Number(a.pose_id === group.best_pose_id) || energy(a) - energy(b) || a.index - b.index,
          )
        : rows;
    return ordered.map((p, position): NormalizedPose => ({
      pose_id: p.pose_id,
      rank: engId === "autodock-gpu" ? position + 1 : p.index,
      engineIndex: p.index,
      engine: engId,
      score: primaryPoseScore(engId, p.pose_id, p.scores),
      rmsd_to_best: p.rmsd_to_best_A,
      rmsd_symmetry_to_best: p.rmsd_symmetry_to_best_A ?? null,
      cluster_size: p.cluster?.size ?? null,
      url: poseUrl(p.pose_id),
      backbone_rmsd_A: p.backbone_rmsd_A ?? null,
      pocket_backbone_rmsd_A: p.pocket_backbone_rmsd_A ?? null,
      plddt_mean: p.plddt_mean ?? null,
      protein_url: p.protein_url ?? null,
      complex_url: p.complex_url ?? null,
      checks: p.checks ?? null,
      is_best: p.is_best,
      is_engine_top: p.is_engine_top,
      in_box: p.in_box ?? null,
      na_tz: p.na_tz ?? null,
    }));
  });
}

/** The address of an induced-fit pose as one PDB (protein and ligand), or null when the pose carries no predicted protein. */
export function complexUrlOf(pose: Pick<NormalizedPose, "protein_url" | "complex_url" | "url">): string | null {
  if (pose.complex_url) return pose.complex_url;
  if (!pose.protein_url) return null;
  // The server names the protein part; the same pose as a complex is the same address with `part=complex`.
  return pose.protein_url.includes("part=protein") ? pose.protein_url.replace("part=protein", "part=complex") : null;
}

/** Whether any pose of the list has an NA-TZ reading, so the table gives it a column. */
export const hasNaTz = (poses: readonly NormalizedPose[]): boolean => poses.some((p) => p.na_tz !== null && p.na_tz !== undefined);
