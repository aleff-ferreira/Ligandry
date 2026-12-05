"""The terminal commands of the launcher that the audit found misleading or unsafe (B8): stop, update, status, list, install.

Everything runs against a private data folder and prefix; the "servers" here are throwaway processes of this test, never
a real Ligandry server and never the owner's `~/.ligandry`.
"""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
from pathlib import Path

import pytest

from ligandry import cli


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A private data folder and prefix. `cli.DEFAULT_PREFIX` was read from the environment when the module was imported, so
    it is replaced as well (and HOME with it): no command of these tests can reach the owner's `~/.ligandry`."""
    monkeypatch.setenv("HOME", str(tmp_path / "userhome"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("NO_COLOR", "1")
    monkeypatch.setattr(cli, "DEFAULT_PREFIX", tmp_path / "prefix")
    for name in ("LIGANDRY_BOOTSTRAP", "SSH_CONNECTION", "SSH_TTY", "LIGANDRY_SIMULATE_HOST"):
        monkeypatch.delenv(name, raising=False)
    (tmp_path / "data").mkdir()
    (tmp_path / "userhome").mkdir()
    assert str(cli._prefix(type("Args", (), {"prefix": None})()).root).startswith(str(tmp_path))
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


from ligandry import settings, updater                                   # noqa: E402
from ligandry.installer import Prefix                                    # noqa: E402
from ligandry.runstore import RunStore                                   # noqa: E402

RELEASE = {"current_version": "0.0.1", "latest_version": "9.9.9", "tag_name": "v9.9.9", "update_available": True, "published_at": None,
           "html_url": "https://example.test/releases/v9.9.9", "wheel_url": "https://example.test/ligandry-9.9.9-py3-none-any.whl",
           "sha256_url": "https://example.test/ligandry-9.9.9-py3-none-any.whl.sha256", "checked_at": "2026-12-05T00:00:00.000Z", "note": None}


@pytest.fixture
def update_env(home, monkeypatch):
    settings.apply({"network": {"work_offline": False}})
    monkeypatch.setattr(updater, "check_latest_release", lambda *a, **k: dict(RELEASE))
    return home


def prepared_at(home: Path) -> "updater.PreparedUpdate":
    work = home / "prefix" / "tmp" / "update-x"
    work.mkdir(parents=True)
    wheel = work / "ligandry-9.9.9-py3-none-any.whl"
    wheel.write_bytes(b"wheel")
    return updater.PreparedUpdate(launcher_py=home / "prefix" / "envs" / "launcher" / "bin" / "python", uv_cmd="uv", wheel_path=wheel,
                                  sha256="0" * 64, target_version="9.9.9", tmp_dir=work)


# ---- F150: server.log ------------------------------------------------------------------------------------------------------------------
def test_the_server_log_is_private_and_rotated_at_start_instead_of_growing_for_ever(home, monkeypatch):
    """The detached server's output went to an append-only, world-readable file (mode 0644, 11 MB and 162,000 lines on a real install)."""
    monkeypatch.setattr(cli, "SERVER_LOG_BYTES", 1000)
    path = home / "data" / "logs" / "server.log"
    path.parent.mkdir(parents=True)
    path.write_text("an old line\n" * 200)                                    # 2,400 bytes, over the 1,000 of this test
    path.chmod(0o644)
    with cli._open_server_log(path) as fh:                                    # past the limit: the old file is kept as .1, a new one starts
        fh.write(b"new line\n")
    assert (path.with_name("server.log.1")).read_text().startswith("an old line") and path.read_bytes() == b"new line\n"
    assert path.stat().st_mode & 0o777 == 0o600
    for generation in range(2, 7):                                            # only the newest few are kept
        path.write_text("x" * 2000)
        with cli._open_server_log(path):
            pass
    assert sorted(p.name for p in path.parent.iterdir()) == ["server.log", "server.log.1", "server.log.2", "server.log.3"]
    path.write_text("small")                                                  # under the limit: appended to, mode fixed
    path.chmod(0o666)
    with cli._open_server_log(path) as fh:
        fh.write(b" more")
    assert path.read_bytes() == b"small more" and path.stat().st_mode & 0o777 == 0o600


def test_the_access_log_keeps_failed_requests_and_drops_the_polling_unless_log_detail_is_debug():
    import logging

    def record(status):
        return logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1, '%s - "%s %s HTTP/%s" %d', ("127.0.0.1:1", "GET", "/api/status", "1.1", status), None)

    quiet = cli._server_log_config("info")
    keep = quiet["filters"]["failed_requests_only"]["()"]()
    assert keep.filter(record(200)) is False and keep.filter(record(304)) is False
    assert keep.filter(record(404)) is True and keep.filter(record(500)) is True
    assert keep.filter(logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1, "odd line", None, None)) is True       # never lose what it cannot read
    assert quiet["loggers"]["uvicorn.access"]["filters"] == ["failed_requests_only"]
    assert "filters" not in cli._server_log_config("debug")["loggers"]["uvicorn.access"]                                      # Log detail: debug logs everything


