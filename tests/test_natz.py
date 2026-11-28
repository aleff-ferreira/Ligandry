"""The AutoDock4Zn NA-TZ artefact: reading it (ligandry/natz.py) on the real SC-74020 data of the MMP-1 / MMP-2 study.

The ligand, the grid files, the receptor's Zn and TZ records, the crystal pose and two AutoDock-GPU DLGs are real (tests/natz_data.py). The
numbers asserted here were measured on them, and they agree with the study's own pilot (`pilot_validation.csv`: top score -12.83 kcal/mol and the
nearest NA atom 3.28 A from the TZ for the retyped ligand; 194 of 200 poses with an NA atom within 2.6 A of the TZ for the ligand as prepared).
"""

import pytest

from natz_data import (BOX, DATA, LIGAND, MORPHOLINE_N, REFERENCE, RETYPE_BOTH, STEM, SULFONAMIDE_N, TZ, ZINC, pdbqt_line, ring, stage_ligand,
                       stage_maps, unpack_dlg)
from ligandry import natz
from ligandry.dlg import parse_dlg
from ligandry.prep.grid import GridSpec, supplied_grid_hash
from ligandry.engines.base import Box


# ---- what the NA atoms of a ligand are ------------------------------------------------------------------------------------------
def test_the_real_ligand_has_two_na_atoms_that_are_not_metal_binders():
    atoms = natz.classify_na(natz.pdbqt_atoms(LIGAND.read_text()))
    assert [(a.serial, a.kind) for a in atoms] == [(SULFONAMIDE_N, "sulfonamide"), (MORPHOLINE_N, "tertiary_amine")]
    sulfonamide, morpholine = atoms
    assert sulfonamide.neighbours == ("S22", "C26", "C34") and morpholine.neighbours == ("C27", "C29", "C30")
    assert [a.label for a in atoms] == ["sulfonamide nitrogen", "tertiary amine nitrogen"]
    assert all(a.recommended for a in atoms)
    assert sulfonamide.as_doc()["recommended"] is True and morpholine.as_doc()["label"] == "tertiary amine nitrogen"
    assert {a.type for a in natz.pdbqt_atoms(LIGAND.read_text())} == {"A", "C", "HD", "N", "NA", "OA", "S"}      # amide and hydroxamate NH are `N`


def test_an_aromatic_ring_nitrogen_is_left_to_the_person():
    pyridine = natz.classify_na(natz.pdbqt_atoms(ring(["NA", "A", "A", "A", "A", "A"])))
    assert [(a.kind, a.recommended) for a in pyridine] == [("aromatic_ring", False)]
    # an imidazole-like ring: one pyrrole-type nitrogen (N with its HD) and one pyridine-type nitrogen (NA) among aromatic carbons
    azole = natz.classify_na(natz.pdbqt_atoms(ring(["NA", "A", "N", "A", "A", "A"], hydrogens=[2])))
    assert [(a.kind, a.recommended) for a in azole] == [("aromatic_ring", False)]
    saturated = natz.classify_na(natz.pdbqt_atoms(ring(["NA", "C", "C", "OA", "C", "C"])))            # a morpholine ring seen alone: three bonds are missing
    assert [a.kind for a in saturated] == ["imine_like"]                                                  # two heavy neighbours, no aromatic ring: not an azole


def test_a_nitrile_and_an_imine_are_named_for_what_they_are():
    nitrile = "\n".join([pdbqt_line(1, "C", 0, 0, 0, "C"), pdbqt_line(2, "C", 1.46, 0, 0, "C"), pdbqt_line(3, "N", 2.62, 0, 0, "NA")])
    assert [(a.serial, a.kind) for a in natz.classify_na(natz.pdbqt_atoms(nitrile))] == [(3, "nitrile")]
    bent = "\n".join([pdbqt_line(1, "C", 0, 0, 0, "C"), pdbqt_line(2, "C", 1.46, 0, 0, "C"), pdbqt_line(3, "N", 2.0, 1.1, 0, "NA")])
    assert [a.kind for a in natz.classify_na(natz.pdbqt_atoms(bent))] == ["other"]               # one neighbour, but not on a line


def test_a_file_with_no_na_atom_is_read_once_and_gives_nothing(tmp_path):
    path = tmp_path / "plain.pdbqt"
    path.write_text(ring(["A"] * 6))
    assert natz.ligand_na_atoms(path) == [] and natz.ligand_na_atoms(tmp_path / "missing.pdbqt") == []
    real = stage_ligand(tmp_path)
    assert [a.serial for a in natz.ligand_na_atoms(real)] == RETYPE_BOTH and [a.serial for a in natz.ligand_na_atoms(real)] == RETYPE_BOTH


