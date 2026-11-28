"""The cognate re-docking check holds a pose to two things and says which one failed (ligandry/redock.py, `POST /api/receptors/{id}/redock`).

Real data: the I52 hydroxamate control of 1HOV model 1 docked with AutoDock-GPU into Ligandry's own AD4Zn maps (Data S10 of the MMP-1 / MMP-2
study, seed 173), as prepared and with both nitrogens retyped, held to the crystal pose of the ligand. The numbers asserted here are the ones the
study's own scripts found on the same logs (rank-1 RMSD 3.66 A and 4.31 A, best-sampled 3.10 A and 1.54 A, first joint pass at rank 4, 0.43 kcal/mol
above rank 1), and the words are what the check has to be able to say: as prepared it is the NA-TZ artefact (no pass); retyped, sampling finds the
pose and the score does not rank it first. Retyping is never worded as a fix.
"""

import sys
from pathlib import Path

import pytest

from natz_data import BOX, DATA, REFERENCE, STEM, TZ, ZINC, stage_maps, unpack_dlg
from ligandry import natz, redock, results
from ligandry.dlg import parse_dlg
from ligandry.engines import REGISTRY, Engine, EngineStatus, Result
from ligandry.poses import adg_pose_atoms
from test_receptors import FRAGMENT, client, home, upload, wait_job  # noqa: F401  (home and client are fixtures)

SITE = DATA / f"{STEM}_site.pdbqt"


def reference():
    return [a for a in results.parse_atoms(REFERENCE.read_text()) if a["element"] != "H"]


def assess_dlg(tmp_path, name):
    dlg = unpack_dlg(name, tmp_path)
    parsed = parse_dlg(dlg)
    return redock.assess(reference(), adg_pose_atoms({"pose_path": str(dlg)}), parsed.best_run, parsed.energies, natz.receptor_metals(SITE),
                         natz.dlg_readings(dlg, [TZ]), tz_atoms=1)


# ---- the two recoveries and the artefact, on the real logs ------------------------------------------------------------------
def test_the_control_as_prepared_reads_as_the_artefact_with_no_pass(tmp_path):
    doc = assess_dlg(tmp_path, "i52_orig")
    top, best = doc["top_ranked"], doc["best_sampled"]
    assert (top["run"], top["energy_kcal_mol"], top["energy_rank"], top["pass"], top["pass_rmsd"]) == (36, -15.49, 1, False, False)
    assert top["rmsd_A"] == pytest.approx(3.66, abs=0.005) and top["metal"]["coordinated"] is False and top["metal"]["closest_A"] == [4.54, 6.19]
    assert top["na_tz"]["captured"] and top["na_tz"]["min_distance_A"] == 0.31 and top["na_tz"]["atom"] == 38              # the morpholine nitrogen, on the TZ
    assert (best["run"], best["energy_rank"], best["pass"]) == (20, 75, False) and best["rmsd_A"] == pytest.approx(3.10, abs=0.005)
    assert doc["first_pass"] is None and doc["cause"] == "na_tz_capture"
    pool = doc["pool"]
    assert (pool["poses"], pool["within_gate"], pool["metal_coordinated"]) == (100, 0, 0)
    assert (pool["na_tz_near"], pool["na_tz_captured"], pool["na_tz_near_share"]) == (100, 100, 1.0)                        # Data S10: 300 of 300 poses, m1 neutral
    assert doc["na_tz"]["top_captured"] and doc["na_tz"]["tz_atoms"] == 1 and doc["na_tz"]["top"]["min_distance_A"] == 0.31
    assert doc["metal"]["applicable"] and doc["metal"]["needed"] == 2 and doc["metal"]["reference"]["closest_A"] == [2.08, 2.13]
    text = redock.describe("I52", "autodock-gpu", "balanced", doc)
    assert text.startswith("Re-docked I52 with autodock-gpu (balanced): top-ranked pose RMSD is 3.66 Å (above the 2 Å standard); best-sampled pose RMSD is 3.10 Å")
    assert "0 of 100 poses of the pool are within the standard" in text and "does not coordinate the metal as the reference does" in text
    assert "holds a nitrogen typed NA 0.31 Å from a TZ pseudo-atom, and 100 of 100 poses of the pool (100%) have one within 2.6 Å" in text
    assert "this failure reads as the AutoDock4Zn NA-TZ artefact, not as a verdict on the structure or on the search" in text
    assert "removes the capture; it does not by itself make the top-ranked pose recover the reference" in text and "a diagnostic, not a rescue" in text


