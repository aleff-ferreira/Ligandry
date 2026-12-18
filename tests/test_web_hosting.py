"""Serving the interface (UX_SPEC 3.2, 10.9) and the launcher (3.3 to 3.5): detached server, link, open, stop."""

import io
import json
import os
import re
import signal
import socket
import stat
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import get_args, get_origin

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import BaseModel
from starlette.responses import JSONResponse, Response

from ligandry import __version__, cli
from ligandry.api import session
from ligandry.api.app import NO_INTERFACE, WEB_DIR, api_routes, app, build_app, web_state
from ligandry.api.session import make_client

BASE = "http://127.0.0.1:8000"
ROOT = Path(__file__).resolve().parent.parent
PLACEHOLDER_DIR = ROOT / "apps" / "web" / "placeholder"      # the committed placeholder (W9); ligandry/web may hold a build


def built_site(root):
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><html><head><title>Ligandry</title></head><body>built</body></html>")
    (root / "assets" / "app-abc123.js").write_text("console.log(1)")
    return root


# ---- 3.2, 10.9: the page ------------------------------------------------------------------------------------------------------------
def test_the_committed_placeholder_is_marked_and_never_served():
    assert web_state(PLACEHOLDER_DIR) == "placeholder"         # what ensure-web.mjs copies when no build exists (10.9)
    assert 'name="ligandry-placeholder"' in (PLACEHOLDER_DIR / "index.html").read_text()
    assert web_state(WEB_DIR) in ("placeholder", "built")      # the package dir holds either; never anything else
    c = TestClient(build_app(PLACEHOLDER_DIR), base_url=BASE)
    r = c.get("/")
    assert r.status_code == 503 and NO_INTERFACE in r.text and "<title>Ligandry</title>" in r.text
    assert c.get("/screens/new/target").status_code == 503
    health = c.get("/api/health").json()
    assert {k: health[k] for k in ("status", "version", "web")} == {"status": "ok", "version": __version__, "web": "placeholder"}
    assert health["uptime_s"] >= 0 and health["features_url"] == "/api/system"          # contract 12
    assert c.get("/docs").status_code == 503 and "swagger" not in c.get("/docs").text.lower()      # no docs page loading scripts from a CDN (F142)


def test_a_built_interface_is_served_with_spa_fallback_and_cache_rules(tmp_path):
    site = build_app(built_site(tmp_path / "web"))
    c = make_client(site)
    home = c.get("/")
    assert home.status_code == 200 and "<title>Ligandry</title>" in home.text
    assert home.headers["cache-control"] == "no-cache"
    deep = c.get("/screens/new/target")
    assert deep.text == home.text and deep.headers["cache-control"] == "no-cache"    # client-side route survives a reload
    asset = c.get("/assets/app-abc123.js")
    assert asset.status_code == 200 and asset.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert c.get("/api/health").json()["web"] == "built"       # the API is not shadowed by the fallback
    r = c.get("/api/nope")
    assert r.status_code == 404 and r.json()["code"] == "E_NOT_FOUND"
    assert c.get("/docs").text == home.text and c.get("/redoc").text == home.text                  # no docs pages (F142): a route of the page like any other
    assert c.get("/assets/old-hash.js").status_code == 404                                         # a bundle that is gone is not the shell (F147)


def test_a_missing_build_is_reported_not_served(tmp_path):
    site = build_app(tmp_path / "nowhere")
    c = TestClient(site, base_url=BASE)
    assert c.get("/api/health").json()["web"] == "missing" and c.get("/").status_code == 503
    r = c.get("/api/nope")                                     # SEC-4: not signed in, the guard answers before any route
    assert r.status_code == 401 and r.json()["code"] == "E_NOT_SIGNED_IN"
    r = make_client(site).get("/api/nope")
    assert r.status_code == 404 and r.json()["code"] == "E_NOT_FOUND"