def test_a_real_detached_server_writes_a_private_log_without_the_polling(home, capsys, monkeypatch):
    from tests.test_web_hosting import built_site, free_port, http

    built_site(home / "web")
    monkeypatch.setenv("LIGANDRY_WEB_DIR", str(home / "web"))
    port = free_port()
    try:
        assert cli.main(["setup", "--no-browser", "--no-wait", "--port", str(port)]) == 0
        for _ in range(3):
            http(f"http://127.0.0.1:{port}/api/health")                                     # polling
        with pytest.raises(urllib.error.HTTPError):
            http(f"http://127.0.0.1:{port}/api/no-such-route")                              # a failure someone may want to find
        log = home / "data" / "logs" / "server.log"
        deadline = time.monotonic() + 10
        while "no-such-route" not in log.read_text(errors="replace") and time.monotonic() < deadline:
            time.sleep(0.1)
        text = log.read_text(errors="replace")
        assert "/api/no-such-route" in text and "401" in text                               # signed out: refused, and the refusal is on record
        assert "GET /api/health" not in text
        assert log.stat().st_mode & 0o777 == 0o600
    finally:
        cli.main(["stop"])


def test_log_detail_debug_makes_the_server_log_every_request(home, capsys, monkeypatch):
    from tests.test_web_hosting import built_site, free_port, http

    built_site(home / "web")
    monkeypatch.setenv("LIGANDRY_WEB_DIR", str(home / "web"))
    settings.apply({"advanced": {"log_level": "debug"}})
    port = free_port()
    try:
        assert cli.main(["setup", "--no-browser", "--no-wait", "--port", str(port)]) == 0
        http(f"http://127.0.0.1:{port}/api/health")
        log = home / "data" / "logs" / "server.log"
        deadline = time.monotonic() + 10
        while "GET /api/health" not in log.read_text(errors="replace") and time.monotonic() < deadline:
            time.sleep(0.1)
        assert "GET /api/health" in log.read_text(errors="replace")
    finally:
        cli.main(["stop"])


# ---- F136: `ligandry install` is the installer's own terminal face --------------------------------------------------------------------
@pytest.fixture
def simulated(home, monkeypatch):
    monkeypatch.setenv("LIGANDRY_SIMULATE_HOST", "HF01")
    monkeypatch.setenv("LIGANDRY_SIM_TIME_SCALE", "0.002")
    monkeypatch.delenv("LIGANDRY_FAULT", raising=False)
    monkeypatch.setattr(cli, "detect", lambda *a, **k: pytest.fail("the real computer was probed: the plan must follow the simulated host"))
    from ligandry._testing import simulate
    simulate.reset()
    yield home
    simulate.reset()


def test_install_prints_the_installers_plan_for_the_host_it_is_given(simulated, capsys):
    """It used to build its own plan from detect(): the real computer's, with no preflight, no deferral, no plan hash and none of the checks."""
    from ligandry.installer.cli import main as installer_main

    prefix = simulated / "prefix"
    assert cli.main(["install", "--profile", "starter", "--dry-run", "--prefix", str(prefix)]) == 0
    mine = capsys.readouterr().out
    assert installer_main(["--profile", "starter", "--dry-run", "--prefix", str(prefix)]) == 0
    assert mine == capsys.readouterr().out                                    # the same words, the same numbers
    assert "Plan for this computer (Ubuntu 24.04" in mine and "RTX 3080" in mine and "free" in mine and "Proceed?" not in mine


