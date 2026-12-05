"""Backend halves of the honesty items of the fourth wave (H1 to H4): the interface says only what is true.

H1: Settings controls whose backend is not in this version are disabled with their reason (UX_SPEC 0.6, 7.4). The server knows which
    (`settings.NOT_APPLIED`, kept true by tests/test_fx_b9_settings.py) and says so in the settings document, in words for the person.
"""

import pytest
from documented import documented
from fastapi.testclient import TestClient

from ligandry import settings as store
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.messages import load


@pytest.fixture
def client(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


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
