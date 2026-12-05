"""Fixed-geometry saved-pose rescoring across receptor/water treatments (O9e).

Extracts the exact 3D ligand pose SDF (`pose_layer.pose_text`) without re-docking, materializes each
receptor water treatment (`remove`, `keep`, `selected`), invokes GNINA `--score_only` (or `--minimize`
when explicitly requested) through `Gnina.build_command` / `Gnina.parse`, and computes deterministic
ligand-to-water contact geometry (`min_water_dist_A`, `nearest_water_id`, `clash_count`, `hbond_candidate_count`).
"""

from __future__ import annotations

import json
import math
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import poses as pose_layer
from . import targets
from .engines import REGISTRY
from .engines.base import JobSpec, Ligand
from .engines.gnina import CNN_MODES
from .prep import receptor_analysis as ra
from .replicates import _parse_sdf_heavy_atoms
from .results import figure
from .runner import LocalBackend

WATER_HBOND_MIN_A = 2.4              # closer than this to a polar atom is no hydrogen bond: a clash
WATER_HBOND_MAX_A = 3.5
WATER_CLASH_CUTOFF_A = WATER_HBOND_MIN_A   # a water this close to a ligand N or O has no room for a hydrogen bond
WATER_CLASH_OVERLAP_A = 0.4          # any other heavy atom: a water closer than the van der Waals radii allow, less this overlap
POLAR_ELEMENTS = ("N", "O")          # the ligand atoms a water oxygen can hydrogen-bond to
WATER_OXYGEN_VDW_A = 1.52
VDW_RADIUS_A = {"C": 1.70, "N": 1.55, "O": 1.52, "F": 1.47, "P": 1.80, "S": 1.80, "CL": 1.75, "BR": 1.85, "I": 1.98,
                "B": 1.92, "SI": 2.10, "SE": 1.90}
DEFAULT_VDW_A = 1.80                 # an element not in the table (a metal, an unusual atom): sulfur-sized

SUPPORTED_RESCORE_ENGINES: Dict[str, str] = {
    "gnina": "Supports fixed-pose SDF rescoring via --score_only (and optional local --minimize) with Vina & CNN scores.",
}
UNSUPPORTED_RESCORE_REASONS: Dict[str, str] = {
    "autodock-gpu": "AutoDock-GPU performs Lamarckian genetic search over pre-computed grid maps and has no standalone fixed-pose SDF --score_only mode.",
    "vina-gpu": "Vina-GPU does not implement a fixed-pose SDF --score_only CLI mode in Ligandry.",
    "boltz2": "Boltz-2 is a sequence-only co-folding model and cannot rescore fixed coordinates against an explicit water PDB.",
    "dynamicbind": "DynamicBind generates induced-fit protein-ligand conformations from sequence/apo structure and cannot score fixed coordinates.",
    "cellgemma": "CellGemma predicts how a cell's gene expression responds to a molecule: it makes no pose and has no structure to rescore.",
}


class RescoreError(Exception):
    def __init__(self, status: int, code: str, title: str, cause: Optional[str] = None):
        super().__init__(title)
        self.status = status
        self.code = code
        self.title = title
        self.cause = cause


def _parse_water_oxygens(pdb_text: str) -> List[Dict[str, Any]]:
    waters: List[Dict[str, Any]] = []
    for line in pdb_text.splitlines():
        if not line.startswith(("ATOM", "HETATM")) or len(line) < 54:
            continue
        resname = line[17:20].strip().upper()
        if resname not in ra.WATER:
            continue
        aname = line[12:16].strip().upper()
        el = (line[76:78].strip().upper() if len(line) >= 78 else "") or aname[:1]
        if el == "H":
            continue
        try:
            x, y, z = float(line[30:38]), float(line[38:46]), float(line[46:54])
        except ValueError:
            continue
        chain = line[21:22].strip() or "?"
        resseq = line[22:26].strip()
        icode = line[26:27].strip()
        waters.append({
            "id": f"{resname}:{chain}:{resseq}{icode}",
            "atom": aname,
            "x": x,
            "y": y,
            "z": z,
        })
    return waters