def test_install_json_dry_run_prints_the_install_plan_event_with_ranges(simulated, capsys):
    assert cli.main(["install", "--profile", "starter", "--dry-run", "--json", "--prefix", str(simulated / "prefix")]) == 0
    lines = capsys.readouterr().out.strip().splitlines()
    event = json.loads(lines[-1])
    assert event["type"] == "install.plan" and event["plan"]["plan_hash"] and event["plan"]["equivalent_command"].startswith("ligandry install")
    assert set(event["plan"]["totals"]["seconds"]) == {"low", "high"}


def test_install_runs_the_job_the_browser_would_run(simulated, capsys):
    prefix = Prefix(simulated / "prefix")
    assert cli.main(["install", "--with", "seqkit", "-y", "--text", "--prefix", str(prefix.root)]) == 0
    assert "seqkit" in prefix.read_state() and not prefix.lock_file.exists()
    assert list(prefix.install_dir.glob("*.jsonl"))                            # a journal: the install can be followed and resumed


def test_install_defers_a_part_for_later(simulated, capsys):
    """`--defer` is the planner's: the part is listed as for later and left out of the totals."""
    assert cli.main(["install", "--profile", "starter", "--defer", "autodock-gpu", "--dry-run", "--prefix", str(simulated / "prefix")]) == 0
    assert re.search(r"autodock-gpu\s+.*\blater\b", capsys.readouterr().out)


def test_install_refuses_an_unsupported_system_unless_told_to_try(simulated, monkeypatch, capsys):
    from ligandry._testing.simulate import FIXTURE_DIR

    fixture = json.loads((FIXTURE_DIR / "HF01.json").read_text())
    fixture["system"].update(distro="fedora", distro_version="40", distro_like="")
    path = simulated / "fedora.json"
    path.write_text(json.dumps(fixture))
    monkeypatch.setenv("LIGANDRY_SIMULATE_HOST", str(path))
    assert cli.main(["install", "--profile", "starter", "--dry-run", "--prefix", str(simulated / "prefix")]) == 4
    out = capsys.readouterr().out
    assert "Nothing was installed." in out
    assert cli.main(["install", "--profile", "starter", "--dry-run", "--allow-unsupported", "--prefix", str(simulated / "prefix")]) == 0


def test_install_without_a_selection_asks_only_a_person(simulated, monkeypatch, capsys):
    assert cli.main(["install", "--dry-run", "--prefix", str(simulated / "prefix")]) == 2
    assert "Nothing selected" in capsys.readouterr().err
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(cli, "_interactive_select", lambda catalog, info: ["core", "seqkit"])
    assert cli.main(["install", "--dry-run", "--prefix", str(simulated / "prefix")]) == 0
    assert "seqkit" in capsys.readouterr().out


# ---- F125: status and list tell installed from working ----------------------------------------------------------------------------
BROKEN = {"name": "GNINA", "group": "engine", "health": {"state": "cannot_start", "code": "E_GLIBC_TOO_OLD", "kind": "check_command",
                                                          "message": "needs glibc 2.35; this system has 2.31"}}


def record(home, **entries):
    Prefix(home / "prefix").write_state({"core": {"name": "Core", "group": "core", "health": {"state": "verified"}}, **entries})


def test_status_says_which_installed_parts_cannot_start_and_exits_non_zero(home, capsys):
    record(home, gnina=BROKEN, seqkit={"name": "seqkit", "group": "extra", "health": {"state": "unverified"}})
    assert cli.main(["status"]) == 1
    out = capsys.readouterr().out
    assert "  [ok] core" in out and "  [ok] seqkit" in out
    assert "[ok] gnina" not in out
    assert "  [!!] gnina" in out and "cannot start" in out and "needs glibc 2.35; this system has 2.31" in out and "E_GLIBC_TOO_OLD" in out


