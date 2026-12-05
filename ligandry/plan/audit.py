"""The flexibility audit of a molecule set: cache, sampling and the background job that fills it.

Audits live under `<data dir>/audits/<set>/<options>/<name>.flex.json` next to the prepared files, keyed by the molecule
set and by everything that changes a preparation (options, seed, Meeko and RDKit versions). A plan reads what is cached,
starts one job for what is missing and reports the audit's state; a run later adopts the same files, which
`adopt_prepared` accepts only on a matching `options_hash` (I8). Sets above FULL_AUDIT_MAX molecules are audited on a
stratified sample before Start (UX_SPEC 4.6, 5.5) and the rest as they are prepared.

The job is a generic job of `ligandry.api.jobs` (kind `plan.audit`, API_CONTRACT 1.5, 11.3): `GET /api/jobs/{id}` is its
snapshot, `GET /api/jobs/{id}/events` and `GET /api/plan/{id}/events` its stream (`plan.audit.started`,
`plan.audit.ligand` per molecule as the worker prints it, `job.progress`, `plan.audit.finished`).
"""

from __future__ import annotations

import hashlib
import json
import random
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

from ..api import jobs as job_registry
from ..api.errors import LigandryError
from ..engines.base import Ligand
from ..prep.ligands import PrepResult, expected_hash, prepare_ligands
from ..prep.meeko_worker import canonical_json, read_pdbqt, safe_name
from ..prep.tools import PrepError

FULL_AUDIT_MAX = 2000                 # above this, a stratified sample is audited before Start (UX_SPEC 5.5 "about 2,000")
SAMPLE_METHOD = "stratified_sample"   # API_CONTRACT 7.2 `audit.method`
SAMPLE_METHOD_TEXT = "stratified sample by length and class"
JOB_KIND = "plan.audit"
_LOCK = threading.Lock()
JOBS: Dict[str, "AuditJob"] = {}


def ligand_sha(lig: Ligand) -> str:
    """What identifies a molecule in a set: its structure text or file bytes (not its name)."""
    h = hashlib.sha256()
    if lig.smiles:
        h.update(b"smiles:" + lig.smiles.strip().encode())
    if lig.sequence:
        h.update(b"sequence:" + lig.sequence.strip().upper().encode())
    for fmt in sorted(lig.files):
        try:
            h.update(f"{fmt}:".encode() + Path(lig.files[fmt]).read_bytes())
        except OSError:
            h.update(f"{fmt}:missing".encode())
    return h.hexdigest()


def set_hash(ligands: Sequence[Ligand]) -> str:
    return hashlib.sha256(canonical_json([[l.name, ligand_sha(l)] for l in ligands]).encode()).hexdigest()


def options_key(flex: dict, overrides: Dict[str, dict], seed: int, optimize: bool, versions: Dict[str, str]) -> str:
    return hashlib.sha256(canonical_json({"flexibility": flex, "overrides": overrides, "seed": seed, "optimize": optimize,
                                          "versions": versions}).encode()).hexdigest()


def ligand_dir(data_dir: Path, set_key: str, options: str) -> Path:
    return Path(data_dir) / "audits" / set_key[:16] / options[:16]


def expected_for(lig: Ligand, flex: dict, overrides: Dict[str, dict], versions: Dict[str, str], seed: int,
                 optimize: bool) -> Optional[str]:
    """The options_hash a cached audit of this ligand must carry: a worker hash, or the intake hash of a supplied PDBQT."""
    if "pdbqt" in lig.files:
        try:
            text = Path(lig.files["pdbqt"]).read_text(errors="ignore")
        except OSError:
            return None
        return "supplied:" + hashlib.sha256(text.encode("utf-8", "ignore")).hexdigest()
    return expected_hash(lig, flex, overrides.get(lig.name), versions, seed, optimize)


