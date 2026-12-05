"""The export zip: names that cannot collide (F111), no half-written file after a cancel or a failure (F112), a preview that lists
what the build writes (F113) and a record.json whose hash can be checked (F109)."""

from __future__ import annotations

import hashlib
import io
import json
import time
import warnings
import zipfile
from pathlib import Path

import pytest

from ligandry import exports as zipper
from ligandry import poses as pose_layer
from ligandry import record as R
from ligandry.api.jobs import JobCancelled
from ligandry.api.runstate import store

from test_api_runs import wait_done
from test_fx_b7_scripts import home, make_screen        # noqa: F401  the fixtures
from test_results_api import client, start               # noqa: F401  the fixtures


def holds(preview_path: str, members) -> bool:
    """Is a preview entry (a file, or a folder ending in `/`) in the zip?"""
    return any(m == preview_path or (preview_path.endswith("/") and m.startswith(preview_path)) for m in members)


def listed_in(member: str, preview_paths) -> bool:
    """Does a preview entry cover this member of the zip?"""
    return any(member == p or (p.endswith("/") and member.startswith(p)) for p in preview_paths)


def export_zip(c, rid: str, request: dict) -> zipfile.ZipFile:
    created = c.post(f"/api/runs/{rid}/exports", json=request)
    assert created.status_code == 202, created.text
    eid = created.json()["export_id"]
    for _ in range(400):
        state = c.get(f"/api/exports/{eid}").json()
        if state["status"] in ("ready", "failed"):
            break
        time.sleep(0.05)
    assert state["status"] == "ready", state
    return zipfile.ZipFile(io.BytesIO(c.get(state["download_url"]).content))


# ---- F113: the preview lists what the build writes --------------------------------------------------------------------------------
def test_the_preview_lists_every_file_the_zip_holds_and_the_zip_every_file_the_preview_lists(client):
    c, tmp = client
    rid = start(c, tmp, box={"center": [1, 2, 3], "size": [20, 20, 20]}, engines=[{"engine_id": "apifake", "params": {"nrun": 7}}])["id"]
    wait_done(c, rid)
    request = {"include": {"script": {"format": "bash"}, "citations_bibtex": True, "figures": True, "flex_audit_json": True}, "csv": {"header_comments": True}}
    preview = c.post(f"/api/runs/{rid}/exports/preview", json=request).json()
    z = export_zip(c, rid, request)
    listed = [f["path"] for f in preview["files"]]
    assert [n for n in z.namelist() if not listed_in(n, listed)] == []                              # nothing in the zip the preview left out
    assert [f["path"] for f in preview["files"] if f["count"] != 0 and not holds(f["path"], z.namelist())] == []   # nothing promised and not written
    assert {"ligandry_t/inputs/", "ligandry_t/ro-crate-metadata.json", "ligandry_t/MANIFEST.json"} <= set(listed)
    assert all(f["bytes_estimate"] > 0 for f in preview["files"] if f["path"] in ("ligandry_t/inputs/", "ligandry_t/MANIFEST.json"))
    assert preview["total_bytes_estimate"] == sum(f["bytes_estimate"] for f in preview["files"])


def test_a_preview_without_a_script_does_not_promise_inputs(client):
    c, tmp = client
    rid = start(c, tmp)["id"]
    wait_done(c, rid)
    preview = c.post(f"/api/runs/{rid}/exports/preview", json={"include": {"report_html": False}}).json()
    listed = [f["path"] for f in preview["files"]]
    assert not any("inputs" in p or "run." in p for p in listed) and "ligandry_t/MANIFEST.json" in listed


