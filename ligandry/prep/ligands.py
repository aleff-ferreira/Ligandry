"""Ligand preparation: SMILES, peptide sequences or structure files to the formats the engines read, each with its audit.

Formats are "pdbqt" (with a torsion tree), "sdf" (3D, with hydrogens) and the pseudo-format "smiles" (fills `Ligand.smiles`).

The RDKit/Meeko work happens in `meeko_worker.py`, run with the `rdkit-meeko` env's interpreter on chunks of the library in
parallel; this module splits the library, launches the workers, streams their records as they arrive (one per ligand, so
a long peptide is never mistaken for a hang) and collects results, audits and failures. Three things never happen here:
a prepared file is never reused when its `options_hash` differs (I8), a PDBQT the user supplied is never used without its
intake audit (I7) and no failure is ever turned into a rigid file (FX-12).
"""

from __future__ import annotations

import hashlib
import json
import os
import signal
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from ..engines.base import Ligand
from .meeko_worker import (AD4_TORSIONAL_KCAL_PER_BOND, SCHEMA, effective_flexibility, options_hash, read_pdbqt,
                           safe_name, source_sha)
from .tools import PrepError, find_tool

WORKER = Path(__file__).parent / "meeko_worker.py"
BUILDABLE = ("sdf", "mol2", "pdb")               # structure files the worker can start from (besides SMILES)
Record = Dict[str, Any]
_VERSIONS: Dict[Tuple[str, str], Dict[str, str]] = {}
_VERSIONS_LOCK = threading.Lock()


@dataclass
class PrepResult:
    ligands: List[Ligand]                        # same order as the input; files filled in where preparation worked
    errors: Dict[str, str] = field(default_factory=dict)       # ligand name -> why it could not be prepared
    codes: Dict[str, str] = field(default_factory=dict)        # ligand name -> stable error code
    torsions: Dict[str, int] = field(default_factory=dict)     # ligand name -> BRANCH lines in its PDBQT
    audits: Dict[str, dict] = field(default_factory=dict)      # ligand name -> FlexAudit (prepared, reused or intake audit)
    flags: Dict[str, List[str]] = field(default_factory=dict)  # ligand name -> flexibility flags
    seconds: Dict[str, float] = field(default_factory=dict)    # ligand name -> preparation time
    reused: List[str] = field(default_factory=list)            # ligands whose earlier file matched (I8)


def worker_python(prefix: Path, python: Optional[Path] = None) -> Path:
    """The interpreter that has RDKit and Meeko. `LIGANDRY_MEEKO_PYTHON` overrides it (tests use a stand-in worker)."""
    override = os.environ.get("LIGANDRY_MEEKO_PYTHON")
    if override:
        return Path(override)
    return Path(python) if python else find_tool(prefix, "meeko-python")


def worker_script(worker: Optional[Path] = None) -> Path:
    override = os.environ.get("LIGANDRY_MEEKO_WORKER")
    return Path(override) if override else Path(worker or WORKER)


def tool_versions(python: Path, worker: Path) -> Dict[str, str]:
    """Meeko and RDKit versions of the worker's environment, asked once per interpreter (they are part of options_hash)."""
    key = (str(python), str(worker))
    with _VERSIONS_LOCK:
        if key not in _VERSIONS:
            try:
                proc = subprocess.run([str(python), str(worker), "--versions"], capture_output=True, text=True,
                                      timeout=120, stdin=subprocess.DEVNULL)
                versions = json.loads(proc.stdout.strip().splitlines()[-1])
            except (OSError, ValueError, IndexError, subprocess.TimeoutExpired) as exc:
                raise PrepError(f"the preparation environment does not start ({python}): {exc}") from None
            if not {"meeko", "rdkit"} <= set(versions):
                raise PrepError(f"the preparation worker reported no versions: {proc.stdout[-200:]}")
            _VERSIONS[key] = versions
        return _VERSIONS[key]


def is_2d_sdf(path: Path) -> bool:
    """True when `path` is a V2000 SDF block (>= 2 atoms) whose atom z-coordinates are all zero."""
    try:
        if not path.is_file():
            return False
        lines = path.read_text(errors="ignore").splitlines()
        if len(lines) < 6 or "V3000" in lines[3]:
            return False
        natoms = int(lines[3][:3])
        if natoms < 2 or len(lines) < 4 + natoms:
            return False
        return max(abs(float(lines[4 + i][20:30])) for i in range(natoms)) <= 1e-3
    except (OSError, ValueError, IndexError):
        return False