def test_retyped_sampling_finds_the_pose_and_the_score_does_not_rank_it_first(tmp_path):
    doc = assess_dlg(tmp_path, "i52_both")
    top, best, first = doc["top_ranked"], doc["best_sampled"], doc["first_pass"]
    assert (top["run"], top["energy_kcal_mol"], top["pass"], top["pass_rmsd"]) == (37, -13.27, False, False)
    assert top["rmsd_A"] == pytest.approx(4.31, abs=0.005) and top["metal"] == {"coordinated": True, "n_oxygens": 2, "closest_A": [1.99, 2.42], "metal_distance_A": 1.99}
    assert top["na_tz"] is None                                                                                       # no NA atom is left in the ligand
    assert best["pass"] and best["pass_rmsd"] and best["rmsd_A"] == pytest.approx(1.54, abs=0.005) and best["energy_rank"] == 100
    assert (first["rank"], first["gap_kcal_mol"]) == (4, 0.43)                                                           # Data S10: rank 4, 0.43 above rank 1, seed 173
    assert doc["cause"] == "scoring" and doc["pool"]["within_gate"] == 22 and doc["pool"]["metal_coordinated"] == 72
    assert (doc["pool"]["na_tz_near"], doc["pool"]["na_tz_near_share"]) == (0, 0.0)
    text = redock.describe("I52", "autodock-gpu", "balanced", doc, retyped=True)
    assert "with its tertiary-amine and sulfonamide nitrogens retyped from NA to N" in text
    assert "best-sampled pose RMSD is 1.54 Å (run 89, ranked 100 by energy), and 22 of 100 poses of the pool are within the standard" in text
    assert "The top-ranked pose coordinates the metal (two oxygens within 2.6 Å, at 1.99 Å, 2.42 Å)." in text
    assert text.endswith("Sampling found a pose that recovers the reference: the first one is ranked 4 by energy, 0.43 kcal/mol above rank 1, so the score did not rank it first.")
    assert "artefact" not in text


# ---- the criteria, one by one ----------------------------------------------------------------------------------------------------
def fake_pose(rmsd, *oxygens):
    return [{"element": "C", "x": 0.0, "y": 0.0, "z": 0.0, "rmsd": rmsd}] + [{"element": "O", "x": x, "y": y, "z": z} for x, y, z in oxygens]


FAKE_RMSD = lambda docked, ref: docked[0]["rmsd"]            # noqa: E731  the poses carry their own RMSD: only the criteria are under test
BIDENTATE_REF = fake_pose(0.0, (2.1, 0, 0), (0, 2.1, 0))
CHELATE, ELSEWHERE = [(2.0, 0, 0), (0, 2.2, 0)], [(5.0, 0, 0), (0, 5.0, 0)]


def test_a_pose_in_the_gate_that_does_not_coordinate_the_metal_has_not_recovered_the_reference():
    poses = {1: fake_pose(1.2, *ELSEWHERE), 2: fake_pose(1.8, *CHELATE)}
    doc = redock.assess(BIDENTATE_REF, poses, 1, {1: -12.0, 2: -11.0}, metals=[(0.0, 0.0, 0.0)], rmsd=FAKE_RMSD)
    assert doc["top_ranked"]["pass_rmsd"] is True and doc["top_ranked"]["pass"] is False and doc["cause"] == "no_metal_coordination"
    assert doc["first_pass"]["rank"] == 2 and doc["first_pass"]["gap_kcal_mol"] == 1.0
    assert "does not reproduce its metal coordination" in redock.describe("x", "e", "p", doc)
    assert "The first pose that does recover it is ranked 2 by energy, 1.00 kcal/mol above rank 1." in redock.describe("x", "e", "p", doc)


def test_a_reference_that_is_held_by_one_oxygen_is_held_to_one():
    mono = fake_pose(0.0, (2.0, 0, 0), (5.0, 5.0, 0))
    poses = {1: fake_pose(0.5, (2.2, 0, 0), (6.0, 6.0, 0))}
    doc = redock.assess(mono, poses, 1, {1: -9.0}, metals=[(0.0, 0.0, 0.0)], rmsd=FAKE_RMSD)
    assert doc["metal"]["needed"] == 1 and "one oxygen" in doc["metal"]["criterion"] and doc["top_ranked"]["pass"] is True and doc["cause"] is None
    assert "coordinates the metal (one oxygen within 2.6 Å" in redock.describe("x", "e", "p", doc)