# ---- the retype -----------------------------------------------------------------------------------------------------------------
def test_retyping_changes_the_named_atoms_only_and_says_so():
    text = LIGAND.read_text()
    new = natz.retype_pdbqt(text, [MORPHOLINE_N, MORPHOLINE_N], "chosen in plan abc")
    before, after = text.splitlines(), new.splitlines()
    assert after[0].startswith("REMARK SMILES") and "REMARK LIGANDRY RETYPE NA->N atoms 28 (chosen in plan abc)" in after
    changed = [(b, a) for b, a in zip(before, [l for l in after if not l.startswith("REMARK LIGANDRY")]) if b != a]
    assert len(changed) == 1 and changed[0][0][6:11].strip() == "28" and changed[0][0].rstrip().endswith("NA") and changed[0][1].rstrip().endswith(" N")
    assert changed[0][0][:77] == changed[0][1][:77]                                           # coordinates, charge and the rest of the line are untouched
    assert [a.type for a in natz.pdbqt_atoms(new) if a.serial == MORPHOLINE_N] == ["N"] and [a.type for a in natz.pdbqt_atoms(new) if a.type == "NA"] == ["NA"]
    both = natz.retype_pdbqt(text, RETYPE_BOTH)
    assert [a.serial for a in natz.pdbqt_atoms(both) if a.type == "NA"] == [] and both.count("\nREMARK LIGANDRY RETYPE") == 1
    assert natz.retype_pdbqt(text, []) == text


def test_a_retype_never_lands_on_an_atom_the_person_did_not_choose():
    text = LIGAND.read_text()
    with pytest.raises(natz.RetypeError, match="atom 7 is typed N, not NA"):
        natz.retype_pdbqt(text, [MORPHOLINE_N, 7])                                              # the amide N is not an NA atom: nothing changes
    with pytest.raises(natz.RetypeError, match="atom 99 is not in the file"):
        natz.retype_pdbqt(text, [99])
    assert natz.retype_sha256({"b": [3, 1], "a": [2]}) == natz.retype_sha256({"a": [2], "b": [1, 3]}) != natz.retype_sha256({"a": [2], "b": [1]})


def test_the_retyped_file_is_what_the_study_pilot_docked(tmp_path):
    """The study's own retyped copy (`make_retyped.py`: the last two characters of the line become `N `) and ours are the same atoms."""
    pilot = stage_ligand(tmp_path / "pilot", variant="morphN")
    ours = natz.retype_pdbqt(LIGAND.read_text(), [MORPHOLINE_N])
    assert [l for l in ours.splitlines() if not l.startswith("REMARK LIGANDRY")] == pilot.read_text().splitlines()


# ---- what the grid says ---------------------------------------------------------------------------------------------------------
def test_the_real_maps_say_where_the_tz_is_and_how_strong_the_terms_are(tmp_path):
    fld = stage_maps(tmp_path)
    assert supplied_grid_hash(fld, GridSpec.from_box(Box(tuple(BOX["center"]), tuple(BOX["size"]))))        # the staged maps are valid supplied maps
    model = natz.zinc_model_of_maps(fld)
    assert model.has_tz and model.source == "maps_gpf" and model.positions == (TZ,) and model.receptor == f"{STEM}.pdbqt" and model.gpf == f"{STEM}.gpf"
    assert model.na_tz == (0.25, 23.2135) and model.oxygen_zn == (2.1, 3.8453)
    assert model.map_types == ("A", "C", "HD", "N", "NA", "OA", "S", "SA")
    assert model.wells() == {"na_tz": -3.86, "oxygen_zn": -0.64}                                    # about -3.9 against about -0.64 kcal/mol, as in the evaluation
    doc = model.as_doc()
    assert doc["na_tz"] == {"r_A": 0.25, "epsilon_kcal_mol": 23.2135, "well_kcal_mol": -3.86} and doc["tz_atoms"] == 1
    back = natz.ZincModel.from_snapshot(model.snapshot())
    assert back.positions == (TZ,) and back.na_tz == model.na_tz and back.has_tz


def test_maps_built_without_tz_are_not_flagged(tmp_path):
    no_tz = natz.zinc_model_of_maps(stage_maps(tmp_path / "a", tz=False))
    assert not no_tz.has_tz and no_tz.positions == () and no_tz.na_tz is None and no_tz.source == "maps_gpf"
    no_pair = natz.zinc_model_of_maps(stage_maps(tmp_path / "b", pair=False))
    assert no_pair.has_tz and no_pair.na_tz is None and no_pair.oxygen_zn == (2.1, 3.8453)           # TZ atoms, but no NA-TZ term in the parameter file


