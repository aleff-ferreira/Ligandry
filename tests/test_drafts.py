"""Drafts: ETag and merge patch, the read-only started draft, the acknowledgement rule (API_CONTRACT 7.1; UX_SPEC 2.8)."""

import time

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.plan.models import RIGID_ACK_TEXT_VERSION
from ligandry.plan.store import DraftStore, data_dir, merge_patch


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    return make_client(app)


def test_create_read_patch_with_etag(client):
    r = client.post("/api/drafts", json={})
    assert r.status_code == 201 and r.headers["etag"].startswith('"')
    draft = r.json()
    assert draft["name"] == "Untitled screen" and draft["status"] == "draft" and draft["etag"] == r.headers["etag"] and len(draft["draft_hash"]) == 64
    assert draft["flexibility"]["mode"] == "flexible" and draft["flexibility"]["amides"] == "frozen"    # Meeko 0.8.0 defaults, visible
    did, etag = draft["id"], draft["etag"]
    r = client.get(f"/api/drafts/{did}")
    assert r.status_code == 200 and r.headers["etag"] == etag
    r = client.patch(f"/api/drafts/{did}", json={"name": "my screen", "pocket": {"box": {"center": [1, 2, 3], "size": [10, 10, 10]}}}, headers={"If-Match": etag})
    assert r.status_code == 200 and r.json()["name"] == "my screen" and r.json()["pocket"]["box"]["size"] == [10, 10, 10]
    assert r.json()["version"] == 2 and r.json()["etag"] != etag and r.headers["etag"] == r.json()["etag"]
    etag2 = r.json()["etag"]
    r = client.patch(f"/api/drafts/{did}", json={"name": "late"}, headers={"If-Match": etag})
    assert r.status_code == 412 and r.json()["error"]["code"] == "E_PRECONDITION" and r.json()["current"]["name"] == "my screen"
    r = client.patch(f"/api/drafts/{did}", json={"name": "late"})
    assert r.status_code == 412 and r.json()["current"]["etag"] == etag2                        # If-Match is required
    r = client.patch(f"/api/drafts/{did}", json={"pocket": {"box": None}}, headers={"If-Match": etag2})
    assert r.status_code == 200 and r.json()["pocket"]["box"] is None                         # RFC 7396: null deletes
    r = client.patch(f"/api/drafts/{did}", json={"bogus": 1}, headers={"If-Match": r.json()["etag"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "E_VALIDATION"
    r = client.get("/api/drafts/000000000000")
    assert r.status_code == 404 and r.json()["error"]["code"] == "E_NOT_FOUND"



def test_save_during_background_review_and_discard_obsolete_plan(client):
    before = client.post("/api/drafts", json={"name": "first"})
    draft_id = before.json()["id"]
    etag = before.headers["etag"]
    drafts = DraftStore(data_dir())
    drafts.set_plan_link(draft_id, "aaaa", "old", expected_etag=etag)
    assert client.get(f"/api/drafts/{draft_id}").headers["etag"] == etag
    updated = client.patch(f"/api/drafts/{draft_id}", json={"name": "next"}, headers={"If-Match": etag})
    assert updated.status_code == 200 and updated.json()["name"] == "next"
    drafts.set_plan_link(draft_id, "bbbb", "stale", expected_etag=etag)
    assert (client.get(f"/api/drafts/{draft_id}").json().get("plan") or {}).get("plan_id") != "bbbb"


def test_existing_duplicate_documents_can_still_be_edited(client):
    drafts = DraftStore(data_dir())
    draft, etag = drafts.create({"name": "old", "from_run": "legacy", "changes": [], "seeds_of_origin": {}})
    saved = client.patch(f"/api/drafts/{draft['id']}", json={"name": "new"}, headers={"If-Match": etag})
    assert saved.status_code == 200 and saved.json()["name"] == "new"

def test_rigid_needs_the_acknowledgement_record(client):
    r = client.post("/api/drafts", json={"flexibility": {"mode": "rigid"}})
    assert r.status_code == 422 and r.json()["error"]["code"] == "RIGID_ACK_REQUIRED"
    ack = {"ack": "user", "at": "2026-10-25T12:00:00+00:00", "molecules": 3, "text_version": RIGID_ACK_TEXT_VERSION, "reason": "fragments"}
    r = client.post("/api/drafts", json={"flexibility": {"mode": "rigid"}, "acks": [ack]})
    assert r.status_code == 201 and r.json()["flexibility"]["ack"]["reason"] == "fragments" and r.json()["acks"] == [ack]
    r = client.post("/api/drafts", json={"flexibility": {"ligands": {"x": {"mode": "rigid"}}}})
    assert r.status_code == 422 and r.json()["error"]["code"] == "RIGID_ACK_REQUIRED"
    r = client.post("/api/drafts", json={"flexibility": {"mode": "rigid"}, "acks": [{**ack, "text_version": "0"}]})
    assert r.status_code == 422                                                                  # an older wording is not an acknowledgement


def test_list_put_delete_and_the_started_draft_is_read_only(client):
    a = client.post("/api/drafts", json={"name": "a"}).json()
    time.sleep(0.05)               # the list is newest first by file time: two files written inside one clock tick (about 4 ms) are not ordered
    b = client.post("/api/drafts", json={"name": "b"}).json()
    page = client.get("/api/drafts").json()
    assert [d["name"] for d in page["rows"]] == ["b", "a"] and page["total"] == 2 and page["next_cursor"] is None
    page = client.get("/api/drafts", params={"limit": 1}).json()
    assert len(page["rows"]) == 1 and page["next_cursor"]
    assert [d["name"] for d in client.get("/api/drafts", params={"cursor": page["next_cursor"], "limit": 1}).json()["rows"]] == ["a"]
    r = client.put(f"/api/drafts/{a['id']}", json={"name": "a2", "engines": [{"id": "autodock-gpu", "preset": "fast_triage"}]}, headers={"If-Match": a["etag"]})
    assert r.status_code == 200 and r.json()["engines"][0]["preset"] == "fast_triage" and r.json()["name"] == "a2"
    DraftStore(data_dir()).mark_started(b["id"], "run123")
    r = client.get(f"/api/drafts/{b['id']}")
    assert r.json()["status"] == "started" and r.json()["run_id"] == "run123"
    r = client.patch(f"/api/drafts/{b['id']}", json={"name": "x"}, headers={"If-Match": r.headers["etag"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "STARTED"
    assert client.delete(f"/api/drafts/{b['id']}").status_code == 409
    assert client.get("/api/drafts", params={"status": "started"}).json()["total"] == 1
    assert client.delete(f"/api/drafts/{a['id']}").json() == {"ok": True}
    assert client.get(f"/api/drafts/{a['id']}").status_code == 404


def test_merge_patch_semantics():
    assert merge_patch({"a": {"b": 1, "c": 2}, "d": [1]}, {"a": {"b": None, "e": 3}, "d": [2]}) == {"a": {"c": 2, "e": 3}, "d": [2]}
    assert merge_patch({"a": 1}, {"a": {"x": 1}}) == {"a": {"x": 1}}
