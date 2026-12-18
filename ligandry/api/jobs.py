"""Generic jobs (UX_SPEC 11.1 rule 7, 11.2, 11.3; API_CONTRACT 1.5, 4.15, 11.3): work that outlasts a request runs
in a thread, reports through an event stream and can be cancelled.

A job is a callable that receives a ``JobContext``. It emits events, reports progress and polls ``cancelled`` (or
calls ``check_cancel()``) at safe points, because cancellation is cooperative: the thread is never killed, so
cleaning up a half-written file is the callable's job. Ingest, plan audit, doctor, export, bundle and redock use
this instead of private threads, so the page follows any of them the same way: ``GET /api/jobs/{id}`` is the
snapshot (the truth), ``GET /api/jobs/{id}/events`` the stream (v2 framing: ``id: <epoch>.<seq>``, ``event:``
names the type, ISO timestamps), ``POST /api/jobs/{id}/cancel`` the one control, ``GET /api/jobs`` the page.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple, Union

from fastapi import APIRouter, Header, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from .errors import ApiError, LigandryError, Subject
from .events import EventBuffer

log = logging.getLogger("ligandry.api.jobs")
router = APIRouter(prefix="/api/jobs", tags=["jobs"])

JobStatus = Literal["queued", "running", "finished", "failed", "cancelled"]
FINISHED = ("finished", "failed", "cancelled")
EPOCH = int(time.time())           # numbering restarts with the server; the page compares epochs when it reconnects
MAX_FINISHED = 200                 # finished jobs kept for late readers before the oldest is dropped
KEEPALIVE_S = 15.0
POLL_S = 0.1
PAGE_LIMIT, PAGE_DEFAULT = 1000, 200
_COLLECTION_KINDS = {"libraries": "library", "receptors": "target", "runs": "run", "drafts": "draft", "plan": "plan",
                     "exports": "export", "engines": "engine", "jobs": "job", "components": "component",
                     "install": "install"}
_KIND_URLS = {"library": "/api/libraries/{id}", "target": "/api/receptors/{id}", "run": "/api/runs/{id}",
              "draft": "/api/drafts/{id}", "plan": "/api/plan/{id}", "export": "/api/exports/{id}",
              "engine": "/api/engines/{id}", "job": "/api/jobs/{id}", "install": "/api/install/{id}"}
_URL = re.compile(r"^/api/([a-z_]+)/([^/?#]+)")
_EVENT_ID = re.compile(r"^(?:(\d+)\.)?(\d+)$")


# ---- models ----------------------------------------------------------------------------------------------------------------
class Progress(BaseModel):
    phase: Optional[str] = None
    done: Optional[int] = None
    total: Optional[int] = Field(None, description="null while unknown")
    indeterminate: bool = Field(False, description="no count to show: a spinner, not a bar")
    elapsed_s: float = 0.0


class JobEstimate(BaseModel):
    """API_CONTRACT 8.18: what a job will take, and how sure that is."""
    model_config = ConfigDict(extra="allow")
    kind: str
    title: str
    summary: str
    seconds: Dict[str, float]
    evidence: Literal["measured", "calibrated", "estimated"]
    stages: List[Dict[str, Any]]
    hardware: Dict[str, Any]
    cost: Dict[str, Any]
    notes: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)


class JobRef(BaseModel):
    """What an operation that takes longer than a request answers with (contract 1.5)."""
    job_id: str = Field(description="12 lowercase hex characters")
    kind: str = Field(description="library.ingest | receptor.prepare | plan.audit | doctor | export | ... (contract 1.5)")
    status: JobStatus
    events_url: str
    result_url: Optional[str] = Field(None, description="where the result is read once the job finished")


class JobOut(JobRef):
    id: str = Field(description="legacy alias of job_id; removed after M3")
    title: str
    created_at: str
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    progress: Progress
    result_ref: Optional[Subject] = Field(None, description="what the job produced (a receptor, an export, a report)")
    error: Optional[ApiError] = None
    last_event_seq: int = Field(-1, description="sequence number of the newest event; -1 when there is none")
    epoch: int
    cancellable: bool
    cancel_requested: bool = False


class Applied(BaseModel):
    sort: str
    filter: str
    q: str


class JobPage(BaseModel):
    """`Page<Job>` (contract 1.4): cursor paging, newest first."""
    rows: List[JobOut]
    next_cursor: Optional[str]
    total: int
    total_is_estimate: bool = False
    applied: Applied


class CancelOut(BaseModel):
    ok: bool = True
    status: Literal["cancelling"] = "cancelling"
    job: JobOut


class JobEvent(BaseModel):
    """The v2 envelope of contract 1.6 and 11.3 as the stream frames it (`ts` ISO-8601, `v` 2); fields beyond it
    are the type's payload. Every job event also carries `job_id` and `kind`."""
    model_config = ConfigDict(extra="allow")
    seq: int
    epoch: int
    ts: str
    scope: Literal["job"] = "job"
    v: Literal[2] = 2
    type: str
    job_id: str
    kind: str


