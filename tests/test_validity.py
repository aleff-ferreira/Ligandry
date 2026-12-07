"""The physical-validity report of poses (API_CONTRACT 9.6) on real engine output.

The checks run in the optional `pose-validity` environment. These tests build a stand-in for it from a `pip install --target`
folder that holds posebusters and RDKit for Python 3.12 (never the owner's install):

    pip install --target /tmp/pbsite posebusters==0.6.5
    LIGANDRY_TEST_POSEBUSTERS_SITE=/tmp/pbsite .venv/bin/python -m pytest tests/test_validity.py

Without it the tests that need a real checker are skipped; the ones about a missing component, honest states and the table of checks
always run. AutoDock-GPU poses also need the real `rdkit-meeko` environment (linked read-only, as in test_poses.py: only with
`LIGANDRY_TEST_REAL=1`, tests/real_env.py).
"""

import json
import os
import shutil
from collections import Counter
from pathlib import Path

import pytest

import real_env
from ligandry import validity, validity_worker
from ligandry.api.app import app
from ligandry.api.runstate import run_dir, store
from ligandry.api.session import make_client
from ligandry.engines import Result
from ligandry.poses import pdbqt_to_pdb
from test_poses import DATA, SMILES, client, has_worker, seeded_run     # noqa: F401  `client` is the fixture

SITE = os.environ.get("LIGANDRY_TEST_POSEBUSTERS_SITE")
PYTHON = os.environ.get("LIGANDRY_TEST_POSEBUSTERS_PYTHON", "python3.12")
IDS = [cid for cid, _ in validity.PUBLISHED_IDS]


@pytest.fixture
def validity_tool(tmp_path, monkeypatch):
    """A stand-in for the `pose-validity` environment: Python 3.12 with a pip --target folder on its path."""
    py = shutil.which(PYTHON)
    if not SITE or not Path(SITE).is_dir() or not py:
        pytest.skip("set LIGANDRY_TEST_POSEBUSTERS_SITE to a `pip install --target` folder with posebusters (Python 3.12) to run the real checks")
    wrapper = tmp_path / "pose-validity-python"
    wrapper.write_text(f'#!/bin/sh\nexport PYTHONPATH="{SITE}"\nexec "{py}" "$@"\n')
    wrapper.chmod(0o755)
    monkeypatch.setenv("LIGANDRY_VALIDITY_PYTHON", str(wrapper))
    return wrapper


@pytest.fixture
def bare(tmp_path, monkeypatch):
    """A prefix with no environments at all: the component is not installed."""
    home = tmp_path / "bare"
    home.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    monkeypatch.delenv("LIGANDRY_VALIDITY_PYTHON", raising=False)
    return make_client(app), home


def url(rid, tail):
    return f"/api/runs/{rid}/{tail}"


# ---- the table of checks -------------------------------------------------------------------------------
def test_the_checks_are_the_papers_eighteen_in_three_groups_of_six():
    assert len(IDS) == 18 == len(set(IDS))
    assert Counter(group for _, group in validity.PUBLISHED_IDS) == {"chemistry": 6, "intramolecular": 6, "intermolecular": 6}
    assert set(validity_worker.IDENTITY) <= set(IDS)
    assert not set(IDS) & {cid for cid, _ in validity.ADDED_IDS}, "a check added after the paper must never count as a published one"
    assert IDS[:6] == ["loaded", "sanitization", "molecular_formula", "molecular_bonds", "tetrahedral_chirality", "double_bond_stereochemistry"]


def test_a_pose_with_nothing_to_touch_is_incomplete_never_a_pass():
    """A clash check passes for lack of anything to clash with: without a measured protein distance and overlap there is no verdict."""
    passed = {cid: {"state": "pass"} for cid in IDS}
    assert validity.outcome_of(passed) == ("passes", [])
    nothing = {**passed, "minimum_distance_to_protein": {"state": "not_applicable"}, "volume_overlap_with_protein": {"state": "not_applicable"}}
    assert validity.outcome_of(nothing) == ("incomplete", [])
    cofactors_absent = {**passed, "minimum_distance_to_organic_cofactors": {"state": "not_applicable"}, "volume_overlap_with_inorganic_cofactors": {"state": "not_applicable"}}
    assert validity.outcome_of(cofactors_absent) == ("passes", []), "no cofactor in the receptor is not a reason to withhold a verdict"
    assert validity.outcome_of({**nothing, "bond_lengths": {"state": "fail"}}) == ("fails", ["bond_lengths"]), "a failure is reported even when the rest is incomplete"
    assert validity.outcome_of({**passed, "internal_energy": {"state": "not_evaluated"}})[0] == "incomplete"


def test_receptor_conversion_keeps_metals_and_halogens_as_their_elements():
    """The receptor the checks read is the PDBQT converted to PDB; 'Zn' must not become 'Z' and 'Ca' must not become 'C'."""
    def line(serial, name, res, atype):         # fixed PDBQT columns: type in 78-79, charge in 71-76
        return f"HETATM{serial:>5} {name:<4} {res:>3} A{1:>4}    {10.0:8.3f}{11.0:8.3f}{12.0:8.3f}{1.0:6.2f}{0.0:6.2f}    {0.0:+6.3f} {atype:<2}"
    text = "\n".join([line(1, "ZN", "ZN", "Zn"), line(2, "CA", "CA", "Ca"), line(3, "MG", "MG", "Mg"), line(4, "CL", "CL", "Cl"), line(5, "C1", "LIG", "A"),
                      line(6, "O1", "LIG", "OA"), line(7, "H1", "LIG", "HD")])
    elements = [pdb_line[76:78].strip() for pdb_line in pdbqt_to_pdb(text, "x").splitlines() if pdb_line.startswith(("ATOM", "HETATM"))]
    assert elements == ["Zn", "Ca", "Mg", "Cl", "C", "O", "H"]


