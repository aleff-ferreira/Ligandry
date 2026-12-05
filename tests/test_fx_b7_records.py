"""The sealed record and its receipts: the `files` receipt (F114) and what the record names about the receptor's preparation (F322)."""

from __future__ import annotations

import pytest

from ligandry import record as R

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
