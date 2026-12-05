"""The local backend keeps draining and keeps account of its process groups (cluster B5: F007, F080, F289, and F138 of B9).

F007 / F080: the thread that reads an engine's output died when the log function raised or when one byte was not UTF-8; nothing
then drained the pipe, the engine blocked in write() once 64 KB were buffered, and `run()` waited for ever (no default timeout).

F289 / F138: stopping the server (`ligandry stop`, Quit, SIGTERM) ended it and left the engines running, still writing into the
screen's folder, and Continue started a second copy next to the first. The engines here are harmless stand-ins (`sleep`), never
a real docking.
"""

import asyncio
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from ligandry import cli
from ligandry.api import runstate
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.backends import BackendError, CancelledError, LocalBackend
from ligandry.backends.local import PROCESSES
from ligandry.engines import REGISTRY, Engine, EngineStatus, Ligand, register
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore

REPO = str(Path(__file__).resolve().parents[1])
SLEEPER = "import os, time; print(os.getpid(), flush=True); time.sleep(300)"
NOISY = "import os\nprint(os.getpid(), flush=True)\nfor i in range(3000000):\n    print('x' * 60)"
GROUP = ("import os, signal, subprocess, sys, time\n"
         "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
         "child = subprocess.Popen([sys.executable, '-c', 'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(300)'])\n"
         "print(os.getpid(), child.pid, flush=True)\n"
         "time.sleep(300)\n")


