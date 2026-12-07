"""Replicate execution statistics and cross-seed pose stability (O9e).

Computes per-ligand score distributions (`n_seeds`, `n_converged`, `convergence_rate`, `mean`, `sd`, `median`,
`min`, `max`, `iqr`) and cross-seed top-1 pose pairwise RMSD (`pose_stability_rate` <= 2.0 A,
`median_pairwise_rmsd_A`) without pseudoreplication or single-seed cherry-picking.
"""

from __future__ import annotations

import math
import statistics
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import poses as pose_layer
from .dlg import ended_at_limit

POSE_STABILITY_RMSD_A = 2.0


def _percentile(sorted_vals: Sequence[float], q: float) -> float:
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    if n == 1:
        return float(sorted_vals[0])
    pos = q * (n - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = pos - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def score_stats(samples: Sequence[Dict[str, Any]], planned: Optional[int] = None) -> Dict[str, Any]:
    """Summarize seed-level score and convergence observations for one (cell, ligand).

    A seed is converged only when the engine said its own convergence test ended the search; one that stopped at a limit is
    not, and one whose engine said nothing (every engine but AutoDock-GPU) is counted apart in `n_convergence_unknown`, never
    as converged. `convergence_rate` is converged seeds over the seeds that were planned (`planned`, else the seeds observed),
    and None when no seed's convergence was explained at all, so a screen of engines that say nothing never reads 100 %."""
    n_seeds = len(samples)
    n_planned = max(int(planned), n_seeds) if planned else n_seeds
    valid_scores: List[float] = []
    n_converged = n_unknown = 0
    for s in samples:
        status = s.get("status")
        valid = s.get("valid", True) is not False
        score = s.get("score")
        at_limit = ended_at_limit(s.get("stop"))
        if status == "done" and valid:
            if at_limit is False:
                n_converged += 1
            elif at_limit is None:
                n_unknown += 1
        if status == "done" and valid and isinstance(score, (int, float)) and math.isfinite(float(score)):
            valid_scores.append(float(score))

    n_succeeded = len(valid_scores)
    n_explained = sum(1 for s in samples if s.get("status") == "done" and s.get("valid", True) is not False
                      and ended_at_limit(s.get("stop")) is not None)
    convergence_rate = round(n_converged / n_planned, 4) if n_planned > 0 and n_explained > 0 else None
    if not valid_scores:
        return {
            "n_seeds": n_seeds,
            "n_planned": n_planned,
            "n_succeeded": 0,
            "n_converged": n_converged,
            "n_convergence_unknown": n_unknown,
            "convergence_rate": convergence_rate,
            "mean": None,
            "sd": None,
            "median": None,
            "min": None,
            "max": None,
            "iqr": None,
        }
    ordered = sorted(valid_scores)
    mean_v = sum(ordered) / n_succeeded
    sd_v = statistics.stdev(ordered) if n_succeeded >= 2 else 0.0
    median_v = statistics.median(ordered)
    q1, q3 = _percentile(ordered, 0.25), _percentile(ordered, 0.75)
    return {
        "n_seeds": n_seeds,
        "n_planned": n_planned,
        "n_succeeded": n_succeeded,
        "n_converged": n_converged,
        "n_convergence_unknown": n_unknown,
        "convergence_rate": convergence_rate,
        "mean": round(mean_v, 4),
        "sd": round(sd_v, 4),
        "median": round(median_v, 4),
        "min": round(ordered[0], 4),
        "max": round(ordered[-1], 4),
        "iqr": round(q3 - q1, 4),
    }


def _parse_sdf_heavy_atoms(sdf_text: str) -> List[Dict[str, Any]]:
    lines = sdf_text.splitlines()
    if len(lines) < 4:
        return []
    counts = lines[3]
    try:
        n_atoms = int(counts[:3].strip())
    except ValueError:
        return []
    atoms: List[Dict[str, Any]] = []
    for i in range(4, min(len(lines), 4 + n_atoms)):
        line = lines[i]
        if len(line) < 34:
            continue
        try:
            x, y, z = float(line[0:10]), float(line[10:20]), float(line[20:30])
        except ValueError:
            continue
        el = line[31:34].strip().capitalize()
        if el == "H":
            continue
        atoms.append({"name": f"{el}{i - 3}", "element": el, "x": x, "y": y, "z": z})
    return atoms


def pose_atoms_from_result(row: Dict[str, Any], pose_n: int = 1, prefix: Optional[Path] = None) -> List[Dict[str, Any]]:
    """Extract heavy-atom coordinates for top pose `pose_n` of a result row."""
    pose_path = row.get("pose_path")
    if not pose_path or not Path(pose_path).is_file():
        return []
    if prefix is not None:
        try:
            text, _ = pose_layer.pose_text(row, pose_n, "sdf", prefix)
            parsed = _parse_sdf_heavy_atoms(text)
            if parsed:
                return parsed
        except pose_layer.PoseError:
            pass
    try:
        raw = Path(pose_path).read_text(errors="ignore")
    except OSError:
        return []
    if pose_path.endswith(".sdf"):
        return _parse_sdf_heavy_atoms(raw)
    atoms = []
    for line in raw.splitlines():
        if line.startswith(("ATOM", "HETATM")) and len(line) >= 54:
            el = (line[76:78].strip() if len(line) >= 78 else line[12:16].strip()[:1]).capitalize()
            if el == "H":
                continue
            try:
                atoms.append({
                    "name": line[12:16].strip(),
                    "element": el,
                    "x": float(line[30:38]),
                    "y": float(line[38:46]),
                    "z": float(line[46:54]),
                })
            except ValueError:
                continue
    return atoms


def pose_stability(
    pose_atom_lists: Sequence[Sequence[Dict[str, Any]]],
    rmsd_cutoff_A: float = POSE_STABILITY_RMSD_A,
) -> Dict[str, Any]:
    """Pairwise heavy-atom symmetry RMSD stability across seed top-1 poses."""
    usable = [list(a) for a in pose_atom_lists if a]
    if len(usable) < 2:
        return {
            "n_poses": len(usable),
            "n_pairs": 0,
            "stable_pairs": 0,
            "pose_stability_rate": None,
            "median_pairwise_rmsd_A": None,
            "max_pairwise_rmsd_A": None,
            "rmsd_cutoff_A": rmsd_cutoff_A,
        }
    rmsds: List[float] = []
    for i in range(len(usable)):
        for j in range(i + 1, len(usable)):
            val = pose_layer.symmetry_rmsd(usable[i], usable[j])
            if val is None:
                val = pose_layer.heavy_rmsd(usable[i], usable[j])
            if val is not None and math.isfinite(val):
                rmsds.append(float(val))
    if not rmsds:
        return {
            "n_poses": len(usable),
            "n_pairs": 0,
            "stable_pairs": 0,
            "pose_stability_rate": None,
            "median_pairwise_rmsd_A": None,
            "max_pairwise_rmsd_A": None,
            "rmsd_cutoff_A": rmsd_cutoff_A,
        }
    stable = sum(1 for r in rmsds if r <= rmsd_cutoff_A)
    return {
        "n_poses": len(usable),
        "n_pairs": len(rmsds),
        "stable_pairs": stable,
        "pose_stability_rate": round(stable / len(rmsds), 4),
        "median_pairwise_rmsd_A": round(statistics.median(rmsds), 3),
        "max_pairwise_rmsd_A": round(max(rmsds), 3),
        "rmsd_cutoff_A": rmsd_cutoff_A,
    }


def aggregate_runs(
    store: Any,
    run_ids: Sequence[str],
    engine: Optional[str] = None,
    prefix: Optional[Path] = None,
) -> Dict[str, Any]:
    """Aggregate per-ligand replicate statistics and pose stability across a group of seed runs."""
    samples_by_key: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    poses_by_key: Dict[Tuple[str, str], List[List[Dict[str, Any]]]] = {}
    seed_runs: List[Dict[str, Any]] = []

    for rid in run_ids:
        run = store.get_run(rid)
        if not run:
            continue
        meta = run.get("meta") or {}
        seed_runs.append({
            "run_id": rid,
            "name": run.get("name"),
            "status": run.get("status"),
            "seeds": meta.get("seeds") or {},
        })
        for row in store.results(rid, engine=engine):
            eid = row["engine"]
            lig = row["ligand"]
            rmeta = row.get("meta") or {}
            samples_by_key.setdefault((lig, eid), []).append({
                "run_id": rid,
                "seed": (rmeta.get("seeds") or [None])[0],
                "score": row.get("score"),
                "status": row.get("status"),
                "stop": rmeta.get("stop"),
                "valid": (row.get("flex") or {}).get("valid", True),
            })
            if row.get("status") == "done" and row.get("pose_path"):
                atoms = pose_atoms_from_result(row, 1, prefix=prefix)
                if atoms:
                    poses_by_key.setdefault((lig, eid), []).append(atoms)

    per_ligand: List[Dict[str, Any]] = []
    for (lig, eid), samp in sorted(samples_by_key.items()):
        s_stats = score_stats(samp, planned=len(seed_runs))      # a seed that never reached this molecule is one that did not converge
        p_stats = pose_stability(poses_by_key.get((lig, eid), []))
        per_ligand.append({
            "ligand": lig,
            "engine": eid,
            **s_stats,
            **p_stats,
            "seeds": [
                {"run_id": s["run_id"], "seed": s["seed"], "score": s["score"], "status": s["status"]}
                for s in samp
            ],
        })

    stab_rates = [r["pose_stability_rate"] for r in per_ligand if isinstance(r.get("pose_stability_rate"), (int, float))]
    rmsds = [r["median_pairwise_rmsd_A"] for r in per_ligand if isinstance(r.get("median_pairwise_rmsd_A"), (int, float))]
    conv_rates = [r["convergence_rate"] for r in per_ligand if isinstance(r.get("convergence_rate"), (int, float))]
    return {
        "seed_runs": seed_runs,
        "per_ligand": per_ligand,
        "summary": {
            "n_runs": len(seed_runs),
            "n_ligands": len({r["ligand"] for r in per_ligand}),
            "mean_convergence_rate": round(sum(conv_rates) / len(conv_rates), 4) if conv_rates else None,
            "mean_pose_stability_rate": round(sum(stab_rates) / len(stab_rates), 4) if stab_rates else None,
            "median_pairwise_rmsd_A": round(statistics.median(rmsds), 3) if rmsds else None,
            "rmsd_cutoff_A": POSE_STABILITY_RMSD_A,
        },
    }