def test_a_metal_the_reference_does_not_touch_adds_no_criterion():
    poses = {1: fake_pose(1.0, *ELSEWHERE)}
    far = redock.assess(fake_pose(0.0, (9.0, 0, 0)), poses, 1, {1: -9.0}, metals=[(0.0, 0.0, 0.0)], rmsd=FAKE_RMSD)
    assert far["metal"]["applicable"] is False and "not applied" in far["metal"]["criterion"] and far["top_ranked"]["metal"] is None
    assert far["top_ranked"]["pass"] is True and far["pool"]["metal_coordinated"] is None
    none = redock.assess(fake_pose(0.0, (9.0, 0, 0)), poses, 1, {1: -9.0}, metals=[], rmsd=FAKE_RMSD)
    assert none["metal"] is None and none["top_ranked"]["pass"] is True and "metal" not in redock.describe("x", "e", "p", none)


def test_scoring_and_sampling_failures_are_told_apart():
    metals = [(0.0, 0.0, 0.0)]
    scoring = redock.assess(BIDENTATE_REF, {1: fake_pose(3.0, *CHELATE), 2: fake_pose(1.5, *CHELATE)}, 1, {1: -10.0, 2: -9.5}, metals, rmsd=FAKE_RMSD)
    assert scoring["cause"] == "scoring" and scoring["best_sampled"]["run"] == 2 and scoring["first_pass"]["rank"] == 2
    sampling = redock.assess(BIDENTATE_REF, {1: fake_pose(3.0, *CHELATE), 2: fake_pose(2.5, *CHELATE)}, 1, {1: -10.0, 2: -9.5}, metals, rmsd=FAKE_RMSD)
    assert sampling["cause"] == "sampling" and sampling["first_pass"] is None and sampling["pool"]["within_gate"] == 0
    text = redock.describe("x", "e", "p", sampling)
    assert text.endswith("No pose of the pool recovers the reference within the 2 Å standard with the metal coordinated: the search did not find it.")
    ok = redock.assess(BIDENTATE_REF, {1: fake_pose(1.0, *CHELATE)}, 1, {1: -10.0}, metals, rmsd=FAKE_RMSD)
    assert ok["cause"] is None and ok["top_ranked"]["pass"] is True and ok["first_pass"]["rank"] == 1 and ok["first_pass"]["gap_kcal_mol"] == 0.0
    assert redock.describe("x", "e", "p", ok).endswith(".") and "artefact" not in redock.describe("x", "e", "p", ok)


def test_nothing_comparable_is_said_so():
    none = redock.assess(BIDENTATE_REF, {1: []}, 1, {1: -1.0}, rmsd=FAKE_RMSD)
    assert none["top_ranked"] is None and none["best_sampled"] is None and none["cause"] is None
    assert redock.describe("x", "e", "p", none) == "Re-docked x with e (p) did not produce a comparable pose."


# ---- through the endpoint, with supplied AutoDock4Zn maps ---------------------------------------------------------------------
class SimulatedAdg(Engine):
    """AutoDock-GPU as far as the check can see it: one molecule at a time, a DLG written next to the job, and the TZ maps it was given."""
    id, name, component = "autodock-gpu", "AutoDock-GPU", "autodock-gpu"
    capabilities = frozenset()
    ligand_formats = ()
    receptor_format = "pdb"
    metal_treatment = "plain_ion"
    dlg = {"name": "i52_orig"}
    params = {}

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        SimulatedAdg.params = dict(job.params)
        unpack_dlg(self.dlg["name"], job.workdir, as_name=f"{job.ligand.name}.dlg")
        return [str(executable), "-c", "print('ok')"]

    def parse(self, job, stdout):
        path = job.workdir / f"{job.ligand.name}.dlg"
        parsed = parse_dlg(path)
        return Result(job.ligand.name, self.id, score=parsed.best_energy, pose_path=path, extras={"_details": {"best_run": parsed.best_run}})


def redock_body(tmp_path, monkeypatch, which, **extra):
    monkeypatch.setitem(REGISTRY, "autodock-gpu", SimulatedAdg())
    SimulatedAdg.dlg["name"] = which
    SimulatedAdg.params = {}
    return {"box": {"center": BOX["center"], "size": BOX["size"]}, "maps_fld": str(stage_maps(tmp_path / "maps")), **extra}


def start_redock(client, tmp_path, monkeypatch, which, **extra):
    tid = upload(client, FRAGMENT).json()["id"]
    ref = client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.pdb", REFERENCE.read_bytes())}).json()
    body = {**redock_body(tmp_path, monkeypatch, which, **extra), "reference_file_id": ref["reference_file_id"]}
    started = client.post(f"/api/receptors/{tid}/redock", json=body)
    return tid, started