def test_status_of_a_healthy_install_is_unchanged(home, capsys):
    record(home)
    assert cli.main(["status"]) == 0
    out = capsys.readouterr().out
    assert "  [ok] core" in out and "[!!]" not in out
    assert cli.main(["--prefix", str(home / "elsewhere"), "status"]) == 0 and "(nothing installed)" in capsys.readouterr().out


def test_list_does_not_mark_a_part_that_cannot_start_as_installed(home, capsys):
    record(home, gnina=BROKEN)
    assert cli.main(["list"]) == 0
    rows = {m.group(3): m.group(1) for m in (re.match(r"^\[(.)\] \[(..)\] (\S+)", line) for line in capsys.readouterr().out.splitlines()) if m}
    assert rows["core"] == "x" and rows["seqkit"] == " "
    assert rows["gnina"] == "!"                                              # installed, but it cannot start: not an `x`
    assert cli.main(["list", "--json"]) == 0
    listed = {row["id"]: row for row in json.loads(capsys.readouterr().out)}
    assert listed["gnina"]["installed"] is True and listed["gnina"]["health"] == "cannot_start"
    assert listed["core"]["health"] == "verified" and listed["seqkit"]["installed"] is False and listed["seqkit"]["health"] is None


# ---- F120: a relative --prefix --------------------------------------------------------------------------------------------------
def test_a_relative_prefix_is_made_absolute_before_the_server_inherits_it(home, monkeypatch):
    """The detached server starts in the data folder: a relative LIGANDRY_HOME would name another folder there."""
    monkeypatch.chdir(home)
    parsed = cli.build_parser().parse_args(["--prefix", "rel/prefix", "status"])
    assert cli._prefix(parsed).root == home / "rel" / "prefix"
    assert cli._prefix(cli.build_parser().parse_args(["--prefix", "~/mine", "status"])).root == home / "userhome" / "mine"
    seen = {}
    monkeypatch.setattr(cli, "cmd_open", lambda args: seen.update(home=os.environ.get("LIGANDRY_HOME")) or 0)
    assert cli.main(["open", "--prefix", "rel/prefix"]) == 0
    assert seen["home"] == str(home / "rel" / "prefix")
    monkeypatch.setenv("LIGANDRY_HOME", "elsewhere")                         # the environment variable is held to the same rule
    assert cli.main(["open"]) == 0
    assert seen["home"] == str(home / "elsewhere")


# ---- F123: update --yes --------------------------------------------------------------------------------------------------------
def test_a_failed_update_check_of_the_preconditions_leaves_the_running_server_alone(update_env, fake_server, capsys):
    """No managed launcher (a git checkout, E_DEV_INSTALL) is known before anything is downloaded; it must not cost the user their server."""
    register(update_env, fake_server.pid)
    assert cli.main(["update", "--yes", "--json"]) == 1
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is False and out["code"] == "E_DEV_INSTALL"
    assert fake_server.poll() is None and cli._is_our_server(cli._read_registration())
    assert (update_env / "data" / "server.json").exists()


def test_every_precondition_failure_is_reported_before_the_server_is_stopped(update_env, fake_server, monkeypatch, capsys):
    register(update_env, fake_server.pid)
    for code in ("E_OFFLINE", "E_CHECKSUM", "E_WHEEL_INVALID", "E_MISSING_UV"):
        def refuse(*a, _code=code, **k):
            raise updater.UpdateError(_code, f"{_code} happened", cause="because", status=409)
        monkeypatch.setattr(updater, "prepare_self_update", refuse)
        assert cli.main(["update", "--yes", "--json"]) == 1
        assert json.loads(capsys.readouterr().out)["code"] == code
        assert fake_server.poll() is None
    assert cli.main(["update", "--yes"]) == 1
    assert "stopped" not in capsys.readouterr().out.lower()


