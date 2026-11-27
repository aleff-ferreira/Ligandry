"""What a control is called in the results: a binder control, a non-binder control, or neither.

The plan lists the names of every flagged molecule, whatever its role. A table that read that list as "these are the binders"
printed "Control: binder" on every flagged row, took the first of them as THE control of the hit rule, and let a molecule the
person said does not bind decide what counts as a hit.
"""

import pytest

from ligandry.results import ResultsTable, aggregates, control_kind, reference_control, summary


def table(roles, scores, controls=(), frozen=None, engine="gnina"):
    run = {"id": "r1", "status": "done", "meta": {},
           "config": {"engines": [engine], "controls": list(controls), "control_roles": dict(frozen or {})}}
    results = [{"ligand": name, "engine": engine, "status": "done", "score": score} for name, score in scores.items()]
    info = {name: {"role": role, "control": role == "control_binder", "tags": []} for name, role in roles.items()}
    return ResultsTable(run, results, (), info)


FLAGGED = {"k1": "control_binder", "k2": "control_binder", "n1": "control_nonbinder", "n2": "control_nonbinder", "c1": None}
SCORES = {"k1": -8.0, "k2": -7.0, "n1": -7.5, "n2": -6.0, "c1": -7.4}


def test_the_plan_list_does_not_turn_a_nonbinder_into_a_binder():
    t = table(FLAGGED, SCORES, controls=["k1", "k2", "n1", "n2"])             # the plan lists every flagged name
    assert {r["ligand"]: r["control"] for r in t.rows} == {"k1": "binder", "k2": "binder", "n1": "nonbinder", "n2": "nonbinder", "c1": None}


def test_a_nonbinder_is_never_the_reference_even_when_it_scores_best_and_comes_first():
    t = table({"n": "control_nonbinder", "k": "control_binder", "c": None}, {"n": -9.0, "k": -6.0, "c": -7.0}, controls=["n", "k"])
    doc = summary(t)
    assert doc["control"]["ligand"] == "k" and doc["control"]["kind"] == "binder" and doc["control"]["chosen_by"] == "only_binder"
    assert doc["hit_gated"] is True and doc["hit_names"] == []
    assert doc["hit_gate"]["raw_hit_names"] == ["c"]                         # -7.0 beats the binder (-6.0), gated because nonbinder beat binder (AUC <= 0.5)


def test_several_binders_are_summarised_by_the_weakest_one_and_the_text_says_so():
    t = table(FLAGGED, SCORES, controls=["k1", "k2", "n1", "n2"])
    doc = summary(t)
    assert doc["control"]["ligand"] == "k2" and doc["control"]["chosen_by"] == "weakest_binder"
    assert (doc["control"]["n_binders"], doc["control"]["n_nonbinders"]) == (2, 2)
    assert doc["counts"]["scored"] == 1 and doc["hit_names"] == ["c1"]         # -7.4 is better than the weakest binder (-7.0)
    assert "weakest of the 2 binder controls (k2)" in doc["rule"]["text"]


def test_for_a_higher_is_better_engine_the_weakest_binder_is_the_lowest():
    t = table({"a": "control_binder", "b": "control_binder", "x": None}, {"a": 8.0, "b": 6.0, "x": 7.0}, controls=["a", "b"],
              engine="dynamicbind")
    doc = summary(t)
    assert doc["direction"] == "higher_better" and doc["control"]["ligand"] == "b" and doc["hit_names"] == ["x"]


def test_a_control_the_caller_names_is_used_as_given_whatever_its_role():
    t = table(FLAGGED, SCORES, controls=["k1", "k2", "n1", "n2"])
    doc = summary(t, control="n1")
    assert doc["control"]["ligand"] == "n1" and doc["control"]["kind"] == "nonbinder" and doc["control"]["chosen_by"] == "chosen"
    assert summary(t, control="nobody")["control"] is None


def test_the_roles_a_run_was_started_with_win_over_the_sets_current_ones():
    t = table({"x": "control_binder", "y": None}, {"x": -8.0, "y": -7.0}, controls=["x"], frozen={"x": "control_nonbinder"})
    assert t.rows[0]["control"] == "nonbinder" and t.rows[0]["role"] == "control_nonbinder"
    t = table({"x": None, "y": None}, {"x": -8.0, "y": -7.0}, controls=["x"], frozen={"x": "control_binder"})
    assert {r["ligand"]: r["control"] for r in t.rows} == {"x": "binder", "y": None}


def test_a_listed_name_with_no_role_kept_is_a_binder_as_the_list_meant_before_roles():
    assert {r["ligand"]: r["control"] for r in table({}, {"c": -7.0, "d": -6.0}, controls=["c"]).rows} == {"c": "binder", "d": None}
    assert control_kind(None, listed=True) == "binder" and control_kind(None) is None
    assert control_kind("control_nonbinder", listed=True) == "nonbinder"
    assert control_kind("non_binder") == "nonbinder" and control_kind("nonsense") is None


def test_enrichment_counts_only_binders_as_actives():
    doc = summary(table(FLAGGED, SCORES, controls=["k1", "k2", "n1", "n2"]))
    assert doc["enrichment"]["n_actives"] == 2


def test_the_score_landscape_marks_the_same_control_the_hit_rule_uses():
    t = table(FLAGGED, SCORES, controls=["k1", "k2", "n1", "n2"])
    assert aggregates(t)["distribution"]["gnina"]["control"] == -7.0           # k2, the weakest binder
    row, how = reference_control(t, "lower_better")
    assert row["ligand"] == "k2" and how == "weakest_binder"


def test_binders_without_a_score_leave_the_rule_to_fall_back_instead_of_guessing():
    run = {"id": "r1", "status": "done", "meta": {}, "config": {"engines": ["gnina"], "controls": ["k1", "k2"]}}
    results = [{"ligand": "k1", "engine": "gnina", "status": "failed", "score": None},
               {"ligand": "k2", "engine": "gnina", "status": "failed", "score": None},
               {"ligand": "c", "engine": "gnina", "status": "done", "score": -7.0}]
    doc = summary(ResultsTable(run, results, (), {}))
    assert doc["control"]["chosen_by"] == "unscored" and doc["rule"]["kind"] == "top_fraction"


@pytest.mark.parametrize("role", ["control_binder", "control_nonbinder"])
def test_the_report_names_the_kind_of_control(role):
    from ligandry.report import _control_tag

    tag = _control_tag(control_kind(role))
    assert ("non-binder" in tag) == (role == "control_nonbinder") and "control" in tag
    assert _control_tag(None) == ""
