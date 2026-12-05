"""The sealed record and its receipts: the `files` receipt (F114) and what the record names about the receptor's preparation (F322)."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from ligandry import record as R
from ligandry.paths import get_data

from test_record import PLAN, result


def files_receipt(tmp_path, rows, status="done"):
    record = R.seal(PLAN, "run1", {}, run_folder=tmp_path / "run1")
    receipts, summary = R.receipts_for({"id": "run1", "status": status, "meta": {}, "config": {}}, rows, record)
    return next(r for r in receipts if r["claim"] == "files" and r["subject"]["engine"] == "autodock-gpu"), summary


def failed(ligand, code="ENGINE_EXIT"):
    row = result(ligand, "autodock-gpu", 3, None, status="failed")
    row["code"] = code
    return row


# ---- F114 --------------------------------------------------------------------------------------------------------------------------
def test_files_are_confirmed_only_when_every_expected_output_is_complete(tmp_path):
    ok, _ = files_receipt(tmp_path, [result("a", "autodock-gpu", 3, 3), result("b", "autodock-gpu", 3, 3)])
    assert ok["verdict"] == "confirmed" and ok["planned"] == {"expected": 2} and ok["observed"] == {"complete": 2, "truncated": 0} and ok["reason"] is None


def test_one_complete_file_of_four_is_not_a_confirmed_receipt(tmp_path):
    rows = [result("a", "autodock-gpu", 3, 3), failed("b"), failed("c"), failed("d")]
    receipt, summary = files_receipt(tmp_path, rows)
    assert receipt["verdict"] == "differs" and receipt["planned"] == {"expected": 4} and receipt["observed"] == {"complete": 1, "truncated": 0}
    assert "3 of 4" in receipt["reason"] and "missing or incomplete" in receipt["reason"]
    assert summary["differs"] >= 1


def test_a_molecule_skipped_by_choice_has_no_output_to_expect(tmp_path):
    rows = [result("a", "autodock-gpu", 3, 3), result("b", "autodock-gpu", 3, 3), result("c", "autodock-gpu", 3, None, basis="n/a", status="skipped")]
    receipt, _ = files_receipt(tmp_path, rows)
    assert receipt["verdict"] == "confirmed" and receipt["planned"] == {"expected": 2}


def test_truncated_outputs_are_counted_and_named_in_the_reason(tmp_path):
    rows = [result("a", "autodock-gpu", 3, 3), result("b", "autodock-gpu", 3, 3), failed("c", "ADG-DLG-TRUNCATED"), failed("d")]
    receipt, _ = files_receipt(tmp_path, rows)
    assert receipt["verdict"] == "differs" and receipt["observed"] == {"complete": 2, "truncated": 1}
    assert "2 of 4" in receipt["reason"] and "1 flagged as ending before the closing line" in receipt["reason"]


@pytest.mark.parametrize("status", ["running", "done"])
def test_the_files_verdict_does_not_depend_on_whether_the_run_is_over(tmp_path, status):
    receipt, _ = files_receipt(tmp_path, [result("a", "autodock-gpu", 3, 3), failed("b")], status=status)
    assert receipt["verdict"] == "differs"


# ---- F322: the record names the tools that prepared the receptor ---------------------------------------------------------------------
TARGET_ID = "0123456789ab"
PREPARED = {"state": "done", "sha256": "c" * 64, "hydrogens_added": True, "ph_used": 7.4,
            "tool_versions": {"pdb2pqr": "3.6.1", "propka": "3.5.1", "meeko": "0.7.0"},
            "metal_warnings": [{"text": "ZN is kept as a plain ion by AutoDock-GPU"}, {"text": ""}]}


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return tmp_path


def save_target(prepared):
    folder = get_data() / "targets" / TARGET_ID
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "target.json").write_text(json.dumps({"id": TARGET_ID, "name": "tr.pdb", "prepared": prepared}))


def plan_with_target(**changes):
    plan = {**PLAN, "inputs": {**PLAN["inputs"], "receptor": {"id": TARGET_ID, "name": "tr.pdb", "sha256": "a" * 64}}, **changes}
    return plan


def components(record):
    return {c["id"]: c for c in record["environment"]["components"]}


def test_the_record_carries_the_pdb2pqr_and_propka_versions_that_added_the_hydrogens(data):
    save_target(PREPARED)
    record = R.seal(plan_with_target(), "run1", {}, run_folder=data / "run1")
    by_id = components(record)
    assert by_id["pdb2pqr"]["version"] == "3.6.1" and by_id["propka"]["version"] == "3.5.1" and by_id["pdb2pqr"]["source"] == "target preparation"
    assert {"PDB2PQR", "PROPKA"} <= {c["engine"] for c in record["citations"]}
    propka = next(c for c in record["citations"] if c["engine"] == "PROPKA")
    assert "PROPKA3" in propka["text"] and "10.1021/ct100578z" in propka["bibtex"] and "525" in propka["text"]
    prep = record["inputs"]["receptor"]["preparation"]
    assert prep == {"hydrogens_added": True, "ph": 7.4, "tool_versions": {"pdb2pqr": "3.6.1", "propka": "3.5.1", "meeko": "0.7.0"},
                    "metal_warnings": ["ZN is kept as a plain ion by AutoDock-GPU"]}              # the warning text travels, an empty one does not
    finished = R.finish(record, {"id": "run1", "status": "done", "meta": {}}, [])
    assert finished["inputs"]["receptor"]["preparation"] == prep and R.hash_of(finished) == finished["record_hash"]      # sealed with the rest of the record


def test_kept_hydrogens_name_no_protonation_tool(data):
    save_target({**PREPARED, "hydrogens_added": False, "ph_used": None})
    record = R.seal(plan_with_target(), "run1", {}, run_folder=data / "run1")
    assert "pdb2pqr" not in components(record) and "propka" not in components(record)
    assert {"PDB2PQR", "PROPKA"}.isdisjoint({c["engine"] for c in record["citations"]})
    assert record["inputs"]["receptor"]["preparation"]["hydrogens_added"] is False


def test_a_target_prepared_again_after_the_plan_is_not_the_plans_preparation(data):
    save_target({**PREPARED, "sha256": "d" * 64})                                       # the plan hashed the preparation c...c
    record = R.seal(plan_with_target(), "run1", {}, run_folder=data / "run1")
    assert "pdb2pqr" not in components(record) and "preparation" not in record["inputs"]["receptor"]


@pytest.mark.parametrize("receptor_id", [None, "ffffffffffff"])
def test_a_plan_without_a_saved_target_seals_as_before(data, receptor_id):
    plan = plan_with_target()
    plan["inputs"]["receptor"]["id"] = receptor_id
    record = R.seal(plan, "run1", {}, run_folder=data / "run1")
    assert "pdb2pqr" not in components(record) and "preparation" not in record["inputs"]["receptor"]
    assert {"Meeko", "RDKit"} <= {c["engine"] for c in record["citations"]}


# ---- F322: the audit hash does not depend on which job audited, nor on how long it took ---------------------------------------------
def test_identical_audits_by_different_jobs_have_the_same_audit_hash(data):
    audit = {"status": "complete", "audited": 2, "of": 2, "method": "full", "seed": None, "remaining_policy": None, "pending": 0, "failed": 0}
    one = R.seal({**PLAN, "audit": {**audit, "job_id": "aaaaaaaaaaaa", "seconds": 1.25, "message": None}}, "run1", {}, run_folder=data / "run1")
    two = R.seal({**PLAN, "audit": {**audit, "job_id": "bbbbbbbbbbbb", "seconds": 0.0, "message": "slow disk"}}, "run2", {}, run_folder=data / "run2")
    assert one["hashes"]["audit"] == two["hashes"]["audit"] == one["flexibility"]["audit_hash"]
    fewer = R.seal({**PLAN, "audit": {**audit, "audited": 1, "method": "stratified_sample"}}, "run3", {}, run_folder=data / "run3")
    assert fewer["hashes"]["audit"] != one["hashes"]["audit"]                                    # what the audit covered still counts
    options = R.seal({**PLAN, "audit": audit, "flexibility": {**PLAN["flexibility"], "options": {"mode": "flexible", "amides": True}}}, "run4", {}, run_folder=data / "run4")
    assert options["hashes"]["audit"] != one["hashes"]["audit"]                                  # and so do the flexibility options


def test_the_audit_seconds_of_a_plan_are_never_negative():
    from ligandry.plan.plan import audit_seconds

    assert audit_seconds(SimpleNamespace(started=100.0, finished=101.234)) == 1.23
    assert audit_seconds(SimpleNamespace(started=100.0, finished=98.4)) == 0.0                   # the wall clock stepped back during the job
    assert audit_seconds(SimpleNamespace(started=100.0, finished=None)) is None and audit_seconds(None) is None
