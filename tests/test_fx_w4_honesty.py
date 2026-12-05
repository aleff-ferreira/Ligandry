"""Backend halves of the honesty items of the fourth wave (H1 to H4): the interface says only what is true.

H1: Settings controls whose backend is not in this version are disabled with their reason (UX_SPEC 0.6, 7.4). The server knows which
    (`settings.NOT_APPLIED`, kept true by tests/test_fx_b9_settings.py) and says so in the settings document, in words for the person.
H2: the Reset snoozed notices button of Settings, Advanced has a route behind it (`DELETE /api/home/attention/snoozes`).
H3: the notices bell lists what the badge counts (`GET /api/home/attention`: every notice that is not snoozed).
"""

import json
from datetime import datetime, timedelta, timezone

import pytest
from documented import documented
from fastapi.testclient import TestClient
from test_fx_home_readiness import adopt_as_installed, client, health, records, scratch, selftest  # noqa: F401  (fixtures)

from ligandry import settings as store
from ligandry.api import home as homedoc
from ligandry.api.app import app
from ligandry.messages import load
from ligandry.paths import get_data

BASE = "http://127.0.0.1:8000"


# ---- H1: the settings document says which settings nothing reads ---------------------------------------------------------------
def test_the_settings_document_lists_every_setting_that_nothing_reads_with_words_for_the_person(client):
    r = client.get("/api/settings")
    assert r.status_code == 200
    documented(r, "get", "/api/settings")
    not_applied = r.json()["not_applied"]
    assert set(not_applied) == set(store.NOT_APPLIED), "the page disables exactly the settings the server says nothing reads"
    for leaf, words in not_applied.items():
        assert words.endswith(".") and "\n" not in words and len(words) <= 140, f"{leaf}: one short plain sentence, got {words!r}"
        assert words != store.NOT_APPLIED[leaf], f"{leaf}: the developer's reason is not what the person reads"


def test_the_words_come_from_the_catalogue_by_the_leaf_with_underscores_for_dots(client):
    cat = load()
    for leaf, words in client.get("/api/settings").json()["not_applied"].items():
        message_id = "ui.settings.not_applied." + leaf.replace(".", "_")
        assert cat.has(message_id) and cat.text(message_id) == words, message_id
    assert {leaf.replace(".", "_") for leaf in store.NOT_APPLIED} == {
        i.split("ui.settings.not_applied.")[1] for i in cat.messages if i.startswith("ui.settings.not_applied.")}, "a sentence for every leaf and for no other"


def test_the_answer_of_a_write_and_the_document_of_a_refused_write_carry_the_list_too(client):
    wrote = client.put("/api/settings", json={"appearance": {"theme": "dark"}})
    assert wrote.status_code == 200
    documented(wrote, "put", "/api/settings")
    assert set(wrote.json()["not_applied"]) == set(store.NOT_APPLIED)
    stale = client.put("/api/settings", json={"appearance": {"theme": "light"}}, headers={"If-Match": '"stale"'})
    assert stale.status_code == 412
    assert set(stale.json()["current"]["not_applied"]) == set(store.NOT_APPLIED)


def test_a_setting_that_gets_a_reader_leaves_the_list(client, monkeypatch):
    """The list is `NOT_APPLIED` itself: wiring a setting means moving it to `APPLIED` (the drift test says so), and its control is live again."""
    moved = dict(store.NOT_APPLIED)
    del moved["privacy.model_downloads"]
    monkeypatch.setattr(store, "NOT_APPLIED", moved)
    assert "privacy.model_downloads" not in client.get("/api/settings").json()["not_applied"]


# ---- H2 and H3: the notices ----------------------------------------------------------------------------------------------------
def a_stale_engine(scratch):
    """GNINA installed and never tested here: one snoozable item (`ENG-STALE:gnina`) in the list."""
    adopt_as_installed(scratch)


def notices(client):
    """Every notice the server lists for the bell and counts for the badge."""
    return client.get("/api/home/attention").json()


def home_ids(client):
    return [i["id"] for i in client.get("/api/home").json()["attention"]]


def stored_snoozes():
    path = get_data() / "notices.json"
    return json.loads(path.read_text())["snoozed"] if path.exists() else {}


def test_resetting_the_snoozed_notices_brings_every_one_back(client, scratch):
    a_stale_engine(scratch)
    before = client.get("/api/status").json()["attention"]
    assert "ENG-STALE:gnina" in home_ids(client) and before >= 1
    assert client.post("/api/home/attention/ENG-STALE:gnina/snooze", json={"days": 7}).status_code == 200
    assert "ENG-STALE:gnina" not in home_ids(client) and client.get("/api/status").json()["attention"] == before - 1
    assert stored_snoozes()

    r = client.delete("/api/home/attention/snoozes")
    assert r.status_code == 200, r.text
    documented(r, "delete", "/api/home/attention/snoozes")
    assert r.json() == {"ok": True, "cleared": 1}
    assert "ENG-STALE:gnina" in home_ids(client) and client.get("/api/status").json()["attention"] == before
    assert stored_snoozes() == {}, "nothing is kept: the next problem of the same kind is not hidden by an old snooze"


