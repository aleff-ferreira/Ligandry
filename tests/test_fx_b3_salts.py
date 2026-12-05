"""Cluster B3, salts: 'keep the largest' must be the molecule that is prepared, described and protonated (F040, F044).
Needs the real `rdkit-meeko` environment of ~/.ligandry (read-only); skipped without it."""

import pytest

from fx_b3_support import linked_prefix, real_python, salt_sdf
from ligandry.api import protonation
from ligandry.api.app import app
from ligandry.api.libraries import load_ligands
from ligandry.api.session import make_client
from ligandry.engines.base import Ligand
from ligandry.prep import depict
from ligandry.prep.ligands import prepare_ligands
from ligandry.prep.meeko_worker import read_pdbqt

ACETAMINOPHEN = "CC(=O)Nc1ccc(O)cc1"


@pytest.fixture
def prefix(tmp_path, monkeypatch):
    prefix = linked_prefix(tmp_path)
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    yield prefix
    depict.shutdown()                                   # the API started a worker for this test's prefix: it must not live until the session ends


@pytest.fixture
def client(prefix):
    return make_client(app)


def upload(client, name, data, **kw):
    r = client.post("/api/libraries", files=[("files", (name, data))], **kw)
    assert r.status_code == 201, r.text
    return r.json()


def row(client, library_id, name):
    page = client.get(f"/api/libraries/{library_id}", params={"filter": f"name={name}"}).json()
    return page["rows"][0]


# ---- the worker op: the largest piece of a structure file, with its coordinates and hydrogens ------------------------------
def test_the_worker_writes_the_largest_fragment_of_a_structure_file(tmp_path):
    src = tmp_path / "salty.sdf"
    src.write_bytes(salt_sdf())
    out = tmp_path / "largest.sdf"
    w = depict.Worker(real_python())
    try:
        (done,) = w.call("desalt", [{"key": "salty", "name": "salty", "path": str(src), "out": str(out)}])
        (before,) = w.call("read", [{"key": "b", "path": str(src)}])
        (after,) = w.call("read", [{"key": "a", "path": str(out)}])
    finally:
        w.close()
    assert done["ok"] and done["fragments"] == 3 and done["canonical"] == ACETAMINOPHEN
    assert before["fragments"] == 3 and after["fragments"] == 1 and after["canonical"] == ACETAMINOPHEN
    assert after["is_3d"] is True and after["heavy_atoms"] == 11 and after["atoms_with_h"] == 20       # the 3D coordinates and the H stayed
    assert out.read_text().splitlines()[0] == "salty" and out.read_text().rstrip().endswith("$$$$")


# ---- F040: a molecule from a structure file is prepared as its largest piece -------------------------------------------------
def test_a_salt_from_an_sdf_is_prepared_as_one_piece_after_keep_the_largest(client, prefix, tmp_path):
    lib = upload(client, "salty.sdf", salt_sdf())
    name = lib["preview"][0]["name"]
    assert name == "salty" and lib["funnel"]["salts"] == 1
    whole = load_ligands(lib["id"])
    refused = prepare_ligands(whole, tmp_path / "before", prefix, ("pdbqt",), workers=1)
    assert "3 fragments" in refused.errors[name]                                  # the baseline fault: Meeko gets the whole mixture
    patched = client.patch(f"/api/libraries/{lib['id']}/ligands/{name}", json={"salt_choice": "largest"})
    assert patched.status_code == 200, patched.text
    assert patched.json()["smiles"] == ACETAMINOPHEN and patched.json()["salt_choice"] == "largest"
    result = prepare_ligands(load_ligands(lib["id"]), tmp_path / "after", prefix, ("pdbqt",), workers=1)
    assert not result.errors, result.errors
    pdbqt = result.ligands[0].files["pdbqt"]
    plain = prepare_ligands([Ligand("plain", smiles=ACETAMINOPHEN)], tmp_path / "plain", prefix, ("pdbqt",), workers=1)
    assert not plain.errors
    assert read_pdbqt(pdbqt.read_text())["atoms"] == read_pdbqt(plain.ligands[0].files["pdbqt"].read_text())["atoms"] == 13
    again = client.patch(f"/api/libraries/{lib['id']}/ligands/{name}", json={"salt_choice": "largest"})     # choosing it again changes nothing
    assert again.status_code == 200 and again.json()["files"] == patched.json()["files"]