def test_the_endpoint_reports_the_artefact_for_the_control_docked_into_tz_maps(client, tmp_path, monkeypatch):
    tid, started = start_redock(client, tmp_path, monkeypatch, "i52_orig")
    assert started.status_code == 202, started.text
    assert wait_job(client, started.json())["status"] == "finished"
    doc = client.get(f"/api/receptors/{tid}/redock").json()
    assert SimulatedAdg.params["maps_fld"].endswith(f"{STEM}.maps.fld")                                                 # the engine docked into the supplied maps
    assert doc["pass"] is False and doc["pass_rmsd"] is False and doc["cause"] == "na_tz_capture" and doc["retyped"] is False
    assert doc["rmsd_A"]["value"] == pytest.approx(3.66, abs=0.005) and doc["rmsd_A"]["state"] == "value" and doc["threshold_A"]["value"] == 2.0
    assert doc["top_ranked"]["rmsd_A"]["basis"] == "redock:symmetry_rmsd:run36" and doc["best_sampled"]["rmsd_A"]["value"] == pytest.approx(3.10, abs=0.005)
    assert doc["top_ranked"]["na_tz"]["captured"] and doc["top_ranked"]["metal"]["closest_A"] == [4.54, 6.19]
    assert doc["pool"]["na_tz_near"] == 100 and doc["pool"]["na_tz_near_share"] == 1.0 and doc["pool"]["within_gate"] == 0
    assert doc["metal"]["applicable"] and doc["na_tz"]["tz_atoms"] == 1 and doc["na_tz"]["top_captured"] and doc["maps_sha256"]
    assert "this failure reads as the AutoDock4Zn NA-TZ artefact" in doc["sentence"] and "a diagnostic, not a rescue" in doc["sentence"]


def test_the_endpoint_reports_sampling_without_ranking_for_the_retyped_control(client, tmp_path, monkeypatch):
    tid, started = start_redock(client, tmp_path, monkeypatch, "i52_both", retype_na=True)
    assert wait_job(client, started.json())["status"] == "finished"
    doc = client.get(f"/api/receptors/{tid}/redock").json()
    assert doc["pass"] is False and doc["cause"] == "scoring" and doc["retyped"] is True and doc["na_tz"]["top_captured"] is False
    assert doc["best_sampled"]["pass"] is True and (doc["first_pass"]["rank"], doc["first_pass"]["gap_kcal_mol"]) == (4, 0.43)
    assert doc["best_sampled"]["rmsd_A"]["value"] == pytest.approx(1.54, abs=0.005) and doc["pool"]["within_gate"] == 22
    assert "with its tertiary-amine and sulfonamide nitrogens retyped from NA to N" in doc["sentence"]
    assert "the first one is ranked 4 by energy, 0.43 kcal/mol above rank 1" in doc["sentence"]


def test_maps_that_do_not_fit_the_box_or_are_not_there_are_refused_before_anything_runs(client, tmp_path, monkeypatch):
    tid = upload(client, FRAGMENT).json()["id"]
    ref = client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.pdb", REFERENCE.read_bytes())}).json()
    body = redock_body(tmp_path, monkeypatch, "i52_orig")
    wrong_box = client.post(f"/api/receptors/{tid}/redock", json={**body, "reference_file_id": ref["reference_file_id"],
                                                                  "box": {"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]}})
    assert wrong_box.status_code == 422 and wrong_box.json()["code"] == "E_SUPPLIED_MAPS" and "match the selected pocket" in wrong_box.json()["cause"]
    missing = client.post(f"/api/receptors/{tid}/redock", json={**body, "reference_file_id": ref["reference_file_id"], "maps_fld": str(tmp_path / "no.maps.fld")})
    assert missing.status_code == 422 and missing.json()["code"] == "E_SUPPLIED_MAPS"
    assert client.get(f"/api/receptors/{tid}/redock").status_code == 404                                                  # nothing ran, nothing was stored


def test_server_paths_for_the_maps_follow_the_setting(client, tmp_path, monkeypatch):
    from ligandry import settings
    tid = upload(client, FRAGMENT).json()["id"]
    ref = client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.pdb", REFERENCE.read_bytes())}).json()
    body = {**redock_body(tmp_path, monkeypatch, "i52_orig"), "reference_file_id": ref["reference_file_id"]}
    monkeypatch.setattr(settings, "allow_server_paths", lambda: False)
    refused = client.post(f"/api/receptors/{tid}/redock", json=body)
    assert refused.status_code == 403 and refused.json()["code"] == "E_SERVER_PATHS_OFF" and "maps_fld" in refused.json()["cause"]
