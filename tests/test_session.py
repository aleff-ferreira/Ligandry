"""HT19 (UX_SPEC 3.5, 11.7): the session and request-guard model, as server tests, plus the one error object."""

import os
import time
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException

from ligandry import __version__
from ligandry.api import capabilities, errors, session
from ligandry.api.app import app
from ligandry.api.session import COOKIE, make_client

BASE = "http://127.0.0.1:8000"
STOP_PATH = "/api/runs/x/stop"               # a mutating route whose 404 proves the guard let the request through


@pytest.fixture(autouse=True)
def clean(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.delenv("LIGANDRY_DEV", raising=False)
    monkeypatch.delenv("LIGANDRY_NO_AUTH", raising=False)
    session.reset()
    yield
    session.reset()


@pytest.fixture
def raw():
    """A client with no session and no upload header: what any other program on the machine is."""
    return TestClient(app, base_url=BASE)


@pytest.fixture
def signed():
    return make_client(app)


def clock(monkeypatch, start: float):
    """Replace the session module's clock so expiry can be tested without waiting (the real `time` stays untouched)."""
    fake = types.SimpleNamespace(time=lambda: start)
    monkeypatch.setattr(session, "time", fake)
    return fake


# ---- HT19: no cookie -> 401 on every route except /api/health and /api/session -------------------------------------------
def test_without_a_cookie_every_api_route_is_401_except_health_and_session(raw):
    assert raw.get("/api/health").status_code == 200
    assert raw.get("/api/session").json()["signed_in"] is False
    for path in ("/api/system", "/api/components", "/api/engines", "/api/libraries", "/api/runs", "/api/jobs/abc",
                 "/api/nope"):
        r = raw.get(path)
        assert r.status_code == 401, path
        body = r.json()
        assert body["code"] == "E_NOT_SIGNED_IN" and body["title"] == "This window is not signed in."
        assert "ligandry open" in body["cause"] and body["fixes"][0]["command"]["text"] == "ligandry open"
    assert raw.post(STOP_PATH).status_code == 401
    assert raw.delete("/api/session").status_code == 401


# ---- SEC-2, SEC-3, HT19: the token is exchanged once --------------------------------------------------------------------------
def test_the_token_is_exchanged_once_for_an_httponly_strict_cookie(raw):
    token = session.mint_token()
    assert len(token) == 32                                        # 128 bits, hex
    r = raw.post("/api/session", json={"token": token})
    assert r.status_code == 201 and r.json()["ok"] is True and r.json()["signed_in"] is True      # contract 4.1: 201
    assert r.json()["version"] == __version__ and r.json()["lan_enabled"] is False and r.json()["expires_at"]
    cookie = r.headers["set-cookie"]
    assert cookie.startswith(f"{COOKIE}=") and "HttpOnly" in cookie and "SameSite=Strict" in cookie
    assert "Path=/" in cookie and "Max-Age=2592000" in cookie and "Secure" not in cookie
    assert raw.get("/api/runs").status_code == 200                 # the client keeps the cookie, like a browser
    again = TestClient(app, base_url=BASE).post("/api/session", json={"token": token})
    assert again.status_code == 401 and again.json()["code"] == "E_TOKEN_INVALID"       # HT19: no reuse


def test_unknown_and_expired_tokens_are_refused(raw, monkeypatch):
    assert raw.post("/api/session", json={"token": "x" * 32}).status_code == 401
    assert raw.post("/api/session", json={"token": ""}).status_code == 422
    fake = clock(monkeypatch, time.time())
    token = session.mint_token()
    fake.time = lambda: time.time() + session.TOKEN_MAX_AGE + 1
    r = raw.post("/api/session", json={"token": token})
    assert r.status_code == 401 and r.json()["code"] == "E_TOKEN_INVALID"


def test_sessions_slide_with_use_and_expire_after_30_days_of_silence(signed, monkeypatch):
    start = time.time()
    fake = clock(monkeypatch, start + 20 * 86400)
    r = signed.get("/api/runs")
    assert r.status_code == 200 and COOKIE in r.headers.get("set-cookie", "")   # re-sent, so the browser's copy slides
    fake.time = lambda: start + 45 * 86400                                       # 25 days after the last use
    assert signed.get("/api/runs").status_code == 200
    fake.time = lambda: start + 45 * 86400 + 31 * 86400                          # 31 days of silence
    assert signed.get("/api/runs").status_code == 401
    assert signed.get("/api/session").json()["signed_in"] is False


# ---- HT19: wrong Host (DNS rebinding) --------------------------------------------------------------------------------------
def test_a_wrong_host_is_refused_even_with_a_cookie(signed):
    r = signed.get("/api/runs", headers={"Host": "evil.example:8000"})
    assert r.status_code == 403 and r.json()["code"] == "E_ORIGIN"                  # contract 1.1: Host or Origin -> E_ORIGIN
    assert "evil.example:8000" in r.json()["cause"]                                 # what the request named; the names Ligandry does answer to are not listed (F146)
    assert signed.post(STOP_PATH, headers={"Host": "127.0.0.1:9000"}).status_code == 403    # wrong port
    for host in ("127.0.0.1:8000", "localhost:8000", "[::1]:8000"):
        assert signed.get("/api/runs", headers={"Host": host}).status_code == 200, host
    assert signed.get("/api/health", headers={"Host": "evil.example"}).status_code == 200    # liveness stays reachable


# ---- HT19: foreign Origin on a mutating request ---------------------------------------------------------------------------------
def test_a_foreign_origin_cannot_mutate(signed):
    r = signed.post(STOP_PATH, headers={"Origin": "http://evil.example"})
    assert r.status_code == 403 and r.json()["code"] == "E_ORIGIN"
    assert signed.post(STOP_PATH, headers={"Origin": "null"}).status_code == 403
    assert signed.post(STOP_PATH, headers={"Origin": "http://localhost:8000"}).status_code == 403   # not this Host
    assert signed.post(STOP_PATH, headers={"Origin": "http://127.0.0.1:8000"}).status_code == 404   # past the guard
    assert signed.post(STOP_PATH).status_code == 404                                                # no Origin: allowed


# ---- HT19: multipart without the non-simple header ------------------------------------------------------------------------------
def test_a_multipart_upload_needs_the_non_simple_header(raw):
    assert raw.post("/api/session", json={"token": session.mint_token()}).status_code == 201
    files = [("files", ("a.smi", b"CCO ethanol\n"))]
    r = raw.post("/api/libraries", files=files)
    assert r.status_code == 403 and r.json()["code"] == "E_UPLOAD_HEADER"
    assert raw.post("/api/libraries", files=files, headers={"X-Ligandry-Upload": "1"}).status_code == 201


def test_json_routes_refuse_other_bodies(signed):
    r = signed.post("/api/runs", content="name=t", headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert r.status_code == 415 and r.json()["code"] == "E_CONTENT_TYPE"
    assert signed.post(STOP_PATH).status_code == 404                # no body and no content type: allowed


# ---- HT19: no CORS header, ever -----------------------------------------------------------------------------------------------------
def test_no_access_control_allow_header_on_any_response(raw, signed):
    preflight = raw.options("/api/runs", headers={"Origin": "http://evil.example",
                                                  "Access-Control-Request-Method": "POST"})
    for r in (raw.get("/api/health"), raw.get("/api/runs"), signed.get("/api/runs"), signed.get("/api/system"),
              preflight, raw.get("/"), raw.get("/docs"), signed.post(STOP_PATH)):
        leaked = [h for h in r.headers if h.lower().startswith("access-control-allow")]
        assert not leaked, (r.url, leaked)


def test_there_is_no_switch_that_turns_sessions_off(raw, monkeypatch):
    monkeypatch.setenv("LIGANDRY_NO_AUTH", "1")
    assert raw.get("/api/runs").status_code == 401


# ---- 10.9: the dev token ------------------------------------------------------------------------------------------------------------
def test_dev_token_only_with_the_flag_and_only_from_loopback(monkeypatch):
    local = TestClient(app, base_url=BASE, client=("127.0.0.1", 40000))
    assert local.post("/api/session", json={"token": "dev"}).status_code == 401
    monkeypatch.setenv("LIGANDRY_DEV", "1")
    remote = TestClient(app, base_url=BASE, client=("10.0.0.7", 40000))
    assert remote.post("/api/session", json={"token": "dev"}).status_code == 401
    assert local.post("/api/session", json={"token": "dev"}).status_code == 201
    assert local.get("/api/runs").status_code == 200
    other = TestClient(app, base_url=BASE, client=("::1", 40001))
    assert other.post("/api/session", json={"token": "dev"}).status_code == 201       # fixed and reusable, by design
    assert local.post(STOP_PATH, headers={"Origin": "http://localhost:5173"}).status_code == 404   # the Vite dev server
    monkeypatch.delenv("LIGANDRY_DEV")
    assert local.post(STOP_PATH, headers={"Origin": "http://localhost:5173"}).status_code == 403


# ---- SEC-7, the control key, the helper, the flags --------------------------------------------------------------------------------
def test_sign_out_revokes_and_stops(signed, monkeypatch):
    stopped = []
    monkeypatch.setattr(session, "on_quit", lambda: stopped.append(True))
    r = signed.delete("/api/session")
    assert r.status_code == 200
    assert r.json() == {"ok": True, "signed_in": False, "expires_at": None, "lan_enabled": False, "version": __version__,
                        "stopping": True}                                            # contract 4.2: {ok, stopping}
    assert "Max-Age=0" in r.headers["set-cookie"] and stopped == [True]
    assert signed.get("/api/runs").status_code == 401


def test_fresh_links_need_the_control_key(raw):
    assert raw.post("/api/session/links").status_code == 403
    assert raw.post("/api/session/links", headers={"X-Ligandry-Control": "nope"}).status_code == 403
    session.set_control_key("secret")
    r = raw.post("/api/session/links", headers={"X-Ligandry-Control": "secret"})
    assert r.status_code == 200 and r.json()["url"].startswith("http://127.0.0.1:8000/#t=")
    token = r.json()["url"].split("#t=")[1]
    assert len(token) == 32 and raw.post("/api/session", json={"token": token}).status_code == 201


def test_the_test_client_helper_is_signed_in_and_may_upload(signed):
    assert signed.get("/api/session").json()["signed_in"] is True
    assert signed.post("/api/libraries", files=[("files", ("a.smi", b"CCO ethanol\n"))]).status_code == 201


def test_system_reports_capability_flags(signed):
    body = signed.get("/api/system").json()
    flags = body["features"]                                       # contract 1.7: the UI flags are `features`
    assert set(flags) == set(capabilities.FLAG_NAMES)
    assert flags["session_token"] is True and flags["remote_backends"] is False       # never in v1 (contract 13)
    assert not flags["fixed_shape_mode"] or flags["flex_audit"]                        # the third mode needs the audit (FX-2)
    assert all(isinstance(v, bool) for v in flags.values())
    assert "os:linux" in body["capabilities"] or body["os"] != "linux"   # `capabilities` stays the host token list
    assert body["supported"]["status"] in ("supported", "supported_with_limits", "untested_derivative", "unsupported")
    with pytest.raises(KeyError):
        capabilities.enable("not_a_flag")


# ---- SEC-1: other computers only through Settings, Advanced, with the token shown once -------------------------------------------
def test_lan_access_is_off_until_settings_turn_it_on_and_the_token_is_shown_once(signed, monkeypatch):
    import socket

    from ligandry import settings as store

    assert signed.get("/api/session").json()["lan_enabled"] is False
    me = f"{socket.gethostname()}:8000"
    assert signed.get("/api/runs", headers={"Host": me}).status_code == 403          # not on the allow-list while off
    r = signed.put("/api/settings", json={"advanced": {"lan_access": True}})
    assert r.status_code == 200 and r.json()["advanced"]["lan_access"] is True
    token = r.json()["lan_token"]
    assert isinstance(token, str) and len(token) == 32
    assert signed.get("/api/settings").json().get("lan_token") is None              # never returned again
    assert signed.put("/api/settings", json={"appearance": {"theme": "dark"}}).json()["lan_token"] is None
    assert "lan_token" not in signed.get("/api/settings").text
    assert signed.get("/api/session").json()["lan_enabled"] is True
    assert signed.get("/api/runs", headers={"Host": me}).status_code == 200          # this computer's own name now passes
    assert signed.get("/api/runs", headers={"Host": "evil.example:8000"}).status_code == 403
    other = TestClient(app, base_url=BASE, client=("192.168.1.20", 40000))
    assert other.post("/api/session", json={"token": token}).status_code == 201     # persistent: not burnt
    assert TestClient(app, base_url=BASE).post("/api/session", json={"token": token}).status_code == 201
    assert store.lan_token() == token
    r = signed.put("/api/settings", json={"advanced": {"lan_access": False}})
    assert r.status_code == 200 and r.json()["lan_token"] is None
    assert TestClient(app, base_url=BASE).post("/api/session", json={"token": token}).status_code == 401   # revoked


def test_serve_remembers_signed_in_browsers_across_restarts(raw, tmp_path, monkeypatch):
    import uvicorn

    from ligandry.cli import main

    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path))
    monkeypatch.setattr("ligandry.cli._quit_soon", lambda: None)
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: None)
    assert main(["serve"]) == 0
    assert raw.post("/api/session", json={"token": session.mint_token()}).status_code == 201
    if os.name == "posix":
        assert (tmp_path / "sessions.json").stat().st_mode & 0o777 == 0o600

    session.reset()
    assert main(["serve"]) == 0
    assert raw.get("/api/session").json()["signed_in"] is True
    assert TestClient(app, base_url=BASE).get("/api/runs").status_code == 401
    assert raw.delete("/api/session").status_code == 200

    session.reset()
    assert main(["serve"]) == 0
    assert raw.get("/api/session").json()["signed_in"] is False