def _needs(lig: Ligand, formats: Sequence[str]) -> List[str]:
    """Formats this ligand still lacks; "smiles" is a pseudo-format (the attribute, not a file)."""
    out: List[str] = []
    for f in formats:
        if f == "smiles":
            if not lig.smiles:
                out.append(f)
        elif f not in lig.files or (f == "sdf" and is_2d_sdf(lig.files["sdf"])):
            out.append(f)
    return out


def _source(lig: Ligand) -> Optional[dict]:
    path = next((lig.files[f] for f in BUILDABLE if f in lig.files), None)
    if path is not None or lig.smiles or lig.sequence:
        return {"name": lig.name, "path": str(path) if path else None, "smiles": lig.smiles, "sequence": lig.sequence}
    return None


def expected_hash(lig: Ligand, flexibility: Optional[dict], override: Optional[dict], versions: Dict[str, str],
                  seed: int, optimize: bool) -> Optional[str]:
    """The `options_hash` a preparation of this ligand must carry to be reusable (same function as the worker's)."""
    src = _source(lig)
    if src is None:
        return None
    return options_hash(effective_flexibility(flexibility, override), versions, seed, optimize, source_sha(src))


def adopt_prepared(ligands: Sequence[Ligand], directory: Path, expected: Callable[[Ligand], Optional[str]]
                   ) -> Tuple[List[Ligand], Dict[str, dict]]:
    """Pick up files an earlier attempt prepared in `directory`, but only when their audit's `options_hash` is the one
    this run expects (I8): a resumed run with other flexibility settings, another seed, another Meeko or another input
    re-prepares instead of docking a stale file. Returns the ligands and the adopted audits."""
    out, audits = [], {}
    for lig in ligands:
        files = dict(lig.files)
        old_sdf = files.get("sdf")
        pdbqt, flex_json = directory / f"{safe_name(lig.name)}.pdbqt", directory / f"{safe_name(lig.name)}.flex.json"
        if "pdbqt" not in files and pdbqt.is_file() and flex_json.is_file():
            try:
                audit = json.loads(flex_json.read_text())
            except ValueError:
                audit = None
            wanted = expected(lig)
            if (audit and wanted and audit.get("options_hash") == wanted
                    and read_pdbqt(pdbqt.read_text(errors="ignore"))["branches"] == audit.get("counts", {}).get("free")):
                files["pdbqt"] = pdbqt
                sdf = pdbqt.with_suffix(".sdf")
                if ("sdf" not in files or is_2d_sdf(files["sdf"])) and sdf.is_file() and not is_2d_sdf(sdf):
                    files["sdf"] = sdf
                audits[lig.name] = audit
        new_path = files.get("sdf") if lig.path is not None and old_sdf is not None and lig.path == old_sdf else lig.path
        out.append(replace(lig, files=files, path=new_path))
    return out, audits


def supplied_audit(name: str, path: Path, smiles: Optional[str], candidates: Optional[int]) -> dict:
    """The intake audit of a PDBQT the user brought (UX_SPEC 5.9): only what the file says can be read back."""
    text = path.read_text(errors="ignore")
    written = read_pdbqt(text)
    flags = ["SUPPLIED_FILE_UNAUDITED"]
    if written["branches"] == 0 and candidates:
        flags.insert(0, "RIGID_BODY")                                 # I5, I7: the converter-made rigid file
    return {"schema": SCHEMA, "ligand": name,
            "source": {"kind": "supplied_pdbqt", "conformer": "your prepared file, used as is",
                       "input_sha": hashlib.sha256(text.encode("utf-8", "ignore")).hexdigest()},
            "options": {"mode": "as_supplied"}, "options_hash": "supplied:" + hashlib.sha256(text.encode("utf-8", "ignore")).hexdigest(),
            "counts": {"free": written["branches"], "torsdof": written["torsdof"], "atoms": written["atoms"],
                       "pseudo_atoms": written["pseudo_atoms"], "atom_types": len(written["types"]),
                       "rdkit_strict": candidates, "candidates": candidates},
            "bonds": [], "drawing": None, "requested": {"freeze_applied": [], "freeze_ignored": []}, "limits": {},
            "flags": flags, "written": written,
            "penalty_kcal": {"per_free_bond": AD4_TORSIONAL_KCAL_PER_BOND,
                             "total": round(AD4_TORSIONAL_KCAL_PER_BOND * written["branches"], 2)},
            "supplied": {"smiles": smiles, "candidate_source": None if candidates is None else
                         ("remark_smiles" if written["smiles"] else "library_smiles")}}


