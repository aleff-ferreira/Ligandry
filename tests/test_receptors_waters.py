"""Tests for selected-water receptor analysis, cleaning, and cached variant materialization (O9e)."""

from __future__ import annotations

from pathlib import Path

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.prep.receptor_analysis import analyse_atoms, clean_atoms, read_structure

SAMPLE_PDB = """\
ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N
ATOM      2  CA  ALA A   1      11.000  10.000  10.000  1.00 20.00           C
ATOM      3  C   ALA A   1      12.000  10.000  10.000  1.00 20.00           C
ATOM      4  O   ALA A   1      12.500  11.000  10.000  1.00 20.00           O
HETATM    5  O   HOH A  70      13.000  10.000  10.000  1.00 15.00           O
HETATM    6  O   HOH A 268      15.000  12.000  10.000  1.00 18.00           O
HETATM    7  O   HOH A 500      40.000  40.000  40.000  1.00 45.00           O
END
"""


def test_analyse_and_clean_selected_waters(tmp_path: Path):
    pdb = tmp_path / "rec.pdb"
    pdb.write_text(SAMPLE_PDB)
    atoms, seqres, n_models, ssbond = read_structure(pdb)
    doc = analyse_atoms(atoms, seqres, n_models, ssbond)
    assert doc["waters"]["count"] == 3
    ids = [w["id"] for w in doc["waters"]["instances"]]
    assert ids == ["HOH:A:70", "HOH:A:268", "HOH:A:500"]

    lines_sel, ch_sel = clean_atoms(atoms, {"waters": "selected", "selected_waters": ["HOH:A:70", "HOH:A:268"]})
    text_sel = "\n".join(lines_sel)
    assert ch_sel["kept_waters"] == 2 and ch_sel["removed_waters"] == 1
    assert "HOH A  70" in text_sel and "HOH A 268" in text_sel and "HOH A 500" not in text_sel

    lines_dry, ch_dry = clean_atoms(atoms, {"waters": "remove"})
    assert ch_dry["kept_waters"] == 0 and ch_dry["removed_waters"] == 3
    assert "HOH" not in "\n".join(lines_dry)


def test_receptor_variants_endpoint_caches_materialized_variants(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    client = make_client(app)

    up = client.post("/api/receptors", files={"file": ("rec.pdb", SAMPLE_PDB.encode("utf-8"), "chemical/x-pdb")})
    assert up.status_code in (200, 201), up.text
    tid = up.json()["id"]

    # Patch receptor choices to selected waters
    etag = up.headers.get("etag") or up.json().get("etag")
    patch = client.patch(
        f"/api/receptors/{tid}",
        json={"waters": "selected", "selected_waters": ["HOH:A:70"]},
        headers={"If-Match": etag} if etag else {},
    )
    assert patch.status_code == 200
    assert patch.json()["waters"]["count"] == 3

    v1 = client.post(
        f"/api/receptors/{tid}/variants",
        json={"waters": "selected", "selected_waters": ["HOH:A:70"], "prepare_pdbqt": False},
    )
    assert v1.status_code == 200
    d1 = v1.json()
    assert d1["waters"] == "selected" and d1["waters_kept"] == 1 and d1["waters_removed"] == 2 and d1["cached"] is False

    v2 = client.post(
        f"/api/receptors/{tid}/variants",
        json={"waters": "selected", "selected_waters": ["HOH:A:70"], "prepare_pdbqt": False},
    )
    assert v2.status_code == 200
    d2 = v2.json()
    assert d2["variant_id"] == d1["variant_id"] and d2["cached"] is True
