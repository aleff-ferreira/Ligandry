"""A screen keeps the protein it ran with (N121 of the December 2026 review).

The receptor of a screen was read from the target's folder every time (the cleaned structure, the prepared PDBQT): preparing the target again after a
change of its choices replaced the files the finished screen pointed at, and deleting the target left the screen without a protein (it could not restart,
its viewer could not load the receptor, a verification said "does not match"). Now the files a screen reads are copied into its own folder when it
starts, its stored configuration points at the copies, and a screen started before keeps reading what it always read. Fixtures and the stand-in engine are
those of tests/test_plan.py.
"""

import hashlib
import time
from pathlib import Path

import pytest

from ligandry.api import runs as runs_api
from ligandry.api.runstate import run_dir
from test_plan import client, draft_doc, home, plan_of, supplied, wait_done  # noqa: F401  (home and client are fixtures)

ORIGINAL = "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n"


def start(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 3}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = plan_of(client, doc)
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    rid = started.json()["id"]
    assert wait_done(client, rid)["status"] == "done"
    return rid


def stored(rid):
    return runs_api.store().get_run(rid)


def test_a_screen_keeps_its_own_copy_of_the_protein_and_points_its_configuration_at_it(client, tmp_path):
    rid = start(client, tmp_path)
    config, meta = stored(rid)["config"], stored(rid)["meta"]
    kept = Path(config["receptor"])
    assert kept.parent == run_dir(rid) / "receptor" and kept.name == "rec.pdb" and kept.read_text() == ORIGINAL
    assert config["receptor_kept"] is True and meta["receptor_cleaned"] == str(kept)               # `receptor_cleaned` was read in two places and written in none
    assert kept != tmp_path / "rec.pdb" and not (tmp_path / "rec.pdb").samefile(kept)              # a copy, not a link to the target's folder
    shown = client.get(f"/api/runs/{rid}").json()["config"]
    assert shown["receptor"].endswith(f"runs/{rid}/receptor/rec.pdb") and str(tmp_path) not in shown["receptor"]       # the document shows it without this computer's folders


def test_the_screen_still_has_its_protein_when_the_original_changes_or_is_gone(client, tmp_path):
    rid = start(client, tmp_path)
    source = tmp_path / "rec.pdb"
    source.write_text(ORIGINAL.replace("ALA", "GLY") + ORIGINAL)                                   # the target was prepared again with other choices
    got = client.get(f"/api/runs/{rid}/receptor", params={"view": "cleaned"})
    assert got.status_code == 200 and got.text == ORIGINAL and got.headers["X-Ligandry-Sha256"] == hashlib.sha256(ORIGINAL.encode()).hexdigest()
    source.unlink()                                                                                # and the target was deleted
    assert client.get(f"/api/runs/{rid}/receptor", params={"view": "cleaned"}).text == ORIGINAL
    verified = client.post(f"/api/runs/{rid}/record/verify").json()
    assert verified["receptor"]["matches"] is True                                                 # the record's hash of the protein is still the protein it points at
    restarted = client.post(f"/api/runs/{rid}/restart")
    assert restarted.status_code == 202, restarted.text                                            # the launch needs the protein file: it has its own
    assert wait_done(client, rid)["status"] == "done"
    deadline = time.time() + 20
    while client.get(f"/api/runs/{rid}").json()["active"] and time.time() < deadline:               # the restarted screen has nothing left to dock and ends
        time.sleep(0.05)


def test_a_screen_started_before_the_copy_still_opens_and_restarts_from_the_path_it_has(client, tmp_path):
    source = tmp_path / "rec.pdb"
    rid = runs_api.store().create_run("old screen", {"receptor": str(source), "engines": [{"engine_id": "fakepdbqt"}],
                                                      "ligands": [{"name": "a", "smiles": "C"}], "name": "old screen"})
    runs_api.store().set_status(rid, "done")
    assert "receptor_kept" not in stored(rid)["config"] and "receptor_cleaned" not in stored(rid)["meta"]
    got = client.get(f"/api/runs/{rid}/receptor", params={"view": "cleaned"})
    assert got.status_code == 200 and got.text == source.read_text()                               # the fallback: the file the stored configuration names
    assert not (run_dir(rid) / "receptor").exists()                                                # nothing copies a file that may have changed since