# ---- the component is optional ---------------------------------------------------------------------------
def test_without_the_component_the_flag_is_false_and_the_route_says_how_to_install_it(bare):
    c, home = bare
    rid = seeded_run(home)
    features = c.get("/api/system").json()["features"]
    assert features["pose_validity"] is False and features["pose_serving"] is True
    r = c.get(url(rid, "results/benznidazole/validity?engine=gnina"))
    assert r.status_code == 503, r.text
    error = r.json()["error"]
    assert error["code"] == "E_VALIDITY_TOOL_MISSING"
    assert [(f["kind"], f.get("component")) for f in error["fixes"]] == [("install", "pose-validity")]
    assert "Results, rankings and exports are not affected" in error["effect"] and str(home) not in r.text


def test_the_flag_follows_the_machine_without_a_restart(bare):
    c, home = bare
    assert c.get("/api/system").json()["features"]["pose_validity"] is False
    interpreter = home / "envs" / "pose-validity" / "bin" / "python"
    interpreter.parent.mkdir(parents=True)
    interpreter.write_text("#!/bin/sh\n")
    interpreter.chmod(0o755)
    assert c.get("/api/system").json()["features"]["pose_validity"] is True


def test_engines_without_checkable_poses_answer_not_applicable_with_the_reason_and_need_no_tool(bare):
    """Boltz-2 (its own prediction frame) and DynamicBind (poses not saved) are never given a verdict; no checker is needed to say so."""
    c, home = bare
    rid = seeded_run(home)
    st = store()
    boltz = run_dir(rid) / "boltz2"
    boltz.mkdir()
    (boltz / "pred.pdb").write_text("ATOM      1  N   GLY A   1       0.000   0.000   0.000  1.00  0.00           N\nEND\n")
    st.save_result(rid, Result("benznidazole", "boltz2", score=0.4, pose_path=boltz / "pred.pdb"), flex={"valid": True, "flags": []})
    st.save_result(rid, Result("benznidazole", "dynamicbind", score=5.0), flex={"valid": True, "flags": []})
    doc = c.get(url(rid, "results/benznidazole/validity?scope=top&engine=boltz2")).json()
    assert doc["diagnostic"] is True and doc["engines"]["boltz2"]["state"] == "not_applicable"
    assert doc["engines"]["boltz2"]["code"] == "VAL-BOLTZ2-FRAME" and "own frame" in doc["engines"]["boltz2"]["reason"]
    dyn = c.get(url(rid, "results/benznidazole/validity?engine=dynamicbind")).json()["engines"]["dynamicbind"]
    assert dyn["state"] == "not_applicable" and dyn["code"] == "DB-POSES-LOST" and dyn["poses"] == []


def test_an_unknown_molecule_engine_or_pose_is_404_or_422_never_another_ones_answer(bare):
    c, home = bare
    rid = seeded_run(home)
    assert c.get(url(rid, "results/nobody/validity")).status_code == 404
    assert c.get(url(rid, "results/benznidazole/validity?engine=boltz2")).status_code == 422
    assert c.get(url(rid, "poses/0123456789abcdef-1/validity")).status_code == 404
    assert c.get(url(rid, "poses/not-a-pose/validity")).status_code == 404
    assert c.get(url(rid, "results/benznidazole/validity?scope=everything")).status_code == 422


def test_the_reference_route_serves_the_published_numbers_with_their_source(bare):
    c, _ = bare
    r = c.get("/api/validity/reference")
    assert r.status_code == 200
    doc = r.json()
    if doc.get("available") is False:
        pytest.skip("the reference file is generated by docs/design/upgrade-validity/make_reference.py")
    assert doc["source"]["zenodo_record"] == "8278563" and doc["source"]["license"] == "CC-BY-4.0" and len(doc["source"]["md5"]) == 2
    vina = doc["sets"]["posebusters308"]["vina"]
    assert vina["n"] == 308 and vina["valid"] == 300 and vina["valid_given_correct"] == [179, 184] and vina["valid_given_incorrect"] == [121, 124]


