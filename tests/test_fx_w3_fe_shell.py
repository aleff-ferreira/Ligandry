"""Backend halves of the web-shell items of the third wave (backlog N106, N016, N117).

N106: the list of skipped entries of a molecule set offers a `link` fix; its target must be the route that serves the file, not a bare file name.
"""

import pytest
from fastapi.testclient import TestClient

from ligandry.api import libraries
from ligandry.api.app import app
from ligandry.api.session import make_client


@pytest.fixture
def client(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def test_the_download_fix_of_a_skipped_entry_names_the_route_that_serves_the_file():
    invalid = libraries._problem_out({"code": "INVALID", "reason": "the brackets do not match", "text": "C(C", "source_file": "a.smi", "line": 2}, "lib-ab12")
    assert invalid["choice"] == [{"id": "download_problems", "label": "Download the list", "kind": "link", "to": "/api/libraries/lib-ab12/problems?format=csv"}]
    assert libraries._problem_out({"code": "EMPTY"}, "lib-ab12")["choice"] == []


def test_the_target_of_the_download_fix_is_a_file_the_server_really_serves(client):
    made = client.post("/api/libraries", files=[("files", ("mixed.smi", b"CCO ethanol\nC(C broken\nCCN amine\n"))])
    assert made.status_code == 201
    library_id = made.json()["id"]
    rows = client.get(f"/api/libraries/{library_id}/problems").json()["rows"]
    assert [r["code"] for r in rows] == ["INVALID"]
    (fix,) = rows[0]["choice"]
    assert fix["kind"] == "link" and fix["to"] == f"/api/libraries/{library_id}/problems?format=csv"
    served = client.get(fix["to"])
    assert served.status_code == 200 and served.headers["content-type"].startswith("text/csv")
    assert served.headers["content-disposition"] == f'attachment; filename="{library_id}-problems.csv"'
    assert "C(C" in served.text
