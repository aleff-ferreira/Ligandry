"""The sealed Record and the Receipts (API_CONTRACT 7.11 to 7.13; UX_SPEC 6.8)."""

import hashlib
import json
import time
from pathlib import Path

import pytest

from ligandry import record as R
from ligandry.api.app import app
from ligandry.api.session import make_client

from test_plan import FakePdbqt, FakeSmiles, TEST_LIMIT, draft_doc, home, pdbqt, supplied, wait_done   # noqa: F401  the fixtures

PLAN = {"plan_id": "abc123abc123", "plan_hash": "f" * 64, "draft_id": None, "name": "t", "legacy": False,
        "sentence": [{"text": "Docking ", "status": None, "ref": None}, {"text": "2 molecules", "status": "chosen", "ref": {"step": "molecules", "field": "count"}},
                     {"text": " with "}, {"text": "AutoDock-GPU (Balanced)", "status": "default", "ref": {"step": "engines", "field": "AutoDock-GPU"}},
                     {"text": "."}, {"text": " The protein is held rigid.", "status": "default", "ref": {"step": "target", "field": "flexibility"}},
                     {"text": " Waters are removed.", "status": "default", "ref": {"step": "target", "field": "hetero"}},
                     {"text": " About 2 min on this computer (estimate).", "status": "default", "ref": {"step": "review", "field": "estimate"}}],
        "sentence_plain": "Docking 2 molecules with AutoDock-GPU (Balanced). The protein is held rigid. Waters are removed. About 2 min on this computer (estimate).",
        "sentence_past": "Docked 2 molecules with AutoDock-GPU (Balanced). The protein was held rigid. Waters were removed.",
        "engines": [{"id": "autodock-gpu", "name": "AutoDock-GPU", "params": {"nrun": 20, "seed": 7}, "seeds": [7], "limits": {"max_torsions": 57, "source": "probe"},
                     "device": {"id": None}, "installed": True}],
        "inputs": {"receptor": {"id": None, "name": "tr.pdb", "sha256": "a" * 64}, "molecules": {"id": "lib1", "name": "drugs", "sha256": "b" * 64}},
        "target": {"prepared": {"sha256": "c" * 64}}, "box": {"center": [1.0, 2.0, 3.0], "size": [20.0, 20.0, 20.0], "size_snapped": [20.25, 20.25, 20.25]},
        "molecules": {"total": 2, "selected": 2, "selection": {"kind": "all"}},
        "commands": [{"engine": "autodock-gpu", "argv": ["<autodock-gpu>", "--filelist", "/tmp/x/filelist.txt", "--nrun", "20"], "env": ["LD_LIBRARY_PATH"]}],
        "seeds": {"autodock-gpu": [7]}, "decisions": [], "policies_applied": [], "methods": "Molecules were prepared with Meeko 0.8.0.",
        "flexibility": {"mode": "flexible", "ack": None, "stamp": None, "options": {"mode": "flexible"}, "headline_plain": "2 molecules: all free to bend"},
        "reproducibility": {"versions": {"meeko": "0.8.0", "rdkit": "2026.09.1"}}, "audit": {"status": "complete"}}


def result(ligand, engine, written, confirmed, basis="engine", status="done", **meta):
    return {"ligand": ligand, "engine": engine, "status": status, "score": -7.0, "code": None, "error": None,
            "flex": {"free_bonds": written, "engine_confirmed": {"value": confirmed, "basis": basis} if basis != "n/a" else {"basis": "not_applicable"},
                     "valid": confirmed is None or confirmed == written, "flags": [] if confirmed is None or confirmed == written else ["ENGINE_DISAGREES"]},
            "meta": {"seeds": [7], "engine_version": "v1.6", "grid_center": [1.0, 2.0, 3.0], "grid_size": [20.25, 20.25, 20.25],
                     "stop": {"reason": "autostop", "text": "stopped by AutoStop"}, **meta}}