def _clash_cutoff_A(element: str) -> float:
    """How close a water oxygen may come to a ligand heavy atom before it is a clash. A ligand N or O can hydrogen-bond the
    water, so only closer than any hydrogen bond (2.4 A) counts; any other atom is judged by its van der Waals radius."""
    el = element.upper()
    if el in POLAR_ELEMENTS:
        return WATER_CLASH_CUTOFF_A
    return VDW_RADIUS_A.get(el, DEFAULT_VDW_A) + WATER_OXYGEN_VDW_A - WATER_CLASH_OVERLAP_A


def compute_water_contacts(ligand_sdf: str, receptor_pdb_text: str) -> Dict[str, Any]:
    """Deterministic distance metrics between fixed ligand heavy atoms and retained receptor waters.

    Every count is of waters. `clash_count` is the waters that have a ligand heavy atom closer than that atom allows
    (see `_clash_cutoff_A`); `hbond_candidate_count` the waters whose nearest ligand N or O (never a carbon) lies in the
    hydrogen-bond window, 2.4 to 3.5 A. `min_water_dist_A` and `nearest_water_id` still come from the nearest heavy atom of any element."""
    lig_atoms = _parse_sdf_heavy_atoms(ligand_sdf)
    waters = _parse_water_oxygens(receptor_pdb_text)
    doc = {"clash_cutoff_A": WATER_CLASH_CUTOFF_A, "clash_overlap_A": WATER_CLASH_OVERLAP_A,
           "hbond_window_A": [WATER_HBOND_MIN_A, WATER_HBOND_MAX_A], "hbond_elements": list(POLAR_ELEMENTS)}
    if not waters or not lig_atoms:
        return {"water_count": len(waters), "min_water_dist_A": None, "nearest_water_id": None, "clash_count": 0,
                "hbond_candidate_count": 0, **doc}
    min_d: Optional[float] = None
    nearest_id: Optional[str] = None
    clashes = 0
    hbonds = 0
    for w in waters:
        w_min: Optional[float] = None
        polar_min: Optional[float] = None
        clashing = False
        for a in lig_atoms:
            d = math.sqrt((w["x"] - a["x"]) ** 2 + (w["y"] - a["y"]) ** 2 + (w["z"] - a["z"]) ** 2)
            if w_min is None or d < w_min:
                w_min = d
            if a["element"].upper() in POLAR_ELEMENTS and (polar_min is None or d < polar_min):
                polar_min = d
            if d < _clash_cutoff_A(a["element"]):
                clashing = True
        clashes += clashing
        if w_min is not None and (min_d is None or w_min < min_d):
            min_d = w_min
            nearest_id = w["id"]
        if polar_min is not None and WATER_HBOND_MIN_A <= polar_min <= WATER_HBOND_MAX_A:
            hbonds += 1
    return {"water_count": len(waters), "min_water_dist_A": round(min_d, 2) if min_d is not None else None,
            "nearest_water_id": nearest_id, "clash_count": clashes, "hbond_candidate_count": hbonds, **doc}


def _resolve_treatment_pdb(
    run: Dict[str, Any],
    treatment: Dict[str, Any],
    work_pdb: Path,
    prefix: Path,
) -> Tuple[Path, Dict[str, Any]]:
    waters = str(treatment.get("waters") or "remove")
    selected_waters = [str(w).strip() for w in (treatment.get("selected_waters") or []) if str(w).strip()]
    target_id = treatment.get("receptor_id") or (run.get("config") or {}).get("receptor_id") or (run.get("config") or {}).get("target_id")
    if target_id:
        try:
            vinfo = targets.materialize_variant(
                str(target_id),
                waters=waters,
                selected_waters=selected_waters,
                prefix=prefix,
                prepare_pdbqt=False,
            )
            return Path(vinfo["cleaned_pdb"]), {
                "target_id": target_id,
                "variant_id": vinfo["variant_id"],
                "waters_kept": vinfo["waters_kept"],
                "waters_removed": vinfo["waters_removed"],
            }
        except targets.TargetError as exc:
            if not (run.get("config") or {}).get("receptor_kept"):
                raise RescoreError(exc.status, exc.code, exc.title, cause=exc.cause) from exc
            # a screen that has its own copy of the protein (N121) is not stopped by a target that was deleted: the treatment is applied to that copy

    config = run.get("config") or {}
    rec_path = config.get("cleaned_receptor_path") or config.get("receptor")          # the cleaned structure the screen kept, else the file it read
    if not rec_path or not Path(rec_path).is_file():
        raise RescoreError(422, "E_RECEPTOR_NOT_FOUND", "No base receptor structure is available for this screen.")
    atoms, _, _, _ = ra.read_structure(Path(rec_path))
    lines, changes = ra.clean_atoms(atoms, {"waters": waters, "selected_waters": selected_waters})
    if changes.get("atoms_out", 0) == 0:
        raise RescoreError(422, "T-EMPTY", "Applying the water treatment left no receptor atoms.")
    work_pdb.parent.mkdir(parents=True, exist_ok=True)
    work_pdb.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return work_pdb, {
        "target_id": None,
        "variant_id": None,
        "waters_kept": int(changes.get("kept_waters", 0)),
        "waters_removed": int(changes.get("removed_waters", 0)),
    }


