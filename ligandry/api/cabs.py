"""CABS-flex studies (API_CONTRACT 10A): protein flexibility, peptide models and peptide docking.

`GET /api/cabs/capabilities` says whether the optional `cabs-flex` component is installed and working and what it offers;
`POST /api/cabs/estimate` answers what a study would take before it is started; `POST /api/cabs/studies` starts one as a job
(202 with the job and the study); `GET /api/cabs/studies/{id}` and `/result` read it; the models and tables are files under `/files/`;
`POST /api/cabs/studies/{id}/models/{n}/target` makes a model of a flexibility study a target. The simulation runs in the CABS-flex
environment (`ligandry.cabs_worker`); without it the routes answer 503 `E_CABS_TOOL_MISSING` with an install fix.
"""

from __future__ import annotations

import mimetypes
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from .. import cabs as cabs_layer
from ..record import redact
from . import capabilities, jobs
from .errors import Fix, LigandryError, Subject
from .receptors import ReceptorDoc, _public
from .runstate import prefix_dir

router = APIRouter(prefix="/api/cabs", tags=["cabs"])


class CabsPeptideIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sequence: str = Field(min_length=2, description="one-letter codes of the 20 standard amino acids")
    secondary_structure: Optional[str] = Field(None, description="one letter per residue: C coil, H helix, E strand, T turn")
    cyclic: bool = Field(False, description="close the backbone from the last residue to the first (needs MODELLER)")
    disulfides: List[List[int]] = Field(default_factory=list, description="pairs of cysteine numbers (needs MODELLER)")


class CabsSamplingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    annealing: Optional[int] = Field(None, ge=1, description="annealing cycles (CABS-flex -a)")
    cycles: Optional[int] = Field(None, ge=1, description="Monte Carlo cycles per annealing cycle (-y); one snapshot each")
    steps: Optional[int] = Field(None, ge=1, description="Monte Carlo steps between snapshots (-s)")
    replicas: Optional[int] = Field(None, ge=1, description="replicas exchanged between temperatures (-r)")
    temperature: Optional[List[float]] = Field(None, min_length=2, max_length=2, description="start and end of the reduced temperature (-t)")


class CabsRestraintIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    a: str = Field(description="residue:chain, for example 12:A; a peptide is PEP1")
    b: str
    distance: float = Field(8.0, gt=0, description="angstroms")
    weight: float = Field(1.0, ge=0, le=1)
    kind: Literal["ca", "sc"] = Field("ca", description="C-alpha or side-chain pseudo-atom")


class CabsSiteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    residues: List[str] = Field(min_length=1, description="receptor residues the peptide should touch, written number:chain")
    weight: float = Field(0.5, gt=0, le=1)


class CabsStudyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["flex", "peptide", "dock"]
    name: Optional[str] = Field(None, max_length=120)
    target_id: Optional[str] = Field(None, description="the protein (a target); needed by `flex` and `dock`")
    chains: Optional[List[str]] = Field(None, description="chains of the target to use; all of its protein chains when absent")
    peptide: Optional[CabsPeptideIn] = Field(None, description="needed by `peptide` and `dock`")
    preset: Literal["quick", "standard", "thorough"] = "standard"
    mode: Optional[Literal["flexible", "rigid", "plddt", "unleashed"]] = Field(None, description="how tightly the receptor is held to its structure")
    sampling: Optional[CabsSamplingIn] = None
    seed: Optional[int] = Field(None, ge=0, le=2 ** 31 - 1)
    models: int = Field(10, ge=1, description="representative models to keep (cluster medoids); at most one for each snapshot the simulation keeps")
    minimize: bool = Field(True, description="relax the rebuilt models with OpenMM to remove clashes")
    restraints: List[CabsRestraintIn] = Field(default_factory=list)
    site: Optional[CabsSiteIn] = Field(None, description="`dock`: a hint of where the peptide binds")
    keep_raw: bool = Field(False, description="keep CABS-flex's own trajectories and cluster files (tens of megabytes)")