def cached_audits(ligands: Sequence[Ligand], directory: Path, expected: Callable[[Ligand], Optional[str]]
                  ) -> Dict[str, dict]:
    """Audits already on disk for these ligands, accepted only with the expected options_hash and a matching file."""
    out = {}
    for lig in ligands:
        path = directory / f"{safe_name(lig.name)}.flex.json"
        if not path.is_file():
            continue
        try:
            audit = json.loads(path.read_text())
        except ValueError:
            continue
        wanted = expected(lig)
        if not wanted or audit.get("options_hash") != wanted:
            continue
        if audit.get("source", {}).get("kind") != "supplied_pdbqt":
            pdbqt = directory / f"{safe_name(lig.name)}.pdbqt"
            if not pdbqt.is_file() or read_pdbqt(pdbqt.read_text(errors="ignore"))["branches"] != audit["counts"]["free"]:
                continue
        out[lig.name] = audit
    return out


def read_audit(directory: Path, name: str) -> Optional[dict]:
    """One audit file as written (no hash check: for the drawer of a plan whose options are known to match)."""
    path = Path(directory) / f"{safe_name(name)}.flex.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text())
    except ValueError:
        return None


def length_bucket(lig: Ligand) -> str:
    """A cheap size class for stratified sampling: residues for peptides, a heavy-atom proxy for SMILES, else the file."""
    if lig.sequence:
        return f"peptide:{(len(lig.sequence) // 3) * 3}"
    if lig.smiles:
        heavy = len(re.findall(r"Cl|Br|[A-GI-Za-gi-z]", lig.smiles))
        return f"smiles:{(heavy // 10) * 10}"
    return "file:" + "/".join(sorted(lig.files))


def stratified_sample(ligands: Sequence[Ligand], n: int, seed: int) -> List[Ligand]:
    """`n` molecules spread over the (class, length) strata in proportion, at least one per stratum, deterministic."""
    if n >= len(ligands):
        return list(ligands)
    strata: Dict[str, List[Ligand]] = {}
    for lig in ligands:
        strata.setdefault(length_bucket(lig), []).append(lig)
    rng = random.Random(seed)
    chosen: List[Ligand] = []
    keys = sorted(strata)
    for key in keys:                                                  # one from each stratum first, so rare classes are seen
        chosen.append(rng.choice(strata[key]))
    remaining = [l for key in keys for l in strata[key] if l not in chosen]
    rng.shuffle(remaining)
    chosen.extend(remaining[:max(0, n - len(chosen))])
    return chosen[:n]


@dataclass
class AuditJob:
    """The audit job as the planner sees it: a facade over the generic job (`job.id` is the public job id)."""
    job: job_registry.Job
    key: str
    total: int
    done: int = 0
    result: Optional[PrepResult] = None
    error: Optional[str] = None
    started: float = field(default_factory=time.time)                         # wall-clock moments (when it began and ended), not for subtracting: the clock steps back
    finished: Optional[float] = None
    began: float = field(default_factory=time.monotonic)
    seconds: Optional[float] = None                                           # how long it took, from the monotonic clock; set with `finished`

    def finish(self) -> None:
        self.seconds = max(0.0, time.monotonic() - self.began)
        self.finished = time.time()

    @property
    def id(self) -> str:
        return self.job.id

    @property
    def state(self) -> str:
        """queued | running | done | failed (the generic job's `finished` is this facade's `done`).

        `finished` is set the moment the last molecule is audited, before the job thread has refreshed the stored Plan and
        returned; the refresh runs in that window and must see `done`, or it stores the Plan as "audit running" and the
        `plan.audit.finished` event says `can_start: false` for a Plan that can start (the MODELS cross-stream note)."""
        if self.finished is not None and self.error is None:
            return "done"
        status = self.job.status
        if status == "finished":
            return "done"
        if status in ("failed", "cancelled"):
            return "failed"
        return status

    def to_dict(self) -> dict:
        return {"id": self.id, "state": self.state, "done": self.done, "total": self.total, "error": self.error}

    def wait(self, timeout: Optional[float] = None) -> None:
        self.job.closed.wait(timeout)


def get_job(job_id: str) -> Optional[AuditJob]:
    with _LOCK:
        return next((j for j in JOBS.values() if j.id == job_id), None)


