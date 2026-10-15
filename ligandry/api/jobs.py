"""Generic jobs (UX_SPEC 11.1 rule 7, 11.2, 11.3): work that outlasts a request runs in a thread, reports through an
event stream and can be cancelled.

A job is a callable that receives a ``JobContext``. It emits events, reports progress and polls ``cancelled`` (or
calls ``check_cancel()``) at safe points, because cancellation is cooperative: the thread is never killed, so
cleaning up a half-written file is the callable's job. Ingest, plan audit, doctor, export, bundle and redock use
this instead of private threads, so the page follows any of them the same way: ``GET /api/jobs/{id}`` is the
snapshot (the truth), ``GET /api/jobs/{id}/events`` the stream, ``POST /api/jobs/{id}/cancel`` the one control.
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Literal, Optional, Union

from fastapi import APIRouter, Header
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from .errors import ApiError, LigandryError, Subject
from .events import EventBuffer

log = logging.getLogger("ligandry.api.jobs")
router = APIRouter(prefix="/api/jobs", tags=["jobs"])

JobStatus = Literal["queued", "running", "done", "failed", "cancelled"]
FINISHED = ("done", "failed", "cancelled")
EPOCH = int(time.time())           # numbering restarts with the server; the page compares epochs when it reconnects
MAX_FINISHED = 200                 # finished jobs kept for late readers before the oldest is dropped
KEEPALIVE_S = 15.0
POLL_S = 0.1


# ---- models ----------------------------------------------------------------------------------------------------------------
class Progress(BaseModel):
    phase: str
    done: int = 0
    total: Optional[int] = Field(None, description="null while unknown")


class JobOut(BaseModel):
    id: str
    kind: str
    title: str
    status: JobStatus
    created_at: str
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    progress: Optional[Progress] = None
    result_ref: Optional[str] = Field(None, description="where the result lives, e.g. /api/libraries/{id}")
    error: Optional[ApiError] = None
    cancel_requested: bool = False
    last_event_seq: int = Field(-1, description="sequence number of the newest event; -1 when there is none")
    epoch: int


class JobEvent(BaseModel):
    """The envelope of 11.3 as `EventBuffer` stamps it (`ts` is an epoch float, like the run stream); fields beyond
    it are the type's payload."""
    model_config = ConfigDict(extra="allow")
    seq: int
    epoch: int
    ts: float
    scope: Literal["job"] = "job"
    v: Literal[1] = 1
    type: str
    job_id: str


class JobProgressEvent(JobEvent):
    type: Literal["job.progress"]
    phase: str
    done: int
    total: Optional[int] = None


class JobFinishedEvent(JobEvent):
    type: Literal["job.finished"]
    status: JobStatus
    result_ref: Optional[str] = None
    error: Optional[ApiError] = None


class ResetEvent(JobEvent):
    """Sent first when the client asked to resume from an event that has been dropped: its view is stale."""
    type: Literal["reset"]
    as_of: str


class EndEvent(JobEvent):
    type: Literal["end"]


JobStreamEvent = Union[JobProgressEvent, JobFinishedEvent, ResetEvent, EndEvent, JobEvent]
_VALIDATORS = {"job.progress": JobProgressEvent, "job.finished": JobFinishedEvent, "reset": ResetEvent,
               "end": EndEvent}


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds")


# ---- the job ---------------------------------------------------------------------------------------------------------------
class JobCancelled(Exception):
    """Raised by ``JobContext.check_cancel()``; a callable that noticed ``cancelled`` may raise it itself."""


@dataclass
class Job:
    id: str
    kind: str
    title: str
    status: JobStatus = "queued"
    created_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    progress: Optional[Progress] = None
    result_ref: Optional[str] = None
    error: Optional[ApiError] = None
    events: EventBuffer = field(default_factory=lambda: EventBuffer(epoch=EPOCH, scope="job"))
    cancel: threading.Event = field(default_factory=threading.Event)
    closed: threading.Event = field(default_factory=threading.Event)   # set once `job.finished` is in the buffer
    lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def finished(self) -> bool:
        return self.status in FINISHED

    def synthetic(self, type: str, seq: int, **payload: Any) -> Dict[str, Any]:
        """An event that is sent but not kept (`reset`, `end`), stamped like the buffer stamps the kept ones."""
        return {"seq": seq, "epoch": EPOCH, "ts": time.time(), "scope": "job", "v": 1, "type": type,
                "job_id": self.id, **payload}

    def emit(self, type: str, **payload: Any) -> None:
        """Append one event. The known types are validated, so a malformed payload fails here, not in the browser."""
        event = {"type": type, "job_id": self.id, **payload}
        model = _VALIDATORS.get(type)
        if model is not None:
            model.model_validate(self.synthetic(type, 0, **payload))
        self.events.append(event)


class JobContext:
    """What a job callable gets: a way to report, and a way to notice a cancel request."""

    def __init__(self, job: Job):
        self._job = job

    @property
    def id(self) -> str:
        return self._job.id

    @property
    def cancelled(self) -> bool:
        return self._job.cancel.is_set()

    def check_cancel(self) -> None:
        if self.cancelled:
            raise JobCancelled()

    def progress(self, phase: str, done: int = 0, total: Optional[int] = None) -> None:
        progress = Progress(phase=phase, done=done, total=total)
        with self._job.lock:
            self._job.progress = progress
        self._job.emit("job.progress", **progress.model_dump())

    def emit(self, type: str, **payload: Any) -> None:
        self._job.emit(type, **payload)


