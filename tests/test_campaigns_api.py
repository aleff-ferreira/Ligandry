"""Tests for Campaign Matrix API, Engine Applicability Matrix deduplication, and aggregation (O9e)."""

from __future__ import annotations

import json

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import store
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, Result, register
from test_api_runs import Fake, wait_done
from test_receptors import standin_prefix

SAMPLE_PDB = """\
ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N
ATOM      2  CA  ALA A   1      11.000  10.000  10.000  1.00 20.00           C
HETATM    3  O   HOH A  70      13.000  10.000  10.000  1.00 15.00           O
END
"""


def test_campaign_matrix_preflight_deduplication_and_crud(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    standin_prefix(tmp_path / "home")        # creating a water-treatment campaign prepares each variant: the tools must exist
    client = make_client(app)

    rec = client.post("/api/receptors", files={"file": ("rec.pdb", SAMPLE_PDB.encode("utf-8"), "chemical/x-pdb")}).json()
    lib = client.post("/api/libraries", files=[("files", ("set.smi", b"CCO ethanol\n", "text/plain"))])
    assert lib.status_code in (200, 201), lib.text
    lib_id = lib.json()["id"]

    treatments = [
        {"id": "dry", "label": "Dry", "waters": "remove", "selected_waters": []},
        {"id": "hoh70", "label": "HOH 70 only", "waters": "selected", "selected_waters": ["HOH:A:70"]},
        {"id": "wet", "label": "All waters", "waters": "keep", "selected_waters": []},
    ]
    engines = ["autodock-gpu", "gnina", "boltz2", "dynamicbind"]

    pf = client.post(
        "/api/campaigns/preflight",
        json={
            "base_receptor_id": rec["id"],
            "library_id": lib_id,
            "treatments": treatments,
            "engines": engines,
            "replicates": 3,
        },
    )
    assert pf.status_code == 200, pf.text
    pf_doc = pf.json()
    assert pf_doc["n_total_cells"] == 12
    # autodock-gpu (3) + gnina (3) + boltz2 (1) + dynamicbind (1) = 8 active, 4 collapsed
    assert pf_doc["n_active_cells"] == 8
    assert pf_doc["n_deduplicated_cells"] == 4
    assert pf_doc["n_runs_to_launch"] == 24

    created = client.post(
        "/api/campaigns",
        json={
            "name": "MMP1 Matrix",
            "base_receptor_id": rec["id"],
            "library_id": lib_id,
            "treatments": treatments,
            "engines": engines,
            "replicates": 3,
            "seed_base": 100,
            "launch": False,
        },
    )
    assert created.status_code == 201, created.text
    cdoc = created.json()
    cid = cdoc["id"]
    boltz_cells = [c for c in cdoc["cells"] if c["engine_id"] == "boltz2"]
    assert sum(1 for c in boltz_cells if c["active"]) == 1
    assert all(c["deduplicated_to"] == "dry__boltz2" for c in boltz_cells if not c["active"])

    listed = client.get("/api/campaigns")
    assert listed.status_code == 200
    assert any(r["id"] == cid for r in listed.json()["rows"])

    fetched = client.get(f"/api/campaigns/{cid}")
    assert fetched.status_code == 200
    assert len(fetched.json()["matrix_rows"]) == 3

    deleted = client.delete(f"/api/campaigns/{cid}")
    assert deleted.status_code == 200 and deleted.json()["ok"] is True
    assert client.get(f"/api/campaigns/{cid}").status_code == 404


# ---- F002: a campaign replicate run keeps `ligands` and `library_id` in its configuration, and can still continue ---------------
@pytest.fixture
def campaign_inputs(tmp_path, monkeypatch):
    """A client, a target and a molecule set of two molecules, with a fake engine registered."""
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    standin_prefix(tmp_path / "home")        # creating a campaign prepares each variant (F027): the tools must exist
    register(Fake())
    client = make_client(app)
    rec = client.post("/api/receptors", files={"file": ("rec.pdb", SAMPLE_PDB.encode("utf-8"), "chemical/x-pdb")}).json()
    lib = client.post("/api/libraries", files=[("files", ("set.smi", b"CCO aa\nCCN bbbb\n", "text/plain"))])
    assert lib.status_code in (200, 201), lib.text
    yield client, rec["id"], lib.json()["id"]
    REGISTRY.pop("apifake", None)


def _campaign_body(rec_id, lib_id, **extra):
    return {"name": "Restartable", "base_receptor_id": rec_id, "library_id": lib_id, "launch": False, "replicates": 3,
            "treatments": [{"id": "dry", "label": "Dry", "waters": "remove", "selected_waters": []}], "engines": ["apifake"], **extra}


@pytest.fixture
def fake_campaign(campaign_inputs):
    """A campaign of three replicate runs of a fake engine, created without launching them."""
    client, rec_id, lib_id = campaign_inputs
    created = client.post("/api/campaigns", json=_campaign_body(rec_id, lib_id))
    assert created.status_code == 201, created.text
    run_ids = [rid for cell in created.json()["cells"] for rid in cell["run_ids"]]
    assert len(run_ids) == 3
    return client, run_ids


def test_a_stopped_campaign_replicate_run_continues_instead_of_answering_500(fake_campaign):
    client, run_ids = fake_campaign
    config = store().get_run(run_ids[0])["config"]
    assert config["library_id"] and config["ligands"]                      # both are stored: other readers fall back to the inline copy
    store().set_status(run_ids[0], "stopped")
    restarted = client.post(f"/api/runs/{run_ids[0]}/restart")
    assert restarted.status_code == 202, restarted.text
    done = wait_done(client, run_ids[0])
    assert done["status"] == "done" and done["counts"] == {"done": 2, "failed": 0, "skipped": 0}


def test_retrying_the_failures_of_a_campaign_replicate_run_continues_instead_of_answering_500(fake_campaign):
    client, run_ids = fake_campaign
    rid = run_ids[1]
    store().save_result(rid, Result("aa", "apifake", error="exit 1", extras={"_details": {"code": "ENGINE_EXIT"}}))
    store().update_meta(rid, names={"aa": "aa", "bbbb": "bbbb"}, total=2)
    store().set_status(rid, "failed")
    retried = client.post(f"/api/runs/{rid}/retry", json={"all_failed": True})
    assert retried.status_code == 202, retried.text
    assert retried.json()["retried"] == 1 and retried.json()["launched"] is True
    done = wait_done(client, rid)
    assert done["status"] == "done" and done["counts"]["failed"] == 0


def test_launch_ligands_prefers_the_molecule_set_when_a_stored_config_has_both(fake_campaign):
    from ligandry.api.runs import _launch_ligands

    _client, run_ids = fake_campaign
    config = dict(store().get_run(run_ids[2])["config"])
    config["ligands"] = [{"name": "stale copy", "smiles": "C"}]
    assert [ligand.name for ligand in _launch_ligands(config)] == ["aa", "bbbb"]


def test_a_stored_configuration_that_cannot_be_read_is_a_422_never_a_500(fake_campaign):
    client, run_ids = fake_campaign
    config = dict(store().get_run(run_ids[0])["config"])
    config.pop("library_id")
    config.pop("ligands")                                                  # neither door is left
    store()._exec("UPDATE runs SET config=? WHERE id=?", (json.dumps(config), run_ids[0]))
    store().set_status(run_ids[0], "stopped")
    answer = client.post(f"/api/runs/{run_ids[0]}/restart")
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["code"] == "E_RUN_CONFIG_INVALID"


# ---- F014: the campaign exists before any of its screens runs, its screens are sealed, and a failure leaves nothing behind -------
def test_replicate_runs_are_sealed_like_any_other_screen(fake_campaign):
    client, run_ids = fake_campaign
    doc = client.get(f"/api/runs/{run_ids[0]}").json()
    assert doc["record_sealed"] is True and doc["plan_hash"]
    record = client.get(f"/api/runs/{run_ids[0]}/record").json()
    assert record["run_id"] == run_ids[0] and record["legacy"] is True
    assert record["plan"]["config"]["library_id"] and "ligands" not in record["plan"]["config"]       # the set is sealed, not a copy of it


def test_a_campaign_whose_launch_fails_leaves_no_screen_and_no_campaign_behind(campaign_inputs, monkeypatch):
    from ligandry.api import campaigns as campaigns_api
    from ligandry.api import runs as runs_api
    from ligandry.api.errors import LigandryError

    client, rec_id, lib_id = campaign_inputs
    real, calls = runs_api._launch, []

    def second_launch_fails(run_id, *args, **kwargs):
        calls.append(run_id)
        if len(calls) == 2:
            raise LigandryError(409, "RUN_ACTIVE", "This screen is already running.")
        return real(run_id, *args, **kwargs)

    monkeypatch.setattr(campaigns_api.runs_api, "_launch", second_launch_fails)
    failed = client.post("/api/campaigns", json=_campaign_body(rec_id, lib_id, launch=True))
    assert failed.status_code == 409 and failed.json()["error"]["code"] == "RUN_ACTIVE"
    assert client.get("/api/campaigns").json()["rows"] == []                  # no campaign ...
    assert client.get("/api/runs").json() == []                               # ... and no screen tagged with a campaign that does not exist


def test_the_campaign_row_exists_before_its_first_screen_is_launched(campaign_inputs, monkeypatch):
    from ligandry import campaigns as camp_mod
    from ligandry.api import campaigns as campaigns_api

    client, rec_id, lib_id = campaign_inputs
    seen = []
    real = campaigns_api.runs_api._launch

    def launch(run_id, *args, **kwargs):
        cstore = camp_mod.CampaignStore(store().path)
        try:
            seen.append([c["id"] for c in cstore.list_campaigns()])
        finally:
            cstore.close()
        return real(run_id, *args, **kwargs)

    monkeypatch.setattr(campaigns_api.runs_api, "_launch", launch)
    created = client.post("/api/campaigns", json=_campaign_body(rec_id, lib_id, launch=True, replicates=1))
    assert created.status_code == 201, created.text
    assert seen == [[created.json()["id"]]]                                   # a launched screen is never without its campaign
    wait_done(client, created.json()["cells"][0]["run_ids"][0])


def test_a_campaign_whose_cells_never_ran_is_interrupted_not_running_forever(fake_campaign):
    client, run_ids = fake_campaign
    campaign_id = client.get("/api/campaigns").json()["rows"][0]["id"]
    detail = client.get(f"/api/campaigns/{campaign_id}").json()               # the first read finds the runs without a process
    assert detail["status"] == "interrupted"
    assert [c["status"] for c in detail["cells"]] == ["interrupted"]
    assert client.get(f"/api/campaigns").json()["rows"][0]["status"] == "interrupted"
    assert {client.get(f"/api/runs/{rid}").json()["status"] for rid in run_ids} == {"interrupted"}        # the two views agree


def test_campaign_status_roll_up_is_explicit():
    from ligandry import campaigns as camp

    cell = camp._aggregate_cell_status
    assert cell([]) == "queued"
    assert cell([{"status": "done"}, {"status": "done"}]) == "done"
    assert cell([{"status": "done"}, {"status": "running"}]) == "running"
    assert cell([{"status": "interrupted"}, {"status": "interrupted"}]) == "interrupted"
    assert cell([{"status": "stopped"}, {"status": "interrupted"}]) == "partial"                              # no longer the first of a set
    assert cell([{"status": "done"}, {"status": "stopped"}]) == "partial"
    overall = camp._overall_status
    assert overall([]) == "queued"
    assert overall(["done", "done"]) == "done" and overall(["failed"]) == "failed"
    assert overall(["done", "running"]) == "running" and overall(["queued", "queued"]) == "queued"
    assert overall(["stopped", "stopped"]) == "stopped" and overall(["interrupted", "done"]) == "partial"
