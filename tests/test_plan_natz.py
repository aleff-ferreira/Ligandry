"""The planning-time guard against the AutoDock4Zn NA-TZ artefact (ligandry/plan/metals.py `na_tz_check`, ligandry/natz.py).

Supplied maps that carry TZ pseudo-atoms meet molecules with atoms typed NA: the Plan lists the atoms with what they are (`ADG-NA-TZ`, a
heads-up), offers the retype to N, and records an answer in the sealed plan, in the Methods text and in what the runner is given. Nothing is
ever retyped that the person did not choose. The data are the real SC-74020 control and the real 1HOV AutoDock4Zn grid (tests/natz_data.py).
"""

from pathlib import Path
from types import SimpleNamespace

import pytest

from natz_data import BOX, DATA, MORPHOLINE_N, RETYPE_BOTH, SULFONAMIDE_N, ring, stage_ligand, stage_maps
from ligandry import natz
from ligandry.plan import metals, planner
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan, draft_hash
from ligandry.plan.sentence import methods
from ligandry.prep.meeko_worker import safe_name
from test_plan import FakePdbqt, draft_doc, home  # noqa: F401  (home is a fixture)
from test_plan_metals import FakeAutoDock


def plan_for(home, tmp_path, ligands=None, maps=None, molecules=None, decisions=None, receptor=None, **stage):
    """The plan of a draft that docks `ligands` (default: the real SC-74020 file) with FakeAutoDock on the real 1HOV AutoDock4Zn maps."""
    if "receptor_file" in stage:
        stage["receptor"] = stage.pop("receptor_file")
    fld = maps or stage_maps(tmp_path / "maps", **stage)
    files = ligands or [{"name": "sc74020_init", "path": str(stage_ligand(tmp_path / "in"))}]
    document = draft_doc(tmp_path, files, ("fakeadg",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}, **(decisions or {})}, pocket=dict(BOX))
    document["engines"][0]["params"] = {"maps_fld": str(fld)}
    document["molecules"].update(molecules or {})
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakeadg": FakeAutoDock(), "fakepdbqt": FakePdbqt()},
                      resolve_receptor=lambda target: receptor or ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64))
    plan, _, private = compute_plan(Draft(**document), ctx)
    return plan, private, document


def codes(plan):
    return [n.code for n in [*plan.blockers, *plan.notices]]


def notice(plan, code):
    return next(n for n in plan.notices + plan.blockers if n.code == code)


# ---- the notice fires on the real data and offers a retype that it does not apply -----------------------------------------------
def test_the_notice_names_the_atoms_with_their_chemistry_and_offers_the_retype(home, tmp_path):
    plan, private, _ = plan_for(home, tmp_path)
    n = notice(plan, "ADG-NA-TZ")
    assert n.severity == "heads_up" and n.persistent and n.subject.id == "fakeadg" and n.evidence == "measured_here"
    assert n.count == 1 and n.ligands == ["sc74020_init"] and n.id == "ADG-NA-TZ:fakeadg"
    assert n.title == "1 of 1 molecules checked has a nitrogen typed NA that this zinc grid draws onto a TZ pseudo-atom."
    assert "0.25 Å, 23.2135 kcal/mol: about -3.9 kcal/mol per atom at its best" in n.cause and "about -0.6 kcal/mol" in n.cause
    assert "tertiary-amine and sulfonamide nitrogens NA" in n.cause and "within 1 Å of a TZ atom" in n.effect and "Nothing is retyped unless you choose it" in n.effect
    rule, one = n.fixes
    assert (rule.id, rule.kind) == ("retype_na", "apply") and rule.label == "Retype 2 tertiary-amine and sulfonamide nitrogens in 1 molecules to N"
    assert rule.patch == [{"op": "add", "path": "/molecules/retype_rule", "value": "recommended"}]
    assert one.id == "retype_na:sc74020_init" and one.label == "Retype atom 25, atom 28 of sc74020_init to N"
    assert one.patch == [{"op": "add", "path": "/molecules/retype", "value": {"sc74020_init": RETYPE_BOTH}}]          # the whole answer: the draft may have none yet
    assert plan.can_start and not plan.blockers                                                       # a warning: the person may go on without retyping
    assert private["retype"] == {} and plan.na_tz.retype.atoms == 0 and "retyped" not in plan.methods and "NA to N" not in plan.methods