def exists(pid: int) -> bool:
    """Whether the pid is still in the process table (a zombie that nobody reaped is)."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def wait_for(what, predicate, timeout=15.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError(f"timed out after {timeout:g} s waiting for {what}")


def go(backend, cmd, log, cancel=None, timeout=None):
    """`backend.run` in a thread, so a defect that blocks it fails the test instead of stalling the suite."""
    box = {}

    def work():
        try:
            box["rc"] = backend.run(cmd, None, None, log, cancel, timeout)
        except BaseException as exc:                       # noqa: BLE001
            box["exc"] = exc

    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    return thread, box


@pytest.fixture
def ledger(tmp_path):
    folder = tmp_path / "engine-processes"
    PROCESSES.attach(folder)
    yield folder
    PROCESSES.attach(None)


@pytest.fixture(autouse=True)
def nothing_left_running():
    """A test of this module leaves no engine group behind (a group another module's test left is not this test's to judge or end)."""
    from ligandry.backends import local

    before = {entry["pid"] for entry in PROCESSES.live()}
    yield
    PROCESSES.reopen()
    leftovers = [entry for entry in PROCESSES.live() if entry["pid"] not in before]
    for entry in leftovers:
        local._end_group(entry["pgid"], None, 1.0)
    assert leftovers == [], "a test left an engine group running"


# ---- F007: a log function that raises -------------------------------------------------------------------------------------
def test_a_log_function_that_raises_stops_the_engine_instead_of_hanging_the_run():
    calls, pids = [], []

    def log(line):
        calls.append(line)
        if len(calls) == 1:
            pids.append(int(line))
        if len(calls) == 4:
            raise OSError(28, "No space left on device")

    cancel = threading.Event()
    thread, box = go(LocalBackend(), [sys.executable, "-c", NOISY], log, cancel)
    thread.join(20)
    hung = thread.is_alive()
    cancel.set()                                              # the cleanup of a run that is hung: never leave the engine behind
    thread.join(20)
    assert not hung, "run() is blocked: nothing drains the engine's pipe"
    error = box["exc"]
    assert isinstance(error, BackendError) and "No space left on device" in str(error) and "OSError" in str(error)
    assert "could not be handled" in str(error) and isinstance(error.__cause__, OSError)
    assert len(calls) == 4                                    # the engine was stopped, not read to its end
    assert not exists(pids[0])


def test_a_log_function_that_raises_on_every_line_still_ends_in_seconds():
    pids = []

    def log(line):
        if not pids:
            pids.append(int(line))                            # the engine's first line is its pid
        raise ValueError("parser bug")

    t0 = time.monotonic()
    thread, box = go(LocalBackend(), [sys.executable, "-c", NOISY], log)
    thread.join(20)
    assert not thread.is_alive() and time.monotonic() - t0 < 15
    assert isinstance(box["exc"], BackendError) and "ValueError: parser bug" in str(box["exc"])
    assert not exists(pids[0])


def test_a_log_function_that_never_raises_sees_every_line_and_the_exit_code():
    lines = []
    rc = LocalBackend().run([sys.executable, "-c", "print('a'); print('b'); raise SystemExit(3)"], None, None, lines.append)
    assert rc == 3 and lines == ["a", "b"]


# ---- F080: bytes that are not UTF-8 ---------------------------------------------------------------------------------------
def test_a_byte_that_is_not_utf8_does_not_end_the_reading():
    lines = []
    script = ("import sys\n"
              "sys.stdout.buffer.write(b'Error: cannot open /home/jos\\xe9/maps.fld\\n'); sys.stdout.buffer.flush()\n"
              "for i in range(6000):\n    print('line', i)\n")                           # more than the 64 KB a pipe holds
    thread, box = go(LocalBackend(), [sys.executable, "-c", script], lines.append)
    thread.join(20)
    assert not thread.is_alive(), "the engine is blocked on a pipe nobody reads"
    assert box == {"rc": 0} and len(lines) == 6001
    assert lines[0] == "Error: cannot open /home/jos�/maps.fld" and lines[-1] == "line 5999"


# ---- ending a group ---------------------------------------------------------------------------------------------------------
def test_a_cancel_ends_the_whole_group_including_what_ignores_sigterm_and_leaves_no_zombie():
    pids, seen = [], threading.Event()

    def log(line):
        pids.extend(int(p) for p in line.split())
        seen.set()

    cancel = threading.Event()
    thread, box = go(LocalBackend(term_grace=0.5), [sys.executable, "-c", GROUP], log, cancel)
    assert seen.wait(15) and len(pids) == 2
    t0 = time.monotonic()
    cancel.set()
    thread.join(20)
    assert isinstance(box["exc"], CancelledError) and time.monotonic() - t0 < 10
    assert [exists(p) for p in pids] == [False, False]        # the leader reaped, the grandchild gone


def test_a_timeout_ends_the_group_too():
    pids = []

    def log(line):
        if line[0].isdigit():                                 # the engine's pids; the other line is "timed out after 0s"
            pids.extend(int(p) for p in line.split())

    thread, box = go(LocalBackend(term_grace=0.5), [sys.executable, "-c", GROUP], log, timeout=1.0)
    thread.join(20)
    assert box == {"rc": 124} and len(pids) == 2 and [exists(p) for p in pids] == [False, False]


# ---- F289: the account ------------------------------------------------------------------------------------------------------
def test_every_live_group_has_a_record_naming_the_process_and_the_server(ledger):
    pids, seen = [], threading.Event()
    cancel = threading.Event()
    thread, box = go(LocalBackend(owner="abc123abc123"), [sys.executable, "-c", SLEEPER], lambda line: (pids.append(int(line)), seen.set()), cancel)
    assert seen.wait(15)
    [entry] = PROCESSES.live()
    assert entry["pid"] == entry["pgid"] == pids[0] and entry["owner"] == "abc123abc123" and entry["server"]["pid"] == os.getpid()
    assert entry["start"] is not None and entry["boot"] and entry["server"]["start"] is not None
    [path] = ledger.glob("*.json")
    assert path.name == f"{pids[0]}.json" and json.loads(path.read_text()) == entry
    cancel.set()
    thread.join(20)
    assert PROCESSES.live() == [] and list(ledger.glob("*.json")) == []                    # the account is cleared as the group ends


def test_terminate_all_ends_every_group_at_once_and_the_runs_see_it(ledger):
    pids, ready = {}, {i: threading.Event() for i in range(2)}
    threads = []
    for i in range(2):
        def log(line, i=i):
            pids[i] = int(line)
            ready[i].set()
        threads.append(go(LocalBackend(owner=f"owner{i}"), [sys.executable, "-c", SLEEPER], log))
    assert all(r.wait(15) for r in ready.values())
    assert sorted(e["owner"] for e in PROCESSES.live()) == ["owner0", "owner1"]
    assert PROCESSES.terminate_all(grace=3.0) == 2
    for thread, box in threads:
        thread.join(20)
        assert not thread.is_alive() and box["rc"] < 0                               # ended by a signal; no cancel was set
    assert [exists(p) for p in pids.values()] == [False, False]


def test_nothing_new_starts_once_the_server_is_shutting_down():
    PROCESSES.close()
    with pytest.raises(BackendError, match="shutting down"):
        LocalBackend().run([sys.executable, "-c", "print(1)"], None, None, lambda line: None)


def test_a_group_that_starts_just_as_the_server_closes_is_ended_not_left_behind(monkeypatch):
    """The shutdown takes its list of groups under a lock; a group that is created after the list was taken must not escape it."""
    from types import SimpleNamespace

    from ligandry.backends import local

    started = []

    def popen(*args, **kwargs):
        proc = subprocess.Popen(*args, **kwargs)
        started.append(proc.pid)
        PROCESSES.close()                                    # the server begins to shut down between the check and the account
        return proc

    monkeypatch.setattr(local, "subprocess", SimpleNamespace(Popen=popen, PIPE=subprocess.PIPE, STDOUT=subprocess.STDOUT))
    with pytest.raises(BackendError, match="shutting down"):
        LocalBackend(term_grace=0.5).run([sys.executable, "-c", SLEEPER], None, None, lambda line: None)
    assert started and not exists(started[0]) and PROCESSES.live() == []


def test_an_account_folder_that_cannot_be_made_leaves_the_account_in_memory(tmp_path):
    not_a_folder = tmp_path / "file"
    not_a_folder.write_text("x")
    PROCESSES.attach(not_a_folder / "engine-processes")                       # `serve` must still start on a data folder it cannot write to
    try:
        seen, cancel = threading.Event(), threading.Event()
        thread, box = go(LocalBackend(owner="abc123abc123"), [sys.executable, "-c", SLEEPER], lambda line: seen.set(), cancel)
        assert seen.wait(15) and [e["owner"] for e in PROCESSES.live()] == ["abc123abc123"]
        cancel.set()
        thread.join(20)
        assert PROCESSES.live() == []
    finally:
        PROCESSES.attach(None)


# ---- F289: the server's shutdown --------------------------------------------------------------------------------------------
class Sleeper(Engine):
    id, name, component, capabilities = "fx-sleeper", "Sleeper", "fx-sleeper", frozenset()

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        return [str(executable), "-c", SLEEPER]

    def parse(self, job, stdout):
        raise AssertionError("a stopped molecule is never parsed")


def test_the_servers_shutdown_stops_the_screens_and_ends_their_engines(tmp_path):
    register(Sleeper())
    try:
        store = RunStore(tmp_path / "db.sqlite")
        rid = store.create_run("t", {})
        events = []
        camp = Campaign(store, rid, tmp_path / "rec.pdb", [Ligand(f"l{i}") for i in range(4)], [EngineRun("fx-sleeper", workers=2)],
                        tmp_path, tmp_path / "work", on_event=events.append)
        status = []

        def work():
            try:
                status.append(camp.run())
            finally:
                runstate.active().pop(rid, None)

        runstate.active()[rid] = camp
        thread = threading.Thread(target=work, daemon=True)
        thread.start()
        wait_for("two molecules in flight", lambda: (camp.discarding() or {}).get("ligands") == 2 and len(PROCESSES.live()) == 2)
        pids = [e["pid"] for e in PROCESSES.live()]
        assert {e["owner"] for e in PROCESSES.live()} == {rid}                 # the groups are recorded as this screen's
        t0 = time.monotonic()
        answer = runstate.shutdown(wait=20)
        thread.join(20)
        assert not thread.is_alive() and status == ["stopped"] and time.monotonic() - t0 < 15
        assert answer["stopped"] == [rid] and answer["still_running"] == []
        assert [exists(p) for p in pids] == [False, False] and PROCESSES.live() == []
        assert store.get_run(rid)["status"] == "stopped" and runstate.active() == {}
        # the stop is the Stop button's: the molecules in flight are discarded and redone on Continue, never recorded as failures
        assert store.counts(rid) == {"done": 0, "failed": 0, "skipped": 0}
        assert store.get_run(rid)["meta"]["stopped_batch"]["discarded"] == 2
        assert runstate.closing()
        assert runstate.shutdown(wait=1)["stopped"] == []                       # a second call finds nothing left to do
    finally:
        REGISTRY.pop("fx-sleeper", None)
        runstate.active().pop(rid, None)


def test_a_start_that_is_being_registered_finishes_before_the_shutdown_takes_its_list_of_screens():
    """`_launch` registers its campaign under LAUNCH_LOCK: the shutdown closes the door and lists the screens under the same lock, so a
    screen is either on the list (and stopped) or refused, never started behind the shutdown's back."""
    holding, release, finished = threading.Event(), threading.Event(), threading.Event()

    def launching():
        with runstate.LAUNCH_LOCK:
            holding.set()
            release.wait(20)

    launcher = threading.Thread(target=launching, daemon=True)
    launcher.start()
    assert holding.wait(10)
    answer = {}
    stopper = threading.Thread(target=lambda: (answer.update(runstate.shutdown(wait=1)), finished.set()), daemon=True)
    stopper.start()
    assert not finished.wait(0.5) and not PROCESSES.closed          # it waits for the launch that is in progress
    release.set()
    assert finished.wait(15) and PROCESSES.closed and answer["stopped"] == []
    launcher.join(10)
    stopper.join(10)