def test_seal_keeps_the_plan_as_approved_and_says_the_sentence_afterwards(tmp_path):
    record = R.seal(PLAN, "run1", {"receptor": str(tmp_path / "none.pdb"), "plan_id": "abc123abc123"}, run_folder=tmp_path / "run1")
    assert record["plan"]["plan_id"] == "abc123abc123" and record["plan_hash"] == "f" * 64 and record["record_hash"] is None
    assert record["sentence_plain"].startswith("Docked 2 molecules") and " held rigid" in record["sentence_plain"]
    assert "About 2 min" not in record["sentence_plain"] and record["sentence_as_approved_plain"] == PLAN["sentence_plain"]   # the estimate was a promise
    assert record["sentence"][0]["text"] == "Docked " and record["sentence"][1]["ref"] == {"step": "molecules", "field": "count"}   # same slots (HT10)
    assert record["inputs"]["receptor"]["sha256"] == "a" * 64 and record["inputs"]["library"]["name"] == "drugs"
    assert record["commands"][0]["argv"][2].startswith("/tmp/") is True or "<" in record["commands"][0]["argv"][2]
    assert record["citations"][0]["engine"] == "AutoDock-GPU" and {c["engine"] for c in record["citations"]} >= {"Meeko", "RDKit"}
    assert record["hashes"]["plan"] == "f" * 64 and len(record["hashes"]["audit"]) == 64
    assert json.loads((tmp_path / "run1" / "record.json").read_text())["run_id"] == "run1"
    assert R.hash_of(record) == R.hash_of({**record, "notes": {"text": "changed", "tags": [], "updated_at": None}})   # notes are outside the hash


def test_the_record_names_the_ligandry_build_that_sealed_it(tmp_path):
    """Two builds of Ligandry write records that look the same unless the record says which one wrote it."""
    import ligandry

    record = R.seal(PLAN, "run1", {}, run_folder=tmp_path / "run1")
    first = record["environment"]["components"][0]
    assert first["id"] == "ligandry" and first["version"] == ligandry.__version__
    assert first["source"]
    pkg = Path(ligandry.__file__).resolve().parent
    if (pkg.parent / ".git").exists() and not (pkg / "_build_info.json").exists():
        assert first["sha256"] is None
    elif (pkg.parent / "pyproject.toml").is_file() and not (pkg / "_build_info.json").exists():
        assert first["source"] == "source tree"
        assert first["sha256"] and first["sha256"] == R._package_tree_sha256(pkg)
    else:
        assert first == R.ligandry_component()
    assert {c["id"] for c in record["environment"]["components"]} >= {"ligandry", "meeko", "rdkit"}   # the tools it already named stay


def _git(root, *args):
    import subprocess

    subprocess.run(["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@example.org", *args], check=True, capture_output=True)


def test_a_checkout_is_named_by_its_commit_and_says_when_files_were_modified(tmp_path):
    import shutil

    if shutil.which("git") is None:
        pytest.skip("git is not installed")
    root = tmp_path / "checkout"
    root.mkdir()
    _git(root, "init", "-q")
    (root / "tracked.txt").write_text("one\n")
    _git(root, "add", "tracked.txt")
    _git(root, "commit", "-q", "-m", "first")
    head = __import__("subprocess").run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()

    clean = R.ligandry_component(root)
    assert clean["source"] == f"git checkout {head[:12]}"
    assert clean["sha256"] is None

    (root / "tracked.txt").write_text("two\n")
    assert R.ligandry_component(root)["source"] == f"git checkout {head[:12]} with uncommitted changes"
    (root / "untracked.txt").write_text("not part of the build\n")
    _git(root, "checkout", "--", "tracked.txt")
    assert R.ligandry_component(root)["source"] == f"git checkout {head[:12]}"      # an untracked file is not a change to the build


