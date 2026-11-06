"""The Example and the rehearsal set (API_CONTRACT 10, UX_SPEC 7.6): the three cards are always listed with honest
`installed`, `runnable` and `duration` fields; opening one creates the target, the molecule set, the named pocket and
a draft through the same code paths as an upload, marked `is_example`."""

import hashlib
import json
from pathlib import Path

import pytest

from ligandry.api import samples as samples_api
from ligandry.api import session
from ligandry.api.app import app

SAMPLES = Path(__file__).resolve().parents[1] / "ligandry" / "samples"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return session.make_client(app)


def test_manifest_matches_the_shipped_files():
    manifest = json.loads((SAMPLES / "manifest.json").read_text())
    names = {f["name"] for f in manifest["files"]}
    assert {"tr.pdb", "example/drugs.smi", "rehearsal/rehearsal.smi", "rehearsal/peptides.fasta", "rehearsal/rigid_benznidazole.pdbqt",
            "cofactor_fixture.pdb"} <= names
    for f in manifest["files"]:
        data = (SAMPLES / f["name"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == f["sha256"] and len(data) == f["bytes"], f["name"]
    # the rigid PDBQT has no torsion tree and no SMILES: the door a rigid converter leaves open (I5, I7)
    rigid = (SAMPLES / "rehearsal" / "rigid_benznidazole.pdbqt").read_text()
    assert "BRANCH" not in rigid and "TORSDOF 0" in rigid and "REMARK SMILES" not in rigid


def test_the_three_cards_are_listed_with_honest_fields(client):
    r = client.get("/api/samples")
    assert r.status_code == 200, r.text
    docs = {s["id"]: s for s in r.json()["samples"]}
    assert list(docs) == ["example", "rehearsal", "cofactor_fixture"]
    ex = docs["example"]
    assert ex["installed"] is True and ex["install_fix"] is None and ex["component"] == "sample-data"
    assert ex["target"]["name"].startswith("Trypanothione reductase") and ex["target"]["atoms"] == 14938 and ex["target"]["chains"] == ["A", "B"]
    assert ex["target"]["hetero"] == [] and ex["target"]["pocket"] == {"name": "Thesis box", "center": [58.99, 58.47, 49.19],
                                                                      "size": [30.0, 26.25, 26.25], "source": "sample"}
    assert ex["molecules"] == {"count": 6, "kinds": ["small molecules"], "controls": 1, "triggers": []}
    assert ex["engines_required"] == ["autodock-gpu"] and ex["duration"] is None and ex["last_run"] is None
    assert ex["runnable"] is False and ex["reason"].startswith("Set up Ligandry first")        # no engine in a scratch prefix
    assert {f["name"] for f in ex["provenance"]["files"]} == {"tr.pdb", "example/drugs.smi"} and all(f["sha256"] for f in ex["provenance"]["files"])
    rh = docs["rehearsal"]
    assert rh["molecules"]["count"] == 6 and {t["name"] for t in rh["molecules"]["triggers"]} == {
        "pep15_over_limit", "muscone", "adamantane", "rigid_benznidazole", "broken_smiles", "pep99", "fluoro_amide"}
    assert {t["decision"] for t in rh["molecules"]["triggers"]} >= {"over_limit", "engine_cannot_honour", "supplied_pdbqt"}
    cf = docs["cofactor_fixture"]
    assert cf["target"]["hetero"] == ["FAD", "NDP", "GOL", "SO4", "ZN"] and cf["target"]["pocket"]["source"] == "ligand"
    assert {t["decision"] for t in cf["molecules"]["triggers"]} == {"hetero_group", "nonstandard_residue"}
    assert client.get("/api/system").json()["features"]["samples"] is True


def test_a_missing_file_is_reported_not_hidden(client, monkeypatch):
    manifest = json.loads((SAMPLES / "manifest.json").read_text())
    manifest["files"] = [f for f in manifest["files"] if f["name"] != "rehearsal/rehearsal.smi"]
    monkeypatch.setattr(samples_api, "_manifest", lambda: {f["name"]: f for f in manifest["files"]})
    docs = {s["id"]: s for s in client.get("/api/samples").json()["samples"]}
    assert docs["example"]["installed"] is True
    assert docs["rehearsal"]["installed"] is False and docs["rehearsal"]["install_fix"]["component"] == "sample-data"
    assert docs["rehearsal"]["runnable"] is False and docs["rehearsal"]["reason"] == "The sample files are not installed."
    r = client.post("/api/samples/rehearsal/open", json={})
    assert r.status_code == 409 and r.json()["code"] == "NOT_INSTALLED"


def test_open_the_example_creates_target_set_pocket_and_draft(client):
    r = client.post("/api/samples/example/open", json={"name": "My first screen"})
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["draft_url"] == f"/api/drafts/{out['draft_id']}" and out["engines"] == [] and out["plan_id"] is None
    assert "No engine is ready" in out["plan_reason"] and out["plan_url"] is None
    target = client.get(f"/api/receptors/{out['target_id']}").json()
    assert target["is_example"] is True and target["status"] == "ready" and target["atoms"] == 14938
    assert target["source"] == {"kind": "sample", "pdb_id": None, "filename": "tr.pdb", "sample_id": "example"}
    (pk,) = target["pockets"]
    assert pk["id"] == out["pocket_id"] and pk["name"] == "Thesis box" and pk["box"]["source"]["way"] == "sample"
    assert pk["box"]["points"] == [81, 71, 71] and pk["box"]["center"] == [58.99, 58.47, 49.19]
    lib = client.get(f"/api/libraries/{out['library_id']}?offset=0&limit=20").json()
    assert lib["is_example"] is True and lib["source"]["kind"] == "sample" and lib["funnel"]["read"] == 6 and lib["funnel"]["problems"] == 0
    rows = {x["name"]: x for x in lib["ligands"]}
    assert set(rows) == {"Benznidazole", "Nifurtimox", "Fexinidazole", "Clomipramine", "Quinacrine", "ts2"}
    assert rows["ts2"]["role"] == "control_binder" and all(x["role"] is None for n, x in rows.items() if n != "ts2")
    assert lib["selection"]["count"] == 6
    # the `draft_url` it hands out answers (found by the PROVE run: the draft was stored in the data folder while GET /api/drafts/{id}
    # looked in the install prefix, so with LIGANDRY_DATA set the link was a 404); and it is the stored file of the data folder
    got = client.get(out["draft_url"])
    assert got.status_code == 200, got.text
    draft = got.json()
    assert draft["name"] == "My first screen" and draft["is_example"] is True and draft["target"]["receptor_id"] == out["target_id"]
    assert (Path(__import__("os").environ["LIGANDRY_DATA"]) / "drafts" / f"{out['draft_id']}.json").is_file()
    assert draft["molecules"]["library_id"] == out["library_id"] and draft["molecules"]["controls"] == ["ts2"]       # the API fills the defaults beside them
    assert draft["pocket"]["box"]["center"] == [58.99, 58.47, 49.19]
    # large rings stay as drawn in the Example (the thesis control has 14 free bonds, not the 33 of an opened ring) so that the first screen
    # raises no card; the rehearsal set keeps Meeko's default because muscone is there to raise one
    assert draft["flexibility"]["macrocycles"] == "rigid"
    rehearsal = client.post("/api/samples/rehearsal/open", json={}).json()
    assert client.get(rehearsal["draft_url"]).json()["flexibility"]["macrocycles"] == "open"
    # the Example appears in the lists like any other target and set
    assert client.get("/api/receptors").json()["rows"][0]["is_example"] is True
    assert client.get("/api/libraries").json()[0]["is_example"] is True


def test_open_the_rehearsal_set_raises_each_card_at_intake(client):
    out = client.post("/api/samples/rehearsal/open", json={}).json()
    lib = client.get(f"/api/libraries/{out['library_id']}?cursor=&limit=50").json()
    rows = {x["name"]: x for x in lib["rows"]}
    assert set(rows) == {"muscone", "adamantane", "fluoro_amide", "pep15_over_limit", "pep99", "rigid_benznidazole"}
    assert rows["pep15_over_limit"]["sequence"] == "KLVFFAEDVRGSPWY" and len(rows["pep99"]["sequence"]) == 99
    rigid = rows["rigid_benznidazole"]
    assert rigid["supplied"]["free"] == 0 and rigid["supplied"]["torsdof"] == 0 and rigid["supplied"]["remark_smiles"] is None
    assert {p["code"] for p in rigid["prechecks"]} == {"SUPPLIED_PDBQT", "SUPPLIED_FILE_UNAUDITED"} and rigid["shape"]["kind"] == "prepared_elsewhere"
    problems = client.get(f"/api/libraries/{out['library_id']}/problems").json()["rows"]
    assert [(p["file"], p["line"], p["text"], p["code"]) for p in problems] == [("rehearsal.smi", 5, "C1CC((", "INVALID")]
    assert problems[0]["reason"] == "the brackets do not match"
    summary = client.get(f"/api/libraries/{out['library_id']}").json()
    assert summary["supplied_pdbqt"] == {"count": 1, "zero_free_bonds": 1, "with_remark_smiles": 0}


def test_open_the_cofactor_fixture_leaves_its_decisions_open(client):
    out = client.post("/api/samples/cofactor_fixture/open", json={}).json()
    target = client.get(f"/api/receptors/{out['target_id']}").json()
    assert target["status"] == "needs_you" and target["open_decisions"] == 4
    assert {d["kind"] for d in target["decisions"]} == {"hetero_group", "nonstandard_residue"}
    (pk,) = target["pockets"]
    assert pk["name"] == "Around FAD" and pk["box"]["source"]["way"] == "ligand" and pk["box"]["padding"] == 4.0


def test_unknown_sample_and_an_engine_that_is_not_ready(client):
    assert client.post("/api/samples/nope/open", json={}).status_code == 404
    r = client.post("/api/samples/example/open", json={"engines": ["autodock-gpu"]})
    assert r.status_code == 409 and r.json()["code"] == "NO_ENGINE" and r.json()["fixes"][0]["component"] == "autodock-gpu"
