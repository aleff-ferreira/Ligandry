"""B2 regression tests: the identity of chains and residues through cleaning (F022, F023).

The PDB text format holds one-letter chain ids and residue numbers from -999 to 9999. A structure whose chains or
residues do not fit (mmCIF: multi-letter chain ids, numbers above 9999) is renamed and renumbered when the cleaned file
is written, with an explicit map that carries every identity back (`ra.IdMap`, `changes["id_map"]`). Chains and
residues that fit are untouched. The tests prove the round trip, including the histidine overrides.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

import pytest

import real_env
from fx_b2_data import (ALA_ATOMS, HIS_ATOMS, atom_dicts, client, home, mmcif_text, pdb_atom,  # noqa: F401  (client and home are fixtures)
                        real_worker_python, residue_lines, upload_text)
from ligandry import targets
from ligandry.prep import receptor_analysis as ra
from test_receptors import standin_prefix


def _atoms(rows: Sequence[Tuple[str, str, int, str]], origin_step: float = 8.0) -> List[ra.Atom]:
    """One residue per (chain, resname, resseq, record) row, each with its own copy of the alanine or histidine atoms."""
    out: List[ra.Atom] = []
    serial = 0
    for i, (chain, resname, resseq, record) in enumerate(rows):
        template = HIS_ATOMS if resname == "HIS" else ALA_ATOMS if resname != "ZN" else (("ZN", 0.0, 0.0, 0.0, "Zn"),)
        for name, x, y, z, element in template:
            serial += 1
            out.append(ra.Atom(record, serial, name, "", resname, chain, resseq, "", x + origin_step * i, y, z, 1.0, element, 1))
    return out


def _cleaned_ids(lines: Sequence[str]) -> List[Tuple[str, int]]:
    seen: List[Tuple[str, int]] = []
    for l in lines:
        if l.startswith(("ATOM", "HETATM")):
            key = (l[21], int(l[22:26]))
            if key not in seen:
                seen.append(key)
    return seen


# ---- F022: residue numbers --------------------------------------------------------------------------------------------
def test_negative_residue_numbers_are_written_as_they_are():
    atoms = _atoms([("A", "ALA", n, "ATOM") for n in range(-5, 5)])
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A"]})
    assert [rs for _, rs in _cleaned_ids(lines)] == list(range(-5, 5))      # -5 used to be written as 9995
    assert changes.get("id_map") is None
    assert [l[22:26] for l in lines if l.startswith("ATOM") and l[12:16].strip() == "N"][:3] == ["  -5", "  -4", "  -3"]


def test_the_limits_of_the_pdb_format_are_written_as_they_are():
    atoms = _atoms([("A", "ALA", -999, "ATOM"), ("A", "ALA", 0, "ATOM"), ("A", "ALA", 9999, "ATOM")])
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A"]})
    assert _cleaned_ids(lines) == [("A", -999), ("A", 0), ("A", 9999)] and changes.get("id_map") is None


def test_a_chain_with_a_number_above_9999_is_renumbered_with_a_map_and_no_two_residues_share_a_number():
    atoms = _atoms([("A", "ALA", n, "ATOM") for n in range(9996, 10006)])         # 9996..10005: the last six used to wrap to 0..5
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A"]})
    ids = _cleaned_ids(lines)
    assert len(ids) == 10 and len(set(ids)) == 10 and [rs for _, rs in ids] == list(range(1, 11))
    idm = ra.IdMap(changes["id_map"])
    assert idm.to_cleaned("A", 10001, "") == ("A", 6, "") and idm.to_file("A", 6, "") == ("A", 10001, "")
    assert idm.his_to_cleaned("A:9996") == "A:1" and idm.his_to_file("A:10") == "A:10005"
    assert idm.to_cleaned("A", 42, "") is None                                   # a residue the file does not have maps to nothing
    # only the chain that cannot be written is renumbered: another chain keeps its numbers
    mixed = _atoms([("A", "ALA", 10001, "ATOM"), ("A", "ALA", 10002, "ATOM"), ("B", "ALA", 7, "ATOM"), ("B", "ALA", 8, "ATOM")])
    lines, changes = ra.clean_atoms(mixed, {"chains": ["A", "B"]})
    assert _cleaned_ids(lines) == [("A", 1), ("A", 2), ("B", 7), ("B", 8)]
    assert ra.IdMap(changes["id_map"]).to_cleaned("B", 7, "") == ("B", 7, "")


def test_residues_that_do_not_fit_are_renumbered_in_file_order_and_survive_an_insertion_code():
    atoms = _atoms([("A", "ALA", 10010, "ATOM"), ("A", "ALA", 10010, "ATOM"), ("A", "ALA", 5, "ATOM")])
    atoms[5:10] = [ra.Atom(a.record, a.serial, a.name, a.altloc, a.resname, a.chain, a.resseq, "A", a.x, a.y, a.z, a.occ, a.element, a.model)
                   for a in atoms[5:10]]                                           # residues 10010 and 10010A
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A"]})
    assert [rs for _, rs in _cleaned_ids(lines)] == [1, 2, 3]
    idm = ra.IdMap(changes["id_map"])
    assert idm.to_cleaned("A", 10010, "A") == ("A", 2, "") and idm.to_file("A", 3, "") == ("A", 5, "")


def test_a_hetero_group_numbered_above_9999_does_not_wrap_onto_a_residue():
    atoms = _atoms([("A", "ALA", 1, "ATOM"), ("A", "ALA", 2, "ATOM"), ("A", "ZN", 10001, "HETATM")])
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A"], "hetero": {"ZN": "keep"}})
    ids = _cleaned_ids(lines)
    assert len(set(ids)) == 3                                                       # ZN used to take number 1, the first residue's
    assert ra.IdMap(changes["id_map"]).to_file(ids[2][0], ids[2][1], "") == ("A", 10001, "")


def test_numbers_that_fill_more_than_one_chain_of_9999_residues_spill_into_a_new_chain():
    n = 10003
    atoms = [ra.Atom("HETATM", i, "O", "", "HOH", "A", 20000 + i, "", float(i % 50), float(i // 50 % 50), float(i // 2500), 1.0, "O", 1)
             for i in range(n)]
    atoms.append(ra.Atom("ATOM", n + 1, "CA", "", "ALA", "A", 1, "", 0.0, 0.0, 0.0, 1.0, "C", 1))
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A"], "waters": "keep"})
    ids = _cleaned_ids(lines)
    assert len(ids) == n + 1 and len(set(ids)) == n + 1 and all(-999 <= rs <= 9999 for _, rs in ids)
    assert len({c for c, _ in ids}) == 2                                            # one chain of 9999 residues, the rest in a free letter
    idm = ra.IdMap(changes["id_map"])
    back = [idm.to_file(c, rs, "") for c, rs in ids]
    assert back[0] == ("A", 20000, "") and back[9998] == ("A", 20000 + 9998, "") and back[9999][1] == 20000 + 9999
    assert len(set(back)) == n + 1 and back[-1] == ("A", 1, "")                     # every residue maps to its own file id


# ---- F023: chain ids ---------------------------------------------------------------------------------------------------
def test_multi_letter_chain_ids_get_distinct_single_letters_and_a_map():
    atoms = _atoms([("AA", "ALA", n, "ATOM") for n in range(1, 4)] + [("AB", "ALA", n, "ATOM") for n in range(1, 4)])
    lines, changes = ra.clean_atoms(atoms, {"chains": ["AA", "AB"]})
    ids = _cleaned_ids(lines)
    assert len(ids) == 6 and len(set(ids)) == 6                                     # 'AA' and 'AB' used to merge into chain 'A'
    assert {c for c, _ in ids} == {"A", "B"}
    assert changes["id_map"]["chains"] == {"AA": "A", "AB": "B"} and changes["removed_chains"] == []
    idm = ra.IdMap(changes["id_map"])
    assert idm.to_cleaned("AB", 3, "") == ("B", 3, "") and idm.to_file("B", 3, "") == ("AB", 3, "")
    assert idm.his_to_cleaned("AB:3") == "B:3" and idm.his_to_file("A:2") == "AA:2"
    assert sum(1 for l in lines if l == "TER") == 2


def test_a_multi_letter_chain_takes_the_next_free_letter_not_one_in_use():
    atoms = _atoms([("A", "ALA", 1, "ATOM"), ("AA", "ALA", 1, "ATOM"), ("B", "ALA", 1, "ATOM")])
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A", "AA", "B"]})
    assert [c for c, _ in _cleaned_ids(lines)] == ["A", "C", "B"] and changes["id_map"]["chains"] == {"AA": "C"}


def test_a_removed_chain_does_not_take_a_letter():
    atoms = _atoms([("AA", "ALA", 1, "ATOM"), ("AB", "ALA", 1, "ATOM")])
    lines, changes = ra.clean_atoms(atoms, {"chains": ["AB"]})
    assert [c for c, _ in _cleaned_ids(lines)] == ["A"] and changes["id_map"]["chains"] == {"AB": "A"}
    assert changes["removed_chains"] == ["AA"]


def test_more_than_62_kept_chains_are_refused_with_a_clear_reason():
    atoms = _atoms([(f"C{i:02d}", "ALA", 1, "ATOM") for i in range(63)], origin_step=6.0)
    with pytest.raises(ra.Unreadable) as exc:
        ra.clean_atoms(atoms, {"chains": [f"C{i:02d}" for i in range(63)]})
    assert exc.value.code == "T-CHAINS-TOO-MANY" and "62" in exc.value.reason
    lines, changes = ra.clean_atoms(atoms, {"chains": [f"C{i:02d}" for i in range(62)]})              # keeping 62 works
    assert len({c for c, _ in _cleaned_ids(lines)}) == 62


def test_ordinary_ids_leave_no_map_and_the_same_text_as_before():
    atoms = _atoms([("A", "ALA", n, "ATOM") for n in (1, 2, 3)] + [("B", "ALA", 1, "ATOM")])
    lines, changes = ra.clean_atoms(atoms, {"chains": ["A", "B"]})
    assert changes["id_map"] is None and not ra.IdMap(changes["id_map"])
    assert [l for l in lines if l == "TER"] == ["TER", "TER"] and lines[-1] == "END"
    assert lines[0] == "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N"


# ---- the round trip with the histidine overrides ----------------------------------------------------------------------------
def _site(chain: str, resseq: int, ox: float) -> List[Dict[str, object]]:
    return atom_dicts("HIS", chain, resseq, HIS_ATOMS, origin=(ox, 0.0, 0.0))


@pytest.fixture
def worker(monkeypatch):
    """gemmi reads the mmCIF with the multi-letter chains and the numbers above 9999; the tools are the stand-ins."""
    python = real_worker_python()
    monkeypatch.setattr(targets, "_worker_python", lambda prefix: python)
    return python


def test_round_trip_through_the_api_keeps_identity_and_applies_the_histidine_overrides_to_the_right_residues(client, home, worker):
    standin_prefix(home)
    atoms = []
    for i, (chain, resseq) in enumerate([("AA", 9999), ("AA", 10001), ("AB", 3)]):
        atoms += _site(chain, resseq, 20.0 * i)
    atoms += atom_dicts("ALA", "AB", 4, ALA_ATOMS, origin=(70.0, 0.0, 0.0))
    r = upload_text(client, mmcif_text(atoms), "multi.cif")
    assert r.status_code == 201, r.text
    doc = r.json()
    tid = doc["id"]
    assert [(c["id"], c["first_resnum"], c["last_resnum"]) for c in doc["chains"]] == [("AA", 9999, 10001), ("AB", 3, 4)]
    assert [h["id"] for h in doc["histidines"]] == ["AA:9999", "AA:10001", "AB:3"]
    patched = client.patch(f"/api/receptors/{tid}", json={"histidines": {"AA:10001": "HIE", "AB:3": "HID", "AA:9999": "HIP"}})
    assert patched.status_code == 200, patched.text
    cleaned = client.get(f"/api/receptors/{tid}/structure").text
    assert {l[21] for l in cleaned.splitlines() if l.startswith("ATOM")} == {"A", "B"}
    assert [(l[21], int(l[22:26])) for l in cleaned.splitlines() if l.startswith("ATOM") and l[12:16].strip() == "CA"] == [
        ("A", 1), ("A", 2), ("B", 3), ("B", 4)]
    prepared = client.post(f"/api/receptors/{tid}/prepare?wait=1")
    assert prepared.status_code == 200, prepared.text
    body = prepared.json()
    assert body["prepared"]["histidines_applied"] == {"AA:10001": "HIE", "AB:3": "HID", "AA:9999": "HIP"}   # the file's ids, not ours
    assert body["prepared"]["text"].count("set 3 histidine forms as you chose") == 1
    assert "renamed chain AA as A, chain AB as B" in body["prepared"]["text"] and "renumbered chain AA from 1" in body["prepared"]["text"]
    pdbqt = client.get(f"/api/receptors/{tid}/structure?view=prepared&format=pdbqt").text

    def ring_h(chain: str, resseq: int) -> set:
        return {l[12:16].strip() for l in pdbqt.splitlines() if l[21] == chain and l[22:26].strip() == str(resseq) and l[12:16].strip() in ("HD1", "HE2")}

    assert ring_h("A", 1) == {"HD1", "HE2"}          # AA:9999 as HIP (cleaned residue 1)
    assert ring_h("A", 2) == {"HE2"}                 # AA:10001 as HIE (cleaned residue 2)
    assert ring_h("B", 3) == {"HD1"}                 # AB:3 as HID
    # the box tools speak the file's ids
    box = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": ["AA:10001"]})
    assert box.status_code == 200 and box.json()["selection"] == ["AA:HIS10001"], box.text


def test_the_cognate_ligand_of_a_renamed_and_renumbered_chain_is_found_and_taken_out_of_the_apo_receptor(client, home, worker, tmp_path):
    """The redock reference is named with the file's ids (`LIG:AB:10202`); the structures it is cut from carry the cleaned ones."""
    from ligandry.api import receptors as rec_api
    lig = [("C1", 0.0, 0.0, 0.0, "C"), ("N1", 1.5, 0.0, 0.0, "N"), ("O1", 2.2, 1.2, 0.0, "O")]
    atoms = (atom_dicts("ALA", "AA", 1, ALA_ATOMS) + atom_dicts("ALA", "AB", 2, ALA_ATOMS, origin=(30.0, 0.0, 0.0))
             + atom_dicts("LIG", "AB", 10202, lig, origin=(32.0, 3.0, 0.0), record="HETATM"))
    doc = upload_text(client, mmcif_text(atoms), "cog.cif").json()
    tid = doc["id"]
    assert client.patch(f"/api/receptors/{tid}", json={"hetero": {"LIG": "keep"}}).status_code == 200
    cleaned = client.get(f"/api/receptors/{tid}/structure").text
    assert [l for l in cleaned.splitlines() if l.startswith("HETATM")][0][21] == "B"               # the ligand is in the renamed chain B here
    name, lig_path, fmt, rec_path, ref_atoms, key, _ = rec_api._resolve_redock_inputs(targets.load(tid), "LIG:AB:10202", None, tmp_path / "w")
    assert name == "LIG" and key == "LIG:AB:10202" and len(ref_atoms) == 3 and lig_path.read_text().count("LIG") == 3
    apo = rec_path.read_text()
    assert "LIG" not in apo                                                                          # it would have stayed in the receptor it is docked into
    assert " ALA A" in apo and " ALA B" in apo