def test_serve_binds_all_interfaces_only_when_the_setting_allows(monkeypatch, capsys):
    import uvicorn

    from ligandry import settings as store
    from ligandry.cli import main

    bound = []
    monkeypatch.setattr(uvicorn, "run", lambda *a, **kw: bound.append(kw["host"]))
    assert main(["serve", "--host", "0.0.0.0"]) == 2 and not bound
    assert main(["serve"]) == 0 and bound == ["127.0.0.1"]
    store.apply({"advanced": {"lan_access": True}})
    assert main(["serve"]) == 0 and bound[-1] == "0.0.0.0"
    assert main(["serve", "--host", "127.0.0.1"]) == 0 and bound[-1] == "127.0.0.1"


# ---- HT19: the server refuses to start as root without the flag; SEC-1 loopback only -------------------------------------------
def test_server_refuses_to_start_as_root_without_the_flag(monkeypatch, capsys):
    import uvicorn

    from ligandry.cli import main

    started = []
    monkeypatch.setattr(uvicorn, "run", lambda *a, **kw: started.append(kw))
    monkeypatch.setattr(os, "geteuid", lambda: 0)
    assert main(["serve"]) == 2 and not started
    assert "started as the administrator" in capsys.readouterr().out
    assert main(["setup", "--no-browser", "--no-wait"]) == 2
    assert main(["serve", "--allow-root"]) == 0 and started