def test_exported_sources_with_editable_metadata_are_named_and_hashed_by_content(tmp_path):
    (tmp_path / "pyproject.toml").write_text('[project]\nname = "ligandry"\n')
    pkg = tmp_path / "ligandry"
    pkg.mkdir()
    init = pkg / "__init__.py"
    init.write_bytes(b"# first\n")
    metadata = tmp_path / "ligandry.egg-info"
    metadata.mkdir()
    (metadata / "PKG-INFO").write_text("Name: ligandry\nVersion: 0.0\n")
    initial = R.ligandry_component(tmp_path)
    assert initial["source"] == "source tree"
    assert initial["sha256"] == hashlib.sha256(b"__init__.py\0# first\n\0").hexdigest()
    (metadata / "PKG-INFO").unlink()
    assert R.ligandry_component(tmp_path) == initial
    init.write_bytes(b"# changed\n")
    assert R.ligandry_component(tmp_path)["sha256"] != initial["sha256"]


def test_a_folder_that_is_not_a_checkout_is_an_installed_package(tmp_path):
    assert R.ligandry_component(tmp_path)["source"] == "installed package"


def test_a_checkout_git_cannot_read_still_gets_a_version(tmp_path, monkeypatch):
    (tmp_path / ".git").mkdir()
    monkeypatch.setattr(R.subprocess, "run", lambda *a, **k: (_ for _ in ()).throw(OSError("no git here")))
    entry = R.ligandry_component(tmp_path)
    assert entry["id"] == "ligandry" and entry["version"] and entry["source"] == "installed package"


def test_hosted_build_verifies_the_actual_package_without_repository_access(tmp_path, monkeypatch):
    from ligandry import __version__

    root = tmp_path / ("d" * 40)
    package = root / "ligandry"
    package.mkdir(parents=True)
    (root / ".git").mkdir()
    (package / "core.py").write_bytes(b"original")
    monkeypatch.setattr(R.subprocess, "run", lambda *a, **k: pytest.fail("A hosted build should not invoke Git"))
    info = {"kind": "hosted-source", "version": __version__, "sha256": R._package_tree_sha256(package), "commit": root.name}
    stamp = package / "_build_info.json"
    stamp.write_text(json.dumps(info))
    entry = R.ligandry_component(root)
    assert entry["source"] == f"hosted release (git {root.name})"
    assert entry["sha256"] == info["sha256"]
    for mismatch in ({"commit": "a" * 40}, {"commit": 7}, {"version": "other"}, {"sha256": None}):
        stamp.write_text(json.dumps({**info, **mismatch}))
        assert R.ligandry_component(root)["source"] == "hosted package (unverified build)"
    stamp.write_text(json.dumps(info))
    (package / "core.py").write_bytes(b"changed")
    changed = R.ligandry_component(root)
    assert changed["source"] == "hosted package (unverified build)"
    assert changed["sha256"] and changed["sha256"] != entry["sha256"]