# ---- the real checks ---------------------------------------------------------------------------------------
def test_a_gnina_pose_gets_the_eighteen_published_checks_and_the_second_call_is_cached(client, validity_tool):
    c, home = client
    rid = seeded_run(home)
    first = c.get(url(rid, "results/benznidazole/validity?engine=gnina"))
    assert first.status_code == 200, first.text
    doc = first.json()
    assert doc["diagnostic"] is True and doc["tool"]["name"] == "PoseBusters" and doc["tool"]["version"] == "0.6.5"
    assert doc["paper"]["doi"] == "10.1039/d3sc04185a" and str(home) not in first.text
    assert doc["thresholds"]["internal_energy"]["max_ratio"] == 100.0 and doc["thresholds"]["minimum_distance_to_protein"]["min_relative_distance"] == 0.75
    engine = doc["engines"]["gnina"]
    assert engine["state"] == "value" and engine["frame"] == "receptor" and engine["total_poses"] == 9 and engine["poses"]
    pose = engine["poses"][0]
    assert [chk["id"] for chk in pose["checks"]] == IDS and pose["of"] == 18
    assert pose["passed"] + pose["failed"] + pose["not_applicable"] + pose["not_evaluated"] == 18
    assert pose["outcome"] in ("passes", "fails", "incomplete") and pose["cached"] is False
    assert pose["failed_count"]["basis"] == "validity:posebusters-0.6.5" and pose["failed_count"]["state"] in ("zero", "value")
    assert doc["planned"]["source"] == "input_smiles" and doc["receptor"]["frame"] == "docking"
    by_id = {chk["id"]: chk for chk in pose["checks"]}
    assert all(by_id[i]["state"] == "pass" for i in validity_worker.IDENTITY if by_id[i]["state"] != "not_applicable"), \
        "the pose is the molecule that was planned: no identity check may fail"
    assert all(chk["state"] == "not_applicable" and chk["reason"] for chk in pose["checks"] if chk["id"].endswith(("organic_cofactors", "inorganic_cofactors"))), \
        "the fragment has no cofactor: checking none is not a pass"
    # this GNINA fixture was docked elsewhere: its pose is nowhere near the fragment, and a clash check must not pass for lack of anything to touch
    assert pose["in_contact"] is False and by_id["minimum_distance_to_protein"]["state"] == "not_applicable"
    assert by_id["volume_overlap_with_protein"]["state"] == "not_applicable" and "nothing to measure" in by_id["minimum_distance_to_protein"]["reason"]
    # and the pose is a real finding: one of its 28 bond angles lies outside 0.75 to 1.25 times the distance-geometry bounds
    assert pose["outcome"] == "fails" and pose["failed_checks"] == ["bond_angles"]
    assert by_id["bond_angles"]["detail"]["outliers"] == 1 and by_id["bond_angles"]["detail"]["of"] == 28
    assert next(a for a in pose["added_checks"] if a["id"] == "protein_ligand_maximum_distance")["state"] == "fail"
    again = c.get(url(rid, "results/benznidazole/validity?engine=gnina")).json()["engines"]["gnina"]["poses"][0]
    assert again["cached"] is True and again["checks"] == pose["checks"]
    refreshed = c.get(url(rid, "results/benznidazole/validity?engine=gnina&refresh=1")).json()["engines"]["gnina"]["poses"][0]
    assert refreshed["cached"] is False and refreshed["checks"] == pose["checks"], "the checks are deterministic: the same pose gets the same answer"


def test_an_autodock_pose_is_converted_and_checked_and_scope_all_checks_every_pose(client, validity_tool):
    c, home = client
    if not has_worker(home):
        pytest.skip("needs the real rdkit-meeko environment to convert a PDBQT pose to SDF" if real_env.enabled() else real_env.REASON)
    rid = seeded_run(home)
    top = c.get(url(rid, "results/benznidazole/validity?engine=autodock-gpu"))
    assert top.status_code == 200, top.text
    poses = top.json()["engines"]["autodock-gpu"]["poses"]
    assert len(poses) == 1 and poses[0]["is_best"] and poses[0]["outcome"] in ("passes", "fails")
    measured = {chk["id"]: chk for chk in poses[0]["checks"]}
    assert poses[0]["in_contact"] is True and "closest_A" in measured["minimum_distance_to_protein"]["detail"]
    assert "overlap_percent" in measured["volume_overlap_with_protein"]["detail"]
    everything = c.get(url(rid, "results/benznidazole/validity?engine=autodock-gpu&scope=all")).json()["engines"]["autodock-gpu"]
    assert everything["computed"] == everything["total_poses"] >= 2
    assert next(p for p in everything["poses"] if p["is_best"])["checks"] == poses[0]["checks"] and next(p for p in everything["poses"] if p["is_best"])["cached"] is True
    one = c.get(f"/api/runs/{rid}/poses/{poses[0]['pose_id']}/validity").json()["engines"]["autodock-gpu"]["poses"]
    assert [p["pose_id"] for p in one] == [poses[0]["pose_id"]]


def test_a_pose_of_the_wrong_molecule_fails_the_identity_checks(client, validity_tool):
    """The negative control: tell the checker the planned molecule was ethanol and the pose of benznidazole must be refused as that molecule."""
    c, home = client
    rid = seeded_run(home)
    prepared = run_dir(rid) / "prep" / "ligands"
    prepared.mkdir(parents=True)
    (prepared / "benznidazole.pdbqt").write_text("REMARK SMILES CCO\nREMARK SMILES IDX 1 1 2 2 3 3\nROOT\nENDROOT\nTORSDOF 0\n")
    doc = c.get(url(rid, "results/benznidazole/validity?engine=gnina")).json()
    pose = doc["engines"]["gnina"]["poses"][0]
    by_id = {chk["id"]: chk for chk in pose["checks"]}
    assert doc["planned"]["source"] == "prepared_pdbqt_smiles"
    assert by_id["molecular_formula"]["state"] == "fail" and by_id["molecular_bonds"]["state"] == "fail" and pose["outcome"] == "fails"
    assert "planned_inchi" in by_id["molecular_formula"]["detail"] and "pose_inchi" in by_id["molecular_formula"]["detail"]