class CabsStudySummary(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    kind: Literal["flex", "peptide", "dock"]
    name: str
    status: Literal["queued", "running", "done", "failed", "cancelled", "interrupted"]
    stage: Optional[str] = None
    created_at: str
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    job_id: Optional[str] = None
    target: Optional[Dict[str, Any]] = None
    chains: List[str] = Field(default_factory=list)
    peptide: Optional[Dict[str, Any]] = None
    preset: Optional[str] = None
    sizes: Dict[str, Any] = Field(default_factory=dict)
    estimate_seconds: Optional[float] = None
    total_seconds: Optional[float] = None
    error: Optional[Dict[str, Any]] = None
    headline: Optional[Dict[str, Any]] = None


class CabsStudyDoc(CabsStudySummary):
    """The study as stored: the plan CABS-flex was given, the estimate made before it ran, and the notes and timings after."""
    plan: Dict[str, Any] = Field(default_factory=dict)
    estimate: Optional[Dict[str, Any]] = None
    notes: List[str] = Field(default_factory=list)
    notices: List[str] = Field(default_factory=list)
    versions: Optional[Dict[str, Any]] = None
    timings: Optional[Dict[str, Any]] = None
    input: Optional[Dict[str, Any]] = None


class CabsStudyList(BaseModel):
    studies: List[CabsStudySummary]
    total: int


class CabsStarted(jobs.JobRef):
    study_id: str
    study: CabsStudySummary


class CabsCapabilities(BaseModel):
    model_config = ConfigDict(extra="allow")
    installed: bool
    ready: bool
    reason: Optional[Dict[str, Any]] = None
    fixes: List[Dict[str, Any]] = Field(default_factory=list)
    engine: Literal["supervisor", "toolchain", "none"]
    hosted: bool
    kinds: List[str]
    presets: List[str]
    modes: List[str]
    citation: Dict[str, str]
    also_cite: List[Dict[str, str]] = Field(default_factory=list, description="the tools the models are rebuilt and relaxed with, each with the reason it is cited")
    versions: Optional[Dict[str, Any]] = None
    modeller: bool = False
    cyclic: bool = False


class CabsResult(BaseModel):
    """What the worker wrote after the study: per-residue values, the models, contacts and, for a docking, the interface."""
    model_config = ConfigDict(extra="allow")
    schema_: int = Field(alias="schema")
    kind: str
    versions: Dict[str, Any]
    models: List[Dict[str, Any]]
    residues: List[Dict[str, Any]]
    files: List[Dict[str, Any]]


class CabsControl(BaseModel):
    state: str
    message: str


class CabsDeleted(BaseModel):
    deleted: bool
    freed_bytes: int


def _refuse(exc: cabs_layer.CabsError) -> LigandryError:
    fixes = [Fix(id="install", label="Install CABS-flex", kind="install", component=exc.install)] if exc.install else []
    return LigandryError(exc.status if exc.status in (404, 409, 422, 500, 503) else 500, exc.code, exc.title, cause=redact(exc.cause),
                         effect="Nothing was changed.", fixes=fixes, fields=exc.fields)


def _plan(body: CabsStudyIn) -> Dict[str, Any]:
    try:
        return cabs_layer.normalise(body.model_dump(exclude_none=True), prefix_dir())
    except cabs_layer.CabsError as exc:
        raise _refuse(exc)


def _reconciled(study: Dict[str, Any]) -> Dict[str, Any]:
    """A study that says it is running with no job behind it was cut off by the server stopping: say so instead of showing a spinner forever."""
    if study["status"] in ("queued", "running"):
        job = jobs.get(study.get("job_id") or "")
        if job is None:
            doc = {"code": "E_CABS_INTERRUPTED", "title": "Ligandry stopped while this study was running.",
                   "cause": "The simulation ended with it. Start the study again; nothing of the unfinished run is kept."}
            return cabs_layer.update(study["id"], lambda s: s.update(status="interrupted", stage=None, error=doc, finished_at=cabs_layer.now()))
    return study


def _load(study_id: str) -> Dict[str, Any]:
    try:
        return _reconciled(cabs_layer.load(study_id))
    except cabs_layer.CabsError as exc:
        raise _refuse(exc)


def _public_study(study: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(study)
    out["plan"] = {k: v for k, v in (study.get("plan") or {}).items() if k not in ("input_notes",)}
    return redact(out)


def _start_job(study: Dict[str, Any]) -> jobs.Job:
    study_id = study["id"]
    title = f"{cabs_layer.TITLES[study['kind']]}: {study['name']}" if not study["name"].startswith(cabs_layer.TITLES[study["kind"]]) else study["name"]

    def work(ctx: jobs.JobContext) -> Dict[str, str]:
        ctx.progress("setup", 0, 1000, label="Starting CABS-flex")
        try:
            cabs_layer.run(study_id, progress=lambda stage, done, total, label=None, eta_s=None: ctx.progress(stage, done, total, label=label, eta_s=eta_s),
                           log=lambda line: ctx.log(line), cancelled=lambda: ctx.cancelled, prefix=prefix_dir())
        except cabs_layer.Cancelled:
            raise jobs.JobCancelled()
        except cabs_layer.CabsError as exc:
            raise LigandryError(exc.status if exc.status in (404, 409, 422, 500, 503) else 500, exc.code, exc.title, cause=redact(exc.cause),
                                effect="The study was not completed.", subject=Subject(kind="cabs", id=study_id))
        return {"kind": "cabs", "id": study_id, "url": f"/api/cabs/studies/{study_id}"}

    return jobs.start(cabs_layer.JOB_KINDS[study["kind"]], work, title=title, cancellable=True)


@router.get("/capabilities", response_model=CabsCapabilities)
def get_capabilities() -> Dict[str, Any]:
    """Whether CABS-flex is installed and working, what it offers (cyclic peptides need MODELLER) and how its engine is built."""
    return redact(cabs_layer.capabilities(prefix_dir()))


@router.post("/estimate", response_model=jobs.JobEstimate, responses={422: {"description": "The request cannot run; `error.fields` says which field."}})
def estimate_study(body: CabsStudyIn) -> Dict[str, Any]:
    """The time and hardware a study would take, from the fit of this program's own runs, before anything is started. The same numbers are
    stored with the study and shown to whoever approves it."""
    return cabs_layer.estimate(_plan(body))


@router.get("/studies", response_model=CabsStudyList)
def list_studies(kind: Optional[Literal["flex", "peptide", "dock"]] = None, status: Optional[str] = None,
                 target_id: Optional[str] = Query(None, description="only studies of this target"), limit: int = Query(200, ge=1, le=1000)) -> Dict[str, Any]:
    studies = [_reconciled(s) for s in cabs_layer.list_studies()]
    if kind:
        studies = [s for s in studies if s["kind"] == kind]
    if status:
        studies = [s for s in studies if s["status"] == status]
    if target_id:
        studies = [s for s in studies if (s.get("target") or {}).get("id") == target_id]
    return {"studies": [redact(cabs_layer.summary(s)) for s in studies[:limit]], "total": len(studies)}


@router.post("/studies", status_code=202, response_model=CabsStarted,
             responses={422: {"description": "The request cannot run; `error.fields` says which field."},
                        503: {"description": "`E_CABS_TOOL_MISSING`: the optional cabs-flex component is not installed; `error.fixes` installs it."}})
def start_study(body: CabsStudyIn) -> Dict[str, Any]:
    """Check the request, store the study and start it as a job. 202 with the job (`events_url` streams its progress) and the study."""
    try:
        study = cabs_layer.create(body.model_dump(exclude_none=True), prefix_dir())
    except cabs_layer.CabsError as exc:
        raise _refuse(exc)
    job = _start_job(study)
    study = cabs_layer.update(study["id"], lambda s: s.update(job_id=job.id))
    return {**jobs.ref_of(job).model_dump(), "study_id": study["id"], "study": redact(cabs_layer.summary(study))}


@router.get("/studies/{study_id}", response_model=CabsStudyDoc)
def get_study(study_id: str) -> Dict[str, Any]:
    return _public_study(_load(study_id))


@router.get("/studies/{study_id}/result", response_model=CabsResult, response_model_by_alias=True)
def get_result(study_id: str) -> Dict[str, Any]:
    """The worker's answer: every residue with its fluctuation, the models with their numbers, the contacts, and for a docking the interface."""
    study = _load(study_id)
    if study["status"] != "done":
        raise LigandryError(409, "E_CABS_NO_RESULT", "This study has no result yet.", cause=f"Its status is {study['status']}.", effect="Nothing was changed.",
                            subject=Subject(kind="cabs", id=study_id))
    try:
        return cabs_layer.result(study_id)
    except cabs_layer.CabsError as exc:
        raise _refuse(exc)


@router.get("/studies/{study_id}/files/{name:path}", response_class=FileResponse,
            responses={200: {"description": "A model, the ensemble, a table or the saved trajectory.", "content": {"chemical/x-pdb": {}, "text/tab-separated-values": {},
                                                                                                                   "application/octet-stream": {}}}})
def get_file(study_id: str, name: str, download: int = Query(0, ge=0, le=1, description="1: send as an attachment")) -> FileResponse:
    try:
        path = cabs_layer.file_path(study_id, name)
    except cabs_layer.CabsError as exc:
        raise _refuse(exc)
    media = {".pdb": "chemical/x-pdb", ".tsv": "text/tab-separated-values", ".cbs": "application/octet-stream"}.get(path.suffix) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return FileResponse(path, media_type=media, filename=f"cabs-{study_id[:6]}-{path.name}" if download else None,
                        headers={"Cache-Control": "private, max-age=3600"})


@router.post("/studies/{study_id}/cancel", status_code=202, response_model=CabsControl)
def cancel_study(study_id: str) -> Dict[str, Any]:
    study = _load(study_id)
    job = jobs.get(study.get("job_id") or "")
    if study["status"] not in ("queued", "running") or job is None or not jobs.request_cancel(job):
        raise LigandryError(409, "E_CONFLICT", "This study is not running.", cause=f"Its status is {study['status']}.", effect="Nothing was changed.",
                            subject=Subject(kind="cabs", id=study_id))
    return {"state": "stopping", "message": "CABS-flex is being stopped. Nothing of the unfinished run is kept."}


@router.delete("/studies/{study_id}", response_model=CabsDeleted)
def delete_study(study_id: str) -> Dict[str, Any]:
    study = _load(study_id)
    if study["status"] in ("queued", "running"):
        raise LigandryError(409, "E_CONFLICT", "Stop this study before deleting it.", effect="Nothing was changed.", subject=Subject(kind="cabs", id=study_id))
    try:
        return {"deleted": True, "freed_bytes": cabs_layer.delete(study_id)}
    except cabs_layer.CabsError as exc:
        raise _refuse(exc)


@router.post("/studies/{study_id}/models/{n}/target", status_code=201, response_model=ReceptorDoc)
def model_as_target(study_id: str, n: int) -> Dict[str, Any]:
    """Make model `n` (1-based) of a flexibility study a target: the model's file with the saved boxes of the parent, which a model keeps the frame
    of. The protein only; cofactors, ions and waters of the parent are not in a CABS-flex model."""
    _load(study_id)
    try:
        return _public(cabs_layer.model_to_target(study_id, n, prefix_dir()))
    except cabs_layer.CabsError as exc:
        raise _refuse(exc)


capabilities.enable_when("cabs_flex", lambda: cabs_layer.available(prefix_dir()))
capabilities.enable_when("cabs_peptide", lambda: cabs_layer.available(prefix_dir()))
capabilities.enable_when("cabs_dock", lambda: cabs_layer.available(prefix_dir()))