def test_serve_binds_loopback_only(monkeypatch, capsys):
    import uvicorn

    from ligandry.cli import main

    monkeypatch.setattr(uvicorn, "run", lambda *a, **kw: None)
    assert main(["serve", "--host", "0.0.0.0"]) == 2
    assert "this computer only" in capsys.readouterr().err


# ---- 11.1 rule 2: the one error object ------------------------------------------------------------------------------------------
def test_http_errors_use_the_one_error_object(signed):
    r = signed.get("/api/runs/nope")
    assert r.status_code == 404
    body = r.json()
    assert body["code"] == "E_NOT_FOUND" and body["severity"] == "failure"
    assert body["title"] == body["detail"] and body["title"] and "'nope'" in (body["cause"] or "") and body["fixes"] == []
    assert set(body) == {"code", "severity", "title", "cause", "effect", "fixes", "raw", "subject", "detail", "request_id", "error"}
    assert body["error"]["code"] == body["code"] and body["error"]["request_id"] == body["request_id"]   # contract 1.2
    assert len(body["request_id"]) == 8 and r.headers["X-Ligandry-Request-Id"] == body["request_id"]
    r = signed.post("/api/runs", json={"name": "t"})
    assert r.status_code == 422
    body = r.json()
    assert body["code"] == "E_VALIDATION" and body["severity"] == "invalid" and "receptor" in body["cause"]   # contract 1.2
    assert isinstance(body["detail"], list) and body["detail"][0]["loc"][0] == "body"
    r = signed.get("/api/nope")
    assert r.status_code == 404 and r.json()["code"] == "E_NOT_FOUND"


