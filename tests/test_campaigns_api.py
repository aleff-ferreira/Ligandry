"""Tests for Campaign Matrix API, Engine Applicability Matrix deduplication, and aggregation (O9e)."""

from __future__ import annotations

from ligandry.api.app import app
from ligandry.api.session import make_client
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