# ---- F111: two molecules never write one zip entry ---------------------------------------------------------------------------------
@pytest.fixture
def fake_poses(monkeypatch):
    """Every (molecule, engine) pair has a best pose whose text names the molecule it belongs to."""
    monkeypatch.setattr(zipper, "_done_cells", lambda table, names: [(n, "apifake", {}) for n in names])
    monkeypatch.setattr(zipper, "_result_row", lambda run_id, lig, eng: {"ligand": lig, "engine": eng, "score": -1.0, "meta": {}, "flex": {}})
    monkeypatch.setattr(pose_layer, "receptor_pdb", lambda run, d: ("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n", None))
    monkeypatch.setattr(pose_layer, "list_poses", lambda row, receptor_text=None: {"available": True, "best": 1, "poses": [{"n": 1}]})
    monkeypatch.setattr(pose_layer, "pose_file", lambda row, n, fmt, prefix, **kw: (f"DATA for {row['ligand']}\n", None))


POSES_ONLY = {"best_pose_sdf": True, "all_poses": {"max": 1}, "pdbqt_poses": True, "complexes_pdb": False, "table_csv": False, "record_json": False,
              "table_xlsx": False, "report_html": False, "flex_audit_json": False}


def build(rid, out: Path, ligands, **include):
    request = {"include": {**POSES_ONLY, **include}}
    return zipper.build(rid, request, ligands, out)


def test_names_that_differ_only_in_unsafe_characters_keep_their_own_pose_files(home, fake_poses):
    ligands = [{"name": n, "smiles": "CCO"} for n in ("A/B", "A_B", "ethanol")]
    rid = make_screen(home, [{"engine_id": "apifake", "params": {}}], ligands=ligands)
    out = home / "x.zip"
    with warnings.catch_warnings():
        warnings.simplefilter("error")                                  # zipfile only warns about a duplicate name
        build(rid, out, ["A/B", "A_B", "ethanol"])
    with zipfile.ZipFile(out) as zf:
        names = zf.namelist()
        assert len(names) == len(set(names))
        poses = {n: zf.read(n).decode() for n in names if "/poses/" in n}
    assert sorted(poses.values()) == ["DATA for A/B\n", "DATA for A_B\n", "DATA for ethanol\n"]       # each pose file holds its own molecule
    assert "ligandry_my_screen/poses/ethanol_apifake.sdf" in poses                                      # a name with no twin is written as before


def test_the_name_of_a_pose_file_does_not_depend_on_what_else_was_selected(home, fake_poses):
    ligands = [{"name": n, "smiles": "CCO"} for n in ("A/B", "A_B")]
    rid = make_screen(home, [{"engine_id": "apifake", "params": {}}], ligands=ligands)
    zipper.build(rid, {"include": POSES_ONLY}, ["A/B", "A_B"], home / "both.zip")
    zipper.build(rid, {"include": POSES_ONLY}, ["A_B"], home / "one.zip")

    def pose_names(p):
        with zipfile.ZipFile(p) as zf:
            return {n for n in zf.namelist() if "/poses/" in n}
    assert pose_names(home / "one.zip") <= pose_names(home / "both.zip")
    assert "ligandry_my_screen/poses/A_B_apifake.sdf" not in pose_names(home / "one.zip")     # the screen holds an A/B too: the same two names as in the full export


def test_an_export_that_would_write_a_name_twice_fails_instead_of_overwriting(home, fake_poses, monkeypatch):
    rid = make_screen(home, [{"engine_id": "apifake", "params": {}}])
    monkeypatch.setattr(zipper, "_stem_map", lambda names: {n: "same" for n in names})
    out = home / "dup.zip"
    with pytest.raises(ValueError, match="twice"):
        build(rid, out, ["ethanol", "benzene"])
    assert not out.exists() and not list(home.glob("*.part"))


# ---- F112: nothing half-written is left behind --------------------------------------------------------------------------------------
class Ctx:
    """A job context that is cancelled after `cancel_after` checks."""
    id = "job"

    def __init__(self, cancel_after: int) -> None:
        self.n, self.cancel_after = 0, cancel_after

    def progress(self, *a, **k) -> None:
        pass

    def emit(self, *a, **k) -> None:
        pass

    def check_cancel(self) -> None:
        self.n += 1
        if self.n > self.cancel_after:
            raise JobCancelled()


