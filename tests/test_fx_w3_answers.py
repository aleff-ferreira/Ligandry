"""The answer to a Decision reaches every molecule the Decision is about (P1 of the third wave; N058 and N041 are in the second half of this file).

A Decision names at most 50 molecules for display (`Decision.ligands`), but the person's answer is about all of them: with 60 molecules over an engine's
limit and "skip them for the engine" answered, the ledger, the run's skip list and the run itself used to deal with 50 and let the other 10 reach the
engine against the answer. The fixtures and the stand-in engines are those of tests/test_plan.py.
"""

import pytest

from ligandry.api import runs as runs_api
from ligandry.plan import decisions as D
from ligandry.plan.models import Affects, AnsweredBy, Decision
from ligandry.plan.plan import _apply_cells, _Row
from test_plan import TEST_LIMIT, client, draft_doc, home, plan_of, supplied, wait_done  # noqa: F401  (home and client are fixtures)

OVER = TEST_LIMIT["max_torsions"] + 5                    # free bonds of a molecule the stand-in engine cannot take
SMALL = ("small_a", "small_b")


def counts(n_over):
    return {**{f"big{i:03d}": OVER for i in range(n_over)}, **{name: 3 for name in SMALL}}


def ledger(client, plan):
    out, cursor = [], None
    while True:
        page = client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"limit": 1000, **({"cursor": cursor} if cursor else {})}).json()
        out += page["rows"]
        cursor = page.get("next_cursor")
        if not cursor:
            return {row["name"]: row for row in out}


def planned(client, tmp_path, n_over, answer):
    doc = draft_doc(tmp_path, supplied(tmp_path / f"n{n_over}", counts(n_over)), decisions={"supplied_pdbqt": {"option": "dock_as_is"},
                                                                                         "over_limit:fakepdbqt": {"option": answer}})
    return plan_of(client, doc)


# ---- the Decision keeps its short list for display and knows every molecule it is about ----------------------------------------------------
def test_the_decision_shows_fifty_names_and_carries_the_count_of_all_of_them():
    names = [f"m{i:03d}" for i in range(60)]
    decision = D.over_limit("fakepdbqt", "Fake", names, "free bonds", 40, 45, "2026-12-05T00:00:00+00:00", "probe")
    assert len(decision.ligands) == D.MAX_NAMES == 50 and decision.affects.ligands == 60 and decision.affects.ligand_names is None
    assert decision.affected == names                                           # the answer is applied to this list, never to the display list
    assert "affected" not in decision.model_dump()                              # it is not published, and not stored with the plan


def test_a_decision_read_back_from_a_stored_plan_still_applies_to_the_names_it_lists():
    decision = Decision(id="over_limit:e", kind="over_limit", question="?", options=[], affects=Affects(ligands=2, engines=["e"]), ligands=["a", "b"])
    decision.answered_by = AnsweredBy(option="skip_engine")
    rows = [_Row("a", "supplied", cells={"e": ("needs_you", "x")}), _Row("c", "supplied", cells={"e": ("needs_you", "x")})]
    _apply_cells(rows, [decision], {"e": "E"})
    assert rows[0].cells["e"][0] == "skipped" and rows[1].cells["e"][0] == "needs_you"


@pytest.mark.parametrize("made, option, expected", [
    (lambda names: D.engine_cannot_honour_internal("e", "E", names), "skip_engine", "skipped"),
    (lambda names: D.engine_cannot_honour_rings("e", "E", names), "skip_engine", "skipped"),
    (lambda names: D.supplied_pdbqt(names, 0, 0, None), "re_prepare", "pending"),
])
def test_every_decision_that_lists_names_applies_its_answer_to_all_of_them(made, option, expected):
    names = [f"m{i:03d}" for i in range(60)]
    decision = made(names)
    assert len(decision.ligands) == 50 and decision.affected == names
    decision.answered_by = AnsweredBy(option=option)
    rows = [_Row(name, "supplied", cells={"e": ("needs_you", "waiting")}) for name in names]
    _apply_cells(rows, [decision], {"e": "E"})
    assert {row.cells["e"][0] for row in rows} == {expected}