class JobStartedEvent(JobEvent):
    type: Literal["job.started"]
    started_at: str
    cancellable: bool


class JobProgressEvent(JobEvent):
    type: Literal["job.progress"]
    phase: Optional[str] = None
    done: Optional[int] = None
    total: Optional[int] = None
    indeterminate: bool
    elapsed_s: float
    eta_s: Optional[float] = None
    label: str


class JobLogEvent(JobEvent):
    type: Literal["job.log"]
    lines: List[str]
    offset: int


class JobFinishedEvent(JobEvent):
    type: Literal["job.finished"]
    status: Literal["finished", "failed", "cancelled"]
    result_ref: Optional[Subject] = None
    result_url: Optional[str] = None
    error: Optional[ApiError] = None
    duration_s: float


class ResetEvent(JobEvent):
    """Sent first when the client's position was evicted or its epoch is not this server's: its view is stale."""
    type: Literal["reset"]
    as_of: int = Field(description="the first sequence number this stream still has")


class EndEvent(JobEvent):
    type: Literal["end"]


JobStreamEvent = Union[JobStartedEvent, JobProgressEvent, JobLogEvent, JobFinishedEvent, ResetEvent, EndEvent, JobEvent]
_VALIDATORS = {"job.started": JobStartedEvent, "job.progress": JobProgressEvent, "job.log": JobLogEvent,
               "job.finished": JobFinishedEvent, "reset": ResetEvent, "end": EndEvent}


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ---- the job ---------------------------------------------------------------------------------------------------------------
class JobCancelled(Exception):
    """Raised by ``JobContext.check_cancel()``; a callable that noticed ``cancelled`` may raise it itself."""


@dataclass
class Job:
    id: str
    kind: str
    title: str
    status: JobStatus = "queued"
    cancellable: bool = True
    created_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    progress: Progress = field(default_factory=Progress)
    result_ref: Optional[Subject] = None
    result_url: Optional[str] = None
    error: Optional[ApiError] = None
    events: EventBuffer = field(default_factory=lambda: EventBuffer(epoch=EPOCH, scope="job"))
    cancel: threading.Event = field(default_factory=threading.Event)
    closed: threading.Event = field(default_factory=threading.Event)   # set once `job.finished` is in the buffer
    lock: threading.Lock = field(default_factory=threading.Lock)
    # The same moments on the monotonic clock: the stamps above are what the page shows as times, these are what a duration is
    # made of (a wall clock that steps back, as a WSL2 host's does, would give a negative or a wrong one).
    _t_created: float = field(default_factory=time.monotonic, repr=False)
    _t_started: Optional[float] = field(default=None, repr=False)
    _t_finished: Optional[float] = field(default=None, repr=False)

    @property
    def finished(self) -> bool:
        return self.status in FINISHED

    def elapsed(self) -> float:
        start = self._t_started if self._t_started is not None else self._t_created
        end = self._t_finished if self._t_finished is not None else time.monotonic()
        return round(max(0.0, end - start), 3)

    def synthetic(self, type: str, seq: int, **payload: Any) -> Dict[str, Any]:
        """An event that is sent but not kept (`reset`, `end`), stamped like the buffer stamps the kept ones."""
        return {"seq": seq, "epoch": EPOCH, "ts": time.time(), "scope": "job", "v": 1, "type": type,
                "job_id": self.id, "kind": self.kind, **payload}

    def emit(self, type: str, **payload: Any) -> None:
        """Append one event. The known types are validated, so a malformed payload fails here, not in the browser."""
        event = {"type": type, "job_id": self.id, "kind": self.kind, **payload}
        model = _VALIDATORS.get(type)
        if model is not None:
            model.model_validate(_framed(self.synthetic(type, 0, **payload)))
        self.events.append(event)


