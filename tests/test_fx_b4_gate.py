"""The Start gate and what it re-checks (cluster B4 of the December 2026 review; F063). Fixtures and fake engines are those of tests/test_plan.py."""

from ligandry.plan import gate
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan, file_sha
from test_plan import FakePdbqt, draft_doc, home, supplied  # noqa: F401  (home is a fixture)


def test_a_protein_prepared_again_after_the_plan_is_a_change_the_gate_reports(home, tmp_path):
    """A histidine override prepares the protein again: the prepared file changes, the structure it was made from does not. The plan hash and the
    Record cover the prepared file, the engines read it, and the gate compared only the file the person gave and the cleaned structure, so the
    old plan started against a protein other than the one that was reviewed."""
    original = tmp_path / "rec.pdb"
    original.write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n")
    prepared = tmp_path / "prepared.pdbqt"
    prepared.write_text("ATOM prepared with HIS 222 as HID\n")
    receptor = ReceptorInfo(original, "rec.pdb", file_sha(original), prepared_path=prepared, prepared_sha=file_sha(prepared))
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 3}), ("fakepdbqt",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan, _, private = compute_plan(Draft(**doc), PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()},
                                                              resolve_receptor=lambda target: receptor))
    assert plan.can_start and private["prepared_receptor_path"] == str(prepared) and private["prepared_receptor_sha256"] == file_sha(prepared)
    assert gate.stale_inputs(plan.model_dump(), None, private, None).changes == []                    # nothing changed: nothing reported
    prepared.write_text("ATOM prepared with HIS 222 as HIE\n")                                          # prepared again, with another histidine state
    changes = gate.stale_inputs(plan.model_dump(), None, private, None).changes
    assert [(c.label, c.text) for c in changes] == [("prepared protein", "Changed since you looked: prepared protein")]
    assert changes[0].before == private["prepared_receptor_sha256"] and changes[0].after == file_sha(prepared)
    prepared.unlink()                                                                                    # gone altogether
    assert [c.label for c in gate.stale_inputs(plan.model_dump(), None, private, None).changes] == ["prepared protein"]


def test_a_plan_stored_before_the_prepared_file_was_recorded_is_not_blamed_for_it(tmp_path):
    original = tmp_path / "rec.pdb"
    original.write_text("ATOM original\n")
    prepared = tmp_path / "prepared.pdbqt"
    prepared.write_text("ATOM prepared\n")
    plan = {"inputs": {"receptor": {"sha256": file_sha(original), "id": None}, "molecules": {}}, "engines": []}
    private = {"receptor_path": str(original), "receptor_path_sha256": file_sha(original), "prepared_receptor_path": str(prepared)}    # no hash of the prepared file
    prepared.write_text("ATOM prepared again\n")
    assert gate.stale_inputs(plan, None, private, None).changes == []