# ---- the Plan: every molecule over the limit is skipped, at, below and above the display limit ------------------------------------------
@pytest.mark.parametrize("n_over", [49, 50, 51, 60])
def test_skip_for_the_engine_skips_every_molecule_over_the_limit(client, tmp_path, n_over):
    plan = planned(client, tmp_path, n_over, "skip_engine")
    assert plan["can_start"], plan["start_label"]
    decision = next(d for d in plan["decisions"] if d["kind"] == "over_limit")
    assert decision["affects"]["ligands"] == n_over and len(decision["ligands"]) == min(n_over, 50)
    rows = ledger(client, plan)
    status = {name: row["engines"]["fakepdbqt"]["status"] for name, row in rows.items()}
    assert {name for name, s in status.items() if s == "skipped"} == {f"big{i:03d}" for i in range(n_over)}
    assert all(status[name] != "skipped" for name in SMALL)
    assert plan["engines"][0]["counts"]["skipped"] == n_over
    assert plan["start_label"].endswith(f"({n_over} will be skipped for Fake PDBQT engine)")


@pytest.mark.parametrize("n_over", [50, 51, 60])
def test_skip_everywhere_and_fail_visibly_reach_every_molecule_too(client, tmp_path, n_over):
    plan = planned(client, tmp_path, n_over, "skip_all")
    assert sum(1 for row in ledger(client, plan).values() if row["engines"]["fakepdbqt"]["status"] == "skipped") == n_over
    plan = planned(client, tmp_path, n_over, "fail_visibly")
    rows = ledger(client, plan)
    assert {name for name, row in rows.items() if row["engines"]["fakepdbqt"]["text"].startswith("will fail")} == {f"big{i:03d}" for i in range(n_over)}


# ---- the run: the molecules the answer is about never reach the engine --------------------------------------------------------------------
def test_a_run_started_from_sixty_skipped_molecules_skips_all_sixty(client, tmp_path):
    plan = planned(client, tmp_path, 60, "skip_engine")
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    rid = started.json()["id"]
    config = runs_api.store().get_run(rid)["config"]
    assert sorted(config["engines"][0]["skip"]) == [f"big{i:03d}" for i in range(60)]          # the skip list the run was launched with
    run = wait_done(client, rid)
    assert run["status"] == "done" and run["counts"] == {"done": 2, "failed": 0, "skipped": 60}
    docked = {row["ligand"] for row in runs_api.store().results(rid) if row["status"] == "done"}
    assert docked == set(SMALL)                                                                 # none of the sixty was handed to the engine


def test_at_the_display_limit_the_run_is_the_same(client, tmp_path):
    for n_over in (50, 51):
        plan = planned(client, tmp_path, n_over, "skip_engine")
        started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
        assert started.status_code == 201, started.text
        run = wait_done(client, started.json()["id"])
        assert run["counts"] == {"done": 2, "failed": 0, "skipped": n_over}


# ---- N058, N041: a receptor Decision is the receptor's own, and a hetero group is answered by the draft's change -------------------------------------
from ligandry.plan.models import Draft                                        # noqa: E402
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan          # noqa: E402
from test_plan import FakePdbqt                                                 # noqa: E402


def receptor_decision(group="ZN", answer=None):
    """The target's own Decision as `ligandry.targets` writes it: its option patches are rooted at the receptor's choices."""
    return {"id": f"hetero_group:{group}", "kind": "hetero_group", "question": f"{group} x1 found. Keep it as part of the protein?", "required": True,
            "options": [{"id": "keep", "label": "Keep as part of the protein", "consequence": "Part of the receptor.",
                         "patch": [{"op": "add", "path": f"/hetero/{group}", "value": "keep"}]},
                        {"id": "remove", "label": "Remove", "consequence": "Taken out.", "patch": [{"op": "add", "path": f"/hetero/{group}", "value": "remove"}]}],
            "affects": {"ligands": 0, "engines": ["fakepdbqt"]}, "answered_by": {"option": answer, "at": "2026-12-05T10:00:00Z"} if answer else None}


def plan_with(home, tmp_path, receptor, decisions=None, target=None):
    document = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}, **(decisions or {})})
    if target:
        document["target"] = {**document["target"], **target}
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()}, resolve_receptor=lambda t: receptor)
    return compute_plan(Draft(**document), ctx)[0], document