def test_structured_details_and_unexpected_failures():
    err = errors.from_http_exception(HTTPException(409, {"code": "PLAN_STALE", "title": "The plan changed",
                                                         "cause": "box centre"}))
    assert err.code == "PLAN_STALE" and err.severity == "blocker" and err.cause == "box centre"
    assert errors.from_http_exception(HTTPException(418)).code == "E_HTTP_418"
    tiny = FastAPI()
    errors.install(tiny)

    @tiny.get("/boom")
    def boom():
        raise RuntimeError("secret path /home/x")

    @tiny.get("/typed")
    def typed():
        raise errors.LigandryError(507, "E_DISK_FULL", "Your disk is full", cause="2 GB needed, 1 GB free",
                                   fixes=[errors.Fix(id="free", label="Free some space", kind="recheck",
                                                     check_ids=["P05"])])

    c = TestClient(tiny, raise_server_exceptions=False)
    r = c.get("/boom")
    assert r.status_code == 500 and r.json()["code"] == "E_INTERNAL"
    assert "RuntimeError" not in r.text and "/home/x" not in r.text            # never an exception name or a path
    assert "nothing was changed" in r.json()["effect"]
    r = c.get("/typed")
    assert r.status_code == 507 and r.json()["code"] == "E_DISK_FULL"
    assert r.json()["fixes"][0]["check_ids"] == ["P05"] and r.json()["detail"] == "Your disk is full"