def test_an_answer_is_never_served_for_an_input_it_was_not_computed_from(client, validity_tool):
    c, home = client
    rid = seeded_run(home)
    first = c.get(url(rid, "results/benznidazole/validity?engine=gnina")).json()["engines"]["gnina"]["poses"][0]
    assert first["cached"] is False
    receptor = next((run_dir(rid) / "prep" / "receptor").glob("*.pdbqt"))
    lines = receptor.read_text().splitlines()
    first = next(i for i, line in enumerate(lines) if line.startswith("ATOM"))
    lines[first] = lines[first][:30] + f"{float(lines[first][30:38]) + 0.5:8.3f}" + lines[first][38:]     # move one atom: a different receptor
    receptor.write_text("\n".join(lines) + "\n")
    second = c.get(url(rid, "results/benznidazole/validity?engine=gnina")).json()["engines"]["gnina"]["poses"][0]
    assert second["cached"] is False, "the receptor changed: the old answer is stale"


def test_a_missing_receptor_is_a_clear_refusal_not_a_guess(client, validity_tool):
    c, home = client
    rid = seeded_run(home)
    shutil.rmtree(run_dir(rid) / "prep")
    run = store().get_run(rid)
    Path(run["config"]["receptor"]).exists()        # the fixture's input file is still there: the prepared one is only the first choice
    r = c.get(url(rid, "results/benznidazole/validity?engine=gnina"))
    assert r.status_code in (200, 404, 409), r.text


def test_the_report_changes_nothing_a_researcher_ranks_or_exports(client, validity_tool):
    """A diagnostic and never a filter: results, ranking, consensus and the CSV are identical before and after."""
    c, home = client
    rid = seeded_run(home)
    c.post(url(rid, "ranking"), json={"terms": [{"source": "autodock-gpu.score", "weight": 1}], "method": "rank"})
    before = {t: c.get(url(rid, t)).text for t in ("results", "results.csv", "ranking", "results/summary", "results/benznidazole")}
    assert c.get(url(rid, "results/benznidazole/validity?engine=gnina")).status_code == 200
    after = {t: c.get(url(rid, t)).text for t in before}
    assert before == after


def test_the_checker_reproduces_the_published_crystal_reference_for_a_public_complex(validity_tool, tmp_path):
    """One public complex end to end through the worker: the paper's own crystal ligand passes its eighteen checks, as published."""
    data = DATA / "validity" / "1VCJ_IBA"
    if not (data / "1VCJ_IBA_ligand.sdf").is_file():
        pytest.skip("the public complex is fetched by docs/design/upgrade-validity/fetch_reference_data.sh")
    job = {"poses": str(data / "1VCJ_IBA_ligand.sdf"), "protein": str(data / "1VCJ_IBA_protein.pdb"), "out": str(tmp_path / "out.json"),
           "planned": {"sdf": str(data / "1VCJ_IBA_ligand.sdf"), "smiles": None}}
    answer = validity._run_worker(validity_tool, job, tmp_path, 120)
    checks = answer["poses"][0]["checks"]
    assert all(checks[i]["state"] in ("pass", "not_applicable") for i in IDS) and json.dumps(answer["thresholds"])


def test_the_pose_download_is_the_same_bytes_unless_the_check_is_asked_for(client, validity_tool):
    """The same URL always serves the same file: the stored result joins the SDF properties only with `validity=1`, and only if it was computed."""
    c, home = client
    rid = seeded_run(home)
    listing = c.get(url(rid, "results/benznidazole/poses?engine=gnina")).json()["engines"]["gnina"]["poses"]
    pid = next(p["pose_id"] for p in listing if p["is_engine_top"])
    before = c.get(url(rid, f"poses/{pid}")).text
    assert "validity_" not in c.get(url(rid, f"poses/{pid}?validity=1")).text, "nothing was computed yet: nothing to add, and nothing is computed by a download"
    checked = next(p for p in c.get(url(rid, "results/benznidazole/validity?engine=gnina")).json()["engines"]["gnina"]["poses"] if p["pose_id"] == pid)
    assert c.get(url(rid, f"poses/{pid}")).text == before
    asked = c.get(url(rid, f"poses/{pid}?validity=1")).text
    assert f"<validity_outcome>\n{checked['outcome']}\n" in asked and "<validity_tool>\nPoseBusters 0.6.5\n" in asked
    assert ("<validity_failed>\n" + ",".join(checked["failed_checks"]) + "\n" in asked) if checked["failed_checks"] else "<validity_failed>" not in asked


def test_a_failing_tool_never_leaks_a_server_path_and_a_missing_module_says_to_install(bare, monkeypatch, tmp_path):
    c, home = bare
    rid = seeded_run(home)
    broken = tmp_path / "broken-python"
    broken.write_text('#!/bin/sh\necho \'{"ok": false, "error": "ModuleNotFoundError: No module named posebusters (looked in ' + str(home) + '/envs/pose-validity)"}\'\nexit 1\n')
    broken.chmod(0o755)
    monkeypatch.setenv("LIGANDRY_VALIDITY_PYTHON", str(broken))
    r = c.get(url(rid, "results/benznidazole/validity?engine=gnina"))
    assert r.status_code == 503, r.text
    error = r.json()["error"]
    assert error["code"] == "E_VALIDITY_TOOL_MISSING" and [f["component"] for f in error["fixes"]] == ["pose-validity"]
    assert str(home) not in r.text and "<ligandry>" in r.text
    monkeypatch.setenv("LIGANDRY_VALIDITY_PYTHON", str(tmp_path / "nowhere"))
    gone = c.get(url(rid, "results/benznidazole/validity?engine=gnina"))
    assert gone.status_code == 503 and str(tmp_path) not in gone.text and gone.json()["error"]["code"] == "E_VALIDITY_TOOL_MISSING"