def run_saved_pose_rescore(
    run: Dict[str, Any],
    run_directory: Path,
    result_row: Dict[str, Any],
    *,
    pose_rank: int = 1,
    rescore_engine: str = "gnina",
    cnn_scoring: str = "rescore",
    minimize: bool = False,
    treatments: Sequence[Dict[str, Any]],
    prefix: Path,
    backend: Optional[Any] = None,
    executable: Optional[Path] = None,
) -> Dict[str, Any]:
    """Run fixed-pose `--score_only` rescoring across receptor/water treatments and persist the record."""
    if rescore_engine not in SUPPORTED_RESCORE_ENGINES:
        reason = UNSUPPORTED_RESCORE_REASONS.get(
            rescore_engine,
            f"Engine '{rescore_engine}' does not support fixed-pose SDF rescoring.",
        )
        raise RescoreError(422, "E_RESCORE_UNSUPPORTED", f"Fixed-pose rescoring is not supported for '{rescore_engine}'.", cause=reason)
    if cnn_scoring not in CNN_MODES:
        raise RescoreError(422, "E_VALIDATION", f"cnn_scoring must be one of {CNN_MODES}.")
    if not treatments:
        raise RescoreError(422, "E_VALIDATION", "At least one receptor/water treatment is required.")

    engine = REGISTRY.get(rescore_engine)
    if engine is None:
        raise RescoreError(422, "E_RESCORE_UNSUPPORTED", f"Engine '{rescore_engine}' is not registered.")
    exe = executable or engine.detect(prefix).executable
    if exe is None:
        raise RescoreError(503, "ENGINE_NOT_INSTALLED", f"{engine.name} is not installed on this computer.")

    try:
        ref_rec_text, _ = pose_layer.receptor_pdb(run, run_directory)
    except pose_layer.PoseError:
        ref_rec_text = None
    try:
        pose_sdf, _ = pose_layer.pose_text(result_row, pose_rank, "sdf", prefix, receptor_text=ref_rec_text)
    except pose_layer.PoseError as exc:
        raise RescoreError(exc.status if hasattr(exc, "status") else 422, exc.code, exc.title, cause=exc.cause) from exc

    rescore_id = "rsc-" + uuid.uuid4().hex[:10]
    res_dir = run_directory / "rescore"
    work_root = res_dir / rescore_id
    work_root.mkdir(parents=True, exist_ok=True)
    pose_file = work_root / "fixed_pose.sdf"
    pose_file.write_text(pose_sdf, encoding="utf-8")

    runner_backend = backend or LocalBackend()
    env = engine.environment(prefix) or None
    safe_lig = result_row["ligand"].replace("/", "_")
    ligand_obj = Ligand(safe_lig, path=pose_file)

    treatment_results: List[Dict[str, Any]] = []
    baseline_vina: Optional[float] = None
    baseline_cnn_score: Optional[float] = None
    baseline_cnn_affinity: Optional[float] = None

    for idx, t in enumerate(treatments):
        tid = str(t["id"])
        tlabel = str(t.get("label") or tid)
        tdir = work_root / f"t_{idx}_{tid}"
        tdir.mkdir(parents=True, exist_ok=True)
        rec_pdb, var_meta = _resolve_treatment_pdb(run, t, tdir / "receptor.pdb", prefix)
        rec_text = rec_pdb.read_text(errors="ignore")
        w_contacts = compute_water_contacts(pose_sdf, rec_text)

        params: Dict[str, Any] = {
            "score_only": not bool(minimize),
            "minimize": bool(minimize),
            "cnn_scoring": cnn_scoring,
            "exhaustiveness": 1,
            "num_modes": 1,
        }
        job = JobSpec(rec_pdb, ligand_obj, tdir, None, params)
        cmd = engine.build_command(job, exe)
        logs: List[str] = []
        rc = runner_backend.run(cmd, engine.working_directory(job, exe), env, logs.append, None, 300.0)
        if rc != 0:
            parsed = None
            err_msg = f"exit {rc}: " + " | ".join(logs[-3:])
        else:
            parsed = engine.parse(job, "\n".join(logs))
            err_msg = parsed.error if parsed else "no output"

        vina_val = parsed.score if parsed and parsed.error is None else None
        extras = parsed.extras if parsed and parsed.error is None else {}
        cnn_score = extras.get("cnn_score")
        cnn_aff = extras.get("cnn_affinity")
        cnn_vs = extras.get("cnn_vs")

        if idx == 0:
            baseline_vina = vina_val
            baseline_cnn_score = cnn_score
            baseline_cnn_affinity = cnn_aff

        delta_vina = round(vina_val - baseline_vina, 3) if (vina_val is not None and baseline_vina is not None) else None
        delta_cnn_score = round(cnn_score - baseline_cnn_score, 4) if (cnn_score is not None and baseline_cnn_score is not None) else None
        delta_cnn_aff = round(cnn_aff - baseline_cnn_affinity, 3) if (cnn_aff is not None and baseline_cnn_affinity is not None) else None

        treatment_results.append({
            "id": tid,
            "label": tlabel,
            "waters": t.get("waters", "remove"),
            "selected_waters": list(t.get("selected_waters") or []),
            "status": "done" if (parsed and parsed.error is None) else "failed",
            "error": err_msg if not (parsed and parsed.error is None) else None,
            "vina_affinity": figure(vina_val, f"rescore:{rescore_engine}", unit="kcal/mol", direction="lower_better") if vina_val is not None else figure(None, f"rescore:{rescore_engine}", reason=err_msg, state="failed"),
            "cnn_score": figure(cnn_score, f"rescore:{rescore_engine}", unit="0 to 1", direction="higher_better") if cnn_score is not None else figure(None, f"rescore:{rescore_engine}", reason="not reported"),
            "cnn_affinity": figure(cnn_aff, f"rescore:{rescore_engine}", unit="pK", direction="higher_better") if cnn_aff is not None else figure(None, f"rescore:{rescore_engine}", reason="not reported"),
            "cnn_vs": figure(cnn_vs, f"rescore:{rescore_engine}", unit="CNNscore x CNNaffinity", direction="higher_better") if cnn_vs is not None else figure(None, f"rescore:{rescore_engine}", reason="not reported"),
            "delta_vina_kcal": delta_vina,
            "delta_cnn_score": delta_cnn_score,
            "delta_cnn_affinity": delta_cnn_aff,
            "water_contacts": w_contacts,
            "variant": var_meta,
        })

    record = {
        "rescore_id": rescore_id,
        "run_id": run["id"],
        "ligand": result_row["ligand"],
        "source_engine": result_row["engine"],
        "pose_rank": pose_rank,
        "pose_id": f"{result_row.get('key') or run['id']}-{pose_rank}",
        "rescore_engine": rescore_engine,
        "cnn_scoring": cnn_scoring,
        "minimize": bool(minimize),
        "fixed_geometry": not bool(minimize),
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "treatments": treatment_results,
    }
    res_dir.mkdir(parents=True, exist_ok=True)
    (res_dir / f"{rescore_id}.json").write_text(json.dumps(record, indent=2), encoding="utf-8")
    return record


def list_rescores(run_directory: Path, run_id: str, ligand: Optional[str] = None) -> List[Dict[str, Any]]:
    res_dir = Path(run_directory) / "rescore"
    if not res_dir.is_dir():
        return []
    out: List[Dict[str, Any]] = []
    for f in sorted(res_dir.glob("rsc-*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if ligand and doc.get("ligand") != ligand:
            continue
        out.append(doc)
    return out
