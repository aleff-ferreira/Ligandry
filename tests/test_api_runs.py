import json
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ligandry.api.app import app
from ligandry.engines import REGISTRY, Engine, EngineStatus, Result, register


class Fake(Engine):
    id, name, component, capabilities = "apifake", "F", "f", frozenset()

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        return [str(executable), "-c", "print('SCORE -%d')" % len(job.ligand.name)]

    def parse(self, job, stdout):
        return Result(job.ligand.name, self.id, score=float(stdout.split("SCORE")[1].split()[0]))


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    register(Fake())
    (tmp_path / "rec.pdb").write_text("")
    yield TestClient(app), tmp_path
    REGISTRY.pop("apifake", None)


def wait_done(c, rid, timeout=10):
    t0 = time.time()
    while time.time() - t0 < timeout:
        run = c.get(f"/api/runs/{rid}").json()
        if run["status"] in ("done", "failed", "stopped"):
            return run
        time.sleep(0.05)
    raise AssertionError("run did not finish")


def body(tmp_path, **kw):
    b = {"name": "t", "receptor": str(tmp_path / "rec.pdb"),
         "ligands": [{"name": "aa"}, {"name": "bbbb"}], "engines": [{"engine_id": "apifake"}]}
    b.update(kw)
    return b


def test_start_run_and_fetch_ranked_results(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp)).json()["id"]
    run = wait_done(c, rid)
    assert run["status"] == "done" and run["counts"] == {"done": 2, "failed": 0}
    assert any(r["id"] == rid for r in c.get("/api/runs").json())
    out = c.get(f"/api/runs/{rid}/results").json()
    assert {r["ligand"]: r["score"] for r in out["results"]} == {"aa": -2.0, "bbbb": -4.0}


def test_sse_stream_ends_with_run_finished(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp)).json()["id"]
    with c.stream("GET", f"/api/runs/{rid}/events") as r:
        events = [json.loads(l[6:]) for l in r.iter_lines() if l.startswith("data: ")]
    types = [e["type"] for e in events]
    assert types[0] == "run_started" and types[-1] == "run_finished" and "result" in types


def test_validation_errors(client):
    c, tmp = client
    assert c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "nope"}])).status_code == 422
    assert c.post("/api/runs", json=body(tmp, receptor="/no/such.pdb")).status_code == 422
    assert c.post("/api/runs", json=body(tmp, ligands=[])).status_code == 422
    assert c.get("/api/runs/unknown").status_code == 404
    assert c.post("/api/runs/unknown/stop").status_code == 404


def test_results_preset_validation_and_control_on_finished_run(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp)).json()["id"]
    wait_done(c, rid)
    assert c.get(f"/api/runs/{rid}/results?preset=bogus").status_code == 422
    assert c.get(f"/api/runs/{rid}/results?method=bogus").status_code == 422
    assert c.post(f"/api/runs/{rid}/stop").status_code == 409