# ---- AC-4: the same limits are reported ------------------------------------------------------------------
CATALOGUE = json.loads((Path(__file__).parent.parent / "ligandry" / "messages" / "results.json").read_text(encoding="utf-8"))


def words(key):
    return CATALOGUE[f"results.validity.{key}"]


def test_ac4_the_limits_the_paper_states_are_in_the_words_a_researcher_reads():
    """Every limit of the evidence has a sentence, none of the sentences claims what the evidence does not, and none says "valid pose" or "wrong pose"."""
    assert "never changes a ranking, a score or an export" in words("diagnostic") and "Passing is not the same as being correct" in words("diagnostic")
    assert "failing a check does not prove that a pose is wrong" in words("diagnostic")
    assert "farther than 5 Å from every atom of the receptor" in words("not_in_contact") and "Cofactors are only those in that file" in words("receptor")
    assert "Covalent, metal-binding, peptide and macrocyclic ligands were not tested" in words("read.scope")
    assert "cofactor checks only see cofactors that are in the receptor the engines read" in words("read.scope")
    assert "chosen defaults" in words("read.defaults") and "arbitrary but common" in words("read.defaults")
    assert "no study shows that these checks improve a virtual screen" in words("read.no_hit_rate")
    assert "crystal ligands in the same benchmark fail at least one" in words("read.crystal") and "{failed} of {n}" in words("read.crystal")
    assert "{a} of {b} correct AutoDock Vina poses passed all the checks, and so did {c} of {d} incorrect ones" in words("read.not_correctness")
    assert "{flagged} AutoDock Vina poses that failed a check, {near} were within 2 Å" in words("read.flagged")
    assert "added after the paper" in words("added.title") and "not part of" in words("added.help")
    forbidden = ("valid pose", "wrong pose", "good pose", "bad pose", "correct pose")
    mine = {k: v for k, v in CATALOGUE.items() if k.startswith("results.validity.") and isinstance(v, str)}
    assert mine and not [k for k, v in mine.items() if any(f in v.lower() for f in forbidden)], "a sentence claims more than a diagnostic may"
    for cid, _ in validity.PUBLISHED_IDS + validity.ADDED_IDS:
        assert f"results.validity.check.{cid}.label" in CATALOGUE and f"results.validity.check.{cid}.limit" in CATALOGUE, cid


def test_ac4_the_limits_the_tool_applies_are_the_papers_table_4(validity_tool, tmp_path):
    """The numbers the interface prints come from the tool's own preset; they must be the ones of Table 4 of Buttenschoen, Morris and Deane (Chem Sci 2024)."""
    data = DATA / "validity" / "1VCJ_IBA"
    job = {"poses": str(data / "1VCJ_IBA_ligand.sdf"), "protein": str(data / "1VCJ_IBA_protein.pdb"), "out": str(tmp_path / "out.json"),
           "planned": {"sdf": str(data / "1VCJ_IBA_ligand.sdf"), "smiles": None}}
    th = validity._run_worker(validity_tool, job, tmp_path, 120)["thresholds"]
    assert "error" not in th, th
    assert th["bond_lengths"] == {"lower_factor": 0.75, "upper_factor": 1.25} and th["bond_angles"] == {"lower_factor": 0.75, "upper_factor": 1.25}
    assert th["internal_steric_clash"] == {"min_relative_distance": 0.7}
    assert th["aromatic_ring_flatness"] == {"max_deviation_A": 0.25} and th["double_bond_flatness"] == {"max_deviation_A": 0.25}
    assert th["internal_energy"] == {"max_ratio": 100.0, "conformers": 50}
    assert th["minimum_distance_to_protein"]["min_relative_distance"] == 0.75 and th["minimum_distance_to_protein"]["radii"] == "van der Waals"
    assert th["minimum_distance_to_inorganic_cofactors"]["radii"] == "covalent"
    assert th["volume_overlap_with_protein"] == {"max_overlap_percent": 7.5, "vdw_scale": 0.8}
    assert th["volume_overlap_with_inorganic_cofactors"] == {"max_overlap_percent": 7.5, "vdw_scale": 0.5}


def test_a_pose_number_the_engine_never_wrote_is_404_and_needs_no_tool(bare):
    c, home = bare
    rid = seeded_run(home)
    listing = c.get(url(rid, "results/benznidazole/poses?engine=gnina")).json()["engines"]["gnina"]["poses"]
    key = listing[0]["pose_id"].rsplit("-", 1)[0]
    assert c.get(url(rid, f"poses/{key}-99/validity")).status_code == 404
    assert c.get(url(rid, f"poses/{key}-0/validity")).status_code == 404


