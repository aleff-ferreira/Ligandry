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
    draft = patched(client, draft, {"over_limit_remainder": "skip_and_list"})                  # and a third time, back to the first
    assert draft["over_limit_remainder"] == "skip_and_list" and draft["decisions"]["over_limit_remainder"]["option"] == "skip_and_list"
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


# ---- F296: NaN and Infinity are not numbers of a draft ------------------------------------------------------------------------------
NAN_BOX = '{"name": "nan", "pocket": {"box": {"center": [NaN, 0, Infinity], "size": [20, 20, 20]}}}'


def raw(client, method, url, text, **headers):
    return client.request(method, url, content=text, headers={"content-type": "application/json", **headers})


def test_a_draft_with_nan_or_infinity_is_refused_and_nothing_is_stored(client):
    r = raw(client, "POST", "/api/drafts", NAN_BOX)                                                    # Python's reader accepts these words; JSON has none
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION" and "pocket.box.center.0" in r.json()["cause"] and "(and 1 more)" in r.json()["cause"]
    assert [f["loc"] for f in r.json()["fields"]] == [["pocket", "box", "center", 0], ["pocket", "box", "center", 2]]
    assert client.get("/api/drafts").json()["total"] == 0 and not list((data_dir() / "drafts").glob("*.json")) if (data_dir() / "drafts").is_dir() else True
    draft = client.post("/api/drafts", json={"name": "fine", "pocket": {"box": {"center": [1, 2, 3], "size": [20, 20, 20]}}}).json()
    for text in ('{"engines": [{"id": "autodock-gpu", "timeout_s": Infinity}]}', '{"consensus": {"weights": [0.5, NaN]}}',
                 '{"engines": [{"id": "autodock-gpu", "params": {"nrun": NaN}}]}', '{"pocket": {"box": {"center": [-Infinity, 0, 0], "size": [20, 20, 20]}}}'):
        r = raw(client, "PATCH", f"/api/drafts/{draft['id']}", text, **{"If-Match": draft["etag"]})
        assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION", text
        assert r.json()["fields"][0]["type"] == "finite_number"
    stored = (data_dir() / "drafts" / f"{draft['id']}.json").read_text()
    assert "NaN" not in stored and "Infinity" not in stored and json.loads(stored)["pocket"]["box"]["center"] == [1, 2, 3]       # the draft is as it was
    assert client.get(f"/api/drafts/{draft['id']}").json()["etag"] == draft["etag"]
    r = raw(client, "PUT", f"/api/drafts/{draft['id']}", NAN_BOX, **{"If-Match": draft["etag"]})
    assert r.status_code == 422


def test_an_inline_draft_with_a_non_finite_number_is_refused_by_the_plan_too(client):
    r = raw(client, "POST", "/api/plan", '{"draft": {"pocket": {"box": {"center": [NaN, 0, 0], "size": [20, 20, 20]}}}}')
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION" and "pocket.box.center.0" in r.json()["cause"]
    ok = client.post("/api/plan", json={"draft": {"pocket": {"box": {"center": [1, 0, 0], "size": [20, 20, 20]}}}, "preview": True})
    assert ok.status_code == 200                                                                       # finite numbers are untouched


def test_the_store_never_writes_a_file_that_strict_json_cannot_read(client):
    store = DraftStore(data_dir())
    with pytest.raises(ValueError):
        store.create({"name": "x", "pocket": {"box": {"center": [float("nan"), 0, 0], "size": [1, 1, 1]}}})
    doc, _ = store.create({"name": "y", "pocket": {"box": {"center": [0, 0, 0], "size": [1, 1, 1]}}})
    with pytest.raises(ValueError):
        store.replace(doc["id"], {**doc, "name": "z", "consensus": {"w": float("inf")}}, None)
    assert json.loads((data_dir() / "drafts" / f"{doc['id']}.json").read_text(), parse_constant=lambda word: pytest.fail(word))["name"] == "y"


def test_a_draft_stored_with_nan_before_is_still_listed_and_read_and_is_repaired_by_a_good_box(client):
    draft = client.post("/api/drafts", json={"name": "old", "pocket": {"box": {"center": [1, 2, 3], "size": [20, 20, 20]}}}).json()
    path = data_dir() / "drafts" / f"{draft['id']}.json"
    stored = json.loads(path.read_text())
    stored["pocket"]["box"]["center"] = [float("nan"), 2.0, float("inf")]
    path.write_text(json.dumps(stored))                                                                # what the old writer left on disk: the words NaN and Infinity
    assert "NaN" in path.read_text() and "Infinity" in path.read_text()
    assert client.get("/api/drafts").json()["total"] == 1                                              # the list and the draft still read (as null)
    current = client.get(f"/api/drafts/{draft['id']}")
    assert current.status_code == 200 and current.json()["pocket"]["box"]["center"] == [None, 2.0, None]
    r = client.patch(f"/api/drafts/{draft['id']}", json={"name": "renamed"}, headers={"If-Match": current.headers["etag"]})
    assert r.status_code == 422 and "pocket.box.center.0" in r.json()["cause"]                         # an edit that leaves the bad numbers in is refused, naming them
    r = client.patch(f"/api/drafts/{draft['id']}", json={"pocket": {"box": {"center": [1, 2, 3]}}}, headers={"If-Match": current.headers["etag"]})
    assert r.status_code == 200 and r.json()["pocket"]["box"]["center"] == [1.0, 2.0, 3.0]