def stored_target(tmp_path, answer=None, choice=None):
    return ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, id="r1", decisions=[receptor_decision("ZN", answer)],
                        hetero_choices={"ZN": choice} if choice else {})


def ignored(plan):
    return [n for n in plan.notices if n.code == "E_DECISION_ANSWER_IGNORED"]


def test_the_receptors_stored_choice_wins_over_an_answer_left_in_the_draft(home, tmp_path):
    plan, _ = plan_with(home, tmp_path, stored_target(tmp_path, answer="keep", choice="keep"), {"hetero_group:ZN": {"option": "remove"}})
    [d] = [d for d in plan.decisions if d.id == "hetero_group:ZN"]
    assert d.answered_by.option == "keep" and plan.can_start                                  # what the protein is prepared with, not what a stale answer says
    [notice] = ignored(plan)
    assert notice.severity == "heads_up" and notice.id == "E_DECISION_ANSWER_IGNORED:hetero_group:ZN" and "hetero_group:ZN" in notice.title
    assert "'keep'" in notice.cause and "Target step" in notice.cause
    assert not [b for b in plan.blockers if b.code == "E_DECISION_ANSWER"]


def test_an_answer_that_agrees_with_the_receptor_is_not_a_contradiction(home, tmp_path):
    plan, _ = plan_with(home, tmp_path, stored_target(tmp_path, answer="keep", choice="keep"), {"hetero_group:ZN": {"option": "keep"}})
    assert ignored(plan) == [] and [d.answered_by.option for d in plan.decisions if d.id == "hetero_group:ZN"] == ["keep"]


def test_a_decision_the_receptor_has_not_answered_is_not_closed_by_the_draft(home, tmp_path):
    plan, _ = plan_with(home, tmp_path, stored_target(tmp_path), {"hetero_group:ZN": {"option": "remove"}})
    [d] = [d for d in plan.decisions if d.id == "hetero_group:ZN"]
    assert d.answered_by is None and not plan.can_start and plan.start_label == "Start blocked: 1 decision to make"
    [notice] = ignored(plan)
    assert "Target step" in notice.cause and "not answered" in notice.cause
    assert not [b for b in plan.blockers if b.code == "E_DECISION_ANSWER"]                    # a note, not a second blocker next to the open Decision


def test_the_decisions_of_the_draft_itself_are_not_the_receptors(home, tmp_path):
    """A path-based protein has no Decisions of its own: the plan asks about its groups, and the answer is the draft's change (`target.hetero`)."""
    path_based = ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, hetero_groups=[{"id": "ZN", "count": 1, "role": None}])
    plan, document = plan_with(home, tmp_path, path_based)
    [d] = [d for d in plan.decisions if d.id == "hetero_group:ZN"]
    assert d.answered_by is None and d.options[0].patch == [{"op": "add", "path": "/target/hetero/ZN", "value": "keep"}]
    answered, _ = plan_with(home, tmp_path, path_based, target={"hetero": {"ZN": "keep"}})               # the option's own patch: the Decision is gone and the choice applies
    assert not [d for d in answered.decisions if d.id == "hetero_group:ZN"] and answered.can_start and ignored(answered) == []


def test_recording_a_hetero_answer_does_not_close_the_decision_without_the_choice(home, tmp_path):
    """N041: an answer written under `decisions` is not the change its patch names; the Decision stays open and says where the change goes."""
    path_based = ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, hetero_groups=[{"id": "ZN", "count": 1, "role": None}])
    plan, _ = plan_with(home, tmp_path, path_based, {"hetero_group:ZN": {"option": "keep"}})
    [d] = [d for d in plan.decisions if d.id == "hetero_group:ZN"]
    assert d.answered_by is None and not plan.can_start
    [blocker] = [b for b in plan.blockers if b.id == "E_DECISION_ANSWER:hetero_group:ZN"]
    assert "'keep' is not recorded as an answer" in blocker.cause and "the draft names the group" in blocker.cause
    assert "ZN" not in plan.target.hetero_actions.__repr__()                                        # and nothing in the Methods says it was kept