# ---- the copy itself --------------------------------------------------------------------------------------------------------------------
def test_every_file_the_configuration_names_is_copied_once_and_the_configuration_follows(home, tmp_path):
    (tmp_path / "t").mkdir()
    cleaned, prepared, reference = tmp_path / "t" / "cleaned.pdb", tmp_path / "t" / "receptor.pdbqt", tmp_path / "t" / "ref.sdf"
    for path, text in ((cleaned, "CLEANED\n"), (prepared, "PREPARED\n"), (reference, "REFERENCE\n")):
        path.write_text(text)
    config = {"receptor": str(cleaned), "prepared_receptor_path": str(prepared), "cleaned_receptor_path": str(cleaned), "target_id": "t1",
              "engines": [{"engine_id": "gnina", "params": {"autobox_ligand": str(reference), "exhaustiveness": 8}}, {"engine_id": "fakepdbqt", "params": {}}]}
    kept = runs_api._keep_the_receptor("r1", config)
    folder = run_dir("r1") / "receptor"
    assert kept is config and config["target_id"] == "t1" and config["receptor_kept"] is True       # the target stays named, for where the protein came from
    assert Path(config["receptor"]) == folder / "cleaned.pdb" == Path(config["cleaned_receptor_path"])
    assert Path(config["prepared_receptor_path"]) == folder / "receptor.pdbqt" and Path(config["prepared_receptor_path"]).read_text() == "PREPARED\n"
    ref = Path(config["engines"][0]["params"]["autobox_ligand"])
    assert ref.parent == folder / "reference" and ref.read_text() == "REFERENCE\n" and config["engines"][0]["params"]["exhaustiveness"] == 8
    assert sorted(p.name for p in folder.iterdir()) == ["cleaned.pdb", "receptor.pdbqt", "reference"]
    cleaned.write_text("CHANGED\n")
    assert Path(config["receptor"]).read_text() == "CLEANED\n"


def test_two_files_with_one_name_keep_both(home, tmp_path):
    for folder, text in (("a", "FIRST\n"), ("b", "SECOND\n")):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "rec.pdb").write_text(text)
    config = {"receptor": str(tmp_path / "a" / "rec.pdb"), "prepared_receptor_path": str(tmp_path / "b" / "rec.pdb"), "engines": []}
    runs_api._keep_the_receptor("r2", config)
    assert Path(config["receptor"]).read_text() == "FIRST\n" and Path(config["prepared_receptor_path"]).read_text() == "SECOND\n"
    assert Path(config["receptor"]) != Path(config["prepared_receptor_path"])


def test_a_file_that_is_not_there_is_left_for_the_launch_to_name(home, tmp_path):
    config = {"receptor": str(tmp_path / "missing.pdb"), "engines": [{"engine_id": "gnina", "params": {"autobox_ligand": str(tmp_path / "nothing.sdf")}}]}
    before = {**config, "engines": [{"engine_id": "gnina", "params": {"autobox_ligand": str(tmp_path / "nothing.sdf")}}]}
    assert runs_api._keep_the_receptor("r3", config) == before
    assert not (run_dir("r3") / "receptor").exists()


def test_the_first_launch_stores_the_copy_and_writes_receptor_cleaned(home, tmp_path):
    prepared = tmp_path / "prepared.pdbqt"
    prepared.write_text("PREPARED\n")
    config = {"receptor": str(prepared), "cleaned_receptor_path": str(tmp_path / "rec.pdb"), "engines": []}       # the engines read the prepared file
    rid = runs_api.store().create_run("c", config)
    runs_api._start_with_its_own_protein(rid, config)
    assert stored(rid)["config"] == config and Path(config["receptor"]).parent == run_dir(rid) / "receptor"
    assert stored(rid)["meta"]["receptor_cleaned"] == config["cleaned_receptor_path"] and config["cleaned_receptor_path"].endswith("rec.pdb")
    assert Path(stored(rid)["meta"]["receptor_cleaned"]).read_text() == ORIGINAL                             # the cleaned structure, not the PDBQT
    nothing = {"receptor": str(tmp_path / "gone.pdb"), "engines": []}
    other = runs_api.store().create_run("d", nothing)
    runs_api._start_with_its_own_protein(other, nothing)
    assert "receptor_kept" not in stored(other)["config"] and "receptor_cleaned" not in stored(other)["meta"]


# ---- rescoring needs the protein too -------------------------------------------------------------------------------------------------------------
def test_a_rescore_of_a_screen_whose_target_is_gone_reads_the_screens_own_protein(home, tmp_path):
    from ligandry import rescore
    kept = tmp_path / "kept.pdb"
    kept.write_text(ORIGINAL + "HETATM    2  O   HOH A   2       3.000   0.000   0.000  1.00  0.00           O\n")
    run = {"config": {"receptor": str(kept), "receptor_kept": True, "target_id": "deleted-target"}}
    work = tmp_path / "work" / "receptor.pdb"
    path, info = rescore._resolve_treatment_pdb(run, {"waters": "keep"}, work, tmp_path)
    assert path == work and "HOH" in work.read_text() and info["waters_kept"] == 1 and info["target_id"] is None