def test_real_pdb2pqr_and_meeko_prepare_a_negatively_numbered_chain_and_apply_the_histidine_override(tmp_path, monkeypatch):
    """The real tools of ~/.ligandry (read-only, CPU only; only with `LIGANDRY_TEST_REAL=1`, tests/real_env.py): residue numbers below zero used to be
    written as 9999-n, so the override on HIS A:-3 never matched. They now go through PDB2PQR and Meeko as they are, and the chosen tautomer is in
    the prepared structure."""
    from fx_b2_data import REAL_HOME
    real_env.require()
    from ligandry.api import session
    from ligandry.api.app import app
    from ligandry.prep.tools import PrepError, find_tool
    try:
        for tool in ("meeko-python", "mk_prepare_receptor", "pdb2pqr"):
            find_tool(REAL_HOME, tool)
    except PrepError as exc:
        pytest.skip(str(exc))
    home = tmp_path / "home"
    home.mkdir()
    for name in ("components", "envs", "bin"):
        if (REAL_HOME / name).exists():
            (home / name).symlink_to(REAL_HOME / name)
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    c = session.make_client(app)
    tr = Path(__file__).resolve().parents[1] / "ligandry" / "samples" / "tr.pdb"             # the thesis receptor: real geometry, HIS A:461
    piece = [l[:22] + f"{int(l[22:26]) - 464:4d}" + l[26:] for l in tr.read_text().splitlines()
             if l.startswith("ATOM") and l[21] == "A" and 459 <= int(l[22:26]) <= 463 and l[76:78].strip() != "H"]       # residues -5 .. -1
    r = c.post("/api/receptors", files={"file": ("neg.pdb", "\n".join(piece + ["TER", "END"]).encode())})
    assert r.status_code == 201, r.text
    tid = r.json()["id"]
    assert [h["id"] for h in r.json()["histidines"]] == ["A:-3"] and r.json()["chains"][0]["first_resnum"] == -5
    assert c.patch(f"/api/receptors/{tid}", json={"histidines": {"A:-3": "HIE"}}).status_code == 200
    prepared = c.post(f"/api/receptors/{tid}/prepare?wait=1")
    assert prepared.status_code == 200, prepared.text
    card = prepared.json()["prepared"]
    assert card is not None, prepared.json()["prepared_state"]["error"]
    assert card["histidines_applied"] == {"A:-3": "HIE"}, prepared.text[:600]
    assert "set 1 histidine form as you chose" in card["text"]
    prepared_pdb = (targets.root() / tid / "prepared" / next(p.name for p in (targets.root() / tid / "prepared").iterdir() if p.name.endswith("_h.pdb"))).read_text()
    names = {l[12:16].strip() for l in prepared_pdb.splitlines() if l.startswith(("ATOM", "HETATM")) and l[22:26].strip() == "-3"}
    assert "HE2" in names and "HD1" not in names                                           # HIE: epsilon-protonated, as chosen
    assert not any(l[22:26].strip() == "9997" for l in prepared_pdb.splitlines() if l.startswith("ATOM"))      # nothing wrapped to 10000 + n


def test_the_residues_p2rank_names_are_given_back_in_the_files_ids(tmp_path):
    from ligandry import p2rank
    csv = tmp_path / "result.csv"
    csv.write_text("rank,center_x,center_y,center_z,probability,surf_atom_ids,residue_ids\n1,1,1,1,0.5,1 2,B_3 A_2 B_1\n")
    idm = ra.IdMap({"chains": {"AA": "A", "AB": "B"}, "residues": [["AA", 9999, "", "A", 1, 2]]})
    found = p2rank.parse_predictions(csv, {1: [0, 0, 0], 2: [1, 1, 1]}, "k", idm)
    assert found[0]["residues"] == ["AB:3", "AA:10000", "AB:1"]
    assert p2rank.parse_predictions(csv, {1: [0, 0, 0], 2: [1, 1, 1]}, "k")[0]["residues"] == ["B:3", "A:2", "B:1"]