def test_a_screen_cannot_start_while_the_server_is_shutting_down(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    (tmp_path / "rec.pdb").write_text("")

    class Fake(Sleeper):
        id = "fx-fake"

    register(Fake())
    try:
        client = make_client(app)
        PROCESSES.close()
        r = client.post("/api/runs", json={"name": "t", "receptor": str(tmp_path / "rec.pdb"), "ligands": [{"name": "aa"}],
                                           "engines": [{"engine_id": "fx-fake"}]})
        assert r.status_code == 503 and r.json()["error"]["code"] == "E_SHUTTING_DOWN"
        assert r.json()["error"]["effect"].startswith("Nothing started.")
        assert client.get("/api/runs").json() == []                                       # a refused start leaves no screen behind
    finally:
        REGISTRY.pop("fx-fake", None)


def test_the_server_ends_what_it_runs_before_it_waits_for_its_connections(monkeypatch):
    """uvicorn's own shutdown waits for every open connection (the page's event streams) before it stops the application."""
    import uvicorn

    order = []

    async def base_shutdown(self, sockets=None):
        order.append("connections")

    monkeypatch.setattr(uvicorn.Server, "shutdown", base_shutdown)
    monkeypatch.setattr(runstate, "shutdown", lambda *a, **k: order.append("engines"))
    server = cli._engines_first_server(uvicorn)(uvicorn.Config(app))
    asyncio.run(server.shutdown())
    assert order == ["engines", "connections"]


def test_serve_swaps_uvicorns_server_class_only_for_the_run_and_puts_the_original_back():
    """`uvicorn.run` takes no server class; `ligandry serve` keeps calling it (the tests of `serve` stub it) and swaps the name it looks the
    class up by for the duration of the call."""
    import importlib

    import uvicorn

    main_module = importlib.import_module("uvicorn.main")
    original = main_module.Server
    with cli._engines_first(uvicorn):
        swapped = main_module.Server
        assert swapped is not original and issubclass(swapped, original) and "shutdown" in vars(swapped)
    assert main_module.Server is original
    with pytest.raises(SystemExit):                                  # a server that did not start exits with 3 through the block
        with cli._engines_first(uvicorn):
            raise SystemExit(3)
    assert main_module.Server is original


SERVE_LIKE = r'''
import asyncio, os, sys, threading
from pathlib import Path
import uvicorn
from starlette.applications import Starlette
from starlette.responses import PlainTextResponse, StreamingResponse
from starlette.routing import Route
from ligandry import cli
from ligandry.backends import LocalBackend
from ligandry.backends.local import PROCESSES

port, folder, pidfile = int(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
PROCESSES.attach(folder)


async def start(request):
    def engine():
        LocalBackend(owner="abcabcabcabc").run([sys.executable, "-c", "import os, time; print(os.getpid(), flush=True); time.sleep(300)"],
                                               None, None, lambda line: pidfile.write_text(line))
    threading.Thread(target=engine, daemon=True).start()
    return PlainTextResponse("started")


async def stream(request):
    async def events():
        while True:
            yield b"data: still here\n\n"
            await asyncio.sleep(0.2)
    return StreamingResponse(events(), media_type="text/event-stream")


app = Starlette(routes=[Route("/start", start), Route("/stream", stream)])
with cli._engines_first(uvicorn):                     # what `ligandry serve` wraps around uvicorn.run
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
'''


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def test_sigterm_to_a_server_ends_its_engines_even_while_a_page_holds_an_event_stream_open(tmp_path):
    """`ligandry stop` and Quit send SIGTERM. The page keeps an event stream open for as long as a screen runs, and uvicorn waits for it
    before it stops the application, so a hook that waited for that (a lifespan shutdown) never ran before `ligandry stop` killed the server."""
    port, folder, pidfile = free_port(), tmp_path / "engine-processes", tmp_path / "engine.pid"
    script = tmp_path / "serve_like.py"
    script.write_text(SERVE_LIKE)
    server = subprocess.Popen([sys.executable, str(script), str(port), str(folder), str(pidfile)], env={**os.environ, "PYTHONPATH": REPO},
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
    stream = None
    try:
        def answers():
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=1):
                    return True
            except OSError:
                return False

        wait_for("the server to listen", answers, 90)                         # it imports Ligandry first: slow on a busy machine
        with socket.create_connection(("127.0.0.1", port), timeout=5) as one:
            one.sendall(b"GET /start HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
            assert b"started" in one.makefile("rb").read()
        wait_for("the engine to start", lambda: pidfile.exists() and pidfile.read_text().strip().isdigit(), 60)
        engine_pid = int(pidfile.read_text())
        assert exists(engine_pid) and len(list(folder.glob("*.json"))) == 1
        stream = socket.create_connection(("127.0.0.1", port), timeout=5)                 # the page's event stream, open and never ending
        stream.sendall(b"GET /stream HTTP/1.1\r\nHost: x\r\n\r\n")
        assert b"200" in stream.recv(200)
        server.send_signal(signal.SIGTERM)
        wait_for("the engine to end", lambda: not exists(engine_pid), 60)
        wait_for("its record to be cleared", lambda: not list(folder.glob("*.json")), 20)
    finally:
        if stream is not None:
            stream.close()
        try:
            os.killpg(server.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        server.wait(timeout=10)
        server.stdout.close()


# ---- F289: what a server that died left behind ----------------------------------------------------------------------------------
DEAD_SERVER = r'''
import sys, threading, time
from pathlib import Path
from ligandry.backends import LocalBackend
from ligandry.backends.local import PROCESSES

PROCESSES.attach(Path(sys.argv[1]))
threading.Thread(target=lambda: LocalBackend(owner="abcabcabcabc").run(
    [sys.executable, "-c", "import os, time; print(os.getpid(), flush=True); time.sleep(300)"], None, None,
    lambda line: print(line, flush=True)), daemon=True).start()
time.sleep(300)
'''


def start_a_server_with_an_engine(tmp_path, folder):
    script = tmp_path / "dead_server.py"
    script.write_text(DEAD_SERVER)
    server = subprocess.Popen([sys.executable, str(script), str(folder)], env={**os.environ, "PYTHONPATH": REPO}, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, start_new_session=True)
    engine_pid = int(server.stdout.readline())                  # blocks until the stand-in engine has printed its pid (the child imports Ligandry first)
    return server, engine_pid


def test_an_engine_that_a_dead_server_left_running_is_ended_at_the_next_start(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    folder = tmp_path / "data" / "engine-processes"
    server, engine = start_a_server_with_an_engine(tmp_path, folder)
    try:
        assert exists(engine) and len(list(folder.glob("*.json"))) == 1
        server.kill()                                                      # no shutdown hook runs: the engine is an orphan
        server.wait(timeout=10)
        assert exists(engine)                                              # this is what a stop used to leave behind
        cli._end_orphaned_engines()
        wait_for("the orphan to end", lambda: not exists(engine), 10)
        assert list(folder.glob("*.json")) == []
        err = capsys.readouterr().err
        assert f"(process {engine})" in err and "which an earlier Ligandry left running for screen abcabcabcabc" in err
    finally:
        try:
            os.kill(engine, signal.SIGKILL)
        except ProcessLookupError:
            pass
        server.stdout.close()
        PROCESSES.attach(None)


def test_an_engine_whose_server_is_still_running_is_not_an_orphan(tmp_path):
    folder = tmp_path / "engine-processes"
    server, engine = start_a_server_with_an_engine(tmp_path, folder)
    try:
        PROCESSES.attach(folder)
        assert PROCESSES.reconcile(grace=1.0) == [] and exists(engine) and len(list(folder.glob("*.json"))) == 1
    finally:
        os.killpg(server.pid, signal.SIGKILL)
        os.kill(engine, signal.SIGKILL)
        server.wait(timeout=10)
        server.stdout.close()
        PROCESSES.attach(None)


def test_a_pid_the_system_gave_to_something_else_is_never_touched(tmp_path):
    """A record names a process by pid AND start time AND boot. A recycled pid has the wrong start time: it is left alone."""
    folder = tmp_path / "engine-processes"
    PROCESSES.attach(folder)
    bystander = subprocess.Popen(["sleep", "300"], start_new_session=True)             # a group leader, as an engine is, but not the recorded one
    inside_our_group = subprocess.Popen(["sleep", "300"])
    try:
        boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        dead_server = {"pid": 4_194_000, "start": 1}
        stat = Path(f"/proc/{bystander.pid}/stat").read_text().rsplit(")", 1)[1].split()
        right_start = int(stat[19])
        records = {
            "wrong_start": {"pid": bystander.pid, "pgid": bystander.pid, "start": right_start + 12345, "boot": boot, "server": dead_server},
            "wrong_boot": {"pid": bystander.pid, "pgid": bystander.pid, "start": right_start, "boot": "another-boot", "server": dead_server},
            "no_start": {"pid": bystander.pid, "pgid": bystander.pid, "start": None, "boot": boot, "server": dead_server},
            "not_a_leader": {"pid": inside_our_group.pid, "pgid": inside_our_group.pid, "boot": boot, "server": dead_server,
                             "start": int(Path(f"/proc/{inside_our_group.pid}/stat").read_text().rsplit(")", 1)[1].split()[19])},
        }
        for name, entry in records.items():
            (folder / f"{name}.json").write_text(json.dumps({"cmd": "sleep", "owner": None, **entry}))
        (folder / "damaged.json").write_text("{not json")
        assert PROCESSES.reconcile(grace=1.0) == []
        assert bystander.poll() is None and inside_our_group.poll() is None
        assert list(folder.glob("*.json")) == []                                           # every record is forgotten
        # and the right record does end it
        (folder / "right.json").write_text(json.dumps({"pid": bystander.pid, "pgid": bystander.pid, "start": right_start, "boot": boot,
                                                       "cmd": "sleep", "owner": None, "server": dead_server}))
        assert [e["pid"] for e in PROCESSES.reconcile(grace=2.0)] == [bystander.pid]
        assert bystander.wait(timeout=10) < 0
    finally:
        for p in (bystander, inside_our_group):
            p.kill()
            p.wait()
        PROCESSES.attach(None)
