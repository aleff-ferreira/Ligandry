"""B2 regression tests: slow work in a request must not freeze the server (F030).

The client is entered as a context manager so every request shares one event loop, as the real server has: a request that
blocks that loop blocks every other request. The slow step is held on a `threading.Event`, never timed: the test asserts that
a second request is answered *while* the first is still inside it (the waits are only guards against a hang).
"""

from __future__ import annotations

import threading
from typing import Callable

from fx_b2_data import FRAGMENT, client, home  # noqa: F401  (client and home are fixtures)
from ligandry import targets
from ligandry.api import receptors as receptors_api


def _served_while_blocked(client, start_blocked_request: Callable[[], None], entered: threading.Event, gate: threading.Event) -> bool:
    """Start a request that blocks inside a handler, then ask the server for something else, and say whether it answered
    before the blocked request was let go."""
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


def test_an_upload_being_analysed_does_not_freeze_the_server(client, monkeypatch):
    gate, entered = threading.Event(), threading.Event()
    real = targets.create
    result = {}

    def slow_create(*args, **kwargs):
        entered.set()
        assert gate.wait(30)
        return real(*args, **kwargs)

    monkeypatch.setattr(targets, "create", slow_create)
    with client:
        ok = _served_while_blocked(
            client, lambda: result.update(r=client.post("/api/receptors", files={"file": ("frag.pdb", FRAGMENT.read_bytes())})),
            entered, gate)
    assert ok, "GET /api/health was not answered while the upload was being analysed"
    assert result["r"].status_code == 201                                                  # and the upload itself still works


def test_a_slow_pdb_download_does_not_freeze_the_server(client, monkeypatch):
    gate, entered = threading.Event(), threading.Event()
    result = {}

    def slow_fetch(pdb_id):
        entered.set()
        assert gate.wait(30)
        return FRAGMENT.read_bytes(), "pdb"

    monkeypatch.setattr(receptors_api, "_fetch_pdb", slow_fetch)
    with client:
        ok = _served_while_blocked(client, lambda: result.update(r=client.post("/api/receptors", json={"pdb_id": "1bzl"})), entered, gate)
    assert ok, "GET /api/health was not answered while the PDB was being downloaded"
    assert result["r"].status_code == 201 and result["r"].json()["source"]["pdb_id"] == "1BZL"


def test_a_reference_file_being_read_does_not_freeze_the_server(client, monkeypatch):
    sdf = ("ref\n  tool\n\n  2  1  0  0  0  0  0  0  0  0999 V2000\n"
           f"{58.0:10.4f}{58.0:10.4f}{49.0:10.4f} C   0  0  0  0  0  0  0  0  0  0  0  0\n"
           f"{62.0:10.4f}{60.0:10.4f}{51.0:10.4f} N   0  0  0  0  0  0  0  0  0  0  0  0\n  1  2  1  0\nM  END\n$$$$\n")
    gate, entered = threading.Event(), threading.Event()
    real = targets.add_reference
    result = {}

    def slow_add(*args, **kwargs):
        entered.set()
        assert gate.wait(30)
        return real(*args, **kwargs)

    with client:
        tid = client.post("/api/receptors", files={"file": ("frag.pdb", FRAGMENT.read_bytes())}).json()["id"]
        monkeypatch.setattr(targets, "add_reference", slow_add)
        ok = _served_while_blocked(
            client, lambda: result.update(r=client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.sdf", sdf.encode())})),
            entered, gate)
    assert ok, "GET /api/health was not answered while the reference was being stored"
    assert result["r"].status_code == 201