def test_the_web_dir_can_be_overridden_for_development(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_WEB_DIR", str(built_site(tmp_path / "site")))
    c = TestClient(build_app(), base_url=BASE)
    assert c.get("/api/health").json()["web"] == "built" and c.get("/").status_code == 200


# ---- 11.1 rule 1: response models -----------------------------------------------------------------------------------------------
LEGACY_UNTYPED: set = set()        # routes without a model yet; the list only shrinks. Empty: every route has one (B5's runs, results, poses and export routes went last)


def _typed(route: APIRoute) -> bool:
    model = route.response_model
    if isinstance(model, type) and issubclass(model, BaseModel):
        return True
    if get_origin(model) is not None:
        args = [a for a in get_args(model) if isinstance(a, type) and issubclass(a, BaseModel)]
        if args:
            return True
    for spec in (route.responses or {}).values():
        if isinstance(spec, dict) and isinstance(spec.get("model"), type) and issubclass(spec["model"], BaseModel):
            return True
    streamed = isinstance(route.response_class, type) and issubclass(route.response_class, Response) \
        and not issubclass(route.response_class, JSONResponse)
    return streamed and bool(route.responses or route.response_class.media_type)


def test_every_new_api_route_has_a_response_model():
    served = [s for s in api_routes(app) if s.path.startswith("/api/")]
    assert len(served) > 40, "the flattener must see the included routers' routes, not only the app's own"
    untyped = {f"{'/'.join(sorted(s.methods))} {s.path}" for s in served if not _typed(s.route)}
    assert untyped <= LEGACY_UNTYPED, f"{sorted(untyped - LEGACY_UNTYPED)} have no Pydantic response model (UX_SPEC 11.1 rule 1)"
    assert {f"{'/'.join(sorted(s.methods))} {s.path}" for s in served} >= {"GET /api/system", "GET /api/status", "GET /api/settings",
                                                                         "PUT /api/settings", "GET /api/jobs", "GET /api/jobs/{job_id}"}


MODELS_MODULES = ("install", "preflight", "plan", "drafts", "receptors", "libraries", "samples", "machine", "settings", "jobs", "messages", "engines")


def test_every_route_of_the_models_modules_declares_a_real_model_or_its_media_types():
    """The strict reading of 11.1 rule 1 for the modules of the MODELS stream: no entry of their own in LEGACY_UNTYPED; a JSON route
    has a declared `response_model` (the main answer, validated by FastAPI), a file or a stream has `response_class` and its media
    types listed in `responses`, and every other documented answer is a model or content, never an empty promise."""
    checked = 0
    served_by_key: dict = {}
    for served in api_routes(app):
        served_by_key.setdefault(f"{'/'.join(sorted(served.methods))} {served.path}", []).append(served.route)
    for served in api_routes(app):
        route = served.route
        module = route.endpoint.__module__.rsplit(".", 1)[-1]
        if module not in MODELS_MODULES or not served.path.startswith("/api/"):
            continue
        key = f"{'/'.join(sorted(served.methods))} {served.path}"
        checked += 1
        if all(_typed(r) for r in served_by_key[key]):             # a path served twice is listed for the copy that routing reaches first
            assert key not in LEGACY_UNTYPED, f"{key} is typed now: remove it from LEGACY_UNTYPED"
        streamed = isinstance(route.response_class, type) and issubclass(route.response_class, Response) and not issubclass(route.response_class, JSONResponse)
        if streamed:
            assert (route.responses.get(200) or {}).get("content"), f"{key}: a file or a stream lists its media types under responses[200]"
        else:
            assert route.response_model is not None, f"{key}: a JSON route declares its response_model"
        for status, spec in (route.responses or {}).items():
            assert isinstance(spec, dict) and (spec.get("model") is not None or spec.get("content")), f"{key}: the documented {status} says nothing"
    assert checked > 80, "the flattener must see every module's routes"


def test_every_router_module_under_the_api_package_is_included():
    """app.py includes every `router` a module under ligandry.api exports, directly or nested in another's."""
    import importlib
    import pkgutil

    from fastapi import APIRouter

    import ligandry.api as api_pkg
    from ligandry.api.app import NESTED, router_modules

    served = {(m, s.path) for s in api_routes(app) for m in s.methods}
    with_router = []
    for module_info in pkgutil.iter_modules(api_pkg.__path__):
        module = importlib.import_module(f"ligandry.api.{module_info.name}")
        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            with_router.append(module_info.name)
            for route in router.routes:
                if isinstance(route, APIRoute) and module_info.name not in NESTED:      # a nested router's prefix is its parent's
                    assert all((m, route.path) in served for m in route.methods), (module_info.name, route.path)
    assert set(router_modules()) | NESTED == set(with_router)
    assert {"session", "jobs", "engines", "runs", "libraries", "messages", "machine", "settings"} <= set(router_modules())
    paths = {s.path for s in api_routes(app)}
    assert {"/api/health", "/api/system", "/api/status", "/api/settings", "/api/jobs", "/api/components", "/api/engines",
            "/api/runs/{run_id}/results"} <= paths                      # the nested results router is served too
    template = lambda path: re.sub(r"\{(\w+):\w+\}", r"{\1}", path)                  # OpenAPI writes a converter `{name:path}` as `{name}`
    assert set(app.openapi()["paths"]) >= {template(p) for p in paths if p.startswith("/api/")}   # and FastAPI agrees on every path
    assert app.routes[-1].name == "web"                                 # the page is mounted last


# ---- 3.3 to 3.5: the launcher ------------------------------------------------------------------------------------------------------
def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def http(url, method="GET", headers=None, data=None):
    request = urllib.request.Request(url, method=method, headers=headers or {}, data=data)
    with urllib.request.urlopen(request, timeout=5) as r:
        return r.status, r.headers, r.read()                  # HTTPMessage: case-insensitive (uvicorn sends `set-cookie`)


def link_in(text, port):
    found = re.search(r"http://127\.0\.0\.1:%d/#t=([0-9a-f]{32})" % port, text)
    assert found, text
    return found.group(0), found.group(1)


def sign_in(port, token):
    status, headers, _ = http(f"http://127.0.0.1:{port}/api/session", "POST", {"Content-Type": "application/json"},
                              json.dumps({"token": token}).encode())
    assert status == 201 and headers["Set-Cookie"].startswith("ligandry_sid=")        # contract 4.1
    return headers["Set-Cookie"].split(";")[0]


@pytest.fixture
def launcher(tmp_path, monkeypatch):
    """A built page, a private data folder and prefix, plain output; whatever server a test leaves behind is killed."""
    built_site(tmp_path / "web")
    monkeypatch.setenv("LIGANDRY_WEB_DIR", str(tmp_path / "web"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("NO_COLOR", "1")
    for name in ("LIGANDRY_BOOTSTRAP", "SSH_CONNECTION", "SSH_TTY"):
        monkeypatch.delenv(name, raising=False)
    yield tmp_path
    info = cli._read_registration()
    if info:
        try:
            os.kill(int(info["pid"]), signal.SIGKILL)
        except ProcessLookupError:
            pass


def test_setup_starts_a_detached_server_prints_the_link_and_stop_ends_it(launcher, capsys):
    port = free_port()
    assert cli.main(["setup", "--no-browser", "--no-wait", "--port", str(port)]) == 0
    out = capsys.readouterr().out
    assert "Ligandry setup  -  everything goes into" in out and "no sudo needed" in out
    assert f"[ok] Ligandry {__version__}  ready (Python" in out
    assert "[ok] Started         Ligandry is running on this computer only" in out
    assert "stop it with: ligandry stop" in out and "Press Enter" not in out and "\033[" not in out
    url, token = link_in(out, port)
    registration = launcher / "data" / "server.json"
    info = json.loads(registration.read_text())
    assert stat.S_IMODE(registration.stat().st_mode) == 0o600 and info["port"] == port
    assert os.getsid(info["pid"]) == info["pid"]               # its own session: closing the terminal never stops it
    assert json.loads(http(f"http://127.0.0.1:{port}/api/health")[2])["web"] == "built"
    cookie = sign_in(port, token)
    with pytest.raises(urllib.error.HTTPError) as refused:      # the link works once
        sign_in(port, token)
    assert refused.value.code == 401
    body = json.loads(http(f"http://127.0.0.1:{port}/api/system", headers={"Cookie": cookie})[2])
    assert body["features"]["session_token"] is True and "os:linux" in body["capabilities"]
    assert cli.main(["open", "--no-browser", "--no-wait"]) == 0  # reuses the running server with a fresh link
    out = capsys.readouterr().out
    assert "already running" in out and json.loads(registration.read_text())["pid"] == info["pid"]
    assert link_in(out, port)[1] != token
    assert cli.main(["stop"]) == 0 and "Ligandry is no longer running" in capsys.readouterr().out
    assert not registration.exists() and not cli._pid_alive(info["pid"])
    assert cli.main(["stop"]) == 0 and "Ligandry is not running." in capsys.readouterr().out


def test_quit_and_sign_out_stops_the_server(launcher, capsys):
    port = free_port()
    assert cli.main(["setup", "--no-browser", "--no-wait", "--port", str(port)]) == 0
    _, token = link_in(capsys.readouterr().out, port)
    pid = cli._read_registration()["pid"]
    cookie = sign_in(port, token)
    status, _, body = http(f"http://127.0.0.1:{port}/api/session", "DELETE", {"Cookie": cookie})
    assert status == 200 and json.loads(body)["stopping"] is True
    for _ in range(100):
        if not cli._pid_alive(pid):
            break
        time.sleep(0.1)
    assert not cli._pid_alive(pid) and cli._read_registration() is None
    assert cli.main(["open", "--no-browser", "--no-wait", "--port", str(port)]) == 0    # open starts it again
    assert "[ok] Started" in capsys.readouterr().out
    assert cli.main(["stop"]) == 0


def test_a_busy_port_moves_to_the_next_free_one(launcher, capsys):
    with socket.socket() as blocker:
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        busy = blocker.getsockname()[1]
        assert cli.main(["setup", "--no-browser", "--no-wait", "--port", str(busy)]) == 0
    out = capsys.readouterr().out
    port = cli._read_registration()["port"]
    assert port != busy and f"(port {port}; {busy} was busy)" in out and link_in(out, port)
    assert cli.main(["stop"]) == 0


def test_setup_refuses_the_placeholder_and_the_missing_page(launcher, monkeypatch, capsys):
    monkeypatch.setenv("LIGANDRY_WEB_DIR", str(PLACEHOLDER_DIR))
    assert cli.main(["setup", "--no-browser", "--no-wait"]) == 1
    assert NO_INTERFACE in capsys.readouterr().out and cli._read_registration() is None
    monkeypatch.setenv("LIGANDRY_WEB_DIR", str(launcher / "nowhere"))
    assert cli.main(["open", "--no-browser", "--no-wait"]) == 1


def test_headless_and_ssh_print_what_to_do(launcher, monkeypatch, capsys):
    monkeypatch.setattr(cli, "_is_wsl", lambda: False)
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    monkeypatch.setenv("SSH_CONNECTION", "10.0.0.2 5000 10.0.0.1 22")
    port = free_port()
    assert cli.main(["setup", "--no-wait", "--port", str(port)]) == 0     # no --no-browser: headless must not try
    out = capsys.readouterr().out
    assert "on any computer with a browser:   http://127.0.0.1:%d/#t=" % port in out
    assert f"ssh -L {port}:127.0.0.1:{port} " in out
    assert cli.main(["stop"]) == 0


def test_browser_launch_order_on_wsl_and_headless(monkeypatch, tmp_path):
    calls = []
    cwds = []

    class Launched:
        def __init__(self, cmd, **kw):
            calls.append(list(cmd))
            cwds.append(kw.get("cwd"))
            self.cmd = cmd

        def wait(self, timeout=None):
            exe = Path(self.cmd[0]).name.lower()
            return {"wslview": 127}.get(exe, 0)

    monkeypatch.setattr(cli, "_is_wsl", lambda: True)
    monkeypatch.setattr(cli.subprocess, "Popen", Launched)
    assert cli._open_browser("http://127.0.0.1:8000/#t=x") is True
    assert len(calls) == 2
    assert calls[0] == ["wslview", "http://127.0.0.1:8000/#t=x"]
    assert Path(calls[1][0]).name.lower() == "powershell.exe"
    assert "Start-Process 'http://127.0.0.1:8000/#t=x'" in calls[1]
    assert not any(Path(c[0]).name.lower() == "explorer.exe" for c in calls)

    # If both wslview and powershell.exe fail, cmd.exe /c start is tried as final WSL fallback; non-zero never counts as True.
    calls.clear()

    class AllFail(Launched):
        def wait(self, timeout=None):
            return 1

    monkeypatch.setattr(cli.subprocess, "Popen", AllFail)
    assert cli._open_browser("http://127.0.0.1:8000/#t=x") is False
    assert [Path(c[0]).name.lower() for c in calls] == ["wslview", "powershell.exe", "cmd.exe"]

    class Missing:
        def __init__(self, cmd, **kw):
            raise FileNotFoundError(cmd[0])

    monkeypatch.setattr(cli.subprocess, "Popen", Missing)
    assert cli._open_browser("http://127.0.0.1:8000/#t=x") is False
    monkeypatch.setattr(cli, "_is_wsl", lambda: False)
    monkeypatch.setenv("DISPLAY", ":0")
    assert cli._open_browser("http://127.0.0.1:8000/#t=x") is False       # xdg-open missing
    monkeypatch.delenv("DISPLAY")
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    calls.clear()
    monkeypatch.setattr(cli.subprocess, "Popen", Launched)
    assert cli._open_browser("http://127.0.0.1:8000/#t=x") is False and calls == []  # headless


def test_enter_mints_a_fresh_link_each_time(launcher, capsys):
    port = free_port()
    assert cli.main(["setup", "--no-browser", "--no-wait", "--port", str(port)]) == 0
    capsys.readouterr()
    opened = []
    cli._wait_for_enter(io.StringIO("\n\n"), cli._read_registration(), opener=lambda url: opened.append(url) or True)
    out = capsys.readouterr().out
    assert len(opened) == 2 and len({u.split("#t=")[1] for u in opened}) == 2 and out.count("New link:") == 2
    assert all(u in out for u in opened)
    assert cli.main(["stop"]) == 0


def test_serve_takes_the_launcher_handshake_and_warns_about_the_placeholder(monkeypatch, capsys):
    import uvicorn

    monkeypatch.setattr(uvicorn, "run", lambda *a, **kw: None)
    monkeypatch.setenv("LIGANDRY_WEB_DIR", str(PLACEHOLDER_DIR))
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"token": "a" * 32, "control": "k" * 32}) + "\n"))
    session.reset()
    assert cli.main(["serve", "--launcher"]) == 0
    assert NO_INTERFACE in capsys.readouterr().err
    assert session.redeem("a" * 32, loopback=False) is not None and session.check_control("k" * 32)
    session.reset()


def test_bare_ligandry_command_opens_the_workbench(launcher, monkeypatch, capsys):
    monkeypatch.setattr(cli, "_open_browser", lambda url: True)
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    assert cli.main([]) == 0
    out = capsys.readouterr().out
    assert "[ok] Started" in out and "Ligandry is in your browser:" in out
    assert "Direct sign-in link (paste if another browser opened):" in out and "/#t=" in out
    assert cli.main(["stop"]) == 0
