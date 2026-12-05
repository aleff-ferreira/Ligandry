"""Wave 3: reading an uploaded molecule set must not freeze the server (N073, N111).

`POST /api/libraries` is an `async def` handler (it reads the request's headers) that saved the parts, read every molecule and ran the
check on the event loop itself, so a large set held every other request, the page's polling included, for the time of the parse.
`POST /api/libraries/{id}/files` already hands that work to the thread pool (B3); a guard test keeps it there.

The method is that of test_fx_b2_event_loop: the client is entered as a context manager so every request shares one event loop, as the
real server has; the slow step is held on a `threading.Event`, never timed. The test asserts that a second request is answered *while*
the first is still inside the step (the waits are only guards against a hang).
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Callable

import pytest

from ligandry.api import libraries
from ligandry.api.app import app
from ligandry.api.session import make_client

DATA = Path(__file__).parent / "data" / "library"
SMILES = (DATA / "trypanocidal_drugs.smi").read_bytes()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def _served_while_blocked(client, start_blocked_request: Callable[[], None], entered: threading.Event, gate: threading.Event) -> bool:
    """Start a request that blocks inside a handler, then ask the server for something else, and say whether it answered before the
    blocked request was let go."""
    first = threading.Thread(target=start_blocked_request)
    first.start()
    assert entered.wait(10), "the handler never reached the slow step"
    answered = {}
    second = threading.Thread(target=lambda: answered.update(r=client.get("/api/health")))
    second.start()
    second.join(10)
    ok = not second.is_alive()
    gate.set()
    first.join(30)
    second.join(10)
    assert not first.is_alive() and not second.is_alive()
    assert answered["r"].status_code == 200
    return ok


def _slow_ingest(monkeypatch, entered: threading.Event, gate: threading.Event) -> None:
    real = libraries.ingest

    def slow(*args, **kwargs):
        entered.set()
        assert gate.wait(30)
        return real(*args, **kwargs)

    monkeypatch.setattr(libraries, "ingest", slow)


def test_an_upload_being_read_does_not_freeze_the_server(client, monkeypatch):
    gate, entered, result = threading.Event(), threading.Event(), {}
    _slow_ingest(monkeypatch, entered, gate)
    with client:
        ok = _served_while_blocked(
            client, lambda: result.update(r=client.post("/api/libraries", files=[("files", ("drugs.smi", SMILES))])), entered, gate)
    assert ok, "GET /api/health was not answered while the molecules were being read"
    assert result["r"].status_code == 201 and result["r"].json()["total"] == 5                  # and the upload itself still works


def test_files_added_to_a_set_do_not_freeze_the_server_either(client, monkeypatch):
    with client:
        first = client.post("/api/libraries", files=[("files", ("drugs.smi", SMILES))])
        assert first.status_code == 201
        gate, entered, result = threading.Event(), threading.Event(), {}
        _slow_ingest(monkeypatch, entered, gate)
        ok = _served_while_blocked(
            client, lambda: result.update(r=client.post(f"/api/libraries/{first.json()['id']}/files", files=[("files", ("more.smi", SMILES))])),
            entered, gate)
    assert ok, "GET /api/health was not answered while the added molecules were being read"
    assert result["r"].status_code == 200 and result["r"].json()["total"] == 10


def test_a_refused_upload_is_still_refused_the_same_way_and_leaves_no_set(client, tmp_path):
    with client:
        empty = client.post("/api/libraries", files=[("files", ("empty.smi", b"# nothing\n"))])
        assert empty.status_code == 422 and "No ligands" in empty.json()["detail"]
        assert client.get("/api/libraries").json() == []
        bad_mapping = client.post("/api/libraries", files=[("files", ("drugs.smi", SMILES))], data={"mapping": "not json"})
        assert bad_mapping.status_code == 422 and bad_mapping.json()["code"] == "E_VALIDATION"
        assert client.get("/api/libraries").json() == []                                       # no ghost folder either
        assert not list((tmp_path / "data" / "libraries").glob("*"))