def test_a_cancelled_export_leaves_no_part_file(home, fake_poses):
    rid = make_screen(home, [{"engine_id": "apifake", "params": {}}])
    out = home / "exports" / "y.zip"
    with pytest.raises(JobCancelled):
        zipper.build(rid, {"include": POSES_ONLY}, ["ethanol", "benzene"], out, Ctx(cancel_after=2))
    assert list(out.parent.iterdir()) == []


def test_a_failed_export_leaves_no_part_file(home, fake_poses, monkeypatch):
    rid = make_screen(home, [{"engine_id": "apifake", "params": {}}])
    out = home / "exports" / "z.zip"

    def boom(*a, **k):
        raise RuntimeError("the converter broke")
    monkeypatch.setattr(pose_layer, "pose_file", boom)
    with pytest.raises(RuntimeError):
        zipper.build(rid, {"include": POSES_ONLY}, ["ethanol"], out)
    assert list(out.parent.iterdir()) == []


def test_a_cancel_is_recorded_as_a_cancel_with_its_reason_not_as_a_failure_with_none(client, monkeypatch):
    c, tmp = client
    rid = start(c, tmp)["id"]
    wait_done(c, rid)

    def cancelled(*a, **k):
        raise JobCancelled()
    monkeypatch.setattr(zipper, "build", cancelled)
    created = c.post(f"/api/runs/{rid}/exports", json={}).json()
    for _ in range(200):
        state = c.get(f"/api/exports/{created['export_id']}").json()
        if state["status"] != "building" and (state["job"] or {}).get("status") in ("cancelled", "failed", "finished"):
            break
        time.sleep(0.05)
    assert state["status"] == "failed" and "cancelled" in (state["error"] or "").lower()
    assert state["job"]["status"] == "cancelled"
    assert c.get(f"/api/exports/{created['export_id']}/download").status_code == 409


# ---- F109: the record.json of the zip can be checked against its hash ---------------------------------------------------------------
def test_the_shipped_record_states_its_hash_recipe_and_both_hashes(client):
    from ligandry.paths import get_home

    c, tmp = client
    rid = start(c, tmp, box={"center": [1, 2, 3], "size": [20, 20, 20]})["id"]
    wait_done(c, rid)
    # The runner stores the engine's command line as it ran it, with the server's folders in it; an export replaces them (UX_SPEC 11.1).
    record = store().get_run(rid)["record"]
    record["observed"] = {**record.get("observed", {}), "commands": {"apifake": [str(get_home() / "components" / "f" / "tool"), "--x"]}}
    record["record_hash"] = R.hash_of(record)
    store().set_record(rid, record, record_hash=record["record_hash"])
    z = export_zip(c, rid, {"include": {"record_json": True}})
    shipped = json.loads(z.read("ligandry_t/record.json"))
    assert shipped["record_hash"] == record["record_hash"]                                              # the hash the Record page shows
    assert "<ligandry>/components/f/tool" in json.dumps(shipped) and str(get_home()) not in json.dumps(shipped)
    hashes = shipped["export"]["hashes"]
    assert hashes["record_hash"] == record["record_hash"] and "canonical JSON" in hashes["recipe"] and "exported_at" in hashes["recipe"]
    verdict = R.verify_shipped(shipped)
    assert verdict["matches_declared"] is True and verdict["recomputed"] == hashes["content_hash"]      # the file is intact
    assert hashes["redacted"] is True and verdict["matches_record_hash"] is False and hashes["content_hash"] != record["record_hash"]
    assert hashes["redacted_fields"] == ["/observed/commands/apifake/0"]                # the one string whose server folder was replaced: nothing else differs
    assert R.verify_shipped({**shipped, "sentence_plain": "something else"})["matches_declared"] is False


