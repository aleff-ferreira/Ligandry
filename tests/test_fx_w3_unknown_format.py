"""An error does not quote the file (wave 3, N091; the second half of F270).

A file whose format cannot be told used to be described by its first 80 characters: they went into the problem row, into the sentence of the
upload's 422 and its `raw`, into the problems list and into the CSV of it. A file is the person's, often not text at all, and these answers are
shown, logged and downloaded: it is described instead, and no byte of it is in any of them.
"""

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client

PAYLOAD = b"ZXQJ payload 7731 is not a molecule\nsecond line of the same note\n\x00\x01\x02"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def test_a_file_whose_format_cannot_be_told_is_described_not_quoted(client):
    refused = client.post("/api/libraries", files=[("files", ("notes.bin", PAYLOAD))])
    assert refused.status_code == 422 and refused.json()["code"] == "E_NO_MOLECULES"
    for echoed in (b"ZXQJ", b"payload", b"7731", b"second line", b"molecule"):
        assert echoed not in refused.content, echoed                          # no byte of the file is in the answer, its title, its cause or its raw
    assert "notes.bin" in refused.json()["title"]                             # the name of the file is the person's own and is said
    assert "does not look like SMILES, SDF, MOL2" in refused.json()["title"]


def test_the_problem_list_of_a_set_that_was_made_does_not_quote_the_file_either(client):
    made = client.post("/api/libraries", files=[("files", ("notes.bin", PAYLOAD)), ("files", ("ok.smi", b"CCO ethanol\n"))])
    assert made.status_code == 201, made.text
    library = made.json()
    assert library["total"] == 1 and library["errors"] and all("ZXQJ" not in e and "payload" not in e for e in library["errors"])
    for url in ("problems", "problems?format=csv"):
        shown = client.get(f"/api/libraries/{library['id']}/{url}")
        assert b"ZXQJ" not in shown.content and b"payload" not in shown.content and b"notes.bin" in shown.content, url
    [row] = client.get(f"/api/libraries/{library['id']}/problems").json()["rows"]
    assert row["code"] == "UNKNOWN_FORMAT" and row["text"] == "" and "does not look like" in row["reason"]
