"""The flexibility audit of a molecule set: cache, sampling and the background job that fills it.

Audits live under `<data dir>/audits/<set>/<options>/<name>.flex.json` next to the prepared files, keyed by the molecule
set and by everything that changes a preparation (options, seed, Meeko and RDKit versions). A plan reads what is cached,
starts one job for what is missing and reports `completeness`; a run later adopts the same files, which `adopt_prepared`
accepts only on a matching `options_hash` (I8). Sets above FULL_AUDIT_MAX molecules are audited on a stratified sample
before Start (UX_SPEC 4.6, 5.5) and the rest as they are prepared.
"""

from __future__ import annotations

import hashlib
import json
import random
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence

from ..api.events import EventBuffer
from ..engines.base import Ligand
from ..prep.ligands import PrepResult, expected_hash, prepare_ligands
from ..prep.meeko_worker import canonical_json, read_pdbqt, safe_name
from ..prep.tools import PrepError

FULL_AUDIT_MAX = 2000                 # above this, a stratified sample is audited before Start (UX_SPEC 5.5 "about 2,000")
SAMPLE_METHOD = "stratified sample by length and class"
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
    id: str
    key: str
    total: int
    state: str = "queued"                      # queued | running | done | failed
    phase: str = "auditing"
    done: int = 0
    error: Optional[str] = None
    started: float = field(default_factory=time.time)
    finished: Optional[float] = None
    events: EventBuffer = field(default_factory=lambda: EventBuffer(maxlen=200000))
    result: Optional[PrepResult] = None
    thread: Optional[threading.Thread] = None

    def to_dict(self) -> dict:
        return {"id": self.id, "state": self.state, "phase": self.phase, "done": self.done, "total": self.total,
                "error": self.error}

    def wait(self, timeout: Optional[float] = None) -> None:
        if self.thread:
            self.thread.join(timeout)


def get_job(job_id: str) -> Optional[AuditJob]:
    with _LOCK:
        return next((j for j in JOBS.values() if j.id == job_id), None)


def start_audit(key: str, ligands: Sequence[Ligand], directory: Path, prefix: Path, flex: dict,
                overrides: Dict[str, dict], seed: int, optimize: bool, workers: Optional[int] = None,
                timeout: Optional[float] = None) -> AuditJob:
    """Audit `ligands` into `directory` in the background; one job per key at a time (a second request attaches)."""
    with _LOCK:
        job = JOBS.get(key)
        if job and job.state in ("queued", "running"):
            return job
        job = AuditJob(id=uuid.uuid4().hex[:12], key=key, total=len(ligands))
        JOBS[key] = job

    def emit(event: dict) -> None:
        job.events.append({"ts": time.time(), "scope": "job", "v": 1, **event})

    def on_ligand(rec: dict) -> None:
        job.done += 1
        audit = rec.get("audit") or {}
        emit({"type": "plan.audit.ligand", "name": rec["name"], "ok": bool(rec.get("ok")),
              "free_bonds": audit.get("counts", {}).get("free") if rec.get("ok") else None,
              "flags": list(audit.get("flags", [])) if rec.get("ok") else [], "prep_seconds": rec.get("seconds"),
              "error": rec.get("error"), "code": rec.get("code")})
        emit({"type": "job.progress", "phase": "auditing", "done": job.done, "total": job.total})

    def work() -> None:
        job.state = "running"
        emit({"type": "job.progress", "phase": "auditing", "done": 0, "total": job.total})
        try:
            job.result = prepare_ligands(ligands, directory, prefix, ("pdbqt", "sdf"), workers=workers, seed=seed,
                                         optimize=optimize, flexibility=flex, overrides=overrides, on_ligand=on_ligand,
                                         timeout=timeout)
            job.state = "done"
        except (PrepError, ValueError, OSError) as exc:
            job.state, job.error = "failed", str(exc)
        job.finished = time.time()
        emit({"type": "job.finished", "status": job.state, "result_ref": key, "error": job.error})

    job.thread = threading.Thread(target=work, daemon=True, name=f"audit-{job.id}")
    job.thread.start()
    return job