def job_for_key(key: str) -> Optional[AuditJob]:
    with _LOCK:
        return JOBS.get(key)


def start_audit(key: str, ligands: Sequence[Ligand], directory: Path, prefix: Path, flex: dict,
                overrides: Dict[str, dict], seed: int, optimize: bool, workers: Optional[int] = None,
                timeout: Optional[float] = None, plan_id: Optional[str] = None, method: str = "full",
                sample_seed: Optional[int] = None,
                on_finished: Optional[Callable[[], Optional[Dict[str, Any]]]] = None) -> AuditJob:
    """Audit `ligands` into `directory` in the background; one job per key at a time (a second request attaches).

    `on_finished` (the API's refresh of the stored Plan) runs in the job thread once every molecule is audited and may
    return the refreshed plan document; `plan.audit.finished` then reports `can_start` and `decisions_opened` from it.
    """
    with _LOCK:
        existing = JOBS.get(key)
        if existing and existing.state in ("queued", "running"):
            return existing
    holder: Dict[str, AuditJob] = {}
    ready = threading.Event()                   # the facade exists before the job thread reads it
    ligands = list(ligands)

    def work(ctx: job_registry.JobContext) -> Any:
        ready.wait()
        audit_job = holder["job"]
        t0 = time.monotonic()
        ctx.emit("plan.audit.started", plan_id=plan_id, of=audit_job.total, method=method, seed=sample_seed)
        ctx.progress("auditing", 0, audit_job.total, label=f"Auditing molecule 0 of {audit_job.total}")
        flags_by_code: Dict[str, int] = {}

        def on_ligand(rec: dict) -> None:
            audit_job.done += 1
            audit = rec.get("audit") or {}
            flags = list(audit.get("flags", [])) if rec.get("ok") else ([] if rec.get("rdkit_strict") is not None else ["PREP_FAILED"])
            for flag in flags:
                flags_by_code[flag] = flags_by_code.get(flag, 0) + 1
            ctx.emit("plan.audit.ligand", plan_id=plan_id, name=rec["name"], ok=bool(rec.get("ok")),
                     free_bonds=audit.get("counts", {}).get("free") if rec.get("ok") else None, flags=flags,
                     prep_seconds=rec.get("seconds"), error=rec.get("error"), code=rec.get("code"), decisions_opened=[])
            ctx.progress("auditing", audit_job.done, audit_job.total,
                         label=f"Auditing molecule {audit_job.done} of {audit_job.total}")

        try:
            audit_job.result = prepare_ligands(ligands, directory, prefix, ("pdbqt", "sdf"), workers=workers, seed=seed,
                                               optimize=optimize, flexibility=flex, overrides=overrides, on_ligand=on_ligand,
                                               timeout=timeout)
        except (PrepError, ValueError, OSError) as exc:
            audit_job.error = str(exc)
            audit_job.finish()
            raise LigandryError(503, "E_WORKER_UNAVAILABLE", "The molecules could not be audited.",
                                cause=str(exc), effect="The plan cannot start until they are.") from exc
        audit_job.finish()
        refreshed = None
        if on_finished is not None:
            try:
                refreshed = on_finished()
            except Exception as exc:                               # noqa: BLE001  the stream still ends honestly
                audit_job.error = f"the plan could not be refreshed after the audit: {exc}"
        open_decisions = [d for d in (refreshed or {}).get("decisions", [])
                          if d.get("required", True) and not d.get("answered_by")]
        ctx.emit("plan.audit.finished", plan_id=plan_id, audited=audit_job.done, of=audit_job.total,
                 flags_by_code=flags_by_code, decisions_opened=len(open_decisions),
                 can_start=bool((refreshed or {}).get("can_start", False)), seconds=round(time.monotonic() - t0, 2))
        return {"kind": "plan", "id": plan_id} if plan_id else None

    job = job_registry.start(JOB_KIND, work, title="Checking how the molecules can move", cancellable=False)
    audit_job = AuditJob(job=job, key=key, total=len(ligands))
    holder["job"] = audit_job
    with _LOCK:
        JOBS[key] = audit_job
    ready.set()
    return audit_job
