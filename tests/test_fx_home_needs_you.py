"""F060: a draft's open Decisions reach the top-bar pill, the drafts list and Home (rule 5).

Nothing wrote a stored draft's `needs_you` (read-only in the drafts API), and `machine.open_decisions()` counted items with a
`question` inside `draft['decisions']`, a document drafts never hold: a draft stores only the person's answers
(`{decision id: {option, at}}`); the Decisions themselves belong to the Plan computed for the draft. So every "needs you"
counter was always 0 and Home's rule 5, the card that pulls a person back to a half-finished screen, could never fire.
The count is now the open required Decisions of the Plan last computed for the draft.
"""

import json

from test_plan import FakePdbqt, client, draft_doc, home, supplied, wait_done  # noqa: F401  (home and client are fixtures)

from ligandry.api import machine
from ligandry.paths import get_data
from ligandry.plan import store as plan_store
from ligandry.plan.store import DraftStore


def make_plan(plan_id, decisions):
    folder = get_data() / "plans" / plan_id
    folder.mkdir(parents=True)
    (folder / "plan.json").write_text(json.dumps({"plan_id": plan_id, "decisions": decisions}))


def decision(id_, required=True, answered=False):
    return {"id": id_, "kind": "supplied_pdbqt", "question": "?", "required": required, "options": [],
            "answered_by": {"option": "dock_as_is", "at": "2026-12-05T12:00:00Z"} if answered else None}


def make_draft(plan_id=None, **doc):
    stored = {"name": "d", "status": "draft", **doc}
    if plan_id:
        stored["plan"] = {"plan_id": plan_id, "plan_hash": "h" * 64, "at": "2026-12-05T12:00:00+00:00"}
    return DraftStore(get_data()).create(stored)[0]


# ---- what counts -----------------------------------------------------------------------------------------------------------------------
def test_only_open_required_decisions_of_the_last_plan_count(home):
    make_plan("aaaaaaaaaaaa", [decision("a"), decision("b", answered=True), decision("c", required=False), decision("d")])
    assert plan_store.open_decision_count(make_draft("aaaaaaaaaaaa"), get_data()) == 2


def test_a_draft_with_no_plan_a_missing_plan_or_a_damaged_one_counts_nothing(home):
    assert plan_store.open_decision_count(make_draft(), get_data()) == 0
    assert plan_store.open_decision_count(make_draft("bbbbbbbbbbbb"), get_data()) == 0
    make_plan("cccccccccccc", [decision("a")])
    (get_data() / "plans" / "cccccccccccc" / "plan.json").write_text("{not json")
    assert plan_store.open_decision_count(make_draft("cccccccccccc"), get_data()) == 0


def test_a_draft_that_started_its_screen_needs_nothing_more(home):
    make_plan("dddddddddddd", [decision("a")])
    assert plan_store.open_decision_count(make_draft("dddddddddddd", status="started"), get_data()) == 0


def test_the_strip_sums_the_drafts_that_are_still_being_made(home):
    make_plan("eeeeeeeeeeee", [decision("a"), decision("b")])
    make_plan("ffffffffffff", [decision("c")])
    make_draft("eeeeeeeeeeee")
    make_draft("ffffffffffff")
    make_draft("ffffffffffff", status="started")
    make_draft()
    assert machine.open_decisions() == 3


def test_a_damaged_draft_file_does_not_hide_the_others(home):
    make_plan("eeeeeeeeeeee", [decision("a")])
    make_draft("eeeeeeeeeeee")
    (get_data() / "drafts" / "0123456789ab.json").write_text("{torn")
    assert machine.open_decisions() == 1
    assert [d["needs_you"] for d in machine.open_drafts()] == [1]


# ---- the pages: one draft with one open Decision ---------------------------------------------------------------------------------------
def planned_draft(client, tmp_path):
    draft = client.post("/api/drafts", json=draft_doc(tmp_path, supplied(tmp_path, {"a": 1}))).json()
    plan = client.post("/api/plan", json={"draft_id": draft["id"], "wait": True}).json()
    return draft["id"], plan


def test_an_open_decision_reaches_the_draft_the_pill_and_home_and_leaves_when_it_is_answered(client, tmp_path):
    draft_id, plan = planned_draft(client, tmp_path)
    assert [d["kind"] for d in plan["decisions"] if not d["answered_by"]] == ["supplied_pdbqt"] and plan["can_start"] is False
    assert client.get(f"/api/drafts/{draft_id}").json()["needs_you"] == 1
    assert [r["needs_you"] for r in client.get("/api/drafts").json()["rows"]] == [1]
    assert client.get("/api/status").json()["needs_you"] == 1
    page = client.get("/api/home").json()
    assert [d["needs_you"] for d in page["drafts"]] == [1] and page["rule_id"] == 5
    assert page["card"]["title"].endswith("needs 1 decision before it can start") and page["card"]["values"] == {"n": 1}

    etag = client.get(f"/api/drafts/{draft_id}").headers["ETag"]
    answered = client.patch(f"/api/drafts/{draft_id}", json={"decisions": {"supplied_pdbqt": {"option": "dock_as_is"}}}, headers={"If-Match": etag})
    assert answered.status_code == 200, answered.text
    assert client.post("/api/plan", json={"draft_id": draft_id, "wait": True}).json()["can_start"] is True      # the screen re-plans on every edit
    assert client.get(f"/api/drafts/{draft_id}").json()["needs_you"] == 0
    assert client.get("/api/status").json()["needs_you"] == 0
    page = client.get("/api/home").json()
    assert [d["needs_you"] for d in page["drafts"]] == [0] and page["rule_id"] != 5


def test_starting_the_screen_takes_the_draft_out_of_the_count(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 1}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    draft_id = client.post("/api/drafts", json=doc).json()["id"]
    plan = client.post("/api/plan", json={"draft_id": draft_id, "wait": True}).json()
    assert plan["can_start"] and client.get("/api/status").json()["needs_you"] == 0
    run = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert run.status_code == 201, run.text
    wait_done(client, run.json()["id"])
    assert client.get(f"/api/drafts/{draft_id}").json()["status"] == "started"
    assert client.get("/api/status").json()["needs_you"] == 0 and client.get("/api/home").json()["drafts"] == []