def _run_chunk(python: Path, worker: Path, job_file: Path, items: List[dict], job: dict, timeout: Optional[float],
               on_record: Callable[[Record], None]) -> Tuple[Dict[str, Record], Optional[str]]:
    """Run the worker on one chunk, handing each record over as soon as the worker prints it."""
    job_file.write_text(json.dumps({**job, "items": items}))
    stderr_file = job_file.with_suffix(".stderr")
    records: Dict[str, Record] = {}
    with stderr_file.open("w") as stderr:
        try:
            proc = subprocess.Popen([str(python), str(worker), str(job_file)], stdout=subprocess.PIPE, stderr=stderr,
                                    stdin=subprocess.DEVNULL, text=True, start_new_session=True)
        except OSError as exc:
            return records, f"cannot start the preparation worker: {exc}"
        timed_out = threading.Event()

        def kill() -> None:
            timed_out.set()
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

        timer = threading.Timer(timeout, kill) if timeout else None
        if timer:
            timer.start()
        try:
            for line in proc.stdout:                                  # type: ignore[union-attr]
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                records[rec["name"]] = rec
                on_record(rec)
            proc.wait()
        finally:
            if timer:
                timer.cancel()
    if timed_out.is_set():
        return records, f"timed out after {timeout:.0f}s"
    if proc.returncode != 0:
        tail = stderr_file.read_text(errors="ignore").strip().splitlines()[-3:]
        return records, "worker crashed: " + " | ".join(tail)
    return records, None


