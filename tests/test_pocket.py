"""`ligandry.pocket`: residue selections, reference files, snapping, the ceilings read from the engines (never typed
here: every number is compared with what the engine object states), the box checks and the geometric pocket scan."""

import numpy as np
import pytest

from ligandry import pocket
from ligandry.engines import REGISTRY
from ligandry.prep import receptor_analysis as ra
from pathlib import Path

DATA = Path(__file__).parent / "data"
TR = Path(__file__).resolve().parents[1] / "ligandry" / "samples" / "tr.pdb"
COFACTOR = DATA / "cofactor_fixture.pdb"
THESIS_CENTRE, THESIS_SIZE = [58.99, 58.47, 49.19], [30.0, 26.25, 26.25]


@pytest.fixture(scope="module")
def tr_table():
    return pocket.AtomTable(ra.analyse_file(TR, with_atoms=True)["atom_table"])


@pytest.fixture(scope="module")
def cofactor_table():
    return pocket.AtomTable(ra.analyse_file(COFACTOR, with_atoms=True)["atom_table"])


def test_residue_selection_text():
    # (chain, first, last, insertion code, written as a range): the code is part of the reference (N107, tests/test_fx_w3_pocket_icode.py)
    assert pocket.parse_residue_selection("A:461, B:466") == [("A", 461, 461, "", False), ("B", 466, 466, "", False)]
    assert pocket.parse_residue_selection("A:10-20 455; B:HIS461") == [("A", 10, 20, "", True), (None, 455, 455, "", False), ("B", 461, 461, "", False)]
    for bad, code in (("A:4x61", "BOX-PICK-TEXT"), ("", "BOX-PICK-EMPTY"), ("  ,  ", "BOX-PICK-EMPTY")):
        with pytest.raises(pocket.BoxError) as exc:
            pocket.parse_residue_selection(bad)
        assert exc.value.code == code


def test_snapping_is_reported_and_never_silent():
    size, notes = pocket.snap_size([30.2, 26.25, 26.25])
    assert size == [30.0, 26.25, 26.25] and notes == ["Snapped from 30.2 to 30.0 Å: sizes are multiples of 2 spacings."]
    up, _ = pocket.snap_size([9.9, 10.1, 10.0], mode="up")                # a selection plus its padding always fits
    assert up == [10.5, 10.5, 10.5]
    near, _ = pocket.snap_size([9.9, 10.1, 10.0], mode="nearest")
    assert near == [9.75, 9.75, 9.75]
    assert pocket.snap_size([0.1])[0] == [0.75]                           # never below two intervals
    assert pocket.fmt_angstrom(26.25) == "26.25" and pocket.fmt_angstrom(30.0) == "30.0" and pocket.fmt_angstrom(18.75) == "18.75"


def test_reference_files_in_three_formats_and_their_refusals():
    sdf = ("ref\n  tool\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\n"
           "    1.0000    2.0000    3.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
           "    4.0000    2.0000    3.0000 N   0  0  0  0  0  0  0  0  0  0  0  0\n"
           "    4.5000    2.5000    3.5000 H   0  0  0  0  0  0  0  0  0  0  0  0\n  1  2  1  0\n  2  3  1  0\nM  END\n$$$$\n")
    xyz = pocket.reference_coordinates(sdf, "ref.sdf")
    assert xyz.shape == (2, 3) and xyz.tolist() == [[1.0, 2.0, 3.0], [4.0, 2.0, 3.0]]          # hydrogens are not counted
    pdb = "HETATM    1  C1  LIG A 900       1.000   2.000   3.000  1.00  0.00           C\nHETATM    2  H1  LIG A 900       1.500   2.000   3.000  1.00  0.00           H\n"
    assert pocket.reference_coordinates(pdb, "ref.pdb").tolist() == [[1.0, 2.0, 3.0]]
    mol2 = "@<TRIPOS>MOLECULE\nx\n 2 1\n@<TRIPOS>ATOM\n 1 C1 1.0 2.0 3.0 C.3\n 2 H1 1.5 2.0 3.0 H\n@<TRIPOS>BOND\n 1 1 2 1\n"
    assert pocket.reference_coordinates(mol2, "ref.mol2").tolist() == [[1.0, 2.0, 3.0]]
    with pytest.raises(pocket.BoxError) as exc:
        pocket.reference_coordinates("not a molecule", "ref.sdf")
    assert exc.value.code == "BOX-REF-UNREADABLE"
    only_h = sdf.replace(" C   0", " H   0").replace(" N   0", " H   0")
    with pytest.raises(pocket.BoxError) as exc:
        pocket.reference_coordinates(only_h, "ref.sdf")
    assert exc.value.code == "BOX-REF-EMPTY"