class JobContext:
    """What a job callable gets: a way to report, and a way to notice a cancel request."""

    def __init__(self, job: Job):
        self._job = job
        self._log_offset = 0

    @property
    def id(self) -> str:
        return self._job.id

    @property
    def cancelled(self) -> bool:
        return self._job.cancel.is_set()

    def check_cancel(self) -> None:
        if self.cancelled:
            raise JobCancelled()

    def progress(self, phase: Optional[str] = None, done: Optional[int] = None, total: Optional[int] = None, *,
                 label: Optional[str] = None, eta_s: Optional[float] = None, indeterminate: Optional[bool] = None) -> None:
        """Report where the job is. Without a count (`done` or `total` None) the page shows a spinner."""
        if indeterminate is None:
            indeterminate = done is None or total is None
        progress = Progress(phase=phase, done=done, total=total, indeterminate=indeterminate,
                            elapsed_s=self._job.elapsed())
        with self._job.lock:
            self._job.progress = progress
        self._job.emit("job.progress", **progress.model_dump(), eta_s=eta_s, label=label or phase or self._job.title)

    def log(self, *lines: str) -> None:
        """Lines of a tool's output, verbatim (`job.log`); `offset` counts from the job's first line."""
        if not lines:
            return
        self._job.emit("job.log", lines=list(lines), offset=self._log_offset)
        self._log_offset += len(lines)

    def emit(self, type: str, **payload: Any) -> None:
        self._job.emit(type, **payload)


# ---- the registry ----------------------------------------------------------------------------------------------------------
_jobs: "OrderedDict[str, Job]" = OrderedDict()
_lock = threading.Lock()


def _evict_locked() -> None:
    finished = [job for job in _jobs.values() if job.finished]
    for old in finished[:max(0, len(finished) - MAX_FINISHED)]:
        del _jobs[old.id]


def subject_for_url(url: str) -> Optional[Subject]:
    """`/api/libraries/abc` -> Subject(library, abc); None for a URL that names no known collection."""
    found = _URL.match(url or "")
    if not found:
        return None
    kind = _COLLECTION_KINDS.get(found.group(1))
    return Subject(kind=kind, id=found.group(2)) if kind else None


def url_for_subject(subject: Subject) -> Optional[str]:
    pattern = _KIND_URLS.get(subject.kind)
    return pattern.format(id=subject.id) if pattern else None


def _result(ref: Any, job: Job) -> Tuple[Optional[Subject], Optional[str]]:
    """What a callable returned: a URL, a `Subject` (or its dict), or nothing."""
    if ref is None:
        return None, None
    if isinstance(ref, Subject):
        return ref, url_for_subject(ref)
    if isinstance(ref, dict) and "kind" in ref and "id" in ref:
        subject = Subject(kind=str(ref["kind"]), id=str(ref["id"]))
        return subject, ref.get("url") or url_for_subject(subject)
    if isinstance(ref, str):
        return subject_for_url(ref), ref
    log.warning("job %s (%s) returned %r, not a result reference; ignoring it", job.id, job.kind, ref)
    return None, None


def _run(job: Job, fn: Callable[[JobContext], Any]) -> None:
    with job.lock:
        job.status, job.started_at, job._t_started = "running", time.time(), time.monotonic()
    job.emit("job.started", started_at=_iso(job.started_at), cancellable=job.cancellable)
    subject, url, error = None, None, None
    try:
        subject, url = _result(fn(JobContext(job)), job)
        status: JobStatus = "finished"
    except JobCancelled:
        status = "cancelled"
    except LigandryError as exc:
        status, error = "failed", exc.error
    except Exception as exc:                                        # noqa: BLE001  the page needs an answer, never a dead stream
        log.exception("job %s (%s) failed", job.id, job.kind)
        status = "failed"
        error = ApiError(code="E_JOB_FAILED", severity="failure", title=f"{job.title} did not finish.",
                         cause=str(exc) or None, effect="Nothing was changed.", subject=Subject(kind="job", id=job.id))
    with job.lock:
        job.status, job.result_ref, job.result_url, job.error, job.finished_at = status, subject, url, error, time.time()
        job._t_finished = time.monotonic()
        job.progress = Progress(phase=job.progress.phase, done=job.progress.done, total=job.progress.total,
                                indeterminate=job.progress.indeterminate, elapsed_s=job.elapsed())
    try:
        job.emit("job.finished", status=status, result_ref=subject.model_dump() if subject else None, result_url=url,
                 error=error.model_dump(mode="json") if error else None, duration_s=job.elapsed())
    finally:                                                        # even if the event cannot be built, readers must be released
        job.closed.set()