def test_a_grid_whose_files_are_gone_falls_back_on_what_it_can_still_read(tmp_path):
    only_receptor = natz.zinc_model_of_maps(stage_maps(tmp_path / "a", parameter_file=False))
    assert only_receptor.source == "maps_receptor" and only_receptor.has_tz and only_receptor.positions == (TZ,) and only_receptor.na_tz is None
    nothing = natz.zinc_model_of_maps(stage_maps(tmp_path / "b", parameter_file=False, receptor=False))
    assert nothing.source == "unknown" and not nothing.has_tz and nothing.map_types == ("A", "C", "HD", "N", "NA", "OA", "S", "SA")
    given = natz.zinc_model_of_maps(stage_maps(tmp_path / "c", parameter_file=False, receptor=False), DATA / f"{STEM}_site.pdbqt")
    assert given.source == "maps_assumed_from_receptor" and given.has_tz and given.positions == (TZ,)                # said so: it is an assumption
    assert natz.zinc_model_of_maps(tmp_path / "nope.maps.fld") is None
    assert natz.zinc_model_of_receptor(DATA / f"{STEM}_site.pdbqt").positions == (TZ,) and natz.tz_positions(tmp_path / "nope.pdbqt") == ()


def test_the_maps_name_files_only_next_to_themselves(tmp_path):
    fld = stage_maps(tmp_path / "maps")
    outside = tmp_path / "evil.pdbqt"
    outside.write_text((DATA / f"{STEM}_site.pdbqt").read_text())
    text = fld.read_text().replace(f"#MACROMOLECULE {STEM}.pdbqt", "#MACROMOLECULE ../evil.pdbqt")
    fld.write_text(text)
    (tmp_path / "maps" / f"{STEM}.gpf").unlink()
    (tmp_path / "maps" / f"{STEM}.pdbqt").unlink()
    model = natz.zinc_model_of_maps(fld)
    assert not model.has_tz and model.source == "unknown"                                             # a path out of the folder is not followed


# ---- poses: the real DLGs -------------------------------------------------------------------------------------------------------
def test_the_ligand_as_prepared_is_pulled_onto_the_tz_in_nearly_every_pose(tmp_path):
    dlg = unpack_dlg("orig", tmp_path)
    parsed = parse_dlg(dlg)
    readings = natz.dlg_readings(dlg, [TZ])
    assert parsed.n_runs == 100 and len(readings) == 100 and parsed.best_run == 81 and parsed.best_energy == -15.36
    top = readings[parsed.best_run]
    assert top.atom == MORPHOLINE_N and top.min_distance_A == 0.34 and top.captured and top.near and top.n_na == 2
    stat = natz.result_stat(readings, parsed.best_run, 1)
    assert (stat["pool"], stat["pool_near"], stat["pool_captured"]) == (100, 94, 94) and stat["na_atoms"] == 2
    assert stat["top"] == {"min_distance_A": 0.34, "atom": 28, "n_na": 2, "captured": True, "near": True} and stat["retyped"] == []
    assert min(r.min_distance_A for r in readings.values()) == 0.17                                        # 0.2 to 0.4 A: the well is 0.25 A wide


def test_retyping_the_morpholine_nitrogen_ends_the_capture(tmp_path):
    dlg = unpack_dlg("morphN", tmp_path)
    parsed = parse_dlg(dlg)
    readings = natz.dlg_readings(dlg, [TZ])
    top = readings[parsed.best_run]
    assert parsed.best_energy == -12.83                                                                    # the pilot's top score for this ligand
    assert top.atom == SULFONAMIDE_N and top.min_distance_A == 3.28 and not top.captured and not top.near and top.n_na == 1     # pilot_validation.csv: 3.28
    stat = natz.result_stat(readings, parsed.best_run, 1, retyped=[MORPHOLINE_N])
    assert (stat["pool"], stat["pool_near"], stat["pool_captured"]) == (100, 2, 0) and stat["retyped"] == [MORPHOLINE_N]


def test_a_dlg_without_tz_positions_or_without_a_file_reads_nothing(tmp_path):
    dlg = unpack_dlg("orig", tmp_path)
    assert natz.dlg_readings(dlg, []) == {} and natz.dlg_readings(tmp_path / "missing.dlg", [TZ]) == {}
    assert natz.result_stat({}, None, 1)["top"] is None