def test_the_plan_document_lists_every_na_atom_and_what_the_grid_says(home, tmp_path):
    plan, _, _ = plan_for(home, tmp_path)
    doc = plan.na_tz
    assert (doc.engines, doc.checked, doc.total, doc.with_na, doc.atoms, doc.truncated, doc.maps_have_n) == (["fakeadg"], 1, 1, 1, 2, False, True)
    [molecule] = doc.molecules
    assert molecule.ligand == "sc74020_init"
    assert [(a.serial, a.kind, a.label, a.recommended, a.retype) for a in molecule.atoms] == [
        (25, "sulfonamide", "sulfonamide nitrogen", True, False), (28, "tertiary_amine", "tertiary amine nitrogen", True, False)]
    assert molecule.atoms[0].neighbours == ["S22", "C26", "C34"] and molecule.atoms[1].neighbours == ["C27", "C29", "C30"]
    zinc = doc.zinc_model
    assert zinc["source"] == "maps_gpf" and zinc["tz_atoms"] == 1 and zinc["receptor"] == "1hov_m01_tz.pdbqt"
    assert zinc["na_tz"] == {"r_A": 0.25, "epsilon_kcal_mol": 23.2135, "well_kcal_mol": -3.86}
    assert zinc["oxygen_zn"] == {"r_A": 2.1, "epsilon_kcal_mol": 3.8453, "well_kcal_mol": -0.64}


def test_without_tz_atoms_in_the_maps_there_is_nothing_to_say(home, tmp_path):
    # Nothing to say about NA-TZ. The catalytic zinc that the receptor beside these maps holds is another matter: they leave it a plain ion, which is
    # a Decision of its own (tests/test_fx_b4_metals.py), answered here so that the plan can start. Before F057 the plan said nothing about it.
    plan, private, _ = plan_for(home, tmp_path, tz=False, decisions={"metal_model:fakeadg": {"option": "dock_plain_ion"}})
    assert plan.na_tz is None and "ADG-NA-TZ" not in codes(plan) and private["retype"] == {} and plan.can_start
    no_maps = draft_doc(tmp_path, [{"name": "x", "path": str(stage_ligand(tmp_path / "other"))}], ("fakeadg",),
                        decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, pocket=dict(BOX))
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakeadg": FakeAutoDock()},
                      resolve_receptor=lambda target: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64))
    assert compute_plan(Draft(**no_maps), ctx)[0].na_tz is None                                        # no supplied maps: Ligandry builds them, with no TZ


def test_the_receptor_with_tz_atoms_stands_in_when_the_maps_own_files_are_not_next_to_them(home, tmp_path):
    """The layout of the user's own campaign: `site.maps.fld` names a receptor and a parameter file that are not in its folder."""
    site = DATA / "1hov_m01_tz_site.pdbqt"
    tz_receptor = ReceptorInfo(site, "site.pdbqt", "1" * 64, as_supplied=True, prepared_path=site)
    plan, _, _ = plan_for(home, tmp_path, receptor=tz_receptor, parameter_file=False, receptor_file=False)
    n = notice(plan, "ADG-NA-TZ")
    assert plan.na_tz.zinc_model["source"] == "maps_assumed_from_receptor" and plan.na_tz.zinc_model["tz_atoms"] == 1 and plan.na_tz.zinc_model["na_tz"] is None
    assert "(the usual AutoDock4Zn setting; the parameter file of these maps does not confirm it)" in n.cause and "about -0.6 kcal/mol" not in n.cause
    plain, _, _ = plan_for(home, tmp_path / "plain", parameter_file=False, receptor_file=False)                   # nothing says there is a TZ: nothing is claimed
    assert plain.na_tz is None and "ADG-NA-TZ" not in codes(plain)


def test_a_parameter_file_without_the_na_tz_term_draws_nothing_onto_the_tz(home, tmp_path):
    plan, _, _ = plan_for(home, tmp_path, pair=False)
    assert plan.na_tz.with_na == 1 and plan.na_tz.zinc_model["na_tz"] is None and "ADG-NA-TZ" not in codes(plan)


