"""Drafts and what they store (cluster B4 of the December 2026 review): the remainder policy that lives twice in a draft, and the
numbers a draft may hold."""

import json

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.plan.models import Draft
from ligandry.plan.store import DraftStore, data_dir


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    return make_client(app)


def patched(client, draft, body, status=200):
    r = client.patch(f"/api/drafts/{draft['id']}", json=body, headers={"If-Match": draft["etag"]})
    assert r.status_code == status, r.text
    return r.json()


# ---- F059: the over-limit remainder is kept as a field and as an answer, and a second change was ignored --------------------------
def test_the_remainder_radio_can_be_changed_again_and_cleared(client):
    draft = client.post("/api/drafts", json={}).json()
    draft = patched(client, draft, {"over_limit_remainder": "skip_and_list"})
    assert draft["over_limit_remainder"] == "skip_and_list" and draft["decisions"]["over_limit_remainder"]["option"] == "skip_and_list"
    draft = patched(client, draft, {"over_limit_remainder": "fail_visibly"})                   # the second choice used to lose to the first
    assert draft["over_limit_remainder"] == "fail_visibly" and draft["decisions"]["over_limit_remainder"]["option"] == "fail_visibly"
    draft = patched(client, draft, {"over_limit_remainder": "pause_and_ask"})
    assert draft["over_limit_remainder"] == "pause_and_ask" and draft["decisions"]["over_limit_remainder"]["option"] == "pause_and_ask"
    draft = patched(client, draft, {"over_limit_remainder": None})                              # null used to bring the old answer back
    assert draft["over_limit_remainder"] is None and "over_limit_remainder" not in draft["decisions"]
    stored, _ = DraftStore(data_dir()).get(draft["id"])
    assert stored["over_limit_remainder"] is None and "over_limit_remainder" not in stored["decisions"]


def test_an_answer_written_under_decisions_moves_the_radio_and_clears_with_it(client):
    draft = client.post("/api/drafts", json={"over_limit_remainder": "skip_and_list"}).json()
    draft = patched(client, draft, {"decisions": {"over_limit_remainder": {"option": "fail_visibly", "reason": None, "at": "2026-12-05T10:00:00+00:00"}}})
    assert draft["over_limit_remainder"] == "fail_visibly" and draft["decisions"]["over_limit_remainder"]["option"] == "fail_visibly"
    assert draft["decisions"]["over_limit_remainder"]["at"] == "2026-12-05T10:00:00+00:00"       # the answer keeps what it came with
    draft = patched(client, draft, {"decisions": {"over_limit_remainder": None}})
    assert draft["over_limit_remainder"] is None and "over_limit_remainder" not in draft["decisions"]


def test_changing_the_remainder_leaves_the_other_answers_alone(client):
    draft = client.post("/api/drafts", json={"decisions": {"supplied_pdbqt": {"option": "dock_as_is"}}, "over_limit_remainder": "skip_and_list"}).json()
    draft = patched(client, draft, {"over_limit_remainder": "fail_visibly"})
    assert draft["decisions"]["supplied_pdbqt"] == {"option": "dock_as_is", "at": None, "reason": None}
    draft = patched(client, draft, {"name": "renamed"})                                         # an unrelated edit changes neither twin
    assert draft["over_limit_remainder"] == "fail_visibly" and draft["decisions"]["over_limit_remainder"]["option"] == "fail_visibly"


def test_a_stored_draft_that_already_disagrees_with_itself_reads_as_the_plan_does():
    """Drafts saved before the fix can hold the radio's newer value beside the answer's older one: the Plan, the gate and the Record read the
    answer, so the draft says the same instead of showing a choice the screen does not follow."""
    draft = Draft(over_limit_remainder="fail_visibly", decisions={"over_limit_remainder": {"option": "skip_and_list"}})
    assert draft.over_limit_remainder == "skip_and_list" and draft.decisions["over_limit_remainder"].option == "skip_and_list"
    agreed = Draft(over_limit_remainder="fail_visibly", decisions={"over_limit_remainder": {"option": "fail_visibly", "reason": "why"}})
    assert agreed.decisions["over_limit_remainder"].reason == "why"                             # nothing to reconcile, nothing rewritten


def test_a_stored_draft_that_disagrees_with_itself_is_repaired_by_its_next_edit(client):
    draft = client.post("/api/drafts", json={}).json()
    path = DraftStore(data_dir())._path(draft["id"])
    stored = json.loads(path.read_text())
    stored.update(over_limit_remainder="fail_visibly", decisions={"over_limit_remainder": {"option": "skip_and_list"}})
    path.write_text(json.dumps(stored))
    current = client.get(f"/api/drafts/{draft['id']}").json()
    assert current["over_limit_remainder"] == "skip_and_list"
    current = patched(client, current, {"name": "x"})
    assert current["over_limit_remainder"] == "skip_and_list" and current["decisions"]["over_limit_remainder"]["option"] == "skip_and_list"
