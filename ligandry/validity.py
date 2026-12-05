"""Physical-validity report of poses: the PoseBusters checks run on poses Ligandry already serves.

A **diagnostic, never a filter**: it does not reorder a ranking, drop a molecule or change a consensus, and its words are
"passes" and "fails the published checks", never "valid pose" or "wrong pose". What the evidence supports, and what it does
not, is in docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md: the checks find physically implausible poses that an RMSD
criterion misses (Buttenschoen, Morris, Deane, Chem Sci 2024;15:3130); passing them is not the same as being correct, and no
study shows that reporting them improves enrichment or hit rate.

The checks run in the optional `pose-validity` environment (RDKit + PoseBusters), in `validity_worker.py`, once per request for
every pose that has no fresh answer; answers are cached per pose under the run's `validity/` folder and keyed by everything they
depend on (the pose, the receptor, the planned molecule, the tool versions), so a stale answer is never served.
Boltz-2 and DynamicBind predictions are reported as not applicable to the fixed-receptor protocol.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import threading
import time
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import poses as pose_layer
from .poses import PoseError
from .prep.tools import PrepError, find_tool
from .results import figure
from .validity_worker import ADDED, PUBLISHED

WORKER = Path(__file__).parent / "validity_worker.py"
REFERENCE = Path(__file__).parent / "reference" / "posebusters_reference.json"
ENV_OVERRIDE = "LIGANDRY_VALIDITY_PYTHON"
SCHEMA = 1                                               # of the cached answers; raise it when their shape changes
WORKER_VERSION = 3                                       # raise it when the worker's answers change for the same input (3: non_donor_metal_contact + paired_receptor)
RECEPTOR_FRAME_ENGINES = ("autodock-gpu", "gnina", "vina-gpu")
PAIRED_FRAME_ENGINES = ("boltz2", "dynamicbind")
PUBLISHED_IDS = [(cid, group) for cid, group, _ in PUBLISHED]
ADDED_IDS = [(cid, group) for cid, group, _ in ADDED]
GROUPS = ("chemistry", "intramolecular", "intermolecular")
REQUIRED = ("minimum_distance_to_protein", "volume_overlap_with_protein")     # no verdict on a pose without these two
PAPER = {"authors": "Buttenschoen M, Morris GM, Deane CM",
         "title": "PoseBusters: AI-based docking methods fail to generate physically valid poses or generalise to novel sequences",
         "journal": "Chem Sci 2024;15(9):3130-3139", "doi": "10.1039/d3sc04185a"}
WATER = ("HOH", "WAT", "H2O", "TIP", "SOL", "DOD")
_LOCKS: Dict[str, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()


class ValidityError(Exception):
    """The report cannot be produced; `code`, `title` and `cause` say why in words the interface can show."""

    def __init__(self, code: str, title: str, cause: Optional[str] = None, status: int = 500, install: Optional[str] = None):
        super().__init__(title)
        self.code, self.title, self.cause, self.status, self.install = code, title, cause, status, install


# ---- the tool -------------------------------------------------------------------------------------
def python_for(prefix: Path) -> Path:
    """The interpreter of the `pose-validity` environment, or `LIGANDRY_VALIDITY_PYTHON` for development, clusters and tests."""
    override = os.environ.get(ENV_OVERRIDE)
    if override:
        if Path(override).is_file():
            return Path(override)
        raise ValidityError("E_VALIDITY_TOOL_MISSING", "The pose-validity tool is not where it was said to be.",
                            cause=f"{ENV_OVERRIDE} names a file that does not exist.", status=503)
    try:
        return find_tool(Path(prefix), "validity-python")
    except PrepError as exc:
        raise ValidityError("E_VALIDITY_TOOL_MISSING", "The pose-validity tool is not installed.", cause=str(exc), status=503,
                            install="pose-validity")


def available(prefix: Path) -> bool:
    """A cheap probe for the capability flag: is the environment there? (It is not started.)"""
    try:
        python_for(prefix)
        return True
    except ValidityError:
        return False


@lru_cache(maxsize=1)
def reference() -> Dict[str, Any]:
    """The published numbers the interface quotes next to a flag, generated from the authors' public data (never typed by hand)."""
    try:
        return json.loads(REFERENCE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"available": False, "reason": "The reference numbers are not part of this install."}


