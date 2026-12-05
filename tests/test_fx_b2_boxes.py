"""B2 regression tests: what the box tools see (F021): the model, chains and residues the choices describe."""

from __future__ import annotations

import json
from typing import List

import pytest

from fx_b2_data import COFACTOR, FRAGMENT, client, home, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import targets


def _fragment_lines() -> List[str]:
    return [l for l in FRAGMENT.read_text().splitlines() if l.startswith("ATOM")]


def _moved(lines: List[str], dx: float, chain: str = "A") -> List[str]:
    return [l[:21] + chain + l[22:30] + f"{float(l[30:38]) + dx:8.3f}" + l[38:] for l in lines]


def two_chains() -> str:
    """The fragment as chain A (x 61.8 to 74.5) and a copy of it as chain B, 60 A further along x."""
    a = _fragment_lines()
    return "\n".join(a + ["TER"] + _moved(a, 60.0, "B") + ["TER", "END"]) + "\n"


def two_models(dx: float = 50.0) -> str:
    a = _fragment_lines()
    return "\n".join(["MODEL        1"] + a + ["ENDMDL", "MODEL        2"] + _moved(a, dx) + ["ENDMDL", "END"]) + "\n"


def blind(client, tid: str) -> dict:
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "blind"})
    assert r.status_code == 200, r.text
    return r.json()["box"]


# ---- F021: the box tools read the structure the choices describe -----------------------------------------------------
def test_blind_box_surrounds_only_the_chains_that_are_kept(client):
    tid = upload_text(client, two_chains(), "two.pdb").json()["id"]
    both = blind(client, tid)
    assert both["center"][0] == pytest.approx(98.11, abs=0.5)                                # chains A and B
    assert client.patch(f"/api/receptors/{tid}", json={"chains": ["A"]}).status_code == 200
    only_a = blind(client, tid)
    assert only_a["center"][0] == pytest.approx(68.11, abs=0.5)                              # it used to still surround chain B
    assert only_a["size"][0] < both["size"][0] - 40
    # a box on the removed chain is not on the protein any more
    chk = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": [128.0, 85.0, 110.0], "size": [20, 20, 20]}}).json()
    assert chk["residues_inside"]["count"] == 0 and chk["buried_fraction"] == 0.0
    assert client.patch(f"/api/receptors/{tid}", json={"chains": ["A", "B"]}).status_code == 200          # and back again
    assert blind(client, tid)["center"][0] == pytest.approx(98.11, abs=0.5)


def test_blind_box_follows_the_chosen_model_of_an_ensemble(client):
    doc = upload_text(client, two_models(), "nmr.pdb").json()
    tid = doc["id"]
    assert doc["models"] == 2 and doc["model_chosen"] == 1
    assert blind(client, tid)["center"][0] == pytest.approx(68.11, abs=0.5)
    assert client.patch(f"/api/receptors/{tid}", json={"model": 2}).status_code == 200
    assert blind(client, tid)["center"][0] == pytest.approx(118.11, abs=0.5)                 # the model that is prepared and docked
    cleaned = client.get(f"/api/receptors/{tid}/structure").text
    xs = [float(l[30:38]) for l in cleaned.splitlines() if l.startswith("ATOM")]
    assert min(xs) > 100


def test_a_pocket_scan_is_dropped_when_the_choices_change(client):
    tid = upload_text(client, two_chains(), "two.pdb").json()["id"]
    assert client.post(f"/api/receptors/{tid}/pockets?wait=1").status_code == 200
    cache = targets.root() / tid / "pockets.json"
    assert cache.is_file() and client.get(f"/api/receptors/{tid}/pockets").json()["scanned"] is True
    assert client.patch(f"/api/receptors/{tid}", json={"chains": ["A"]}).status_code == 200
    assert not cache.exists()
    assert client.get(f"/api/receptors/{tid}/pockets").json()["scanned"] is False


def test_a_stale_scan_is_not_served_even_if_the_file_survives(client):
    tid = upload_text(client, two_chains(), "two.pdb").json()["id"]
    assert client.post(f"/api/receptors/{tid}/pockets?wait=1").status_code == 200
    cache = targets.root() / tid / "pockets.json"
    saved = cache.read_text()
    assert client.patch(f"/api/receptors/{tid}", json={"chains": ["A"]}).status_code == 200
    cache.write_text(saved)                                                                  # a scan made for the other chains comes back
    assert client.get(f"/api/receptors/{tid}/pockets").json()["scanned"] is False


