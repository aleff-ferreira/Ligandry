"""B2 regression tests: ions, cofactors and waters in a chain of their own (F024) and what the water notices and the record
say (F035)."""

from __future__ import annotations

from typing import List

import pytest

from fx_b2_data import FRAGMENT, client, home, pdb_atom, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import targets
from ligandry.prep import receptor_analysis as ra
from test_receptors import standin_prefix


def fragment_with(extra: List[str]) -> str:
    body = [l for l in FRAGMENT.read_text().splitlines() if l.startswith("ATOM")]
    return "\n".join(body + ["TER"] + extra + ["END"]) + "\n"


def solvent_chain_file() -> str:
    """Protein chain A, and (the evidence of F024) a zinc and two waters in a chain Z of their own plus a zinc in chain A."""
    return fragment_with([
        pdb_atom(900, "ZN", "ZN", "Z", 301, 68.0, 85.0, 110.0, "Zn", record="HETATM"),
        pdb_atom(901, "ZN", "ZN", "A", 302, 70.0, 86.0, 112.0, "Zn", record="HETATM"),
        pdb_atom(902, "O", "HOH", "Z", 501, 71.0, 88.0, 114.0, "O", record="HETATM"),
        pdb_atom(903, "O", "HOH", "Z", 502, 66.0, 84.0, 108.0, "O", record="HETATM"),
    ])


def hetero_lines(pdb: str, resname: str) -> List[str]:
    return [l for l in pdb.splitlines() if l.startswith("HETATM") and l[17:20].strip() == resname]


# ---- F024 ----------------------------------------------------------------------------------------------------------
def test_ions_and_waters_in_a_chain_of_their_own_are_asked_about_and_survive_keep(client):
    doc = upload_text(client, solvent_chain_file(), "solvent.pdb").json()
    tid = doc["id"]
    assert [(c["id"], c["kind"], c["keep"]) for c in doc["chains"]] == [("A", "protein", True), ("Z", "other", True)]
    assert doc["choices"]["chains"] == ["A", "Z"]
    assert sorted(g["chain"] for g in doc["hetero"] if g["key"] == "ZN") == ["A", "Z"]
    assert doc["open_decisions"] == 1 and [d["id"] for d in doc["decisions"]] == ["hetero_group:ZN"]
    assert "x2" in doc["decisions"][0]["question"]                              # both zincs are asked about, not only the one in chain A
    r = client.patch(f"/api/receptors/{tid}", json={"hetero": {"ZN": "keep"}, "waters": "keep"})
    assert r.status_code == 200, r.text
    cleaned = client.get(f"/api/receptors/{tid}/structure").text
    assert sorted(l[21] for l in hetero_lines(cleaned, "ZN")) == ["A", "Z"]       # the zinc of chain Z used to vanish with no question
    assert len(hetero_lines(cleaned, "HOH")) == 2
    water_notice = next(n for n in r.json()["notices"] if n["code"] == "T-WATER")["title"]
    assert water_notice.startswith("2 waters are kept")                          # the notice counts what the cleaner kept
    # taking the solvent chain off takes its groups with it, consistently everywhere
    r = client.patch(f"/api/receptors/{tid}", json={"chains": ["A"]})
    body = r.json()
    assert [l[21] for l in hetero_lines(client.get(f"/api/receptors/{tid}/structure").text, "ZN")] == ["A"]
    assert not hetero_lines(client.get(f"/api/receptors/{tid}/structure").text, "HOH")
    assert next(n for n in body["notices"] if n["code"] == "T-WATER")["title"].startswith("The waters of this file belong to chains you removed")
    assert [g["chain"] for g in body["hetero"] if g["key"] == "ZN"] == ["A"]


def test_a_chain_of_waters_only_is_listed_and_kept_by_default(client):
    text = fragment_with([pdb_atom(900, "O", "HOH", "W", n, 66.0 + n, 84.0, 108.0, "O", record="HETATM") for n in range(1, 4)])
    doc = upload_text(client, text, "waters.pdb").json()
    assert [(c["id"], c["kind"], c["residues"], c["keep"]) for c in doc["chains"]] == [("A", "protein", 10, True), ("W", "other", 0, True)]
    assert doc["analysis"]["waters"]["by_chain"] == {"W": 3}
    r = client.patch(f"/api/receptors/{doc['id']}", json={"waters": "keep"}).json()
    assert next(n for n in r["notices"] if n["code"] == "T-WATER")["title"].startswith("3 waters are kept")
    assert len(hetero_lines(client.get(f"/api/receptors/{doc['id']}/structure").text, "HOH")) == 3