# ---- inputs ---------------------------------------------------------------------------------------
def _sha(*parts: Any) -> str:
    digest = hashlib.sha256()
    for part in parts:
        digest.update(part if isinstance(part, bytes) else str(part).encode("utf-8", "replace"))
        digest.update(b"\x00")
    return digest.hexdigest()


def _remark_smiles(text: str) -> Optional[str]:
    for line in text.splitlines():
        if line.startswith("REMARK SMILES ") and not line.startswith("REMARK SMILES IDX"):
            return line[len("REMARK SMILES "):].strip() or None
    return None


def planned_for(run: Dict[str, Any], ligand: str, run_directory: Path) -> Dict[str, Any]:
    """The molecule that was meant to be docked: the prepared 3D file (exactly what the engine was given), else the SMILES Meeko wrote
    into the prepared PDBQT, else the SMILES the screen was started with. `source` says which."""
    config = run.get("config") or {}
    prepared = Path(run_directory) / "prep" / "ligands"
    sdf, pdbqt = prepared / f"{ligand}.sdf", prepared / f"{ligand}.pdbqt"
    if not pdbqt.is_file() and config.get("ligand_dir") and Path(ligand).name == ligand:
        pdbqt = Path(config["ligand_dir"]) / f"{ligand}.pdbqt"
    meeko = _remark_smiles(pdbqt.read_text(errors="ignore")) if pdbqt.is_file() else None
    given = next((item.get("smiles") for item in (config.get("ligands") or [])
                  if isinstance(item, dict) and item.get("name") == ligand and item.get("smiles")), None)
    if sdf.is_file():
        return {"source": "prepared_sdf", "sdf": str(sdf), "smiles": meeko or given, "sha": _sha(sdf.read_bytes())}
    if meeko:
        return {"source": "prepared_pdbqt_smiles", "sdf": None, "smiles": meeko, "sha": _sha(meeko)}
    if given:
        return {"source": "input_smiles", "sdf": None, "smiles": given, "sha": _sha(given)}
    return {"source": None, "sdf": None, "smiles": None, "sha": _sha("")}


def cofactor_atoms(receptor_text: str) -> int:
    """Atoms of the receptor the engines read that are neither protein nor water: what the cofactor checks can see."""
    return sum(1 for line in receptor_text.splitlines() if line.startswith("HETATM") and line[17:20].strip() not in WATER)


def _record(sdf_text: str) -> str:
    body = sdf_text.rstrip("\n")
    if body.endswith("$$$$"):
        body = body[:-4].rstrip("\n")
    return body + "\n\n$$$$\n"


# ---- cache ----------------------------------------------------------------------------------------
def _cache_file(run_directory: Path, key: str) -> Path:
    return Path(run_directory) / "validity" / f"{key}.json"


def _read_cache(path: Path) -> Dict[str, Any]:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"schema": SCHEMA, "poses": {}}
    return doc if doc.get("schema") == SCHEMA and isinstance(doc.get("poses"), dict) else {"schema": SCHEMA, "poses": {}}


