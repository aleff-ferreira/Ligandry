"""The terminal commands of the launcher that the audit found misleading or unsafe (B8): stop, update, status, list, install.

Everything runs against a private data folder and prefix; the "servers" here are throwaway processes of this test, never
a real Ligandry server and never the owner's `~/.ligandry`.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from ligandry import cli


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("NO_COLOR", "1")
    for name in ("LIGANDRY_BOOTSTRAP", "SSH_CONNECTION", "SSH_TTY", "LIGANDRY_SIMULATE_HOST"):
        monkeypatch.delenv(name, raising=False)
    (tmp_path / "data").mkdir()
    return tmp_path


def register(home: Path, pid: int, port: int = 9) -> Path:
    path = home / "data" / "server.json"
    path.write_text(json.dumps({"pid": pid, "port": port, "control": "c" * 32, "started_at": time.time(), "version": "0.0.0"}))
    return path


@pytest.fixture
def bystander():
    """A process of the user's that has nothing to do with Ligandry, as a reused pid would be."""
    proc = subprocess.Popen(["sleep", "300"])
    yield proc
    if proc.poll() is None:
        proc.kill()
    proc.wait()


@pytest.fixture
def fake_server():
    """A process whose command line is a Ligandry server's: `python -m ligandry.cli serve ...`; it dies on SIGTERM like uvicorn."""
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(300)", "-m", "ligandry.cli", "serve", "--port", "1", "--launcher"])
    yield proc
    if proc.poll() is None:
        proc.kill()
    proc.wait()


# ---- F122: stop ----------------------------------------------------------------------------------------------------------------
def test_stop_does_not_terminate_a_process_that_only_has_the_registered_pid(home, bystander, capsys):
    """server.json survives a crash and a WSL restart, and pids are reused: the pid alone is not a Ligandry server."""
    registration = register(home, bystander.pid)
    assert cli.main(["stop"]) == 0
    assert "Ligandry is not running." in capsys.readouterr().out
    assert bystander.poll() is None                                          # still there
    assert not registration.exists()                                         # the stale registration is forgotten


@pytest.mark.parametrize("pid", [0, 1, -5])
def test_stop_never_signals_a_system_pid(home, monkeypatch, capsys, pid):
    register(home, pid)
    sent = []
    monkeypatch.setattr(os, "kill", lambda target, sig: sent.append((target, sig)))
    assert cli.main(["stop"]) == 0
    assert not [call for call in sent if call[1] != 0], sent                  # nothing but liveness probes
    assert "Ligandry is not running." in capsys.readouterr().out
    assert not (home / "data" / "server.json").exists()


def test_stop_still_ends_a_real_server(home, fake_server, capsys):
    register(home, fake_server.pid)
    assert cli.main(["stop"]) == 0
    assert "Ligandry is no longer running" in capsys.readouterr().out
    assert fake_server.poll() is not None or fake_server.wait(timeout=15) is not None      # gone (stop reaped it, so no exit status to read)
    assert not cli._pid_alive(fake_server.pid)
    assert not (home / "data" / "server.json").exists()
