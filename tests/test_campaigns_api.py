"""Tests for Campaign Matrix API, Engine Applicability Matrix deduplication, and aggregation (O9e)."""

from __future__ import annotations

import json

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import store
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, Result, register
from test_api_runs import Fake, wait_done

SAMPLE_PDB = """\
ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N
ATOM      2  CA  ALA A   1      11.000  10.000  10.000  1.00 20.00           C
HETATM    3  O   HOH A  70      13.000  10.000  10.000  1.00 15.00           O
END
"""


def test_campaign_matrix_preflight_deduplication_and_crud(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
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
def fake_campaign(tmp_path, monkeypatch):
    """A campaign of two replicate runs of a fake engine, created without launching them."""
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    register(Fake())
    client = make_client(app)
    rec = client.post("/api/receptors", files={"file": ("rec.pdb", SAMPLE_PDB.encode("utf-8"), "chemical/x-pdb")}).json()
    lib = client.post("/api/libraries", files=[("files", ("set.smi", b"CCO aa\nCCN bbbb\n", "text/plain"))])
    assert lib.status_code in (200, 201), lib.text
    created = client.post("/api/campaigns", json={
        "name": "Restartable", "base_receptor_id": rec["id"], "library_id": lib.json()["id"], "launch": False, "replicates": 3,
        "treatments": [{"id": "dry", "label": "Dry", "waters": "remove", "selected_waters": []}], "engines": ["apifake"]})
    assert created.status_code == 201, created.text
    run_ids = [rid for cell in created.json()["cells"] for rid in cell["run_ids"]]
    assert len(run_ids) == 3
    yield client, run_ids
    REGISTRY.pop("apifake", None)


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