def test_receipts_confirm_differ_and_say_not_verifiable(tmp_path):
    record = R.seal(PLAN, "run1", {}, run_folder=tmp_path / "run1")
    run = {"id": "run1", "status": "done", "finished": time.time(), "config": {"box": PLAN["box"]},
           "meta": {"seeds": {"autodock-gpu": {"value": 7, "planned": [7]}, "gnina": {"value": 7, "planned": [7]}}, "started": time.time() - 10,
                    "engines": {"autodock-gpu": {"done": 2}}, "commands": {"autodock-gpu": ["/opt/autodock_gpu", "--filelist", "/run/filelist.txt", "--nrun", "20"]}}}
    rows = [result("a", "autodock-gpu", 5, 5), result("b", "autodock-gpu", 14, 12), result("a", "gnina", 5, 5, basis="estimated"),
            result("c", "autodock-gpu", 3, None, basis="n/a", status="skipped")]
    receipts, summary = R.receipts_for(run, rows, record)
    by = {(r["claim"], r["subject"]["ligand"], r["subject"]["engine"]): r for r in receipts}
    assert by[("free_bonds", "a", "autodock-gpu")]["verdict"] == "confirmed" and by[("free_bonds", "a", "autodock-gpu")]["observed"]["value"] == 5
    bad = by[("free_bonds", "b", "autodock-gpu")]
    assert bad["verdict"] == "differs" and bad["flag"] == "ENGINE_DISAGREES" and "12" in bad["reason"] and "14" in bad["reason"]
    assert by[("free_bonds", "a", "gnina")]["verdict"] == "not_verifiable" and by[("free_bonds", "a", "gnina")]["reason"] == "GNINA does not report this"
    assert by[("free_bonds", "c", "autodock-gpu")]["verdict"] == "not_applicable"
    assert by[("box", None, "autodock-gpu")]["verdict"] == "confirmed" and by[("seed", None, "autodock-gpu")]["verdict"] == "confirmed"
    assert by[("command", None, "autodock-gpu")]["verdict"] == "confirmed"                       # equal modulo paths
    assert by[("engine_version", None, "autodock-gpu")]["verdict"] in ("confirmed", "not_verifiable")
    assert by[("frozen_bonds_held", None, "autodock-gpu")]["verdict"] == "not_verifiable" and "I11" in by[("frozen_bonds_held", None, "autodock-gpu")]["reason"]
    assert summary["confirmed"] >= 4 and summary["differs"] == 1 and sum(summary.values()) == len(receipts)
    finished = R.finish(record, run, rows)
    assert finished["record_hash"] and finished["finished_at"] and finished["receipts_summary"] == summary
    assert finished["flexibility"]["engine_confirmed_summary"]["autodock-gpu"] == {"confirmed": 1, "differs": 1, "not_verifiable": 0}
    assert finished["failures"] == [{"ligand": "c", "engine": "autodock-gpu", "status": "skipped", "code": None, "message": ""}]
    assert R.hash_of(finished) == finished["record_hash"]


@pytest.mark.parametrize("expected,measured,observed,verdict", [
    ("unknown", None, ["v1.6"], "not_verifiable"),
    ("unknown", "v1.6", ["v1.6"], "confirmed"),
    ("1.6", None, ["v1.6"], "confirmed"),
    ("v1.6", None, ["v1.60"], "differs"),
    ("v1.6", None, ["v1.6", "v1.7"], "differs"),
])
def test_version_receipt_uses_only_concrete_sealed_evidence(expected, measured, observed, verdict):
    limits = {"verified": bool(measured), "source": "probe", "engine_version": measured}
    record = {"environment": {"engines": [{"id": "autodock-gpu", "version": expected, "limits": limits}]}}
    rows = [result(str(i), "autodock-gpu", 2, 2, engine_version=v) for i, v in enumerate(observed)]
    receipts, _ = R.receipts_for({"id": "r", "status": "done"}, rows, record)
    version = next(r for r in receipts if r["claim"] == "engine_version")
    assert version["verdict"] == verdict


def test_flex_after_run_fills_engine_confirmed_and_takes_the_measured_verdict_of_the_poses():
    audit = {"schema": 1, "ligand": "a", "safe_name": "a", "counts": {"free": 5}, "bonds": [], "flags": [], "source": {"kind": "smiles"}}
    doc = R.flex_after_run({"id": "r"}, "a", [result("a", "autodock-gpu", 5, 5), result("a", "gnina", 5, 5, basis="estimated")], audit)
    assert doc["engine_confirmed"] == {"autodock-gpu": {"value": 5, "basis": "engine", "source": "dlg:Number of rotatable bonds"},
                                       "gnina": {"value": 5, "basis": "estimated", "source": None}}
    assert doc["frozen_verified"]["state"] == "not_verifiable" and "not measured" in doc["frozen_verified"]["reason"]      # nothing measured, nothing claimed
    verdict = {"ok": True, "max_change_deg": 0.11, "poses": 5, "of": 5, "tolerance_deg": 1.0}
    assert R.flex_after_run({"id": "r"}, "a", [result("a", "autodock-gpu", 5, 5)], audit, frozen_verified=verdict)["frozen_verified"] == verdict


