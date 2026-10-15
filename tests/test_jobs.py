"""Generic jobs (UX_SPEC 11.1 rule 7, 11.2, 11.3): snapshot, stream, resume, cancel, failure, eviction."""

import json
import threading
import time

import pytest
from pydantic import ValidationError

from ligandry.api import jobs
from ligandry.api.app import app
from ligandry.api.errors import LigandryError
from ligandry.api.events import EventBuffer
from ligandry.api.session import test_client


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path))
    return test_client(app)


def events_of(client, job_id, **headers):
    with client.stream("GET", f"/api/jobs/{job_id}/events", headers=headers) as r:
        lines = list(r.iter_lines())
    data = [json.loads(line[6:]) for line in lines if line.startswith("data: ")]
    ids = [int(line[4:]) for line in lines if line.startswith("id: ")]
    return data, ids


def wait(job, timeout=5):
    assert job.closed.wait(timeout), "the job did not finish"


def counting(ctx):
    for i in range(3):
        ctx.progress("counting", i, 3)
    ctx.emit("library.ingest.progress", read=3, valid=3, problems=0, duplicates=0)
    return "/api/libraries/abc"


def test_a_job_reports_progress_a_result_and_a_closed_stream(client):
    job = jobs.start("ingest", counting, title="Reading molecules")
    wait(job)
    out = client.get(f"/api/jobs/{job.id}").json()
    assert out["status"] == "done" and out["result_ref"] == "/api/libraries/abc" and out["error"] is None
    assert out["progress"] == {"phase": "counting", "done": 2, "total": 3}
    assert out["last_event_seq"] == 4 and out["epoch"] == jobs.EPOCH and out["cancel_requested"] is False
    assert out["created_at"] <= out["started_at"] <= out["finished_at"]
    data, ids = events_of(client, job.id)
    assert [e["type"] for e in data] == ["job.progress"] * 3 + ["library.ingest.progress", "job.finished", "end"]
    assert ids == [0, 1, 2, 3, 4]                                  # the synthetic `end` carries no id
    for e in data:
        assert e["scope"] == "job" and e["v"] == 1 and e["epoch"] == jobs.EPOCH and e["job_id"] == job.id
        assert isinstance(e["ts"], float)
    assert data[4]["result_ref"] == "/api/libraries/abc" and data[4]["status"] == "done" and data[5]["seq"] == 5


def test_resume_with_last_event_id_and_a_late_reader(client):
    job = jobs.start("ingest", counting)
    wait(job)
    data, ids = events_of(client, job.id, **{"Last-Event-ID": "2"})
    assert ids == [3, 4] and [e["type"] for e in data] == ["library.ingest.progress", "job.finished", "end"]
    data, ids = events_of(client, job.id, **{"Last-Event-ID": "4"})
    assert ids == [] and [e["type"] for e in data] == ["end"]      # it had everything: only the close


def test_a_dropped_tail_sends_reset_first(client):
    job = jobs.Job(id="t" * 12, kind="k", title="t", events=EventBuffer(maxlen=2, epoch=jobs.EPOCH, scope="job"))
    jobs._jobs[job.id] = job
    jobs._run(job, counting)                                       # synchronously: 5 events, 2 retained
    data, ids = events_of(client, job.id, **{"Last-Event-ID": "0"})
    assert [e["type"] for e in data] == ["reset", "library.ingest.progress", "job.finished", "end"] and ids == [3, 4]
    assert data[0]["as_of"] and data[0]["seq"] == 3


def test_cancel_is_cooperative(client):
    def forever(ctx):
        while True:
            ctx.check_cancel()
            time.sleep(0.005)

    job = jobs.start("slow", forever)
    r = client.post(f"/api/jobs/{job.id}/cancel")
    assert r.status_code == 202 and r.json()["cancel_requested"] is True
    wait(job)
    assert client.get(f"/api/jobs/{job.id}").json()["status"] == "cancelled"
    r = client.post(f"/api/jobs/{job.id}/cancel")
    assert r.status_code == 409 and r.json()["code"] == "E_JOB_FINISHED"
    data, _ = events_of(client, job.id)
    assert data[-2]["type"] == "job.finished" and data[-2]["status"] == "cancelled"


def test_failures_become_the_error_object(client):
    def boom(ctx):
        raise ValueError("disk on fire")

    job = jobs.start("export", boom, title="Export")
    wait(job)
    out = client.get(f"/api/jobs/{job.id}").json()
    assert out["status"] == "failed" and out["error"]["code"] == "E_JOB_FAILED"
    assert out["error"]["title"] == "Export did not finish." and out["error"]["cause"] == "disk on fire"
    assert "ValueError" not in json.dumps(out)                     # never an exception name (9.4)

    def typed(ctx):
        raise LigandryError(507, "E_DISK_FULL", "Your disk is full")

    job = jobs.start("export", typed)
    wait(job)
    assert client.get(f"/api/jobs/{job.id}").json()["error"]["code"] == "E_DISK_FULL"
    data, _ = events_of(client, job.id)
    assert data[-2]["type"] == "job.finished" and data[-2]["error"]["code"] == "E_DISK_FULL"


def test_unknown_job_is_a_404_error_object(client):
    r = client.get("/api/jobs/zzz")
    assert r.status_code == 404 and r.json()["code"] == "E_NOT_FOUND" and r.json()["subject"] == {"kind": "job", "id": "zzz"}
    assert client.post("/api/jobs/zzz/cancel").status_code == 404
    assert client.get("/api/jobs/zzz/events").status_code == 404


def test_keepalive_while_nothing_happens(client, monkeypatch):
    monkeypatch.setattr(jobs, "KEEPALIVE_S", 0.05)
    gate = threading.Event()
    job = jobs.start("wait", lambda ctx: gate.wait(5) and None)
    with client.stream("GET", f"/api/jobs/{job.id}/events") as r:
        lines = r.iter_lines()
        assert next(lines) == ": keepalive"
        gate.set()
        rest = list(lines)
    assert any(line.startswith("data: ") and '"job.finished"' in line for line in rest)


def test_known_event_types_are_validated_when_emitted():
    job = jobs.Job(id="v" * 12, kind="k", title="t")
    with pytest.raises(ValidationError):
        job.emit("job.finished", status="bogus")
    with pytest.raises(ValidationError):
        job.emit("job.progress", phase="x")                       # `done` is required
    job.emit("doctor.step", id="P05", status="ok", detail="444 GB free")   # other types carry their own payload
    assert job.events.last_seq == 0


def test_finished_jobs_are_evicted_oldest_first(monkeypatch):
    monkeypatch.setattr(jobs, "MAX_FINISHED", 2)
    done = [jobs.start("quick", lambda ctx: None) for _ in range(3)]
    for job in done:
        wait(job)
    jobs.start("quick", lambda ctx: None)                          # registering a new one trims the finished ones
    assert jobs.get(done[0].id) is None and jobs.get(done[1].id) is not None and jobs.get(done[2].id) is not None


def test_the_openapi_document_types_jobs_and_their_events():
    spec = app.openapi()
    schemas = spec["components"]["schemas"]
    assert {"JobOut", "JobProgressEvent", "JobFinishedEvent", "ResetEvent", "EndEvent", "ApiError"} <= set(schemas)
    events = spec["paths"]["/api/jobs/{job_id}/events"]["get"]["responses"]["200"]
    assert "text/event-stream" in events["content"]
    assert spec["paths"]["/api/jobs/{job_id}/cancel"]["post"]["responses"]["202"]
