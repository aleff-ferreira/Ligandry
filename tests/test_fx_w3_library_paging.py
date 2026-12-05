"""Wave 3: `GET /api/libraries/{id}` with `limit` alone can be continued (N065).

The first page of the wizard's molecule table asks for `?limit=200`, which has always answered the legacy envelope
(`...summary, offset, limit, ligands`, API_CONTRACT 6.2). That envelope had no `next_cursor`, so a set of more than 200 molecules showed
its first 200 and offered no way to the rest. The legacy fields stay exactly as they were; the answer now also says where to continue.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from documented import documented
from ligandry.api.app import app
from ligandry.api.session import make_client

DATA = Path(__file__).parent / "data" / "library"
LEGACY = "/api/libraries/{library_id}"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def _upload(client, name: str, body: bytes):
    r = client.post("/api/libraries", files=[("files", (name, body))])
    assert r.status_code == 201, r.text
    return r.json()


def _many(client, n: int):
    """A set of `n` different molecules (`m000`, `m001`, ...) in this order."""
    lines = [f"{'C' * (i % 20 + 1)}{'N' * (i // 20 + 1)} m{i:03d}" for i in range(n)]
    return _upload(client, "many.smi", ("\n".join(lines) + "\n").encode())


def _names(rows):
    return [r["name"] for r in rows]


def test_limit_alone_keeps_the_legacy_fields_and_says_where_to_continue(client):
    lib = _upload(client, "five.sdf", (DATA / "trypanocidal_drugs.sdf").read_bytes())
    answer = client.get(f"/api/libraries/{lib['id']}?limit=2").json()
    # the legacy envelope, as it always was
    assert answer["offset"] == 0 and answer["limit"] == 2 and answer["id"] == lib["id"] and answer["total"] == 5
    assert _names(answer["ligands"]) == ["Benznidazole", "Nifurtimox"] and "rows" not in answer
    # and now the way on
    assert isinstance(answer["next_cursor"], str) and answer["next_cursor"]
    assert answer["applied"] == {"sort": "seq", "filter": "", "q": ""}
    parsed = documented(client.get(f"/api/libraries/{lib['id']}?limit=2"), "GET", LEGACY)
    assert parsed.next_cursor == answer["next_cursor"] and parsed.applied.sort == "seq" and parsed.limit == 2


def test_following_the_cursor_reaches_every_molecule_once_in_order(client):
    lib = _many(client, 250)
    first = client.get(f"/api/libraries/{lib['id']}?limit=200").json()        # what the wizard's table asks for
    assert len(first["ligands"]) == 200 and first["total"] == 250 and first["next_cursor"]
    seen, cursor, pages = _names(first["ligands"]), first["next_cursor"], 1
    while cursor:
        page = client.get(f"/api/libraries/{lib['id']}", params={"limit": 200, "cursor": cursor})
        assert page.status_code == 200, page.text
        body = page.json()
        assert "rows" in body and body["total"] == 250                         # past the first page it is the cursor mode's Page
        seen += _names(body["rows"])
        cursor, pages = body["next_cursor"], pages + 1
    assert pages == 2
    assert seen == [f"m{i:03d}" for i in range(250)]


def test_a_window_that_reaches_the_end_has_no_cursor_and_a_window_in_the_middle_continues_after_itself(client):
    lib = _upload(client, "five.sdf", (DATA / "trypanocidal_drugs.sdf").read_bytes())
    everything = _names(client.get(f"/api/libraries/{lib['id']}?limit=10").json()["ligands"])
    assert len(everything) == 5
    end = client.get(f"/api/libraries/{lib['id']}?offset=3&limit=10").json()
    assert _names(end["ligands"]) == everything[3:] and end["offset"] == 3 and end["next_cursor"] is None
    exact = client.get(f"/api/libraries/{lib['id']}?limit=5").json()          # the window is the whole set: nothing is left
    assert exact["next_cursor"] is None
    middle = client.get(f"/api/libraries/{lib['id']}?offset=1&limit=2").json()
    assert _names(middle["ligands"]) == everything[1:3] and middle["next_cursor"]
    rest = client.get(f"/api/libraries/{lib['id']}", params={"limit": 10, "cursor": middle["next_cursor"]}).json()
    assert _names(rest["rows"]) == everything[3:] and rest["next_cursor"] is None


def test_the_plain_get_is_still_the_legacy_envelope_with_its_hundred_rows(client):
    lib = _many(client, 130)
    answer = client.get(f"/api/libraries/{lib['id']}").json()
    assert answer["offset"] == 0 and answer["limit"] == 100 and len(answer["ligands"]) == 100 and "rows" not in answer
    assert answer["next_cursor"]                                                # 30 more
    nxt = client.get(f"/api/libraries/{lib['id']}", params={"cursor": answer["next_cursor"]}).json()
    assert _names(nxt["rows"]) == [f"m{i:03d}" for i in range(100, 130)] and nxt["next_cursor"] is None


def test_a_cursor_of_the_plain_view_is_refused_by_a_sorted_one(client):
    lib = _many(client, 30)
    cursor = client.get(f"/api/libraries/{lib['id']}?limit=10").json()["next_cursor"]
    refused = client.get(f"/api/libraries/{lib['id']}", params={"limit": 10, "cursor": cursor, "sort": "name"})
    assert refused.status_code == 422 and refused.json()["code"] == "E_CURSOR"
