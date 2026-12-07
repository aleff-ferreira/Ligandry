"""What a screen does with the NA-TZ guard: the retype reaches the engine's input and is written in the run, and every result is measured against the
TZ atoms of its maps and announced (ligandry/runner.py). How the reading shows in the rows, the summary, the pose list and the report is in
tests/test_natz_results.py.

The engine is a stand-in for AutoDock-GPU that reads the PDBQT it is handed and writes one of two real DLGs: the SC-74020 control of the MMP-1 /
MMP-2 study docked with the morpholine nitrogen typed NA (a nitrogen on the TZ in 94 of 100 poses) or typed N (2 of 100). If the retype did not
reach the file the engine reads, the first DLG comes back; the tests are about which one does (tests/natz_data.py).
"""

import json
import sys
from pathlib import Path

import pytest

from natz_data import BOX, MORPHOLINE_N, RETYPE_BOTH, TZ, stage_ligand, stage_maps, unpack_dlg
from ligandry import natz
from ligandry.dlg import parse_dlg
from ligandry.engines import REGISTRY, BatchEngine, Box, EngineStatus, Ligand, Result
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore


class SimulatedAdg(BatchEngine):
    """AutoDock-GPU for the NA-TZ check: it records the PDBQT text each molecule was handed and writes the DLG that file would have produced."""
    id, name, component = "autodock-gpu", "AutoDock-GPU", "autodock-gpu"
    capabilities = frozenset({"needs_pdbqt", "needs_grid_maps", "returns_pose", "batch"})
    ligand_formats = ("pdbqt",)
    metal_treatment = "plain_ion"
    given = {}

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        raise NotImplementedError

    def parse(self, job, stdout):
        raise NotImplementedError

    def prepare_batch(self, batch):
        batch.workdir.mkdir(parents=True, exist_ok=True)
        for lig in batch.ligands:
            SimulatedAdg.given[lig.name] = Path(lig.path).read_text()

    def build_batch_command(self, batch, executable):
        return [str(executable), "-c", "print('ok')"]

    def parse_batch(self, batch, stdout):
        out = []
        for lig in batch.ligands:
            types = {a.serial: a.type for a in natz.pdbqt_atoms(SimulatedAdg.given[lig.name])}
            dlg = unpack_dlg("orig" if types.get(MORPHOLINE_N) == "NA" else "morphN", batch.workdir, as_name=f"{lig.name}.dlg")
            parsed = parse_dlg(dlg)
            out.append(Result(lig.name, self.id, score=parsed.best_energy, pose_path=dlg, extras={"_details": {"best_run": parsed.best_run}}))
        return out


@pytest.fixture(autouse=True)
def simulated_adg(monkeypatch):
    monkeypatch.setitem(REGISTRY, "autodock-gpu", SimulatedAdg())
    SimulatedAdg.given = {}


def run_screen(tmp_path, retype=None, rule=None, names=("sc74020",), plan_id="plan123", ends="done", **stage):
    maps = stage_maps(tmp_path / "maps", **stage)
    files = [stage_ligand(tmp_path / "in", name=name) for name in names]
    store = RunStore(tmp_path / "db.sqlite")
    rid = store.create_run("t", {"engines": [{"engine_id": "autodock-gpu", "params": {"maps_fld": str(maps)}}], "receptor": str(tmp_path / "rec.pdb")})
    camp = Campaign(store, rid, tmp_path / "rec.pdb", [Ligand(name, path=path) for name, path in zip(names, files)],
                    [EngineRun("autodock-gpu", {"maps_fld": str(maps)})], tmp_path, tmp_path / "work",
                    box=Box(tuple(BOX["center"]), tuple(BOX["size"])), plan_id=plan_id)
    camp.retype, camp.retype_rule = retype or {}, rule
    assert camp.run() == ends
    return store, rid, camp, files


def only_result(store, rid):
    [row] = store.results(rid)
    assert row["status"] == "done", row.get("error")
    return row


# ---- without an answer nothing is retyped, and the capture is measured and announced ---------------------------------------------
def test_a_result_is_measured_against_the_tz_of_its_maps_and_a_capture_is_announced(tmp_path):
    store, rid, camp, files = run_screen(tmp_path)
    run, row = store.get_run(rid), only_result(store, rid)
    zinc = run["meta"]["zinc_model"]
    assert zinc["has_tz"] and zinc["positions"] == [list(TZ)] and zinc["source"] == "maps_gpf" and zinc["na_tz"]["well_kcal_mol"] == -3.86
    assert "retype" not in run["meta"] and camp.retyped == {} and row["score"] == -15.36
    stat = row["meta"]["na_tz"]
    assert (stat["pool"], stat["pool_near"], stat["pool_captured"], stat["na_atoms"], stat["tz_atoms"]) == (100, 94, 94, 2, 1) and stat["retyped"] == []
    assert stat["top"] == {"min_distance_A": 0.34, "atom": MORPHOLINE_N, "n_na": 2, "captured": True, "near": True} and stat["top_run"] == 81
    [n] = [n for n in store.notices(rid) if n["id"].startswith("ADG-NA-TZ-CAPTURE")]
    assert n["id"] == "ADG-NA-TZ-CAPTURE:sc74020" and n["severity"] == "heads_up" and n["subject"] == {"kind": "ligand", "id": "sc74020"} and n["persistent"]
    assert n["title"] == "The top pose holds a nitrogen typed NA 0.34 Å from a TZ pseudo-atom (atom 28)."
    assert "94 of the 100 poses of this molecule have an NA atom within 2.6 Å of a TZ atom" in n["effect"] and "does not by itself make a pose right" in n["effect"]
    assert SimulatedAdg.given["sc74020"] == files[0].read_text()                                          # the engine read the file as it was supplied


