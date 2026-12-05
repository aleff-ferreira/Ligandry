"""Backend halves of the web-shell items of the third wave (backlog N106, N016, N117).

N106: the list of skipped entries of a molecule set offers a `link` fix; its target must be the route that serves the file, not a bare file name.
"""

import pytest
from fastapi.testclient import TestClient

from ligandry.api import libraries
from ligandry.engines import REGISTRY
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


# ---- N117: the strip says which engines have a self-test at all -----------------------------------------------------------
def test_the_status_strip_says_which_engines_have_a_self_test(client):
    """An engine with no self-test (Vina-GPU) stays in `check_again` for ever and has nothing to run again: the top bar's amber dot must not warn about it.
    Home already leaves such an engine out of its ENG-STALE items (SMOKE_IDS); the strip now carries the same fact."""
    body = client.get("/api/status").json()
    has = {e["id"]: e["has_selftest"] for e in body["engines"]}
    assert has["vina-gpu"] is False
    assert {has[i] for i in ("autodock-gpu", "gnina", "boltz2", "dynamicbind")} == {True}
    assert set(has) == set(REGISTRY)