def test_a_molecule_with_no_na_atom_gives_a_document_and_no_notice(home, tmp_path):
    plain = tmp_path / "in" / "plain.pdbqt"
    plain.parent.mkdir(parents=True)
    plain.write_text(ring(["A"] * 6))
    plan, _, _ = plan_for(home, tmp_path, ligands=[{"name": "benzene", "path": str(plain)}])
    assert plan.na_tz.checked == 1 and plan.na_tz.with_na == 0 and plan.na_tz.molecules == [] and "ADG-NA-TZ" not in codes(plan)


# ---- an answer is recorded, never assumed -------------------------------------------------------------------------------------
def test_retyping_by_the_rule_is_written_in_the_plan_the_methods_text_and_the_run_config(home, tmp_path):
    open_plan, _, _ = plan_for(home, tmp_path)
    plan, private, document = plan_for(home, tmp_path, molecules={"retype_rule": "recommended"})
    assert private["retype"] == {"sc74020_init": RETYPE_BOTH} and plan.na_tz.retype.molecules == 1 and plan.na_tz.retype.atoms == 2
    assert plan.na_tz.retype.rule == "recommended" and plan.na_tz.retype.entries == [{"ligand": "sc74020_init", "atoms": RETYPE_BOTH}]
    assert plan.na_tz.retype.sha256 == natz.retype_sha256({"sc74020_init": RETYPE_BOTH}) and plan.reproducibility.hashes["na_tz_retype"] == plan.na_tz.retype.sha256
    assert [a.retype for a in plan.na_tz.molecules[0].atoms] == [True, True]
    assert "ADG-NA-TZ" not in codes(plan)                                                              # everything it listed is answered
    n = notice(plan, "ADG-NA-TZ-RETYPED")
    assert n.severity == "info" and n.persistent and n.title == "2 nitrogen atoms in 1 molecules are retyped from NA to N (your choice)."
    assert "an atom typed N has no such term" in n.cause and "azole nitrogen" in n.effect
    assert ("2 nitrogen atoms in 1 molecule (1 sulfonamide nitrogen and 1 tertiary amine nitrogen) had their AutoDock type changed from NA to N "
            "before Fake AutoDock (your choice), so that the NA-TZ term of the AutoDock4Zn maps could not draw them onto a TZ pseudo-atom "
            "(every tertiary-amine and sulfonamide nitrogen of the molecules); the list of atoms has SHA-256 ") in plan.methods
    assert plan.methods.count("NA to N") == 1 and plan.plan_hash != open_plan.plan_hash and plan.can_start
    config = planner.run_config(plan.model_dump(), private, document)
    assert config["retype"] == {"sc74020_init": RETYPE_BOTH}


def test_a_choice_per_molecule_and_per_atom_leaves_the_rest_listed(home, tmp_path):
    plan, private, _ = plan_for(home, tmp_path, molecules={"retype": {"sc74020_init": [MORPHOLINE_N]}})
    assert private["retype"] == {"sc74020_init": [MORPHOLINE_N]} and plan.na_tz.retype.atoms == 1 and plan.na_tz.retype.rule is None
    assert [(a.serial, a.retype) for a in plan.na_tz.molecules[0].atoms] == [(SULFONAMIDE_N, False), (MORPHOLINE_N, True)]
    n = notice(plan, "ADG-NA-TZ")                                                                       # the sulfonamide N is still NA and still listed
    assert n.count == 1 and n.fixes[1].patch == [{"op": "add", "path": "/molecules/retype", "value": {"sc74020_init": RETYPE_BOTH}}]
    assert "1 nitrogen atom in 1 molecule (1 tertiary amine nitrogen) had their AutoDock type changed" in plan.methods
    assert notice(plan, "ADG-NA-TZ-RETYPED").title == "1 nitrogen atoms in 1 molecules are retyped from NA to N (your choice)."