def test_keeping_the_largest_keeps_the_3d_coordinates_of_the_file(client, prefix, tmp_path):
    lib = upload(client, "salty.sdf", salt_sdf())
    client.patch(f"/api/libraries/{lib['id']}/ligands/salty", json={"salt_choice": "largest"})
    (ligand,) = load_ligands(lib["id"])
    (read,) = depict.get_worker(prefix).call("read", [{"key": "x", "path": str(ligand.files["sdf"])}])
    assert read["fragments"] == 1 and read["is_3d"] is True
    assert row(client, lib["id"], "salty")["shape"]["kind"] == "3d_from_file"


# ---- F044: the descriptors are those of the piece that is kept --------------------------------------------------------------
def test_the_descriptors_follow_the_choice(client):
    lib = upload(client, "s.smi", b"C[NH3+].[Cl-] amine\nCCO ethanol\n")
    before = row(client, lib["id"], "amine")
    assert before["descriptors"]["heavy_atoms"] == 3 and before["descriptors"]["formula"] == "CH6ClN"
    assert before["descriptors"]["mw"] == pytest.approx(67.52, abs=0.01) and before["descriptors"]["charge"] == 0
    r = client.patch(f"/api/libraries/{lib['id']}/ligands/amine", json={"salt_choice": "largest"})
    assert r.status_code == 200, r.text
    d = r.json()["descriptors"]
    # methylammonium by hand: CH6N+ is 12.011 + 14.007 + 6 x 1.008 = 32.066 (32.07), two heavy atoms, eight atoms with H, charge +1
    assert d["formula"] == "CH6N+" and d["heavy_atoms"] == 2 and d["atoms"] == 8 and d["charge"] == 1
    assert d["mw"] == pytest.approx(32.07, abs=0.01) and d["state"] == "done"
    assert any(p["code"] == "SALT" for p in r.json()["prechecks"])               # it was still a salt: the pre-check keeps saying so


def test_a_counter_ion_no_longer_raises_the_element_flag(client):
    lib = upload(client, "s.smi", b"CC(=O)Nc1ccc(O)cc1.[Na+].[Cl-] salty\n")
    codes = lambda r: [p["code"] for p in r["prechecks"]]
    assert {"ELEMENT", "ATOMTYPE_NO_MAP"} <= set(codes(row(client, lib["id"], "salty")))     # sodium and chloride belong to the mixture
    r = client.patch(f"/api/libraries/{lib['id']}/ligands/salty", json={"salt_choice": "largest"}).json()
    assert "ELEMENT" not in codes(r) and "ATOMTYPE_NO_MAP" not in codes(r)                  # nor the chloride's map type
    assert r["descriptors"]["formula"] == "C8H9NO2" and r["descriptors"]["heavy_atoms"] == 11


def test_rejecting_a_salt_deselects_it_and_the_choice_is_refused_for_one_piece(client):
    lib = upload(client, "s.smi", b"CCO.[Na+] salt1\nCCN plain1\n")
    assert client.patch(f"/api/libraries/{lib['id']}/ligands/salt1", json={"salt_choice": "reject"}).json()["selected"] is False
    r = client.patch(f"/api/libraries/{lib['id']}/ligands/plain1", json={"salt_choice": "largest"})
    assert r.status_code == 422 and "one piece" in r.json()["detail"]


# ---- F040: protonation reads the piece that was kept -----------------------------------------------------------------------
def test_protonation_starts_from_the_largest_piece_after_the_choice(client):
    lib = upload(client, "s.smi", b"CC(=O)Nc1ccc(O)cc1.[Na+].[Cl-] salty\n")
    body = protonation.Analyze(library_id=lib["id"], ligand="salty")
    assert protonation._source(body)[0] == "CC(=O)Nc1ccc(O)cc1.[Na+].[Cl-]"       # unchanged until the user chooses
    client.patch(f"/api/libraries/{lib['id']}/ligands/salty", json={"salt_choice": "largest"})
    structure, fmt, name, source = protonation._source(body)
    assert (structure, fmt, name) == (ACETAMINOPHEN, "smiles", "salty") and source == {"library_id": lib["id"], "ligand": "salty"}
