"""The question about the molecules a sampled audit did not check (F257 of the December 2026 review; the run side is tests/test_fx_w2_remainder_run.py).

A sampled audit leaves most of a big set to the run: whatever turns out to exceed an engine's free-bond limit once the molecules are prepared. The
Review step asks what should happen to those molecules. It used to offer a third answer, "pause the screen and ask me", that nothing in the runner
could carry out (no screen waits for a Decision, no route takes an answer), while the Plan and the sealed Record said "the screen pauses and asks you".
Now the question has two answers, `pause_and_ask` is accepted from nobody, and what an earlier version stored (a draft, a named Policy, a Plan) reads
as "not answered yet" instead of breaking the page that loads it.

Fixtures and fake engines are those of tests/test_plan.py.
"""

import json

import pytest

from ligandry.paths import get_data
from ligandry.plan.store import DraftStore, data_dir
from test_plan import client, draft_doc, home, plan_of, supplied  # noqa: F401  (home and client are fixtures)


def sampled(tmp_path, **extra):
    """12 supplied molecules, a stratified sample of 10 audited: two are left to the run."""
    return draft_doc(tmp_path, supplied(tmp_path, {f"m{i:02d}": 1 for i in range(12)}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                     audit={"mode": "sample", "sample_size": 10, "seed": 7}, **extra)


def remainder_of(plan):
    return next(d for d in plan["decisions"] if d["kind"] == "over_limit_remainder")


# ---- the question has two answers, and a third cannot be given --------------------------------------------------------------------------
def test_the_remainder_question_offers_the_two_answers_the_runner_carries_out(client, tmp_path):
    plan = plan_of(client, sampled(tmp_path))
    remainder = remainder_of(plan)
    assert [o["id"] for o in remainder["options"]] == ["skip_and_list", "fail_visibly"]
    assert "pause" not in json.dumps(remainder).lower()


def test_pause_and_ask_is_refused_wherever_a_new_request_names_it(client, tmp_path):
    draft = client.post("/api/drafts", json={}).json()
    for body in ({"over_limit_remainder": "pause_and_ask"}, {"decisions": {"over_limit_remainder": {"option": "pause_and_ask"}}}):
        r = client.patch(f"/api/drafts/{draft['id']}", json=body, headers={"If-Match": draft["etag"]})
        assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION", (body, r.text)
    r = client.post("/api/drafts", json={"over_limit_remainder": "pause_and_ask"})
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION"
    r = client.post("/api/plan", json={"draft": sampled(tmp_path, over_limit_remainder="pause_and_ask"), "wait": True})
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION"
    r = client.post("/api/settings/policies", json={"name": "Quick look", "class": "over_limit", "answer": "pause_and_ask"})
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION"
    assert client.get(f"/api/drafts/{draft['id']}").json()["over_limit_remainder"] is None        # nothing was stored
    assert client.get("/api/settings/policies").json()["policies"] == []


# ---- what an earlier version stored reads as "not answered yet" ----------------------------------------------------------------------------
OLD_DRAFTS = {
    "the radio and its answer": {"over_limit_remainder": "pause_and_ask",
                                 "decisions": {"over_limit_remainder": {"option": "pause_and_ask", "at": "2026-11-20T10:00:00+00:00"}}},
    "the radio alone": {"over_limit_remainder": "pause_and_ask"},
    "the answer alone": {"decisions": {"over_limit_remainder": {"option": "pause_and_ask"}}},
    "a radio that is still offered beside the retired answer": {"over_limit_remainder": "skip_and_list",
                                                                "decisions": {"over_limit_remainder": {"option": "pause_and_ask"}}},   # the answer is what the Plan read
}


@pytest.mark.parametrize("form", list(OLD_DRAFTS))
def test_a_draft_saved_with_the_removed_answer_loads_and_asks_again(client, tmp_path, form):
    draft = client.post("/api/drafts", json=sampled(tmp_path)).json()
    path = DraftStore(data_dir())._path(draft["id"])
    stored = json.loads(path.read_text())                                         # the file as the earlier version wrote it
    stored["decisions"] = {**stored["decisions"], **OLD_DRAFTS[form].get("decisions", {})}
    stored["over_limit_remainder"] = OLD_DRAFTS[form].get("over_limit_remainder")
    path.write_text(json.dumps(stored))
    assert "pause_and_ask" in path.read_text()

    got = client.get(f"/api/drafts/{draft['id']}")
    assert got.status_code == 200, got.text
    doc = got.json()
    assert doc["over_limit_remainder"] is None and "over_limit_remainder" not in doc["decisions"]
    assert doc["decisions"]["supplied_pdbqt"]["option"] == "dock_as_is"            # the person's other answers stay
    listing = client.get("/api/drafts")
    assert listing.status_code == 200 and draft["id"] in [row["id"] for row in listing.json()["rows"]]

    plan = client.post("/api/plan", json={"draft_id": draft["id"], "wait": True})
    assert plan.status_code == 200, plan.text
    plan = plan.json()
    assert remainder_of(plan)["answered_by"] is None and not plan["can_start"] and plan["audit"]["remaining_policy"] is None
    assert not any(n["code"] == "E_DECISION_ANSWER" for n in plan["blockers"])     # it is asked again, it is not an error
    assert "pause" not in plan["sentence_plain"]

    renamed = client.patch(f"/api/drafts/{draft['id']}", json={"name": "renamed"}, headers={"If-Match": doc["etag"]})
    assert renamed.status_code == 200 and renamed.json()["over_limit_remainder"] is None
    assert "pause_and_ask" not in path.read_text()                                 # the next edit stores it as it is now
    chosen = client.patch(f"/api/drafts/{draft['id']}", json={"over_limit_remainder": "skip_and_list"}, headers={"If-Match": renamed.json()["etag"]})
    assert chosen.status_code == 200 and chosen.json()["decisions"]["over_limit_remainder"]["option"] == "skip_and_list"


def test_a_stored_policy_with_the_removed_answer_is_dropped_when_the_policies_are_read(client, tmp_path):
    """The Policies list is not broken by it, a draft that still lists it is told so and asks again, and the name can be saved again."""
    triage = {"id": "triage", "name": "Triage", "class": "over_limit", "answer": "skip_and_list", "description": "", "created_at": "2026-11-01T00:00:00+00:00"}
    quick = {"id": "quick-look", "name": "Quick look", "class": "over_limit", "answer": "pause_and_ask", "description": "", "created_at": "2026-11-01T00:00:00+00:00"}
    (get_data() / "policies.json").write_text(json.dumps([quick, triage]))
    listed = client.get("/api/settings/policies")
    assert listed.status_code == 200 and [p["id"] for p in listed.json()["policies"]] == ["triage"]

    plan = plan_of(client, sampled(tmp_path, policies=["quick-look"]))
    assert any(n["code"] == "E_POLICY_UNKNOWN" for n in plan["notices"]) and plan["policies_applied"] == []
    assert remainder_of(plan)["answered_by"] is None and not plan["can_start"]

    plan = plan_of(client, sampled(tmp_path, policies=["quick-look", "triage"]))
    assert [a["option"] for a in plan["policies_applied"]] == ["skip_and_list"] and plan["can_start"]

    again = client.post("/api/settings/policies", json={"id": "quick-look", "name": "Quick look", "class": "over_limit", "answer": "fail_visibly"})
    assert again.status_code == 201 and again.json()["answer"] == "fail_visibly"
    assert sorted(p["id"] for p in client.get("/api/settings/policies").json()["policies"]) == ["quick-look", "triage"]


def test_a_plan_stored_with_the_removed_answer_is_not_started(client, tmp_path):
    """A Plan made before holds the sentence "the screen pauses and asks you"; sealed into a Record it would state a handling nothing performs."""
    plan = plan_of(client, sampled(tmp_path, over_limit_remainder="fail_visibly"))
    path = get_data() / "plans" / plan["plan_id"] / "plan.json"
    doc = json.loads(path.read_text())
    remainder_of(doc)["answered_by"]["option"] = "pause_and_ask"
    doc["audit"]["remaining_policy"] = "pause_and_ask"
    path.write_text(json.dumps(doc))
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 409 and started.json()["code"] == "PLAN_STALE", started.text


# ---- the Plan says what a Policy chose, and the sentence says only what the run does ------------------------------------------------------
def test_the_plan_names_the_answer_a_policy_gave_and_words_it_as_the_run_carries_it_out(client, tmp_path):
    client.post("/api/settings/policies", json={"name": "Triage", "class": "over_limit", "answer": "skip_and_list"})
    plan = plan_of(client, sampled(tmp_path, policies=["triage"]))
    assert plan["can_start"] and plan["audit"]["remaining_policy"] == "skip_and_list"      # it was null: the run never saw the Policy's answer
    for option, words in (("skip_and_list", "skipped and listed for the engine whose limit they exceed"),
                          ("fail_visibly", "failed visibly, with the engine's own refusal")):
        plan = plan_of(client, sampled(tmp_path, over_limit_remainder=option))
        assert f"Molecules found over an engine's free-bond limit while preparing: {words}." in plan["sentence_plain"]
        assert "pause" not in plan["sentence_plain"].lower()