def test_the_run_summary_counts_what_was_measured_and_says_no_more(tmp_path):
    orig = natz.result_stat(natz.dlg_readings(unpack_dlg("orig", tmp_path), [TZ]), 81, 1)
    retyped = natz.result_stat(natz.dlg_readings(unpack_dlg("morphN", tmp_path), [TZ]), 55, 1, retyped=[MORPHOLINE_N])
    doc = natz.summarise([("as_prepared", orig), ("morph_retyped", retyped), ("unmeasured", {})])
    assert (doc["measured"], doc["with_na"], doc["top_captured"], doc["captured"]) == (2, 2, 1, ["as_prepared"])
    assert (doc["pool_poses"], doc["pool_near"], doc["retyped_molecules"]) == (200, 96, 1)
    assert doc["text"].startswith("1 of 2 top-ranked poses have an NA-typed atom within 1 Å of a TZ pseudo-atom; 96 of 200 poses of the pool have one within 2.6 Å.")
    assert "possible artefact of the grid" in doc["text"]
    clean = natz.summarise([("morph_retyped", retyped)])
    assert clean["top_captured"] == 0 and clean["text"].startswith("No top-ranked pose of 1 measured has an NA-typed atom within 1 Å of a TZ pseudo-atom; 2 of 100")
    assert "artefact" not in clean["text"] and natz.summarise([]) is None and natz.summarise([("x", {})]) is None


# ---- the redock criterion: two oxygens around the zinc --------------------------------------------------------------------------
def test_the_crystal_pose_of_the_control_coordinates_the_zinc_with_two_oxygens():
    from ligandry import results
    atoms = results.parse_atoms(REFERENCE.read_text())
    oxygens = [(a["x"], a["y"], a["z"]) for a in atoms if a["element"] == "O"]
    hydroxamate_o = [(a["x"], a["y"], a["z"]) for a in atoms if a["name"] == "O1"]
    found = natz.metal_coordination(oxygens, [ZINC])
    assert len(oxygens) == 6 and found["coordinated"] and found["n_oxygens"] == 2 and found["closest_A"] == [2.08, 2.13] and found["metal_distance_A"] == 2.08
    far = natz.metal_coordination(oxygens, [(ZINC[0] + 40.0, ZINC[1], ZINC[2])])
    assert not far["coordinated"] and far["n_oxygens"] == 0 and len(far["closest_A"]) == 2
    assert natz.metal_coordination(oxygens, []) == {"coordinated": False, "n_oxygens": 0, "closest_A": [], "metal_distance_A": None}
    one = natz.metal_coordination(hydroxamate_o, [ZINC])
    assert not one["coordinated"] and one["n_oxygens"] == 1 and one["closest_A"] == [2.08] and one["metal_distance_A"] == 2.08
    both_zincs = natz.metal_coordination(oxygens, [(40.0, 0.0, 0.0), ZINC])                                  # the better of several metals is reported
    assert both_zincs["coordinated"] and both_zincs["metal_distance_A"] == 2.08


def test_a_metal_is_read_from_its_element_or_its_residue_name_never_from_an_atom_name(tmp_path):
    def line(record, serial, name, resname, x, element=""):
        return f"{record:<6}{serial:5d} {name:<4} {resname:>3} A{serial:4d}    {x:8.3f}{10.0:8.3f}{10.0:8.3f}{1.0:6.2f}{20.0:6.2f}          {element:>2}"

    pdb = tmp_path / "apo.pdb"
    pdb.write_text("\n".join([
        line("ATOM", 1, " CA ", "ALA", 10.0),                    # an alpha carbon without an element column
        line("ATOM", 2, " CA ", "ALA", 11.0, "C"),               # ... and with one
        line("HETATM", 3, "ZN  ", "ZN", 12.0, "ZN"),             # a zinc with its element
        line("HETATM", 4, "ZN  ", "ZN", 13.0),                   # a zinc without it: the residue name says
        line("HETATM", 5, " CA ", "LIG", 14.0),                  # a ligand atom named CA: not calcium
        line("HETATM", 6, "CA  ", "CA", 15.0, "CA")]) + "\n")
    assert natz.receptor_metals(pdb) == [(12.0, 10.0, 10.0), (13.0, 10.0, 10.0), (15.0, 10.0, 10.0)]
    assert natz.receptor_metals(DATA / f"{STEM}_site.pdbqt") == [(16.54, 27.532, 18.822), (5.247, 22.113, 21.156)]        # the two Zn, not the TZ pseudo-atom
    assert natz.receptor_metals(tmp_path / "missing.pdb") == []