def start(kind: str, fn: Callable[[JobContext], Any], *, title: str = "", cancellable: bool = True) -> Job:
    """Run ``fn`` in a daemon thread. It returns the result reference: a URL such as ``/api/libraries/{id}``, a
    ``Subject`` or None. Raising fails the job with the error object (a ``LigandryError`` keeps its code); raising
    ``JobCancelled`` ends it as cancelled. ``cancellable=False`` is for a kind that cannot stop part-way."""
    job = Job(id=secrets.token_hex(6), kind=kind, title=title or kind, cancellable=cancellable)
    with _lock:
        _evict_locked()
        _jobs[job.id] = job
    threading.Thread(target=_run, args=(job, fn), daemon=True, name=f"job-{job.id}").start()
    return job


def get(job_id: str) -> Optional[Job]:
    with _lock:
        return _jobs.get(job_id)


def request_cancel(job: Job) -> bool:
    """Ask the job to stop; False when it has already finished or cannot stop part-way."""
    with job.lock:
        if job.finished or not job.cancellable:
            return False
        job.cancel.set()
        return True


def to_out(job: Job) -> JobOut:
    with job.lock:
        progress = job.progress if job.finished else Progress(phase=job.progress.phase, done=job.progress.done,
                                                                total=job.progress.total,
                                                                indeterminate=job.progress.indeterminate,
                                                                elapsed_s=job.elapsed())
        return JobOut(job_id=job.id, id=job.id, kind=job.kind, title=job.title, status=job.status,
                      events_url=f"/api/jobs/{job.id}/events", result_url=job.result_url,
                      created_at=_iso(job.created_at), started_at=_iso(job.started_at) if job.started_at else None,
                      finished_at=_iso(job.finished_at) if job.finished_at else None, progress=progress,
                      result_ref=job.result_ref, error=job.error, cancel_requested=job.cancel.is_set(),
                      last_event_seq=len(job.events) - 1, epoch=EPOCH, cancellable=job.cancellable)


def ref_of(job: Job) -> JobRef:
    """The `JobRef` a 202 answer carries (contract 1.5)."""
    with job.lock:
        return JobRef(job_id=job.id, kind=job.kind, status=job.status, events_url=f"/api/jobs/{job.id}/events",
                      result_url=job.result_url)


# ---- cursors (contract 1.4; the helpers are shared with other paged collections) -----------------------------------------
def encode_cursor(offset: int, view: str) -> str:
    raw = json.dumps({"o": offset, "v": view}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: Optional[str], view: str) -> int:
    """The offset a cursor stands for, or 422 `E_CURSOR` when it came from another view (sort or filter)."""
    if not cursor:
        return 0
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        doc = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        offset, seen = int(doc["o"]), str(doc["v"])
    except (ValueError, KeyError, TypeError):
        offset, seen = -1, ""
    if offset < 0 or seen != view:
        raise LigandryError(422, "E_CURSOR", "This page cursor belongs to another view.",
                            cause="The sort or the filter changed since the cursor was issued.",
                            effect="Nothing was changed.", severity="invalid")
    return offset


# ---- routes ----------------------------------------------------------------------------------------------------------------
def _get(job_id: str) -> Job:
    job = get(job_id)
    if job is None:
        raise LigandryError(404, "E_NOT_FOUND", f"Unknown job '{job_id}'.", subject=Subject(kind="job", id=job_id))
    return job


@router.get("", response_model=JobPage)
def list_jobs(kind: Optional[str] = Query(None, description="only jobs of this kind"),
              status: Optional[JobStatus] = Query(None), cursor: Optional[str] = Query(None),
              limit: int = Query(PAGE_DEFAULT, ge=1, le=PAGE_LIMIT)) -> JobPage:
    """Every job this server knows, newest first (finished ones are dropped after the newest 200)."""
    clauses = [f"kind={kind}" if kind else "", f"status={status}" if status else ""]
    view = ";".join(c for c in clauses if c)
    offset = decode_cursor(cursor, view)
    with _lock:
        rows = [job for job in reversed(list(_jobs.values()))
                if (not kind or job.kind == kind) and (not status or job.status == status)]
    page = rows[offset:offset + limit]
    after = offset + limit
    return JobPage(rows=[to_out(job) for job in page], next_cursor=encode_cursor(after, view) if after < len(rows) else None,
                   total=len(rows), total_is_estimate=False, applied=Applied(sort="-created_at", filter=view, q=""))