def test_an_answer_that_no_longer_matches_the_molecule_blocks_the_start(home, tmp_path):
    plan, private, _ = plan_for(home, tmp_path, molecules={"retype": {"sc74020_init": [7]}})              # atom 7 is the amide N, typed N
    n = notice(plan, "E_NA_RETYPE_STALE")
    assert n.severity == "blocker" and not plan.can_start and "sc74020_init: atom 7" in n.cause and n.ligands == ["sc74020_init"]
    assert private["retype"] == {} and "ADG-NA-TZ-RETYPED" not in codes(plan)                             # not applied to another atom
    plan, private, _ = plan_for(home, tmp_path, molecules={"retype": {"sc74020_init": [MORPHOLINE_N, 7]}})
    assert private["retype"] == {"sc74020_init": [MORPHOLINE_N]} and "E_NA_RETYPE_STALE" in [b.code for b in plan.blockers]


def test_an_answer_for_a_molecule_that_is_not_in_the_plan_is_left_unused(home, tmp_path):
    plan, private, _ = plan_for(home, tmp_path, molecules={"retype": {"someone_else": [25]}})
    assert private["retype"] == {} and plan.can_start and "ADG-NA-TZ-RETYPED" not in codes(plan)


def test_a_retype_needs_an_n_map_in_the_supplied_maps(home, tmp_path):
    plan, private, _ = plan_for(home, tmp_path, types=("A", "C", "HD", "NA", "OA", "S", "SA"))
    n = notice(plan, "ADG-NA-TZ")
    assert plan.na_tz.maps_have_n is False and n.fixes == []                                              # nothing is offered that could not be docked
    plan, _, _ = plan_for(home, tmp_path / "again", types=("A", "C", "HD", "NA", "OA", "S", "SA"), molecules={"retype_rule": "recommended"})
    blocker = notice(plan, "E_NA_RETYPE_NO_MAP")
    assert blocker.severity == "blocker" and not plan.can_start and "hold affinity maps for: A, C, HD, NA, OA, S, SA" in blocker.cause


def test_the_rule_retypes_only_the_kinds_that_are_rarely_metal_binders(home, tmp_path):
    pyridine = tmp_path / "in" / "pyridine.pdbqt"
    pyridine.parent.mkdir(parents=True, exist_ok=True)
    pyridine.write_text(ring(["NA", "A", "A", "A", "A", "A"]))
    both = [{"name": "sc74020_init", "path": str(stage_ligand(tmp_path / "in"))}, {"name": "pyridine", "path": str(pyridine)}]
    plan, private, _ = plan_for(home, tmp_path, ligands=both)
    n = notice(plan, "ADG-NA-TZ")
    assert n.count == 2 and n.title.startswith("2 of 2 molecules checked have a nitrogen typed NA") and n.ligands == ["sc74020_init", "pyridine"]
    assert [f.id for f in n.fixes] == ["retype_na", "retype_na:sc74020_init"]                             # nothing is offered for the pyridine nitrogen
    assert n.fixes[0].label == "Retype 2 tertiary-amine and sulfonamide nitrogens in 1 molecules to N"
    plan, private, _ = plan_for(home, tmp_path, ligands=both, molecules={"retype_rule": "recommended"})
    assert private["retype"] == {"sc74020_init": RETYPE_BOTH}                                             # the azole-type nitrogen keeps its type
    n = notice(plan, "ADG-NA-TZ")
    assert n.count == 1 and n.ligands == ["pyridine"] and n.fixes == []
    kinds = {m.ligand: [a.kind for a in m.atoms] for m in plan.na_tz.molecules}
    assert kinds == {"sc74020_init": ["sulfonamide", "tertiary_amine"], "pyridine": ["aromatic_ring"]}
    plan, private, _ = plan_for(home, tmp_path, ligands=both, molecules={"retype": {"pyridine": [1]}})   # the person may choose it, atom by atom
    assert private["retype"] == {"pyridine": [1]} and notice(plan, "ADG-NA-TZ").count == 1


def test_a_fix_keeps_the_answers_already_given_and_a_name_needs_no_escaping(home, tmp_path):
    weird = stage_ligand(tmp_path / "in", name="a_b")
    others = {"a/b~c": [25], "elsewhere": [3]}
    plan, _, _ = plan_for(home, tmp_path, ligands=[{"name": "a/b~c", "path": str(weird)}], molecules={"retype": others})
    fix = notice(plan, "ADG-NA-TZ").fixes[1]
    assert fix.patch == [{"op": "add", "path": "/molecules/retype", "value": {"a/b~c": RETYPE_BOTH, "elsewhere": [3]}}]


