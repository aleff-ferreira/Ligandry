import json
import sys
import time
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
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
    yield make_client(app), tmp_path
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
    assert run["status"] == "done" and run["counts"] == {"done": 2, "failed": 0, "skipped": 0}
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


# ---- libraries, restart, CSV, resume of the event stream, failed status ------------------------
class Slow(Fake):
    id = "apislow"

    def build_command(self, job, executable):
        return [str(executable), "-c", "import time; time.sleep(30)"]


class Broken(Fake):
    id = "apibroken"

    def build_command(self, job, executable):
        return [str(executable), "-c", "import sys; sys.exit(3)"]


@pytest.fixture
def more_engines():
    register(Slow())
    register(Broken())
    yield
    REGISTRY.pop("apislow", None)
    REGISTRY.pop("apibroken", None)


def library(c, tmp, text="CCO aa\nCCN bbbb\nCCC cccccc\n"):
    f = tmp / "lib.smi"
    f.write_text(text)
    return c.post("/api/libraries/paths", json={"paths": [str(f)]}).json()["id"]


def test_run_from_a_library(client):
    c, tmp = client
    lib = library(c, tmp)
    run = c.post("/api/runs", json={"name": "t", "receptor": str(tmp / "rec.pdb"), "library_id": lib,
                                    "engines": [{"engine_id": "apifake"}]}).json()["id"]
    done = wait_done(c, run)
    assert done["status"] == "done" and done["counts"] == {"done": 3, "failed": 0, "skipped": 0} and done["active"] is False
    scores = {r["ligand"]: r["score"] for r in c.get(f"/api/runs/{run}/results").json()["results"]}
    assert scores == {"aa": -2.0, "bbbb": -4.0, "cccccc": -6.0}


def test_a_sealed_library_selection_limits_and_orders_the_runtime_molecules(client):
    from ligandry.api.runs import _launch_ligands

    c, tmp = client
    lib = library(c, tmp)
    config = {"name": "selected", "receptor": str(tmp / "rec.pdb"), "library_id": lib,
              "engines": [{"engine_id": "apifake"}], "planned_ligand_names": ["cccccc", "aa"]}
    assert [ligand.name for ligand in _launch_ligands(config)] == ["cccccc", "aa"]


def test_a_run_needs_exactly_one_ligand_source(client):
    c, tmp = client
    base = {"name": "t", "receptor": str(tmp / "rec.pdb"), "engines": [{"engine_id": "apifake"}]}
    assert c.post("/api/runs", json=base).status_code == 422
    assert c.post("/api/runs", json={**base, "library_id": "0123456789ab", "ligands": [{"name": "x"}]}).status_code == 422
    assert c.post("/api/runs", json={**base, "library_id": "0123456789ab"}).status_code == 404


def test_restart_skips_finished_work(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp)).json()["id"]
    wait_done(c, rid)
    assert c.post(f"/api/runs/{rid}/restart").status_code == 202
    with c.stream("GET", f"/api/runs/{rid}/events") as r:
        events = [json.loads(l[6:]) for l in r.iter_lines() if l.startswith("data: ")]
    started = next(e for e in events if e["type"] == "engine_started")
    assert started["pending"] == 0 and events[-1]["type"] == "run_finished"      # nothing left to compute
    assert c.get(f"/api/runs/{rid}").json()["counts"] == {"done": 2, "failed": 0, "skipped": 0}
    assert c.post("/api/runs/unknown/restart").status_code == 404


def test_cannot_restart_an_active_run(client, more_engines):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "apislow"}])).json()["id"]
    time.sleep(0.3)
    assert c.post(f"/api/runs/{rid}/restart").status_code == 409
    assert c.post(f"/api/runs/{rid}/stop").status_code == 200
    assert wait_done(c, rid)["status"] == "stopped"


def test_a_run_where_nothing_succeeded_is_failed(client, more_engines):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "apibroken"}])).json()["id"]
    run = wait_done(c, rid)
    assert run["status"] == "failed" and run["counts"] == {"done": 0, "failed": 2, "skipped": 0}
    mixed = c.post("/api/runs", json=body(tmp, engines=[{"engine_id": "apibroken"}, {"engine_id": "apifake"}])).json()["id"]
    assert wait_done(c, mixed)["status"] == "done"                                  # one engine worked: not a failed run


def test_results_csv(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp)).json()["id"]
    wait_done(c, rid)
    r = c.get(f"/api/runs/{rid}/results.csv")
    assert r.headers["content-type"].startswith("text/csv") and f"ligandry_{rid}.csv" in r.headers["content-disposition"]
    lines = r.text.splitlines()
    added = ("status,error,code,state,flex_mode,flex_free_bonds,flex_rdkit,flex_frozen_by_user,flex_flags,flex_options_hash,"
             "flex_engine_confirmed,flex_basis,torsional_term_kcal,seed,stop_reason,control_role,formal_charge,"
             "protonation_label,protonation_ph,protonation_probability,receptor_mode,waters_excluded,"
             "validity_outcome,non_donor_metal_clash,record_hash")
    assert lines[0] == "ligand,apifake.score," + added                      # the existing columns first, the contract's after (8.10)
    rows = {l.split(",")[0]: l.split(",") for l in lines[1:]}
    assert rows["aa"][1] == "-2.0" and rows["bbbb"][1] == "-4.0" and set(rows) == {"aa", "bbbb"}
    assert rows["aa"][2] == "done" and rows["aa"][5] == "value" and len(rows["aa"][-1]) == 64      # state column; record_hash sealed
    assert c.get(f"/api/runs/{rid}/results.csv?bom=1").content.startswith(b"\xef\xbb\xbf")
    xlsx_resp = c.get(f"/api/runs/{rid}/results.xlsx")
    assert xlsx_resp.status_code == 200 and xlsx_resp.content[:2] == b"PK"
    with_header = c.get(f"/api/runs/{rid}/results.csv?header=1").text.splitlines()
    assert with_header[0].startswith("# Ligandry results") and any(l.startswith("# plan_hash") for l in with_header[:6])
    ranked = c.get(f"/api/runs/{rid}/results.csv?preset=vina%2Bcnn").text.splitlines()
    assert ranked[0].startswith("ligand,combined_score,complete") and len(ranked) == 3     # engines the preset needs are absent
    assert c.get(f"/api/runs/{rid}/results.csv?preset=bogus").status_code == 422
    filtered = c.get(f"/api/runs/{rid}/results.csv", params={"filter": "ligand=aa"}).text.splitlines()
    assert [l.split(",")[0] for l in filtered[1:]] == ["aa"]                 # the paging filter exports exactly what is shown