@router.get("/{job_id}", response_model=JobOut)
def job_state(job_id: str) -> JobOut:
    return to_out(_get(job_id))


@router.post("/{job_id}/cancel", response_model=CancelOut, status_code=202)
def cancel_job(job_id: str) -> CancelOut:
    """Cooperative: the job stops at its next safe point and ends as `cancelled`."""
    job = _get(job_id)
    subject = Subject(kind="job", id=job.id)
    if not job.cancellable:
        raise LigandryError(409, "NOT_CANCELLABLE", "This job cannot be stopped part-way.",
                            cause=f"A {job.kind} job runs to its end once started.", effect="It keeps running.",
                            subject=subject)
    if not request_cancel(job):
        raise LigandryError(409, "NOT_CANCELLABLE", "This job has already finished.", cause=f"Its status is {job.status}.",
                            effect="Nothing was changed.", subject=subject)
    return CancelOut(job=to_out(job))


def _framed(event: Dict[str, Any]) -> Dict[str, Any]:
    """The buffer's envelope (`ts` epoch float, `v` 1) as the v2 stream sends it (`ts` ISO-8601, `v` 2)."""
    ts = event.get("ts")
    return {**event, "ts": _iso(ts) if isinstance(ts, (int, float)) else ts, "v": 2}


def _frame(event: Dict[str, Any], *, kept: bool = True) -> str:
    """One SSE frame (contract 1.6). Only kept events carry an `id:`, so `Last-Event-ID` never points at a synthetic
    one; `event:` names the type so `addEventListener(type, ...)` works."""
    data = json.dumps(_framed(event), default=str)
    head = f"id: {event['epoch']}.{event['seq']}\n" if kept else ""
    return f"{head}event: {event['type']}\ndata: {data}\n\n"


def _resume_position(last_event_id: Optional[str], after: Optional[int], epoch: Optional[int]) -> Tuple[int, Optional[int]]:
    """(first sequence wanted, the epoch the client was at or None) from `Last-Event-ID` or `?after=&epoch=`."""
    if last_event_id:
        found = _EVENT_ID.match(last_event_id.strip())
        if found:
            return int(found.group(2)) + 1, int(found.group(1)) if found.group(1) is not None else epoch
        return 0, epoch
    if after is not None:
        return after + 1, epoch
    return 0, None


@router.get("/{job_id}/events", response_class=StreamingResponse,
            responses={200: {"model": JobStreamEvent, "content": {"text/event-stream": {}},
                             "description": "Server-sent events, v2 framing (contract 1.6): `id: <epoch>.<seq>`, "
                                            "`event:` names the type; resume with `Last-Event-ID` or `?after=&epoch=`; "
                                            "`reset` first when the position is gone; `: keepalive` every 15 s; "
                                            "`job.finished` then `end` close the stream."}})
async def job_events(job_id: str, last_event_id: Optional[str] = Header(None),
                     after: Optional[int] = Query(None, ge=-1), epoch: Optional[int] = Query(None)) -> StreamingResponse:
    job = _get(job_id)
    seq, seen_epoch = _resume_position(last_event_id, after, epoch)

    async def gen():
        position = seq
        if seen_epoch is not None and seen_epoch != EPOCH:           # numbering restarted: the client's view is stale
            position = job.events.first_available
            yield _frame(job.synthetic("reset", position, as_of=position), kept=False)
        elif job.events.evicted(position):                            # the tail is gone: the client's view is stale
            position = job.events.first_available
            yield _frame(job.synthetic("reset", position, as_of=position), kept=False)
        last_sent = time.monotonic()
        while True:
            items, position = job.events.since(position)
            for event in items:
                yield _frame(event)
                last_sent = time.monotonic()
                if event["type"] == "job.finished":
                    yield _frame(job.synthetic("end", position), kept=False)
                    return
            if not items and job.closed.is_set():                     # a late reader that already has everything
                yield _frame(job.synthetic("end", position), kept=False)
                return
            if time.monotonic() - last_sent >= KEEPALIVE_S:
                yield ": keepalive\n\n"
                last_sent = time.monotonic()
            await asyncio.sleep(POLL_S)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
