import json
import sys
import time
from pathlib import Path

import pytest

from documented import documented, operation, read_stream
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY
from ligandry.engines.base import EngineStatus


def test_api_endpoints():
    c = make_client(app)
    assert c.get("/api/health").json()["status"] == "ok"
    assert any(x["id"] == "gnina" for x in c.get("/api/components").json())
    docs = c.get("/api/engines").json()
    assert docs[0]["id"] == "autodock-gpu" and all(n["id"] and n["code"] for d in docs for n in d["notices"])
    schema = c.get("/api/engines/autodock-gpu/schema").json()
    assert "nrun" in schema["properties"] and "x-ligandry" in schema["properties"]["nrun"] and "x-ligandry" in schema
    assert "maps_fld" not in schema.get("required", [])
    assert c.get("/api/engines/nope/schema").status_code == 404


@pytest.fixture
def client(tmp_path, monkeypatch):
    """A scratch prefix and data folder: the health route records its result, so the owner's folders are never used."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def test_every_notice_an_engine_document_carries_has_both_ids(client):
    """API_CONTRACT 2.3: `code` is the stable id, `id` the instance (the code alone, or `code:subject`); both on every notice."""
    ids = list(REGISTRY)
    assert {"autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind", "cellgemma"} <= set(ids)
    listing = documented(client.get("/api/engines"), "GET", "/api/engines")
    assert [d.id for d in listing][0] == "autodock-gpu" and set(ids) <= {d.id for d in listing}
    seen = 0
    for engine_id in ids:
        doc = documented(client.get(f"/api/engines/{engine_id}"), "GET", "/api/engines/{engine_id}")
        assert doc.id == engine_id and doc.health.checked_at
        for notice in doc.notices:
            seen += 1
            assert notice.id and notice.code, (engine_id, notice)
            assert notice.id == notice.code or notice.id.startswith(notice.code + ":"), (engine_id, notice.id, notice.code)
    assert seen >= 5                                                                  # every engine says at least one honest thing about itself


def test_an_unknown_engine_is_404_e_not_found_on_every_engine_route(client):
    """The contract's code (1.2), with the engine as the subject and no exception name anywhere in the sentences."""
    for method, path in (("get", ""), ("get", "/schema"), ("get", "/health"), ("post", "/selftest"), ("post", "/probe-limits")):
        r = getattr(client, method)(f"/api/engines/nope{path}")
        body = r.json()
        assert r.status_code == 404 and body["code"] == "E_NOT_FOUND" and body["error"]["code"] == "E_NOT_FOUND", (method, path)
        assert body["subject"] == {"kind": "engine", "id": "nope"} and "KeyError" not in r.text and "nope" in body["cause"]
        assert body["request_id"] == r.headers["X-Ligandry-Request-Id"]
    assert documented(client.get("/api/engines/nope"), "GET", "/api/engines/{engine_id}").error.code == "E_NOT_FOUND"      # and the 404 is documented
    assert 404 in operation("POST", "/api/engines/{engine_id}/selftest").responses


def test_the_notice_event_of_a_limits_probe_carries_both_ids(client, monkeypatch):
    """The one notice an engine job streams (`X-NO-LIMITS-PROBE`, and `E_LIMITS_PROBE_FAILED` for AutoDock-GPU) has `id` and `code`."""
    gnina = REGISTRY["gnina"]
    r = client.post("/api/engines/gnina/probe-limits")
    assert r.status_code == 409 and r.json()["code"] == "NOT_INSTALLED"                                   # the refusal is the one error object too
    assert r.json()["fixes"][0]["kind"] == "install" and r.json()["fixes"][0]["component"] == "gnina"
    monkeypatch.setattr(gnina, "detect", lambda prefix: EngineStatus(True, version="test", executable=Path(sys.executable)))
    r = client.post("/api/engines/gnina/probe-limits")
    assert r.status_code == 202 and r.json()["kind"] == "engine.probe_limits"
    job_id = r.json()["job_id"]
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline and client.get(f"/api/jobs/{job_id}").json()["status"] not in ("finished", "failed", "cancelled"):
        time.sleep(0.05)
    events = [json.loads(line[6:]) for line in read_stream(client, f"/api/jobs/{job_id}/events").lines if line.startswith("data: ")]
    notices = [e for e in events if e["type"] == "notice"]
    assert notices and all(e["id"] and e["code"] and e["notice"]["id"] == e["id"] and e["notice"]["code"] == e["code"] for e in notices)
    assert notices[0]["code"] == "X-NO-LIMITS-PROBE" and notices[0]["id"] == "X-NO-LIMITS-PROBE:gnina"
    assert [e["type"] for e in events][-2:] == ["job.finished", "end"]