def test_a_draft_without_an_answer_serialises_as_it_did_before_the_answer_existed():
    bare = Draft(**draft_doc(Path("/x"), []))
    assert "retype" not in bare.molecules.model_dump() and "retype_rule" not in bare.model_dump()["molecules"]
    answered = Draft(**draft_doc(Path("/x"), [], molecules={"retype": {"m": [28, 25, 28]}, "retype_rule": "recommended"}))
    assert answered.model_dump()["molecules"]["retype"] == {"m": [25, 28]} and answered.model_dump()["molecules"]["retype_rule"] == "recommended"
    assert draft_hash(bare) != draft_hash(answered)
    with pytest.raises(ValueError, match="atom serials"):
        Draft(**draft_doc(Path("/x"), [], molecules={"retype": {"m": [0]}}))
    assert Draft(**draft_doc(Path("/x"), [], molecules={"retype": {"m": []}})).model_dump()["molecules"].get("retype") is None


# ---- molecules Ligandry prepared itself: read from the audit's files, and an answer waits for them -------------------------------
def test_a_prepared_molecule_is_read_from_the_file_the_audit_left(tmp_path):
    fld = stage_maps(tmp_path / "maps")
    directory = tmp_path / "audit"
    directory.mkdir()
    stage_ligand(directory, name=safe_name("mol one"))
    ligands = [SimpleNamespace(name="mol one", files={}), SimpleNamespace(name="not yet", files={})]
    check = metals.na_tz_check(FakeAutoDock(), {"maps_fld": str(fld)}, None, ligands, directory, {"mol one": {}}, {"not yet": [25]}, None)
    assert (check.doc.checked, check.doc.total, check.doc.with_na) == (1, 2, 1) and [m.ligand for m in check.doc.molecules] == ["mol one"]
    assert check.retype == {"not yet": [25]}                                                              # not prepared yet: the runner checks it then
    assert (check.facts["checked"], check.facts["total"]) == (1, 2)
    assert metals.na_tz_check(FakeAutoDock(), {}, None, ligands, directory, {}, {}, None) is None        # no supplied maps
    assert metals.na_tz_check(FakePdbqt(), {"maps_fld": str(fld)}, None, ligands, directory, {}, {}, None) is None      # not an AutoDock engine


def test_the_methods_text_says_how_many_molecules_a_rule_s_count_covers():
    facts = {"engine": "AutoDock-GPU", "molecules": 1, "atoms": 2, "kinds": "2 tertiary amine nitrogens", "rule": "recommended", "sha256": "ab" * 32,
             "checked": 1, "total": 3000}
    text = methods({"n": 3000, "na_tz_retype": facts})
    assert text.endswith("the list of atoms has SHA-256 abababababab, counted among the 1 of 3,000 molecules prepared when the plan was made; "
                         "the run's record lists every atom retyped.")
    assert "counted among" not in methods({"n": 3, "na_tz_retype": {**facts, "checked": 3, "total": 3}})
    assert "counted among" not in methods({"n": 3, "na_tz_retype": {**facts, "rule": None, "checked": 1, "total": 3}})


def test_a_long_library_is_listed_up_to_a_limit_and_counted_in_full(tmp_path):
    fld = stage_maps(tmp_path / "maps")
    ligands = []
    for i in range(metals.MAX_LISTED + 7):
        ligands.append(SimpleNamespace(name=f"m{i:03d}", files={"pdbqt": stage_ligand(tmp_path / "lib", name=f"m{i:03d}")}))
    check = metals.na_tz_check(FakeAutoDock(), {"maps_fld": str(fld)}, None, ligands, tmp_path, {}, {}, "recommended")
    assert check.doc.with_na == len(ligands) and len(check.doc.molecules) == metals.MAX_LISTED and check.doc.truncated
    assert check.doc.retype.molecules == len(ligands) and len(check.doc.retype.entries) == metals.MAX_LISTED and len(check.retype) == len(ligands)
    assert check.doc.retype.atoms == 2 * len(ligands) and check.doc.retype.sha256 == natz.retype_sha256(check.retype)