def test_maps_without_tz_atoms_or_without_the_na_tz_term_leave_a_result_alone(tmp_path):
    for sub, stage in (("a", {"tz": False}), ("b", {"pair": False})):
        store, rid, _, _ = run_screen(tmp_path / sub, **stage)
        assert "zinc_model" not in store.get_run(rid)["meta"] and "na_tz" not in only_result(store, rid)["meta"]
        assert [n for n in store.notices(rid) if "NA-TZ" in n["id"]] == []


# ---- a retype is applied to a copy, exactly as the plan names it, and written in the run -------------------------------------------
def test_a_retype_reaches_the_file_the_engine_reads_and_ends_the_capture(tmp_path):
    store, rid, camp, files = run_screen(tmp_path, retype={"sc74020": [MORPHOLINE_N]})
    run, row = store.get_run(rid), only_result(store, rid)
    given = SimulatedAdg.given["sc74020"]
    assert [a.type for a in natz.pdbqt_atoms(given) if a.serial in RETYPE_BOTH] == ["NA", "N"] and "REMARK LIGANDRY RETYPE NA->N atoms 28 (chosen in plan plan123)" in given
    assert row["score"] == -12.83 and camp.retyped == {"sc74020": [MORPHOLINE_N]}
    stat = row["meta"]["na_tz"]
    assert (stat["pool"], stat["pool_near"], stat["pool_captured"], stat["retyped"]) == (100, 2, 0, [MORPHOLINE_N]) and not stat["top"]["captured"]
    assert [n for n in store.notices(rid) if "NA-TZ" in n["id"]] == []                                       # nothing to announce
    record = run["meta"]["retype"]
    assert record == {"from": "NA", "to": "N", "molecules": 1, "atoms": 1, "rule": None, "failed": 0, "sha256": natz.retype_sha256({"sc74020": [28]}),
                      "file": "prep/retyped/retype.json", "entries": [{"ligand": "sc74020", "atoms": [28]}]}
    sealed = json.dumps(run["record"], default=str)
    assert record["sha256"] in sealed and '"tz_atoms": 1' in sealed and "positions" not in sealed            # the sealed Record says what was applied and where the TZ was
    saved = json.loads((tmp_path / "work" / "prep" / "retyped" / "retype.json").read_text())
    assert saved["applied"] == {"sc74020": [28]} and saved["plan_id"] == "plan123" and saved["refused"] == {} and saved["sha256"] == record["sha256"]
    assert (tmp_path / "work" / "prep" / "retyped" / "sc74020.pdbqt").read_text() == given                   # the copy is what was docked
    assert files[0].read_text() == (tmp_path / "in" / "sc74020.pdbqt").read_text() and "LIGANDRY" not in files[0].read_text()      # the supplied file is untouched


def test_the_rule_reaches_every_molecule_without_the_plan_naming_them(tmp_path):
    store, rid, camp, _ = run_screen(tmp_path, rule="recommended", names=("a", "b"))
    assert camp.retyped == {"a": RETYPE_BOTH, "b": RETYPE_BOTH}
    assert all([x.type for x in natz.pdbqt_atoms(text) if x.serial in RETYPE_BOTH] == ["N", "N"] for text in SimulatedAdg.given.values())
    meta = store.get_run(rid)["meta"]["retype"]
    assert (meta["molecules"], meta["atoms"], meta["rule"], meta["sha256"]) == (2, 4, "recommended", natz.retype_sha256({"a": RETYPE_BOTH, "b": RETYPE_BOTH}))
    rows = store.results(rid)
    assert [r["status"] for r in rows] == ["done", "done"] and all(r["meta"]["na_tz"]["retyped"] == RETYPE_BOTH for r in rows)


def test_a_serial_that_is_not_an_na_atom_fails_the_molecule_and_changes_nothing(tmp_path):
    store, rid, camp, files = run_screen(tmp_path, retype={"sc74020": [MORPHOLINE_N, 7]}, ends="failed")       # no molecule was docked
    [row] = store.results(rid)
    assert row["status"] == "failed" and row["code"] == "RETYPE_MISMATCH"
    assert row["error"] == ("ligand preparation failed: the retype of atoms 7, 28 from NA to N does not fit the prepared molecule "
                            "(atom 7 is typed N, not NA)")
    assert SimulatedAdg.given == {} and camp.retyped == {}                                                  # not docked as it was, no other atom retyped
    meta = store.get_run(rid)["meta"]["retype"]
    assert (meta["molecules"], meta["failed"]) == (0, 1)
    saved = json.loads((tmp_path / "work" / "prep" / "retyped" / "retype.json").read_text())
    assert saved["refused"] == {"sc74020": "atom 7 is typed N, not NA"} and saved["applied"] == {}
    assert not list((tmp_path / "work" / "prep" / "retyped").glob("*.pdbqt"))