# ---- the registry ----------------------------------------------------------------------------------------------------------
_jobs: "OrderedDict[str, Job]" = OrderedDict()
_lock = threading.Lock()


def _evict_locked() -> None:
    finished = [job for job in _jobs.values() if job.finished]
    for old in finished[:max(0, len(finished) - MAX_FINISHED)]:
        del _jobs[old.id]


def _run(job: Job, fn: Callable[[JobContext], Optional[str]]) -> None:
    with job.lock:
        job.status, job.started_at = "running", time.time()
    ref, error = None, None
    try:
        ref = fn(JobContext(job))
        status: JobStatus = "done"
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
        job.status, job.result_ref, job.error, job.finished_at = status, ref, error, time.time()
    job.emit("job.finished", status=status, result_ref=ref, error=error.model_dump(mode="json") if error else None)
    job.closed.set()


def start(kind: str, fn: Callable[[JobContext], Optional[str]], *, title: str = "") -> Job:
    """Run ``fn`` in a daemon thread. It returns the ``result_ref`` (or None). Raising fails the job with the error
    object (a ``LigandryError`` keeps its code); raising ``JobCancelled`` ends it as cancelled."""
    job = Job(id=secrets.token_hex(6), kind=kind, title=title or kind)
    with _lock:
        _evict_locked()
        _jobs[job.id] = job
    threading.Thread(target=_run, args=(job, fn), daemon=True, name=f"job-{job.id}").start()
    return job


def get(job_id: str) -> Optional[Job]:
    with _lock:
        return _jobs.get(job_id)


def request_cancel(job: Job) -> bool:
    """Ask the job to stop; False when it has already finished."""
    with job.lock:
        if job.finished:
            return False
        job.cancel.set()
        return True


def to_out(job: Job) -> JobOut:
    with job.lock:
        return JobOut(id=job.id, kind=job.kind, title=job.title, status=job.status, created_at=_iso(job.created_at),
                      started_at=_iso(job.started_at) if job.started_at else None,
                      finished_at=_iso(job.finished_at) if job.finished_at else None, progress=job.progress,
                      result_ref=job.result_ref, error=job.error, cancel_requested=job.cancel.is_set(),
                      last_event_seq=len(job.events) - 1, epoch=EPOCH)


# ---- routes ----------------------------------------------------------------------------------------------------------------
def _get(job_id: str) -> Job:
    job = get(job_id)
    if job is None:
        raise LigandryError(404, "E_NOT_FOUND", f"Unknown job '{job_id}'.", subject=Subject(kind="job", id=job_id))
    return job


@router.get("/{job_id}", response_model=JobOut)
def job_state(job_id: str) -> JobOut:
    return to_out(_get(job_id))


@router.post("/{job_id}/cancel", response_model=JobOut, status_code=202)
def cancel_job(job_id: str) -> JobOut:
    """Cooperative: the job stops at its next safe point and ends as `cancelled`."""
    job = _get(job_id)
    if not request_cancel(job):
        raise LigandryError(409, "E_JOB_FINISHED", "This job has already finished.", cause=f"Its status is {job.status}.",
                            effect="Nothing was changed.", subject=Subject(kind="job", id=job.id))
    return to_out(job)


def _frame(event: Dict[str, Any], *, kept: bool = True) -> str:
    """One SSE frame. Only kept events carry an `id:`, so `Last-Event-ID` never points at a synthetic one."""
    data = json.dumps(event, default=str)
    return (f"id: {event['seq']}\n" if kept else "") + f"data: {data}\n\n"


@router.get("/{job_id}/events", response_class=StreamingResponse,
            responses={200: {"model": JobStreamEvent, "content": {"text/event-stream": {}},
                             "description": "Server-sent events: `id:` carries `seq`; resume with `Last-Event-ID`; "
                                            "`: keepalive` every 15 s; `job.finished` then `end` close the stream."}})
async def job_events(job_id: str, last_event_id: Optional[str] = Header(None)) -> StreamingResponse:
    job = _get(job_id)

    async def gen():
        seq = int(last_event_id) + 1 if last_event_id and last_event_id.isdigit() else 0
        if job.events.evicted(seq):                                   # the tail is gone: the client's view is stale
            yield _frame(job.synthetic("reset", job.events.first_available, as_of=_iso(time.time())), kept=False)
        last_sent = time.monotonic()
        while True:
            items, seq = job.events.since(seq)
            for event in items:
                yield _frame(event)
                last_sent = time.monotonic()
                if event["type"] == "job.finished":
                    yield _frame(job.synthetic("end", seq), kept=False)
                    return
            if not items and job.closed.is_set():                     # a late reader that already has everything
                yield _frame(job.synthetic("end", seq), kept=False)
                return
            if time.monotonic() - last_sent >= KEEPALIVE_S:
                yield ": keepalive\n\n"
                last_sent = time.monotonic()
            await asyncio.sleep(POLL_S)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