def test_the_server_stops_only_between_the_download_and_the_install_and_the_download_is_cleaned_up(update_env, fake_server, monkeypatch, capsys):
    register(update_env, fake_server.pid)
    prepared = prepared_at(update_env)
    order = []
    monkeypatch.setattr(updater, "prepare_self_update", lambda *a, **k: order.append("prepare") or prepared)
    monkeypatch.setattr(cli, "cmd_stop", lambda args: order.append("stop") or 0)
    monkeypatch.setattr(updater, "install_prepared", lambda p: order.append("install") or {"previous_version": "0.0.1", "installed_version": "9.9.9",
                                                                                           "sha256": p.sha256, "launcher_python": str(p.launcher_py)})
    assert cli.main(["update", "--yes"]) == 0
    assert order == ["prepare", "stop", "install"]
    out = capsys.readouterr().out
    assert "updated from 0.0.1" in out and "ligandry open" in out
    assert not prepared.tmp_dir.exists()


def test_when_the_install_fails_the_user_is_told_the_server_was_stopped_and_how_to_start_it(update_env, fake_server, monkeypatch, capsys):
    register(update_env, fake_server.pid)
    prepared = prepared_at(update_env)
    monkeypatch.setattr(updater, "prepare_self_update", lambda *a, **k: prepared)

    def broken(p):
        raise updater.UpdateError("E_INSTALL_FAILED", "uv pip install could not upgrade the launcher environment.", cause="disk full", status=500)

    monkeypatch.setattr(updater, "install_prepared", broken)
    assert cli.main(["update", "--yes"]) == 1
    out = capsys.readouterr().out
    assert "uv pip install could not upgrade" in out and "disk full" in out
    assert "ligandry open" in out and "was stopped" in out
    assert not cli._pid_alive(fake_server.pid)                               # it was stopped for the install, as the message says
    assert not prepared.tmp_dir.exists()


def test_a_failed_install_says_so_in_json_too(update_env, fake_server, monkeypatch, capsys):
    register(update_env, fake_server.pid)
    monkeypatch.setattr(updater, "prepare_self_update", lambda *a, **k: prepared_at(update_env))
    monkeypatch.setattr(updater, "install_prepared", lambda p: (_ for _ in ()).throw(updater.UpdateError("E_INSTALL_FAILED", "uv pip install failed", status=500)))
    assert cli.main(["update", "--yes", "--json"]) == 1
    out = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert out["code"] == "E_INSTALL_FAILED" and out["server_stopped"] is True


def test_an_update_is_refused_while_an_installation_runs(update_env, fake_server, monkeypatch, capsys):
    register(update_env, fake_server.pid)
    Prefix(update_env / "prefix").root.mkdir(parents=True, exist_ok=True)
    (update_env / "prefix" / ".install.lock").write_text(json.dumps({"pid": os.getpid(), "install_id": "aaaaaaaaaaaa", "started_at": "2026-12-05T00:00:00Z", "face": "browser"}))
    monkeypatch.setattr(updater, "prepare_self_update", lambda *a, **k: pytest.fail("nothing is downloaded for an update that is refused"))
    assert cli.main(["update", "--yes", "--json"]) == 1
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is False and out["code"] == "E_LOCKED" and "installation" in out["title"].lower()
    assert fake_server.poll() is None


def test_an_update_is_refused_while_a_screen_runs_on_the_server_that_would_be_stopped(update_env, fake_server, monkeypatch, capsys):
    register(update_env, fake_server.pid)
    store = RunStore(update_env / "data" / "ligandry.db")
    run_id = store.create_run("a screen", {})
    store.set_status(run_id, "running")
    store.close()
    monkeypatch.setattr(updater, "prepare_self_update", lambda *a, **k: pytest.fail("nothing is downloaded for an update that is refused"))
    assert cli.main(["update", "--yes", "--json"]) == 1
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is False and out["code"] == "E_RUN_ACTIVE" and "screen" in out["title"].lower()
    assert fake_server.poll() is None
    (update_env / "data" / "server.json").unlink()                          # no server to stop: a leftover 'running' row is nobody's work
    monkeypatch.setattr(updater, "prepare_self_update", lambda *a, **k: (_ for _ in ()).throw(updater.UpdateError("E_DEV_INSTALL", "no launcher")))
    assert cli.main(["update", "--yes", "--json"]) == 1
    assert json.loads(capsys.readouterr().out)["code"] == "E_DEV_INSTALL"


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