@pytest.fixture
def client(home):
    return make_client(app)


def test_record_endpoints_after_a_screen(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 4, "b": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = client.post("/api/plan", json={"draft": doc, "wait": True}).json()
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 201
    run = wait_done(client, r.json()["id"])
    rid = run["id"]
    record = client.get(f"/api/runs/{rid}/record").json()
    assert record["run_id"] == rid and record["plan_id"] == plan["plan_id"] and record["plan"]["plan_hash"] == plan["plan_hash"]
    assert record["record_hash"] and record["sentence_plain"].startswith("Docked 2 molecules") and record["decisions"][0]["answered_by"]["option"] == "dock_as_is"
    assert record["receipts_summary"]["confirmed"] >= 2 and record["finished_at"]
    assert client.get(f"/api/runs/{rid}").json()["record_sealed"]
    page = client.get(f"/api/runs/{rid}/receipts", params={"verdict": "confirmed", "claim": "free_bonds"}).json()
    assert page["total"] == 2 and page["summary"]["confirmed"] >= 2 and all(x["observed"]["basis"].startswith("engine:") for x in page["rows"])
    assert client.get(f"/api/runs/{rid}/receipts", params={"ligand": "a"}).json()["total"] == 1
    verify = client.post(f"/api/runs/{rid}/record/verify").json()
    assert verify["receptor"]["matches"] is True and verify["library"]["matches"] is None
    (tmp_path / "rec.pdb").write_text("changed\n")             # the file the screen was made from changes: the screen has its own copy of the protein it ran with (N121)
    assert client.post(f"/api/runs/{rid}/record/verify").json()["receptor"]["matches"] is True
    from pathlib import Path

    from ligandry.api import runs as runs_api
    Path(runs_api.store().get_run(rid)["config"]["receptor"]).write_text("changed\n")        # what the screen reads is what is verified
    assert client.post(f"/api/runs/{rid}/record/verify").json()["receptor"]["matches"] is False
    r = client.patch(f"/api/runs/{rid}/record", json={"notes": {"text": "good", "tags": ["x"]}})
    assert r.status_code == 200 and r.json()["notes"]["text"] == "good" and r.json()["record_hash"] == record["record_hash"]
    r = client.patch(f"/api/runs/{rid}/record", json={"plan": {}})
    assert r.status_code == 409 and r.json()["error"]["code"] == "SEALED"
    flex = client.get(f"/api/runs/{rid}/results/a/flex").json()
    assert flex["engine_confirmed"]["fakepdbqt"] == {"value": 4, "basis": "engine", "source": "dlg:Number of rotatable bonds"} and flex["counts"]["free"] == 4
    assert client.get(f"/api/runs/{rid}/results/zzz/flex").status_code == 404
    assert client.get("/api/runs/000000000000/record").status_code == 404


def test_gnina_citation_uses_1_3_for_modern_or_unknown_and_1_0_below_1_3(tmp_path):
    from ligandry import exports

    assert "GNINA 1.3" in R._gnina_citation("1.3.3")["text"]
    assert "10.1186/s13321-025-00973-x" in R._gnina_citation("1.3.3")["bibtex"]
    assert "GNINA 1.3" in R._gnina_citation(None)["text"]
    assert "GNINA 1.0" in R._gnina_citation("1.0.2")["text"]
    assert "mcnutt2025gnina" in exports._citations(["gnina"], {"gnina": "1.3.3"})
    assert "mcnutt2021gnina" in exports._citations(["gnina"], {"gnina": "1.0.2"})

    plan = {**PLAN, "engines": [{"id": "gnina", "limits": {}}]}
    rec = R.seal(plan, "run-gn13", {}, run_folder=tmp_path / "run-gn13")
    finished = R.finish(rec, {"id": "run-gn13", "status": "done", "meta": {"versions": {"gnina": "v1.3.3"}}}, [])
    assert any("GNINA 1.3" in c["text"] for c in finished["citations"])
    assert R.hash_of(finished) == finished["record_hash"]


def test_environment_enriches_from_health_and_ignores_stale_torch_for_boltz2(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    (home / "state.json").write_text(json.dumps({"components": {"boltz2": {"version": "torch 2.5.1"}}}))
    (home / "health.json").write_text(json.dumps({"engines": {"boltz2": {"version": "Boltz 2.2.1"}, "gnina": {"version": "v1.3.3"}}}))
    monkeypatch.setattr(R, "get_home", lambda: home)
    monkeypatch.setattr(R, "get_data", lambda: tmp_path / "data")
    env = R._environment({"engines": [{"id": "boltz2", "limits": {}}, {"id": "gnina", "limits": {}}], "reproducibility": {"versions": {}}})
    by_id = {e["id"]: e["version"] for e in env["engines"]}
    assert by_id["boltz2"] == "Boltz 2.2.1"
    assert by_id["gnina"] == "v1.3.3"


def test_ligandry_component_reads_wheel_provenance_and_build_info(tmp_path):
    site = tmp_path / "site-packages"
    pkg = site / "ligandry"
    dist = site / "ligandry-0.3.6.dist-info"
    pkg.mkdir(parents=True)
    dist.mkdir(parents=True)
    (pkg / "__init__.py").write_text('__version__ = "0.3.6"\n')
    (pkg / "_build_info.json").write_text(json.dumps({"version": "0.3.6", "commit": "abcdef1234567890abcdef1234567890abcdef12", "dirty": False, "sha256": "a" * 64}))
    (dist / "METADATA").write_text("Metadata-Version: 2.1\nName: ligandry\nVersion: 0.3.6\n")
    (dist / "RECORD").write_text("ligandry/__init__.py,sha256=abc,10\nligandry-0.3.6.dist-info/METADATA,,\n")

    entry = R.ligandry_component(site)
    assert entry["sha256"] == "a" * 64
    assert "installed wheel" in entry["source"]
    assert "abcdef123456" in entry["source"]
    assert str(site) not in entry["source"]

    # Without _build_info.json, canonical RECORD manifest still produces a deterministic 64-hex sha256
    (pkg / "_build_info.json").unlink()
    entry2 = R.ligandry_component(site)
    assert entry2["sha256"] is not None and len(entry2["sha256"]) == 64
    assert entry2["source"] == "installed wheel"


def test_environment_reads_engine_health_and_selftest_records_and_filters_boltz2_torch(tmp_path, monkeypatch):
    from ligandry.engines.records import write_record

    home = tmp_path / "home"
    data = tmp_path / "data"
    home.mkdir()
    data.mkdir()
    (home / "state.json").write_text(json.dumps({"components": {"boltz2": {"version": "torch 2.8.0+cu128"}}}))
    write_record("boltz2", "health", {"version": "torch 2.8.0+cu128", "engine_version": None}, data_dir=data)
    write_record("boltz2", "selftest", {"engine": "boltz2", "engine_version": "Boltz 2.2.1"}, data_dir=data)
    write_record("gnina", "health", {"version": "gnina v1.3.3", "engine_version": "1.3.3"}, data_dir=data)
    monkeypatch.setattr(R, "get_home", lambda: home)
    monkeypatch.setattr(R, "get_data", lambda: data)

    env = R._environment({"engines": [{"id": "boltz2", "limits": {}}, {"id": "gnina", "limits": {}}], "reproducibility": {"versions": {}}})
    by_id = {e["id"]: e["version"] for e in env["engines"]}
    assert by_id["boltz2"] == "Boltz 2.2.1"
    assert by_id["gnina"] == "gnina v1.3.3"
    comp_by_id = {c["id"]: c["version"] for c in env["components"]}
    assert comp_by_id["boltz2"] == "Boltz 2.2.1"
    assert comp_by_id["gnina"] == "gnina v1.3.3"