def test_resetting_with_nothing_snoozed_changes_nothing_and_says_so(client, scratch):
    a_stale_engine(scratch)
    r = client.delete("/api/home/attention/snoozes")
    assert r.status_code == 200 and r.json() == {"ok": True, "cleared": 0}
    assert stored_snoozes() == {}
    assert "ENG-STALE:gnina" in home_ids(client)


def test_a_snooze_that_ran_out_is_not_counted_as_brought_back(client, scratch):
    a_stale_engine(scratch)
    now = datetime.now(timezone.utc)
    path = get_data() / "notices.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"snoozed": {"ENG-STALE:gnina": {"until": (now + timedelta(days=3)).isoformat(), "at": "x"},
                                            "DISK-LOW:data": {"until": (now - timedelta(hours=2)).isoformat(), "at": "x"}}}))
    assert client.delete("/api/home/attention/snoozes").json() == {"ok": True, "cleared": 1}
    assert stored_snoozes() == {}


def test_a_damaged_notices_file_is_cleared_without_a_fault(client, scratch):
    path = get_data() / "notices.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{torn")
    r = client.delete("/api/home/attention/snoozes")
    assert r.status_code == 200 and r.json() == {"ok": True, "cleared": 0}
    assert stored_snoozes() == {}


def test_the_reset_has_the_guards_of_the_snooze_route(client, scratch):
    """It changes something in the data folder, so it is refused to another web page (Origin) and to a browser that never signed in."""
    a_stale_engine(scratch)
    assert client.post("/api/home/attention/ENG-STALE:gnina/snooze", json={"days": 7}).status_code == 200
    foreign = client.delete("/api/home/attention/snoozes", headers={"Origin": "http://evil.example"})
    assert foreign.status_code == 403 and foreign.json()["code"] == "E_ORIGIN"
    anonymous = TestClient(app, base_url=BASE).delete("/api/home/attention/snoozes")
    assert anonymous.status_code == 401
    assert list(stored_snoozes()) == ["ENG-STALE:gnina"], "a refused reset must change nothing"
    assert client.delete("/api/home/attention/snoozes").json()["cleared"] == 1


# ---- H3: the bell lists what the badge counts ------------------------------------------------------------------------------------
FIX = {"id": "x", "label": "x", "kind": "navigate", "to": "/", "patch": None, "command": None, "check_ids": None, "component": None}


def synthetic(count):
    return [{"id": f"X-{n}:a", "code": f"X-{n}", "text": f"item {n}", "blocking": n == 0, "snoozed_until": None, "fix": FIX} for n in range(count)]


def test_the_bell_lists_every_notice_that_is_not_snoozed_while_home_lists_three_and_counts_the_rest(client, monkeypatch):
    items = synthetic(5)
    monkeypatch.setattr(homedoc, "attention_items", lambda facts: items)
    home = client.get("/api/home").json()
    assert [i["id"] for i in home["attention"]] == ["X-0:a", "X-1:a", "X-2:a"] and home["attention_more"] == 2         # the strip: three and "N more"
    r = client.get("/api/home/attention")
    assert r.status_code == 200, r.text
    documented(r, "get", "/api/home/attention")
    assert [i["id"] for i in r.json()["items"]] == [i["id"] for i in items], "the bell lists all of them, most pressing first"
    assert r.json()["items"][0]["blocking"] is True
    assert client.get("/api/status").json()["attention"] == len(r.json()["items"]) == 5, "what the badge counts is what the bell lists"


def test_an_item_of_the_bell_is_the_item_of_home_word_for_word(client, scratch):
    a_stale_engine(scratch)
    on_home = {i["id"]: i for i in client.get("/api/home").json()["attention"]}
    in_bell = {i["id"]: i for i in notices(client)["items"]}
    assert "ENG-STALE:gnina" in on_home and on_home.items() <= in_bell.items(), "the same shape, the same sentence, the same fix"


def test_the_bell_leaves_out_what_is_snoozed_and_gets_it_back_with_the_reset(client, scratch):
    a_stale_engine(scratch)
    before = [i["id"] for i in notices(client)["items"]]
    assert "ENG-STALE:gnina" in before
    assert client.post("/api/home/attention/ENG-STALE:gnina/snooze", json={"days": 7}).status_code == 200
    after = notices(client)["items"]
    assert [i["id"] for i in after] == [i for i in before if i != "ENG-STALE:gnina"]
    assert client.get("/api/status").json()["attention"] == len(after)
    assert client.delete("/api/home/attention/snoozes").status_code == 200
    assert [i["id"] for i in notices(client)["items"]] == before


def test_the_notice_that_the_home_card_already_is_is_still_in_the_bell(client, scratch):
    """The strip does not repeat the screen or draft its primary card is about (UX_SPEC 2.5); the badge counts it, so the bell must list it."""
    from ligandry.api import runstate

    db = runstate.store()
    stopped = db.create_run("stopped one", {})
    db.set_status(stopped, "running")                                               # no process in this server: it is reconciled to interrupted
    home = client.get("/api/home").json()
    assert home["rule_id"] == 4 and f"RUN-STOPPED:{stopped}" not in [i["id"] for i in home["attention"]]
    listed = [i["id"] for i in notices(client)["items"]]
    assert f"RUN-STOPPED:{stopped}" in listed
    assert client.get("/api/status").json()["attention"] == len(listed)


def test_the_list_of_the_bell_needs_a_session(client, scratch):
    assert TestClient(app, base_url=BASE).get("/api/home/attention").status_code == 401