def test_the_defaults_of_a_file_with_no_solvent_chain_are_what_they_were(client):
    doc = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()
    assert doc["choices"]["chains"] == ["A"] and [(c["id"], c["kind"]) for c in doc["chains"]] == [("A", "protein")]
    assert "by_chain" in doc["analysis"]["waters"] and doc["analysis"]["waters"]["by_chain"] == {}


# ---- F035 ----------------------------------------------------------------------------------------------------------
TWO_CHAIN_WATERS = (
    "ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\n"
    "ATOM      2  CA  ALA A   1      11.000  10.000  10.000  1.00 20.00           C\n"
    "ATOM      3  C   ALA A   1      12.000  10.000  10.000  1.00 20.00           C\n"
    "ATOM      4  O   ALA A   1      12.500  11.000  10.000  1.00 20.00           O\n"
    "ATOM      5  N   GLY B   2      50.000  10.000  10.000  1.00 20.00           N\n"
    "ATOM      6  CA  GLY B   2      51.000  10.000  10.000  1.00 20.00           C\n"
    "ATOM      7  C   GLY B   2      52.000  10.000  10.000  1.00 20.00           C\n"
    "ATOM      8  O   GLY B   2      52.500  11.000  10.000  1.00 20.00           O\n"
    "HETATM    9  O   HOH A  70      13.000  10.000  10.000  1.00 15.00           O\n"
    "HETATM   10  O   HOH A  71      14.000  10.000  10.000  1.00 15.00           O\n"
    "HETATM   11  O   HOH B  80      53.000  10.000  10.000  1.00 15.00           O\n"
    "END\n")


def test_water_notices_count_the_waters_of_kept_chains_only(client):
    doc = upload_text(client, TWO_CHAIN_WATERS, "w.pdb").json()
    tid = doc["id"]
    kept = client.patch(f"/api/receptors/{tid}", json={"waters": "keep", "chains": ["A"]}).json()
    assert next(n for n in kept["notices"] if n["code"] == "T-WATER")["title"].startswith("2 waters are kept")        # it said 3: B's water is gone
    removed = client.patch(f"/api/receptors/{tid}", json={"waters": "remove"}).json()
    assert next(n for n in removed["notices"] if n["code"] == "T-WATER")["title"].startswith("3 waters are removed")


def test_a_selected_water_that_is_not_in_the_file_is_refused(client):
    tid = upload_text(client, TWO_CHAIN_WATERS, "w.pdb").json()["id"]
    r = client.patch(f"/api/receptors/{tid}", json={"waters": "selected", "selected_waters": ["HOH:A:999"]})
    assert r.status_code == 422 and r.json()["code"] == "T-WATER-UNKNOWN" and "HOH:A:999" in r.json()["title"]
    ok = client.patch(f"/api/receptors/{tid}", json={"waters": "selected", "selected_waters": ["HOH:A:70", "A:71", "HOH:B:80"]})
    assert ok.status_code == 200, ok.text
    title = next(n for n in ok.json()["notices"] if n["code"] == "T-WATER")["title"]
    assert title.startswith("3 selected water(s) kept")


def test_the_record_names_the_waters_that_were_kept(client, home):
    standin_prefix(home)
    tid = upload_text(client, TWO_CHAIN_WATERS, "w.pdb").json()["id"]
    assert client.patch(f"/api/receptors/{tid}", json={"waters": "keep", "chains": ["A"]}).status_code == 200
    card = client.post(f"/api/receptors/{tid}/prepare?wait=1").json()["prepared"]
    assert card["text"].startswith("What we changed: removed 1 water and chain B; kept 2 waters; added hydrogens at pH 7.4.")
    assert "kept 2 waters" in card["actions"]                                    # with the waters kept the record used to say "removed nothing"