def test_a_shipped_record_without_server_paths_re_hashes_to_the_sealed_hash(tmp_path, monkeypatch):
    from test_record import PLAN

    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    sealed = R.finish(R.seal(PLAN, "run1", {}, run_folder=tmp_path / "run1"), {"id": "run1", "status": "done", "finished": time.time(), "meta": {}}, [])
    assert sealed["record_hash"] and R.hash_of(sealed) == sealed["record_hash"]                         # the recipe, unchanged
    shipped = {**sealed, "exported_at": "2026-12-05T00:00:00Z"}
    shipped["export"] = {"what": {"kind": "all"}, "molecules": 2, "hashes": R.export_hashes(sealed, sealed)}
    verdict = R.verify_shipped(shipped)
    assert verdict["matches_record_hash"] is True and verdict["matches_declared"] is True and shipped["export"]["hashes"]["redacted"] is False
    assert shipped["export"]["hashes"]["redacted_fields"] == []
    assert R.verify_shipped({**shipped, "notes": {"text": "edited later", "tags": [], "updated_at": None}})["matches_record_hash"] is True   # notes are outside the hash


def test_a_record_hash_does_not_change_for_a_record_sealed_before_this_check_existed(tmp_path, monkeypatch):
    """The recipe is the one every stored record was hashed with: `hash_of` is untouched, the verifier removes only what an export adds."""
    from test_record import PLAN

    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    sealed = R.finish(R.seal(PLAN, "run1", {}, run_folder=tmp_path / "run1"), {"id": "run1", "status": "done", "finished": 1.0, "meta": {}}, [])
    body = {k: v for k, v in sealed.items() if k not in ("notes", "record_hash")}
    assert sealed["record_hash"] == hashlib.sha256(R.canonical_json(body).encode()).hexdigest()


# ---- F104: the plain script door has no server path either -----------------------------------------------------------------------------
def test_the_script_door_names_the_receptor_by_file_name_never_by_server_path(client):
    c, tmp = client
    rid = start(c, tmp, box={"center": [1, 2, 3], "size": [20, 20, 20]})["id"]
    wait_done(c, rid)
    for body in ({"run_id": rid}, {"run_id": rid, "format": "slurm"}, {"run_id": rid, "flavor": "thesis"}):
        text = c.post("/api/export/script", json=body).text
        assert str(tmp) not in text, body
        line = next(l for l in text.splitlines() if l.startswith(("RECEPTOR=", "# RECEPTOR=")))
        assert line.split("=", 1)[1].split()[0] == "rec.pdb", body


# ---- F111: engine output files that share a name are kept apart, not refused and not overwritten ------------------------------------------
def test_engine_outputs_with_the_same_name_go_into_one_folder_per_molecule(home, monkeypatch):
    rid = make_screen(home, [{"engine_id": "dynamicbind", "params": {}}], ligands=[{"name": "ethanol", "smiles": "CCO"}, {"name": "benzene", "smiles": "c1ccccc1"}])
    files = {}
    for lig in ("ethanol", "benzene"):
        folder = home / "engine" / lig
        folder.mkdir(parents=True)
        files[lig] = folder / "rank1_ligand.sdf"
        files[lig].write_text(f"pose of {lig}\n")
    unique = home / "engine" / "ethanol.log"
    unique.write_text("log\n")
    monkeypatch.setattr(zipper, "_engine_outputs",
                        lambda table, names: [("ethanol", "dynamicbind", files["ethanol"]), ("benzene", "dynamicbind", files["benzene"]), ("ethanol", "dynamicbind", unique)])
    out = home / "engine.zip"
    zipper.build(rid, {"include": {**POSES_ONLY, "best_pose_sdf": False, "all_poses": None, "pdbqt_poses": False, "engine_outputs": True}}, ["ethanol", "benzene"], out)
    with zipfile.ZipFile(out) as zf:
        members = {n.split("/", 1)[1]: zf.read(n).decode() for n in zf.namelist() if "/engine_outputs/" in n}
    assert members == {"engine_outputs/dynamicbind/ethanol/rank1_ligand.sdf": "pose of ethanol\n", "engine_outputs/dynamicbind/benzene/rank1_ligand.sdf": "pose of benzene\n",
                       "engine_outputs/dynamicbind/ethanol.log": "log\n"}