def test_engine_ceilings_come_from_the_engine_objects():
    """No number lives in `pocket.py`: every ceiling equals what the engine states in `constraints()`."""
    for eid, engine in REGISTRY.items():
        lim = pocket.engine_box_limits(eid)
        assert lim["source"] in ("probe", "headers", "table", "engine_docs", "unknown"), eid
        assert lim["evidence"] in ("measured_here", "your_history", "engine_docs", "estimate", "unverified"), eid
        rows = {c.get("id"): c for c in engine.constraints()}
        if rows.get("grid_points_per_axis", {}).get("max"):
            assert lim["max_grid_points_per_axis"] == rows["grid_points_per_axis"]["max"]
        if rows.get("grid_spacing_A", {}).get("max"):
            assert lim["max_spacing_angstrom"] == rows["grid_spacing_A"]["max"]
        if rows.get("box_edge_A", {}).get("max_by_variant"):
            assert lim["max_edge_angstrom"] == min(rows["box_edge_A"]["max_by_variant"].values())
        if "box" in rows and rows["box"].get("max") is None:
            assert lim["uses_box"] is False
    unknown = pocket.engine_box_limits("no-such-engine")
    assert unknown["source"] == "unknown" and unknown["uses_box"] is True and "no engine" in unknown["basis"]


def test_box_check_blocks_at_the_engine_ceiling_and_snaps_every_edge(tr_table):
    adg = pocket.engine_box_limits("autodock-gpu")
    max_points = adg["max_grid_points_per_axis"]
    spacing = pocket.DEFAULT_SPACING
    just_over = (max_points) * spacing + 0.5                               # one interval beyond the ceiling
    chk = pocket.check_box(tr_table, THESIS_CENTRE, [just_over, 20, 20], spacing, engines=["autodock-gpu", "gnina"])
    codes = {c["id"]: c for c in chk["checks"]}
    assert "ADG-BOX-MAX" in codes and codes["ADG-BOX-MAX"]["level"] == "block" and chk["blocked_engines"] == ["autodock-gpu"]
    assert str(max_points) in codes["ADG-BOX-MAX"]["text"] and chk["points"][0] > max_points
    assert all(round(s / spacing) % 2 == 0 for s in chk["size"])          # even intervals on every axis
    fine = pocket.check_box(tr_table, THESIS_CENTRE, THESIS_SIZE, spacing, engines=["autodock-gpu"])
    assert fine["blocked_engines"] == [] and fine["intervals"] == [80, 70, 70] and fine["valid"] is True
    assert fine["engines"]["autodock-gpu"]["limits"]["source"] == adg["source"]
    warn_edge = adg.get("warn_edge_angstrom")
    if warn_edge:
        big = pocket.check_box(tr_table, THESIS_CENTRE, [warn_edge + 2] * 3, spacing, engines=["autodock-gpu"])
        assert {c["id"] for c in big["checks"]} >= {"ADG-BOX-BIG"}


def test_cost_evidence_is_measured_only_for_a_box_whose_maps_were_built():
    sha = pocket.TR_ORIGINAL_SHA256
    measured = pocket.cost_estimate((81, 71, 71), 7474, receptor_sha256=sha)
    assert measured["evidence"] == "measured_here" and measured["autogrid_seconds"] == 9.0 and measured["maps_mb"] == 36.0
    other_box = pocket.cost_estimate((101, 101, 101), 7474, receptor_sha256=sha)
    assert other_box["evidence"] == "estimate" and "never built here" in other_box["basis"]
    other_protein = pocket.cost_estimate((81, 71, 71), 81, receptor_sha256="0" * 64)
    assert other_protein["evidence"] == "estimate" and other_protein["autogrid_seconds"] < measured["autogrid_seconds"]
    assert pocket.cost_estimate((81, 71, 71), None)["evidence"] == "estimate"


def test_suggestions_around_a_group_and_the_pocket_scan(tr_table, cofactor_table):
    s = pocket.suggest(cofactor_table, "ligand", group="FAD", padding=2.0)
    assert s.mode == "ligand" and s.selection == ["A:FAD500"] and s.selection_atoms == 15 and s.evidence == "measured_here"
    inside = pocket._inside(cofactor_table.xyz[cofactor_table.group("FAD")], np.array(s.center), np.array(s.size))
    assert inside.all()                                                   # the group plus its padding always fits (snap up)
    with pytest.raises(pocket.BoxError) as exc:
        pocket.suggest(tr_table, "ligand", group="FAD")
    assert exc.value.code == "BOX-GROUP"
    with pytest.raises(pocket.BoxError) as exc:
        pocket.suggest(tr_table, "nope")
    assert exc.value.code == "BOX-MODE"
    with pytest.raises(pocket.BoxError) as exc:
        pocket.suggest(tr_table, "residues", residues="A:461", padding=30)
    assert exc.value.code == "BOX-PADDING"
    found = pocket.pocket_scan(tr_table)
    assert 1 <= len(found) <= 5 and [p["rank"] for p in found] == list(range(1, len(found) + 1))
    assert all(p["evidence"] == "unverified" and p["residues"] and 0 < p["buriedness"] <= 1 and p["points"] for p in found)
    assert found[0]["volume_angstrom3"] >= found[-1]["volume_angstrom3"]
    s = pocket.suggest(tr_table, "pocket", pocket_rank=1, pockets=found)
    assert s.evidence == "unverified" and s.pocket["rank"] == 1 and "points" not in s.pocket
    assert pocket.pocket_scan(pocket.AtomTable({"x": [], "y": [], "z": [], "chain": [], "resseq": [], "icode": [], "resname": [],
                                                 "name": [], "element": [], "hetero": [], "water": []})) == []