def _write_cache(path: Path, doc: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_text(json.dumps(doc), encoding="utf-8")
    tmp.replace(path)


def _lock(key: str) -> threading.Lock:
    with _LOCKS_GUARD:
        return _LOCKS.setdefault(key, threading.Lock())


def outcome_of(checks: Dict[str, Dict[str, Any]]) -> Tuple[str, List[str]]:
    """("passes" | "fails" | "incomplete", the failed check ids) over the 18 published checks. A pose that was not evaluated everywhere, or
    that had nothing to touch (the two protein checks not applicable), is incomplete: a clash check passes for lack of anything to clash with."""
    state = {cid: (checks.get(cid) or {}).get("state", "not_evaluated") for cid, _ in PUBLISHED_IDS}
    failed = [cid for cid, _ in PUBLISHED_IDS if state[cid] == "fail"]
    incomplete = any(v == "not_evaluated" for v in state.values()) or any(state[cid] != "pass" for cid in REQUIRED if state[cid] != "fail")
    return ("fails" if failed else "incomplete" if incomplete else "passes"), failed


def cached_summary(run_directory: Path, row: Dict[str, Any], n: int) -> Optional[Dict[str, Any]]:
    """What is already known about one pose (outcome, failed checks, tool, non-donor metal clash), or None. Never computes: used by exports/reports."""
    entry = _read_cache(_cache_file(run_directory, row.get("key") or "")).get("poses", {}).get(str(n))
    if not entry:
        return None
    outcome, failed = outcome_of(entry.get("checks") or {})
    added = entry.get("added") or {}
    nd_check = added.get("non_donor_metal_contact")
    nd_state = nd_check.get("state") if isinstance(nd_check, dict) else None
    nd_clash: Optional[bool] = True if nd_state == "fail" else (False if nd_state == "pass" else None)
    nd_detail = nd_check.get("detail") if isinstance(nd_check, dict) and isinstance(nd_check.get("detail"), dict) else None
    return {
        "outcome": outcome,
        "failed": failed,
        "tool": f"PoseBusters {(entry.get('versions') or {}).get('posebusters')}",
        "non_donor_metal_clash": nd_clash,
        "non_donor_metal_detail": nd_detail,
    }


def cached_metal_clashes(run_directory: Path, rows: Sequence[Dict[str, Any]], n: int = 1) -> List[Dict[str, Any]]:
    """Collect cached `non_donor_metal_contact` failures across result rows without spawning PoseBusters."""
    clashes: List[Dict[str, Any]] = []
    if not run_directory or not Path(run_directory).is_dir():
        return clashes
    for row in rows:
        key = row.get("key")
        if not key:
            continue
        cache = _read_cache(_cache_file(Path(run_directory), key))
        poses = cache.get("poses") or {}
        for pose_n_str, entry in poses.items():
            if not isinstance(entry, dict):
                continue
            nd_check = (entry.get("added") or {}).get("non_donor_metal_contact")
            if isinstance(nd_check, dict) and nd_check.get("state") == "fail":
                detail = nd_check.get("detail") if isinstance(nd_check.get("detail"), dict) else {}
                clashes.append({
                    "ligand": row.get("ligand"),
                    "engine": row.get("engine"),
                    "pose": pose_n_str,
                    # what `validity_worker.non_donor_metal_contact_check` writes: the closest atom is named by its element and its index in the file
                    "closest_angstrom": detail.get("closest_A"),
                    "cutoff_angstrom": detail.get("limit_A") or 2.8,
                    "ligand_atom": detail.get("ligand_element"),
                    "ligand_atom_index": detail.get("ligand_atom"),
                    "metal_atom": detail.get("metal_element"),
                })
                break
    return clashes


# ---- the worker -----------------------------------------------------------------------------------
def _run_worker(python: Path, job: Dict[str, Any], workdir: Path, timeout: float) -> Dict[str, Any]:
    job_file = workdir / "job.json"
    job_file.write_text(json.dumps(job))
    try:
        proc = subprocess.run([str(python), str(WORKER), str(job_file)], capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise ValidityError("E_VALIDITY_TIMEOUT", "The checks took too long and were stopped.", cause=f"No answer after {timeout:.0f} s.", status=504)
    except OSError as exc:
        raise ValidityError("E_VALIDITY_TOOL_MISSING", "The pose-validity tool could not be started.", cause=str(exc), status=503, install="pose-validity")
    try:
        answer = json.loads(proc.stdout.strip().splitlines()[-1]) if proc.stdout.strip() else {}
    except ValueError:
        answer = {}
    if proc.returncode != 0 or not answer.get("ok"):
        cause = answer.get("error") or (proc.stderr or "").strip()[-500:] or "the tool printed nothing"
        missing = "ModuleNotFoundError" in cause or "No module named" in cause
        raise ValidityError("E_VALIDITY_TOOL_MISSING" if missing else "E_VALIDITY_FAILED",
                            "The pose-validity tool is not complete." if missing else "The checks could not be run.", cause=cause,
                            status=503 if missing else 500, install="pose-validity" if missing else None)
    try:
        return json.loads(Path(job["out"]).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValidityError("E_VALIDITY_FAILED", "The checks ran but their answer could not be read.", cause=str(exc))


def _fresh(entry: Optional[Dict[str, Any]], input_sha: str) -> bool:
    return bool(entry) and entry.get("input_sha") == input_sha


def compute(run_directory: Path, run: Dict[str, Any], wanted: Sequence[Tuple[Dict[str, Any], int]], prefix: Path,
            refresh: bool = False) -> Dict[Tuple[str, int], Dict[str, Any]]:
    """{(result key, pose number): answer} for every wanted pose, from the cache when it is fresh and from one worker run for the rest.
    An answer is {"input_sha", "at", "versions", "planned", "thresholds", "checks", "added"} or {"error": {"code", "title", "cause"}}."""
    out: Dict[Tuple[str, int], Dict[str, Any]] = {}
    if not wanted:
        return out
    ligand = wanted[0][0]["ligand"]
    receptor_text, receptor_info = pose_layer.receptor_pdb(run, Path(run_directory))
    planned = planned_for(run, ligand, Path(run_directory))
    texts: Dict[Tuple[str, int], str] = {}
    pose_receptors: Dict[Tuple[str, int], Tuple[str, str, str]] = {}
    errors: Dict[Tuple[str, int], Dict[str, Any]] = {}
    receptor_sha = _sha(receptor_text)
    for row, n in wanted:
        slot = (row["key"], n)
        try:
            texts[slot] = _record(pose_layer.pose_text(row, n, "sdf", prefix, receptor_text=receptor_text)[0])
            if row["engine"] in PAIRED_FRAME_ENGINES:
                paired_text, _ = pose_layer.pose_text(row, n, "pdb", prefix, receptor_text=receptor_text, part="protein")
                pose_receptors[slot] = (paired_text, _sha(paired_text), "paired predicted protein (cofactor-free)")
            else:
                pose_receptors[slot] = (receptor_text, receptor_sha, str(receptor_info.get("source") or ""))
        except PoseError as exc:
            if exc.code == "E_POSE_CONVERTER_MISSING":
                raise ValidityError("E_WORKER_UNAVAILABLE", exc.title, cause=exc.cause, status=503, install="rdkit-meeko")
            errors[slot] = {"error": {"code": exc.code, "title": exc.title, "cause": exc.cause}}
    caches: Dict[str, Dict[str, Any]] = {}
    todo: List[Tuple[Dict[str, Any], int, str]] = []
    for row, n in wanted:
        slot = (row["key"], n)
        if slot in errors:
            out[slot] = errors[slot]
            continue
        cache = caches.setdefault(row["key"], _read_cache(_cache_file(run_directory, row["key"])))
        _, rec_sha_i, _ = pose_receptors[slot]
        input_sha = _sha(SCHEMA, WORKER_VERSION, rec_sha_i, planned["sha"], texts[slot])
        entry = cache["poses"].get(str(n))
        if not refresh and _fresh(entry, input_sha):
            out[slot] = {**entry, "cached": True}
        else:
            todo.append((row, n, input_sha))
    if not todo:
        return out
    python = python_for(prefix)
    with _lock(f"{Path(run_directory).name}"):
        workdir = Path(run_directory) / "validity" / f"job-{uuid.uuid4().hex[:8]}"
        workdir.mkdir(parents=True, exist_ok=True)
        try:
            (workdir / "poses.sdf").write_text("".join(texts[(row["key"], n)] for row, n, _ in todo))
            rec_files: Dict[str, str] = {}
            proteins_list: List[str] = []
            for row, n, _ in todo:
                r_text, r_sha, _ = pose_receptors[(row["key"], n)]
                if r_sha not in rec_files:
                    r_path = workdir / f"receptor_{len(rec_files)}.pdb"
                    r_path.write_text(r_text)
                    rec_files[r_sha] = str(r_path)
                proteins_list.append(rec_files[r_sha])
            job = {"poses": str(workdir / "poses.sdf"), "protein": proteins_list[0], "proteins": proteins_list,
                   "out": str(workdir / "out.json"),
                   "planned": {"sdf": planned["sdf"], "smiles": planned["smiles"]} if planned["source"] else None,
                   "workers": 0 if len(todo) < 16 else min(4, len(todo) // 16)}
            answer = _run_worker(python, job, workdir, timeout=min(900.0, 90.0 + 4.0 * len(todo)))
        finally:
            if not os.environ.get("LIGANDRY_KEEP_VALIDITY_JOBS"):
                shutil.rmtree(workdir, ignore_errors=True)
        by_position = {int(p["position"]): p for p in answer.get("poses", [])}
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        fresh_entries: Dict[str, Dict[str, Dict[str, Any]]] = {}
        for position, (row, n, input_sha) in enumerate(todo):
            posed = by_position.get(position)
            slot = (row["key"], n)
            if posed is None or not posed.get("ok"):
                out[slot] = {"error": {"code": "E_VALIDITY_NO_ANSWER", "title": "The tool gave no answer for this pose.",
                                       "cause": (posed or {}).get("error") or "the pose could not be read"}}
                continue
            published_ids, added_ids = {i for i, _ in PUBLISHED_IDS}, {i for i, _ in ADDED_IDS}
            r_text, r_sha, r_src = pose_receptors[slot]
            entry = {"input_sha": input_sha, "at": now, "versions": answer.get("versions") or {},
                     "planned": {**(answer.get("planned") or {}), "source": planned["source"]}, "thresholds": answer.get("thresholds") or {},
                     "checks": {cid: c for cid, c in posed["checks"].items() if cid in published_ids},
                     "added": {cid: c for cid, c in posed["checks"].items() if cid in added_ids},
                     "inputs": {"receptor_sha256": r_sha, "pose_sha256": _sha(texts[slot]), "receptor": r_src,
                                "cofactor_atoms": cofactor_atoms(r_text)}}
            fresh_entries.setdefault(row["key"], {})[str(n)] = entry
            out[slot] = {**entry, "cached": False}
        for key, entries in fresh_entries.items():              # merge into what is on disk now, not what was read before the run
            cache = _read_cache(_cache_file(run_directory, key))
            cache["poses"].update(entries)
            _write_cache(_cache_file(run_directory, key), cache)
    return out


# ---- documents ------------------------------------------------------------------------------------
def _basis(versions: Dict[str, Any]) -> str:
    return f"validity:posebusters-{versions.get('posebusters') or 'unknown'}"


def pose_doc(run_id: str, row: Dict[str, Any], n: int, answer: Dict[str, Any], best: Optional[int], engine_top: Optional[int]) -> Dict[str, Any]:
    """One pose's report: the 18 published checks in the paper's order, the checks added since, and a count that is a Figure."""
    base = {"pose_id": pose_layer.pose_id(row.get("key") or "", n), "index": n, "is_best": n == best, "is_engine_top": n == engine_top,
            "url": f"/api/runs/{run_id}/poses/{pose_layer.pose_id(row.get('key') or '', n)}/validity"}
    if "error" in answer:
        err = answer["error"]
        return {**base, "state": "failed", "reason": err.get("title"), "code": err.get("code"), "cause": err.get("cause")}
    versions = answer.get("versions") or {}
    thresholds = answer.get("thresholds") or {}
    checks = []
    for cid, group in PUBLISHED_IDS:
        item = dict(answer["checks"].get(cid) or {"state": "not_evaluated", "reason": "the tool gave no answer for this check"})
        item.update(id=cid, group=group)
        if thresholds.get(cid):
            item["threshold"] = thresholds[cid]
        checks.append(item)
    added = []
    for cid, group in ADDED_IDS:
        item = {**(answer.get("added", {}).get(cid) or {"state": "not_evaluated"}), "id": cid, "group": group}
        if thresholds.get(cid):                                  # Ligandry's own check states the number it used, like the published ones
            item["threshold"] = thresholds[cid]
        added.append(item)
    count = lambda state: sum(1 for c in checks if c["state"] == state)       # noqa: E731
    outcome, failed = outcome_of({c["id"]: c for c in checks})
    contact = (answer.get("added", {}).get("protein_ligand_maximum_distance") or {}).get("state")
    return {**base, "state": "value", "outcome": outcome, "in_contact": {"pass": True, "fail": False}.get(contact),
            "of": len(checks), "passed": count("pass"), "failed": len(failed),
            "not_applicable": count("not_applicable"), "not_evaluated": count("not_evaluated"), "failed_checks": failed,
            "failed_count": figure(len(failed), _basis(versions), unit=f"of {len(checks)} checks", direction="lower_better"),
            "checks": checks, "added_checks": added, "computed_at": answer.get("at"), "cached": bool(answer.get("cached")),
            "tool": {"name": "PoseBusters", "version": versions.get("posebusters"), "rdkit": versions.get("rdkit"), "preset": versions.get("preset")},
            "planned": answer.get("planned"), "inputs": answer.get("inputs")}


def _has_paired_complex(row: Dict[str, Any], listing: Dict[str, Any]) -> bool:
    engine = row["engine"]
    if engine not in PAIRED_FRAME_ENGINES or not listing.get("available"):
        return False
    poses = listing.get("poses") or []
    return any(p.get("has_induced_receptor") and (engine != "boltz2" or p.get("has_ligand", True)) for p in poses)


def _engine_doc(row: Dict[str, Any], listing: Dict[str, Any], rec_prov: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """None when the engine's poses can be checked; otherwise the engine's whole answer: not applicable, with the reason."""
    engine = row["engine"]
    frame = pose_layer.FRAME.get(engine, "receptor")
    if row["status"] != "done":
        return {"state": "not_applicable", "frame": frame, "reason": f"this molecule has no result from {engine}: {row.get('error') or row['status']}", "code": "VAL-NO-RESULT", "poses": [], **rec_prov}
    if engine in PAIRED_FRAME_ENGINES:
        if _has_paired_complex(row, listing):
            return None
        if engine == "boltz2":
            return {"state": "not_applicable", "frame": frame, "code": "VAL-BOLTZ2-FRAME", "poses": [], **rec_prov,
                    "reason": "Boltz-2 predicts the protein and the molecule together in its own frame. The published checks were not validated for such structures, so none is reported."}
        return {"state": "not_applicable", "frame": frame, "code": listing.get("code") or "VAL-ENGINE", "poses": [], **rec_prov,
                "reason": listing.get("reason") or f"{engine} uses a predicted receptor. These checks use the fixed docking receptor."}
    if engine not in RECEPTOR_FRAME_ENGINES:
        return {"state": "not_applicable", "frame": frame, "code": listing.get("code") or "VAL-ENGINE", "poses": [], **rec_prov,
                "reason": listing.get("reason") or f"{engine} uses a predicted receptor. These checks use the fixed docking receptor."}
    if not listing.get("available"):
        return {"state": "not_applicable", "frame": frame, "code": listing.get("code") or "VAL-NO-POSES", "poses": [], **rec_prov,
                "reason": listing.get("reason") or "this engine's poses are not saved"}
    return None


def wanted_poses(listing: Dict[str, Any], engine: str, scope: str) -> List[int]:
    """Pose numbers a request asks for: the engine's top pose and Ligandry's best pose, or every pose."""
    numbers = [int(p["n"]) for p in listing.get("poses", [])]
    if scope == "all":
        return numbers
    best = listing.get("best")
    top = {"autodock-gpu": best, "gnina": 1, "vina-gpu": 1}.get(engine, best)
    return [n for n in dict.fromkeys(x for x in (best, top) if x is not None) if n in numbers]


def ligand_doc(run_id: str, run: Dict[str, Any], rows: Sequence[Dict[str, Any]], run_directory: Path, prefix: Path,
               engine: Optional[str] = None, scope: str = "top", refresh: bool = False, only_pose: Optional[int] = None) -> Dict[str, Any]:
    """The report of one molecule: per engine, the poses asked for with their checks; `scope` is `top` (default) or `all`,
    `only_pose` asks for one pose of the one engine named in `engine`."""
    engines: Dict[str, Any] = {}
    wanted: List[Tuple[Dict[str, Any], int]] = []
    plan: Dict[str, Tuple[Dict[str, Any], Dict[str, Any], List[int], Dict[str, Any]]] = {}
    try:
        ref_rec_text, _ = pose_layer.receptor_pdb(run, Path(run_directory))
    except PoseError:
        ref_rec_text = None
    for row in rows:
        if engine and row["engine"] != engine:
            continue
        listing = pose_layer.list_poses(row, receptor_text=ref_rec_text) if row["status"] == "done" else {}
        rec_prov = pose_layer.engine_receptor_provenance(row["engine"], row, receptor_text=ref_rec_text)
        doc = _engine_doc(row, listing, rec_prov)
        if doc is not None:
            engines[row["engine"]] = doc
            continue
        numbers = [only_pose] if only_pose is not None and only_pose in [int(x["n"]) for x in listing.get("poses", [])] else \
            ([] if only_pose is not None else wanted_poses(listing, row["engine"], scope))
        plan[row["engine"]] = (row, listing, numbers, rec_prov)
        wanted.extend((row, n) for n in numbers)
    answers = compute(run_directory, run, wanted, prefix, refresh=refresh) if wanted else {}
    first: Optional[Dict[str, Any]] = None
    for eid, (row, listing, numbers, rec_prov) in plan.items():
        best = listing.get("best")
        top = {"autodock-gpu": best, "gnina": 1, "vina-gpu": 1}.get(eid, best)
        poses = [pose_doc(run_id, row, n, answers[(row["key"], n)], best, top) for n in numbers]
        first = first or next((answers[(row["key"], n)] for n in numbers if "error" not in answers[(row["key"], n)]), None)
        frame = "paired_receptor" if eid in PAIRED_FRAME_ENGINES else pose_layer.FRAME.get(eid, "receptor")
        engines[eid] = {"state": "value", "frame": frame, "scope": scope, "poses": poses,
                        "computed": len(poses), "total_poses": len(listing.get("poses", [])),
                        "best_pose_id": pose_layer.pose_id(row.get("key") or "", best) if best else None, **rec_prov}
    receptor = None
    if first:
        receptor = {"source": (first.get("inputs") or {}).get("receptor"), "frame": "docking", "sha256": (first.get("inputs") or {}).get("receptor_sha256"),
                    "cofactor_atoms": (first.get("inputs") or {}).get("cofactor_atoms")}
    versions = (first or {}).get("versions") or {}
    return {"ligand": rows[0]["ligand"] if rows else "", "diagnostic": True, "paper": PAPER,
            "tool": {"name": "PoseBusters", "version": versions.get("posebusters"), "rdkit": versions.get("rdkit"), "preset": versions.get("preset")} if first else None,
            "thresholds": (first or {}).get("thresholds") or None, "planned": (first or {}).get("planned"), "receptor": receptor, "engines": engines,
            "reference_url": "/api/validity/reference"}
