"""Cluster B1 regression tests: how a screen is configured, launched and registered (F004, F010, F011, F018, F303 ...)."""

from __future__ import annotations

import pytest

from ligandry.api import runs as R


# ---- F004: crystal waters chosen as `selected` stay in the receptor the engine docks into --------------------------------------
def test_water_kept_is_true_for_keep_and_selected_only():
    assert [R.water_kept(c) for c in ("remove", "keep", "selected", None, "")] == [False, True, True, False, False]


def _plan_and_private(tmp_path, **private):
    rec = tmp_path / "clean.pdb"
    rec.write_text("END\n")
    plan = {"plan_id": "p1", "plan_hash": "h", "name": "n", "engines": [{"id": "autodock-gpu", "use": True, "params": {}}],
            "target": {"receptor_id": "t1", "ph": 7.4}, "molecules": {"controls": []}}
    base = {"receptor_path": str(rec), "library_id": None, "ligands": [{"name": "a", "smiles": "CO"}]}
    return plan, {**base, **private}


@pytest.mark.parametrize("choice,kept", [("remove", False), ("keep", True), ("selected", True)])
def test_a_plan_started_screen_keeps_the_waters_the_plan_kept(tmp_path, monkeypatch, choice, kept):
    from ligandry import targets

    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(targets, "load", lambda tid: {"choices": {"waters": choice, "chains": [], "histidines": {}}, "analysis": {}})
    plan, private = _plan_and_private(tmp_path, keep_waters=kept)                    # plan.py writes `keep` and `selected` as True
    config = R._config_from_plan(plan, private, [], R.RunIn(plan_id="p1"))
    assert config["keep_waters"] is kept


@pytest.mark.parametrize("choice,kept", [("remove", False), ("keep", True), ("selected", True)])
def test_an_older_plan_without_the_private_answer_reads_the_targets_choice_the_same_way(tmp_path, monkeypatch, choice, kept):
    from ligandry import targets

    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(targets, "load", lambda tid: {"choices": {"waters": choice, "chains": [], "histidines": {}}, "analysis": {}})
    plan, private = _plan_and_private(tmp_path)                                      # no `keep_waters` in private.json
    assert "keep_waters" not in private
    assert R._config_from_plan(plan, private, [], R.RunIn(plan_id="p1"))["keep_waters"] is kept