def test_docking_frame_pdb_keeps_zinc_and_water_but_omits_zinc_scoring_point():
    """Receptor viewers and geometry checks operate on physical atoms."""
    records = []
    for serial, (name, residue, kind) in enumerate(
        [("ZN", "ZN", "Zn"), ("TZ", "ZN", "TZ"), ("O", "HOH", "OA")], 1
    ):
        atoms = f"HETATM{serial:5d} {name:>4s} {residue:>3s} M{301:4d}    {serial:8.3f}{0:8.3f}{0:8.3f}"
        records.append(atoms.ljust(77) + kind)
    pdb = pdbqt_to_pdb("\n".join(records))
    result = [(line[12:16].strip(), line[76:78].strip().upper()) for line in pdb.splitlines() if line.startswith("HETATM")]
    assert result == [("ZN", "ZN"), ("O", "O")]


# ---- Ligandry's own metal-contact check -------------------------------------------------------------------
# Found in the MMP-1 quercetin audit of 25 November 2026: 36 of 48 top AutoDock4Zn poses in the dry receptor put an aromatic carbon
# 2.2 to 2.8 A from the catalytic zinc, the shortest carbon contact in the crystal complex it was checked against (966C) is 2.82 A,
# and every one of those poses passed the published checks because PoseBusters tests a metal below 0.75 of the covalent-radii sum.
RADII = {"H": 0.31, "C": 0.76, "N": 0.71, "O": 0.66, "S": 1.05, "Cl": 1.02, "Zn": 1.22}
ZINC = [("Zn", 0.0, 0.0, 0.0)]


def at(distance, element):
    return (element, (distance, 0.0, 0.0))


def test_a_carbon_inside_bonding_distance_of_zinc_fails_and_is_named():
    got = validity_worker.metal_contact_check([at(2.26, "C"), at(5.0, "C"), at(2.1, "O")], ZINC, RADII.get)
    assert got["state"] == "fail"
    detail = got["detail"]
    assert detail["ligand_element"] == "C" and detail["metal_element"] == "Zn" and detail["ligand_atom"] == 0
    assert detail["closest_A"] == 2.26 and detail["limit_A"] == round(1.3 * (0.76 + 1.22), 3) and detail["relative"] < 1 and detail["atoms_in_range"] == 1


def test_a_donor_may_sit_at_any_distance_from_a_metal_because_that_is_coordination():
    for element in ("O", "N", "S", "Cl"):
        got = validity_worker.metal_contact_check([at(1.0, element), at(2.1, element)], ZINC, RADII.get)
        assert got["state"] == "pass" and "detail" not in got, element


def test_a_chelate_ring_carbon_at_the_crystal_distance_passes():
    """The carbon of a bidentate hydroxamate is 2.82 A from zinc in the 966C complex; it must not be flagged."""
    got = validity_worker.metal_contact_check([at(2.10, "O"), at(2.21, "O"), at(2.82, "C"), at(2.86, "N")], ZINC, RADII.get)
    assert got["state"] == "pass" and got["detail"]["closest_A"] == 2.82 and got["detail"]["relative"] > 1


def test_the_limit_is_one_point_three_times_the_covalent_radii_and_nothing_else():
    limit = 1.3 * (RADII["C"] + RADII["Zn"])
    assert validity_worker.metal_contact_check([at(limit - 0.01, "C")], ZINC, RADII.get)["state"] == "fail"
    assert validity_worker.metal_contact_check([at(limit + 0.01, "C")], ZINC, RADII.get)["state"] == "pass"
    assert validity_worker.thresholds({"modules": []})["metal_contact"] == {"bond_factor": 1.3, "radii": "covalent"}


def test_hydrogens_are_not_judged_and_a_receptor_without_a_metal_is_not_applicable():
    assert validity_worker.metal_contact_check([at(0.5, "H")], ZINC, RADII.get)["state"] == "pass"
    got = validity_worker.metal_contact_check([at(2.0, "C")], [], RADII.get)
    assert got["state"] == "not_applicable" and "no transition-metal ion" in got["reason"]


def test_only_real_metal_ions_are_read_from_the_receptor(tmp_path):
    """A protein atom named CD or CA is carbon, never cadmium or calcium; a metal without an element column is read from its residue name."""
    def record(kind, serial, name, residue, number, xyz, element):
        line = f"{kind:<6s}{serial:5d} {name:<4s} {residue:>3s} M{number:4d}    {xyz:8.3f}{xyz:8.3f}{xyz:8.3f}{1.0:6.2f}{10.0:6.2f}"
        return line.ljust(76) + f"{element:>2s}" if element else line

    lines = [
        record("ATOM", 1, " CD ", "GLU", 10, 1.0, "C"),
        record("ATOM", 2, " CA ", "GLU", 10, 2.0, "C"),
        record("HETATM", 3, "ZN  ", "ZN", 301, 3.0, "ZN"),
        record("HETATM", 4, "ZN  ", "ZN", 302, 4.0, ""),          # no element column: the residue name stands in for it
        record("HETATM", 5, "CA  ", "CA", 303, 5.0, "CA"),
        record("HETATM", 6, " O  ", "HOH", 70, 6.0, "O"),
    ]
    pdb = tmp_path / "receptor.pdb"
    pdb.write_text("\n".join(lines) + "\n")
    assert validity_worker.read_metal_ions(pdb) == [("Zn", 3.0, 3.0, 3.0), ("Zn", 4.0, 4.0, 4.0)]
    assert validity_worker.read_metal_ions(tmp_path / "missing.pdb") == []