def prepare_ligands(ligands: Sequence[Ligand], outdir: Path, prefix: Path, formats: Sequence[str] = ("pdbqt",),
                    workers: Optional[int] = None, chunk: int = 100, seed: int = 42, optimize: bool = True,
                    log: Optional[Callable[[str], None]] = None, timeout: Optional[float] = None,
                    python: Optional[Path] = None, worker: Optional[Path] = None,
                    flexibility: Optional[dict] = None, overrides: Optional[Dict[str, dict]] = None, reuse: bool = True,
                    on_ligand: Optional[Callable[[Record], None]] = None, dry_run: bool = False) -> PrepResult:
    """Make sure every ligand has a file in each of `formats` ("pdbqt", "sdf"), preparing the ones that lack it, and
    an audit of how it may move.

    `flexibility` is the screen's flexibility object (defaults when None), `overrides` per-ligand changes by name.
    A PDBQT supplied by the user is never regenerated; it gets an intake audit instead (flags `SUPPLIED_FILE_UNAUDITED`
    and, when its structure could bend but the file cannot, `RIGID_BODY`). Failures are collected in `errors` with a
    code in `codes`; they do not stop the rest of the library. `on_ligand` receives every worker record as it arrives.
    """
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)                         # job files live here even on a dry run
    flex = effective_flexibility(flexibility)                         # validates the object once; raises ValueError
    overrides = overrides or {}
    for name, override in overrides.items():
        effective_flexibility(flex, override)
    result = PrepResult([replace(l, files=dict(l.files)) for l in ligands])
    by_name = {l.name: l for l in result.ligands}
    for names in _collisions(result.ligands).values():                 # all lose: the user must rename, nothing is overwritten
        for name in names:
            others = ", ".join(f"'{n}'" for n in names if n != name)
            result.errors[name] = f"name collides with {others} after file-safe renaming"
            result.codes[name] = "NAME_COLLISION"
    todo, wanted, intake = [], set(), []
    for lig in result.ligands:
        if lig.name in result.errors:
            continue
        if "pdbqt" in lig.files:
            intake.append(lig)                                         # supplied by the user: audit, never regenerate (I7)
            continue                                                   # and never build another file beside it: the engines read it as supplied
        missing = _needs(lig, formats)
        if not missing:
            continue
        src = _source(lig)
        if src is None:
            result.errors[lig.name] = "no SMILES, sequence or 3D structure to prepare from"
            result.codes[lig.name] = "NO_STRUCTURE"
            continue
        if lig.name in overrides:
            src["flex"] = overrides[lig.name]
        todo.append(src)
        wanted.update(missing)
    for lig in intake:
        smiles = read_pdbqt(lig.files["pdbqt"].read_text(errors="ignore"))["smiles"] or lig.smiles
        if smiles:                                                     # the structure says how many bonds could twist
            todo.append({"name": lig.name, "smiles": smiles, "audit_only": True})
    if not todo:
        for lig in intake:                                             # files without a SMILES: the intake audit reads the file alone
            _finish_intake(result, lig, None, outdir, dry_run)
        return result
    try:
        python = worker_python(prefix, python)
    except PrepError as exc:
        for item in todo:                                              # without the environment nothing can be prepared,
            if item.get("audit_only"):                                 # but a supplied file is still audited from its text
                continue
            result.errors[item["name"]], result.codes[item["name"]] = str(exc), "PREP_ENV_MISSING"
        for lig in intake:
            _finish_intake(result, lig, None, outdir, dry_run)
        return result
    worker = worker_script(worker)
    job = {"outdir": str(outdir), "seed": seed, "optimize": optimize, "formats": sorted(wanted) or ["pdbqt"],
           "flexibility": flex, "reuse": reuse, "dry_run": dry_run}
    chunks = [todo[i:i + chunk] for i in range(0, len(todo), chunk)]
    jobs = outdir / ".jobs"
    jobs.mkdir(parents=True, exist_ok=True)
    done, lock = [0], threading.Lock()
    records: Dict[str, Record] = {}

    def on_record(rec: Record) -> None:
        with lock:
            records[rec["name"]] = rec
            done[0] += 1
            if log:
                log(f"prepared {done[0]}/{len(todo)} ligands")
        if on_ligand:
            on_ligand(rec)

    def run(index_chunk):
        index, items = index_chunk
        _, crash = _run_chunk(python, worker, jobs / f"chunk_{index:05d}.json", items, job, timeout, on_record)
        with lock:
            for item in items:
                if item["name"] not in records:
                    result.errors[item["name"]] = crash or "worker returned no result"
                    result.codes[item["name"]] = "TIMEOUT" if crash and crash.startswith("timed out") else "WORKER_CRASHED"

    with ThreadPoolExecutor(max_workers=max(1, workers or min(os.cpu_count() or 1, 8))) as pool:
        list(pool.map(run, enumerate(chunks)))
    for lig in intake:
        rec = records.get(lig.name)
        _finish_intake(result, lig, rec.get("rdkit_strict") if rec and rec.get("ok") else None, outdir, dry_run)
    for item in todo:
        if item.get("audit_only"):
            continue
        rec = records.get(item["name"])
        if rec is None:
            continue
        name = item["name"]
        if not rec.get("ok"):
            result.errors[name] = rec.get("error", "unknown error")
            result.codes[name] = rec.get("code", "PREP_FAILED")
            continue
        lig = by_name[name]
        old_sdf = lig.files.get("sdf")
        if rec.get("smiles") and not lig.smiles:
            lig.smiles = rec["smiles"]
        for fmt in ("pdbqt", "sdf"):
            if rec.get(fmt):
                lig.files[fmt] = Path(rec[fmt])
        if old_sdf is not None and lig.path == old_sdf and "sdf" in lig.files:
            lig.path = lig.files["sdf"]
        if "torsions" in rec:
            result.torsions[name] = rec["torsions"]
        if rec.get("audit"):
            result.audits[name] = rec["audit"]
            result.flags[name] = list(rec["audit"].get("flags", []))
        result.seconds[name] = rec.get("seconds", 0.0)
        if rec.get("reused"):
            result.reused.append(name)
    for lig in result.ligands:                       # keep `path` pointing at the most useful prepared file
        if lig.path is None and lig.files:
            lig.path = next(iter(lig.files.values()))
    return result


def _collisions(ligands: Sequence[Ligand]) -> Dict[str, List[str]]:
    """Names that become the same file name after file-safe renaming (the worker's `[^A-Za-z0-9_.-]` -> `_`)."""
    groups: Dict[str, List[str]] = {}
    for lig in ligands:
        groups.setdefault(safe_name(lig.name), []).append(lig.name)
    return {safe: names for safe, names in groups.items() if len(set(names)) > 1}


def _finish_intake(result: PrepResult, lig: Ligand, candidates: Optional[int], outdir: Path, dry_run: bool) -> None:
    path = lig.files["pdbqt"]
    audit = supplied_audit(lig.name, path, lig.smiles or read_pdbqt(path.read_text(errors="ignore"))["smiles"], candidates)
    result.audits[lig.name] = audit
    result.flags[lig.name] = list(audit["flags"])
    result.torsions[lig.name] = audit["counts"]["free"]
    if not dry_run:
        (outdir / f"{safe_name(lig.name)}.flex.json").write_text(json.dumps(audit))