def test_event_stream_has_ids_and_can_resume(client):
    c, tmp = client
    rid = c.post("/api/runs", json=body(tmp)).json()["id"]
    wait_done(c, rid)
    with c.stream("GET", f"/api/runs/{rid}/events") as r:
        lines = list(r.iter_lines())
    ids = [int(l[4:]) for l in lines if l.startswith("id: ")]
    assert ids == list(range(len(ids))) and len(ids) >= 4
    with c.stream("GET", f"/api/runs/{rid}/events", headers={"Last-Event-ID": str(ids[-3])}) as r:
        resumed = [int(l[4:]) for l in r.iter_lines() if l.startswith("id: ")]
    assert resumed == ids[-2:]                                                      # only what the client had not seen


def test_script_export_endpoint(client):
    c, _ = client
    config = {"workdir": "/scratch/r", "receptor": "/d/tr.pdb", "library": "/d/drugs.smi",
              "grid_center": "1,2,3", "grid_size": "20,20,20"}
    r = c.post("/api/export/script", json={"flavor": "ligandry", "format": "bash", "config": config})
    assert r.status_code == 200 and r.text.startswith("#!/usr/bin/env bash") and "AutoDock-GPU" in r.text
    s = c.post("/api/export/script", json={"flavor": "thesis", "format": "slurm", "config": config}).text
    assert s.startswith("#!/bin/bash\n#SBATCH") and "[Stage 7/7]" in s
    assert c.post("/api/export/script", json={"flavor": "x", "format": "bash", "config": config}).status_code == 422
    assert c.post("/api/export/script", json={"flavor": "ligandry", "format": "zip", "config": config}).status_code == 422
    assert c.post("/api/export/script", json={"config": {"workdir": "/w"}}).status_code == 422


# ---- SEC-8: the legacy body names files by path; Settings, Advanced can shut that door ---------------------------------------------
def test_server_paths_in_the_legacy_body_are_refused_when_the_setting_is_off(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))        # the settings file is this test's own, never the owner's
    register(Fake())
    try:
        (tmp_path / "rec.pdb").write_text("")
        c = make_client(app)
        assert c.get("/api/settings").json()["advanced"]["allow_server_paths"] is True            # the default stays on
        first = c.post("/api/runs", json=body(tmp_path))
        assert first.status_code == 201 and wait_done(c, first.json()["id"])["status"] == "done"
        assert c.put("/api/settings", json={"advanced": {"allow_server_paths": False}}).status_code == 200

        refused = c.post("/api/runs", json=body(tmp_path))
        assert refused.status_code == 403 and refused.json()["code"] == "E_SERVER_PATHS_OFF"
        err = refused.json()["error"]
        assert err["code"] == "E_SERVER_PATHS_OFF" and err["severity"] == "blocker" and err["title"]
        assert err["cause"].startswith("Settings, Advanced: allow_server_paths is off. Paths were given in receptor")
        assert err["effect"].startswith("Nothing started") and err["request_id"]
        assert [(f["id"], f["kind"], f["to"]) for f in err["fixes"]] == [("upload", "navigate", "target")]
        from ligandry.messages import load
        assert "E_SERVER_PATHS_OFF" in {code for _, code in load().codes()}                       # the sentences have catalogue copy
        # the ligand paths are named too, and nothing is said about what exists on disk
        both = c.post("/api/runs", json=body(tmp_path, receptor="/no/such.pdb", ligands=[{"name": "x", "path": "/no/x.sdf"}]))
        assert both.status_code == 403 and "receptor, ligands[0].path" in both.json()["error"]["cause"]
        assert [r["id"] for r in c.get("/api/runs").json()] == [first.json()["id"]]               # no screen was created
        # the doors that name no path stay open: a plan (here an unknown one: 404, not 403) and a restart of an existing screen
        assert c.post("/api/runs", json={"plan_id": "0123456789ab"}).status_code == 404
        assert c.post(f"/api/runs/{first.json()['id']}/restart").status_code == 202
        wait_done(c, first.json()["id"])

        assert c.put("/api/settings", json={"advanced": {"allow_server_paths": True}}).status_code == 200
        again = c.post("/api/runs", json=body(tmp_path))
        assert again.status_code == 201
        wait_done(c, again.json()["id"])
    finally:
        REGISTRY.pop("apifake", None)