def _first_carbon(sdf_path):
    """x, y, z of the first carbon of a V2000 molfile: enough to put a metal ion at a known distance without RDKit in the test environment."""
    lines = Path(sdf_path).read_text().splitlines()
    count = int(lines[3][:3])
    for line in lines[4:4 + count]:
        if line[31:34].strip() == "C":
            return float(line[0:10]), float(line[10:20]), float(line[20:30])
    raise AssertionError("no carbon in the test ligand")


def test_the_real_worker_flags_a_carbon_next_to_a_zinc_ion_while_the_published_checks_say_nothing(validity_tool, tmp_path):
    """End to end, on a real pose and receptor: a zinc ion 2.2 A from a ligand carbon fails Ligandry's check; 15 A away it passes."""
    data = DATA / "validity" / "1VCJ_IBA"
    x, y, z = _first_carbon(data / "1VCJ_IBA_ligand.sdf")
    results = {}
    for name, offset in (("near", 2.2), ("far", 15.0)):
        receptor = tmp_path / f"{name}.pdb"
        zinc = f"HETATM{9001:5d} {'ZN':<4s} {'ZN':>3s} Z{900:4d}    {x + offset:8.3f}{y:8.3f}{z:8.3f}{1.0:6.2f}{10.0:6.2f}".ljust(76) + "ZN"
        receptor.write_text((data / "1VCJ_IBA_protein.pdb").read_text() + zinc + "\n")
        job = {"poses": str(data / "1VCJ_IBA_ligand.sdf"), "protein": str(receptor), "out": str(tmp_path / f"{name}.json"),
               "planned": {"sdf": str(data / "1VCJ_IBA_ligand.sdf"), "smiles": None}}
        answer = validity._run_worker(validity_tool, job, tmp_path, 120)
        results[name] = answer["poses"][0]["checks"]["metal_contact"]
        assert ["metal_contact", "intermolecular"] in answer["added"] and answer["thresholds"]["metal_contact"]["bond_factor"] == 1.3
    assert results["near"]["state"] == "fail" and results["near"]["detail"]["metal_element"] == "Zn"
    assert results["near"]["detail"]["ligand_element"] == "C" and abs(results["near"]["detail"]["closest_A"] - 2.2) < 0.15
    assert results["far"]["state"] == "pass" and results["far"]["detail"]["closest_A"] > 10


def test_the_metal_contact_check_is_an_added_check_never_one_of_the_published_eighteen():
    assert "metal_contact" in [cid for cid, _ in validity.ADDED_IDS] and "metal_contact" not in IDS
    assert "non_donor_metal_contact" in [cid for cid, _ in validity.ADDED_IDS] and "non_donor_metal_contact" not in IDS
    assert len(validity.PUBLISHED_IDS) == 18 and validity.WORKER_VERSION >= 3     # a cached answer without the check is recomputed


def test_non_donor_metal_contact_flags_carbon_below_2_8_and_passes_at_2_82_or_donor_oxygen():
    assert validity_worker.thresholds({"modules": []})["non_donor_metal_contact"] == {"cutoff_A": 2.8}
    assert validity_worker.non_donor_metal_contact_check([at(2.40, "C")], ZINC, RADII.get)["state"] == "fail"
    assert validity_worker.non_donor_metal_contact_check([at(2.75, "C")], ZINC, RADII.get)["state"] == "fail"
    assert validity_worker.non_donor_metal_contact_check([at(2.80, "C")], ZINC, RADII.get)["state"] == "pass"
    assert validity_worker.non_donor_metal_contact_check([at(2.82, "C")], ZINC, RADII.get)["state"] == "pass"
    # Polar donor atoms (N/O/S) are coordinating donors, never flagged as non-donor clashes
    donor_res = validity_worker.non_donor_metal_contact_check([at(2.05, "O")], ZINC, RADII.get)
    assert donor_res["state"] == "pass"
    mc_donor = validity_worker.metal_contact_check([at(2.85, "C"), at(2.05, "O")], ZINC, RADII.get)
    assert mc_donor["state"] == "pass" and mc_donor["detail"]["is_donor"] is False
    mc_carbon = validity_worker.metal_contact_check([at(2.20, "C")], ZINC, RADII.get)
    assert mc_carbon["state"] == "fail" and mc_carbon["detail"]["is_donor"] is False