def test_a_target_stored_by_the_earlier_code_is_made_again_for_its_choices_on_first_use(client):
    """A folder from before these changes holds an atoms.json written at upload (every chain, whatever the choices became), a
    cleaned.json with no hash of the choices and, if it was scanned, a pockets.json with none: nothing of it is served."""
    tid = upload_text(client, two_chains(), "two.pdb").json()["id"]
    folder = targets.root() / tid
    assert blind(client, tid)["center"][0] == pytest.approx(98.11, abs=0.5)                  # made for both chains
    every_chain = (folder / "atoms.json").read_text()
    assert client.patch(f"/api/receptors/{tid}", json={"chains": ["A"]}).status_code == 200
    assert blind(client, tid)["center"][0] == pytest.approx(68.11, abs=0.5)
    assert client.post(f"/api/receptors/{tid}/pockets?wait=1").status_code == 200
    assert client.get(f"/api/receptors/{tid}/pockets").json()["scanned"] is True
    (folder / "atoms.json").write_text(every_chain)                                          # what the earlier code left behind
    for name in ("cleaned.json", "pockets.json"):
        record = json.loads((folder / name).read_text())
        assert record.pop("cleaning_hash")
        (folder / name).write_text(json.dumps(record))
    assert blind(client, tid)["center"][0] == pytest.approx(68.11, abs=0.5)                  # chain A only: the stale table was not read
    assert (folder / "atoms.json").read_text() != every_chain
    assert client.get(f"/api/receptors/{tid}/pockets").json()["scanned"] is False


def test_a_box_can_still_be_drawn_around_a_group_the_user_removed_but_not_one_of_a_removed_chain(client):
    multi = (
        "ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\n"
        "ATOM      2  CA  ALA A   1      11.000  10.000  10.000  1.00 20.00           C\n"
        "ATOM      3  C   ALA A   1      12.000  10.000  10.000  1.00 20.00           C\n"
        "ATOM      4  N   GLY B   2      60.000  10.000  10.000  1.00 20.00           N\n"
        "ATOM      5  CA  GLY B   2      61.000  10.000  10.000  1.00 20.00           C\n"
        "ATOM      6  C   GLY B   2      62.000  10.000  10.000  1.00 20.00           C\n"
        "HETATM    7  C1  LIG A 101      12.000  12.000  10.000  1.00 20.00           C\n"
        "HETATM    8  O1  LIG A 101      13.200  12.000  10.000  1.00 20.00           O\n"
        "HETATM    9  C1  LIG B 202      62.000  12.000  10.000  1.00 20.00           C\n"
        "HETATM   10  O1  LIG B 202      63.200  12.000  10.000  1.00 20.00           O\n"
        "END\n")
    tid = upload_text(client, multi, "multi.pdb").json()["id"]
    assert client.patch(f"/api/receptors/{tid}", json={"chains": ["A"], "hetero": {"LIG": "remove"}}).status_code == 200
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "ligand", "hetero_key": "LIG", "padding": 2})
    assert r.status_code == 200, r.text
    assert r.json()["selection"] == ["A:LIG101"] and r.json()["selection_atoms"] == 2          # the cognate ligand was removed from the receptor, the box is still around it
    other = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "ligand", "hetero_key": "LIG:B:202"})
    assert other.status_code == 422 and other.json()["code"] == "BOX-GROUP"                   # it belongs to the removed chain B


def test_the_table_of_a_converted_residue_and_of_removed_residues_matches_what_is_docked(client):
    doc = upload_text(client, COFACTOR.read_text(), "cof.pdb").json()
    tid = doc["id"]
    r = client.patch(f"/api/receptors/{tid}", json={"chains": ["A"], "hetero": {"FAD": "keep", "NDP": "remove", "ZN": "keep"}, "nonstandard": {"MSE": "remove"}})
    assert r.status_code == 200, r.text
    table = targets.atom_table(targets.load(tid))
    assert "MSE" not in set(table.resname)                                                       # the residue that was removed is not counted as protein
    assert {"FAD", "NDP"} <= set(table.resname)                                                  # a removed group stays findable for a box
    assert bool(table.hetero[list(table.resname).index("NDP")])
    assert set(table.chain) == {"A"}