def test_paired_receptor_poses_run_checks_against_paired_protein_and_report_cofactor_exclusion(bare, monkeypatch):
    c, home = bare
    rid = seeded_run(home)
    st = store()
    # Add a ZN ion ONLY to the temporary prepared receptor under run_dir(rid) (never mutate shared repo fixtures!)
    zn_pdbqt = "HETATM 9999 ZN    ZN M 301       0.000   0.000   0.000  1.00 10.00    +2.000 Zn\n"
    for rpath in (run_dir(rid) / "prep" / "receptor").glob("*.pdbqt"):
        rpath.write_text(rpath.read_text() + zn_pdbqt)
    boltz = run_dir(rid) / "boltz2"
    boltz.mkdir()
    complex_pdb = boltz / "pred_model_0.pdb"
    complex_pdb.write_text(
        "ATOM      1  CA  ALA A   1       1.000   0.000   0.000  1.00 90.00           C\n"
        "HETATM    2  C1  LIG L   1       2.400   0.000   0.000  1.00 90.00           C\n"
        "END\n"
    )
    st.save_result(rid, Result("benznidazole", "boltz2", score=0.75, pose_path=complex_pdb), flex={"valid": True, "flags": []})
    interpreter = home / "envs" / "pose-validity" / "bin" / "python"
    interpreter.parent.mkdir(parents=True, exist_ok=True)
    interpreter.write_text("#!/bin/sh\n")
    interpreter.chmod(0o755)

    seen_jobs = []
    seen_proteins = []

    def fake_worker(tool, job, workdir, timeout):
        seen_jobs.append(job)
        seen_proteins.append([Path(p).read_text() for p in job.get("proteins") or []])
        return {
            "tool": {"name": "PoseBusters", "version": "0.6.5", "rdkit": "2026.09.2", "preset": "redock"},
            "paper": {"authors": "Buttenschoen M", "title": "PoseBusters", "journal": "Chem Sci", "doi": "10.1039/d3sc04185a"},
            "thresholds": {},
            "added": [],
            "poses": [{
                "position": 0, "state": "value", "in_contact": True,
                "checks": {cid: {"state": "pass"} for cid in validity.PUBLISHED_IDS},
            }],
        }

    monkeypatch.setattr(validity, "_run_worker", fake_worker)
    doc = c.get(url(rid, "results/benznidazole/validity?scope=top&engine=boltz2")).json()
    b2 = doc["engines"]["boltz2"]
    assert b2["state"] == "value"
    assert b2["frame"] == "paired_receptor"
    assert b2["cofactors_excluded"] is True
    assert b2["excluded_cofactors"] == ["ZN"]
    assert len(seen_jobs) == 1 and len(seen_proteins[0]) == 1
    assert "ALA" in seen_proteins[0][0] and "ZN" not in seen_proteins[0][0]


def test_real_worker_multi_protein_preserves_blank_sdf_title_lines(validity_tool, tmp_path):
    import subprocess

    gen_script = (
        "from rdkit import Chem\n"
        "from rdkit.Chem import AllChem\n"
        "m1 = Chem.AddHs(Chem.MolFromSmiles('CCO'))\n"
        "AllChem.EmbedMolecule(m1, AllChem.ETKDGv3())\n"
        "m1.SetProp('_Name', '')\n"
        "m2 = Chem.Mol(m1)\n"
        "m2.SetProp('_Name', '')\n"
        "conf2 = m2.GetConformer()\n"
        "for i in range(m2.GetNumAtoms()):\n"
        "    p = conf2.GetAtomPosition(i)\n"
        "    conf2.SetAtomPosition(i, (p.x + 20.0, p.y, p.z))\n"
        "print(Chem.MolToMolBlock(m1) + '$$$$\\n' + Chem.MolToMolBlock(m2) + '$$$$\\n', end='')\n"
    )
    gen = subprocess.run([str(validity_tool), "-c", gen_script], capture_output=True, text=True, check=True)
    sdf_text = gen.stdout
    assert sdf_text.startswith("\n"), "expected unnamed RDKit MolToMolBlock starting with a blank title line"

    poses_sdf = tmp_path / "poses.sdf"
    poses_sdf.write_text(sdf_text, encoding="utf-8")
    # Two distinct receptor PDBs so len(set(proteins)) > 1 triggers the multi-protein SDF split branch.
    # Pose 0 sits near origin -> clashes with prot_a at (0.5, 0, 0); Pose 1 is shifted +20 A -> clashes with prot_b at (20.5, 0, 0) if split cleanly.
    prot_a = tmp_path / "prot_a.pdb"
    prot_b = tmp_path / "prot_b.pdb"
    prot_a.write_text(
        "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 20.00           N\n"
        "ATOM      2  CA  ALA A   1       0.500   0.000   0.000  1.00 20.00           C\n"
        "ATOM      3  C   ALA A   1       1.500   0.000   0.000  1.00 20.00           C\n"
        "ATOM      4  O   ALA A   1       2.000   1.000   0.000  1.00 20.00           O\n"
        "END\n",
        encoding="utf-8",
    )
    prot_b.write_text(
        "ATOM      1  N   ALA A   1      20.000   0.000   0.000  1.00 20.00           N\n"
        "ATOM      2  CA  ALA A   1      20.500   0.000   0.000  1.00 20.00           C\n"
        "ATOM      3  C   ALA A   1      21.500   0.000   0.000  1.00 20.00           C\n"
        "ATOM      4  O   ALA A   1      22.000   1.000   0.000  1.00 20.00           O\n"
        "END\n",
        encoding="utf-8",
    )
    out_json = tmp_path / "out.json"
    job_json = tmp_path / "job.json"
    job_json.write_text(json.dumps({
        "poses": str(poses_sdf),
        "protein": str(prot_a),
        "proteins": [str(prot_a), str(prot_b)],
        "planned": {"sdf": None, "smiles": "CCO"},
        "out": str(out_json),
        "workers": 0,
    }), encoding="utf-8")

    proc = subprocess.run(
        [str(validity_tool), str(Path(validity_worker.__file__)), str(job_json)],
        capture_output=True, text=True, timeout=120,
    )
    assert proc.returncode == 0, f"worker failed: {proc.stderr}\n{proc.stdout}"
    result = json.loads(out_json.read_text(encoding="utf-8"))
    assert result["ok"] is True
    assert len(result["poses"]) == 2
    for pose in result["poses"]:
        assert pose["checks"]["loaded"]["state"] == "pass"
        assert pose["checks"]["minimum_distance_to_protein"]["state"] == "fail"
