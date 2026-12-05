"""Cluster B9, the server's front door: the request guard and the error object (F142 schema, F144, F145, F146; the guard of F141
fails closed). Each behaviour is attacked twice: through a TestClient on the real application, and over a socket against a
real `ligandry serve` process, because what a browser or a hostile page sends is bytes, not Python objects."""

import http.client
import json
import os
import secrets
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ligandry import settings as store
from ligandry.api import session
from ligandry.api.app import app

BASE = "http://127.0.0.1:8000"


def built_site(root: Path) -> Path:
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><html><head><title>Ligandry</title></head><body>built</body></html>")
    (root / "assets" / "app-abc123.js").write_text("console.log(1)")
    return root


def signed_client(target=None, **kwargs) -> TestClient:
    client = TestClient(target or app, base_url=BASE, headers={"X-Ligandry-Upload": "1"}, raise_server_exceptions=False, **kwargs)
    assert client.post("/api/session", json={"token": session.mint_token()}).status_code == 201
    return client


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.delenv("LIGANDRY_DEV", raising=False)
    session.reset()
    yield
    session.reset()


@pytest.fixture
def raw() -> TestClient:
    """What any other program on this computer, or a page that rebound its DNS name, is: no session, no upload header."""
    return TestClient(app, base_url=BASE, raise_server_exceptions=False)


@pytest.fixture
def signed() -> TestClient:
    return signed_client()


# ---- F142: the schema answers to the guard's Host check -------------------------------------------------------------------------------
def test_the_schema_is_refused_to_a_page_that_reached_us_by_another_name(raw):
    r = raw.get("/openapi.json", headers={"Host": "evil.example:8000"})
    assert r.status_code == 403 and r.json()["code"] == "E_ORIGIN" and "paths" not in r.json()
    own = raw.get("/openapi.json")                                   # the developer tooling (npm run gen:api -- --live) is on loopback
    assert own.status_code == 200 and "/api/health" in own.json()["paths"] and own.json()["info"]["title"] == "Ligandry"


# ---- F144: bytes that are not ASCII are a wrong key, not a server fault --------------------------------------------------------------
def test_a_control_key_with_bytes_outside_ascii_is_refused_with_403(raw):
    session.set_control_key("secret")
    for key in (b"caf\xe9", "café".encode("utf-8"), b"\xff\xfe", b"sec\x80ret"):
        r = raw.post("/api/session/links", headers={"X-Ligandry-Control": key})
        assert r.status_code == 403 and r.json()["code"] == "E_CONTROL_KEY", key
    assert raw.post("/api/session/links", headers={"X-Ligandry-Control": "wrong"}).status_code == 403
    assert raw.post("/api/session/links", headers={"X-Ligandry-Control": "secret"}).status_code == 200
    session.set_control_key("clé")                               # a key that is itself not ASCII still matches itself
    assert session.check_control("clé") and not session.check_control("cle")


def test_a_sign_in_token_with_characters_outside_ascii_is_refused_with_401(raw):
    store.apply({"advanced": {"lan_access": True}})                    # the persistent LAN token is compared on this route
    json_type = {"Content-Type": "application/json"}
    for token in ("éclair", "中文" * 10, "\ud800", "x" * 63 + "é"):
        for escaped in (True, False):                                      # escaped on the wire (\u00e9), and as UTF-8 bytes
            body = json.dumps({"token": token}, ensure_ascii=escaped)
            if not escaped and token == "\ud800":
                continue                                                   # a lone surrogate cannot be written as UTF-8
            r = raw.post("/api/session", content=body.encode("utf-8"), headers=json_type)
            if token == "\ud800":                                          # the JSON parser itself refuses a lone surrogate: a 422, still no 500
                assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION", body
            else:
                assert r.status_code == 401 and r.json()["code"] == "E_TOKEN_INVALID", body
    assert raw.post("/api/session", json={"token": "x" * 32}).status_code == 401


def test_the_lan_token_still_signs_in_when_it_is_the_one_compared(raw):
    _, lan_token = store.apply({"advanced": {"lan_access": True}})
    assert raw.post("/api/session", json={"token": lan_token}).status_code == 201


# ---- F145: a rejected value is quoted briefly, once per field, and never when it may be a secret ----------------------------------------
def test_a_422_does_not_repeat_a_huge_rejected_value_five_times(signed):
    huge = "x" * 3_000_000
    r = signed.put("/api/settings", json={"bogus": huge})
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION"
    assert len(r.content) < 20_000, f"{len(r.content)} bytes answered a request about one bad field"
    assert r.json()["fields"][0]["loc"][-1] == "bogus"
    assert huge[:1000] not in r.text


def test_a_422_cuts_a_field_name_and_a_list_of_values_that_are_long(signed):
    r = signed.put("/api/settings", json={"k" * 500_000: 1})
    assert r.status_code == 422 and len(r.content) < 20_000
    r = signed.put("/api/settings", json={"appearance": {"theme": ["a" * 100] * 50_000}})
    assert r.status_code == 422 and len(r.content) < 20_000
    short = signed.put("/api/settings", json={"appearance": {"theme": "purple"}}).json()["fields"][0]
    assert short["input"] == "purple" and short["loc"] == ["body", "appearance", "theme"]       # a short value is still quoted


def test_a_422_lists_the_first_fields_and_counts_the_rest(signed):
    r = signed.put("/api/settings", json={f"field_{index}": index for index in range(5_000)})
    assert r.status_code == 422 and len(r.content) < 60_000
    body = r.json()
    assert 1 <= len(body["fields"]) <= 50 and "(and 4999 more)" in body["cause"]


@pytest.mark.parametrize("field", ["github_token", "proxy_url"])
def test_a_422_never_quotes_what_may_be_a_secret(signed, field):
    r = signed.put("/api/settings", json={"network": {field: {"password": "hunter2"}}})
    assert r.status_code == 422 and "hunter2" not in r.text
    item = r.json()["fields"][0]
    assert item["loc"][-1] == field and item["input"] is None


def test_json_bodies_have_a_size_limit_and_uploads_keep_theirs(signed, monkeypatch):
    monkeypatch.setattr(session, "MAX_JSON_BYTES", 1_000)
    ok = signed.put("/api/settings", json={"appearance": {"theme": "dark"}})
    assert ok.status_code == 200
    padded = b'{"appearance": {"theme": "dark"}}' + b" " * 2_000
    r = signed.put("/api/settings", content=padded, headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["code"] == "E_TOO_LARGE" and "JSON" in r.json()["title"]
    assert signed.get("/api/settings").json()["appearance"]["theme"] == "dark"                # nothing was applied
    streamed = signed.put("/api/settings", content=(padded[i:i + 100] for i in range(0, len(padded), 100)),
                          headers={"Content-Type": "application/json"})                       # no Content-Length: counted as it arrives
    assert streamed.status_code == 413 and streamed.json()["code"] == "E_TOO_LARGE"
    upload = signed.post("/api/libraries", files=[("files", ("big.smi", b"CCO ethanol\n" * 500))])
    assert upload.status_code == 201                                                          # a file upload is not a JSON body


# ---- F146: a refusal says the request was wrong, not what would have been right --------------------------------------------------------
@pytest.mark.parametrize("lan", [False, True])
def test_the_wrong_host_answer_does_not_list_the_names_this_computer_answers_to(signed, lan):
    if lan:
        store.apply({"advanced": {"lan_access": True}})
        assert session.lan_names(), "this test needs a machine that has a name"
    r = signed.get("/api/runs", headers={"Host": "evil.example:8000"})
    assert r.status_code == 403 and r.json()["code"] == "E_ORIGIN"
    text = r.text
    assert "evil.example:8000" in r.json()["cause"] and "answers only to" not in text
    for name in session.lan_names() | {"[::1]", "localhost:8000"}:
        assert name not in text, f"the refusal discloses {name}"
    assert [f["to"] for f in r.json()["fixes"]] == ["http://127.0.0.1:8000/"]                 # the one way back


def test_a_refusal_quotes_a_long_host_or_origin_in_part_only(signed):
    long_name = "evil" * 5_000 + ".example"
    r = signed.get("/api/runs", headers={"Host": long_name})
    assert r.status_code == 403 and len(r.content) < 2_000 and long_name not in r.text
    r = signed.post("/api/runs/x/stop", headers={"Origin": "http://" + long_name})
    assert r.status_code == 403 and r.json()["code"] == "E_ORIGIN" and len(r.content) < 2_000


# ---- the same attacks over a socket, against a real server process ------------------------------------------------------------------------
def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Wire:
    """One HTTP exchange written by hand, so a header can carry bytes no client library would send."""

    def __init__(self, port: int):
        self.port = port

    def call(self, method, path, headers=None, body=b"", host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            conn.putheader("Host", host or f"127.0.0.1:{self.port}")
            for name, value in (headers or {}).items():
                conn.putheader(name, value)
            if body:
                conn.putheader("Content-Length", str(len(body)))
            conn.endheaders(body)
            response = conn.getresponse()
            data = response.read()
            return response.status, {k.lower(): v for k, v in response.getheaders()}, data
        finally:
            conn.close()

    def sign_in(self, token):
        status, headers, _ = self.call("POST", "/api/session", {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{self.port}"},
                                       json.dumps({"token": token}).encode())
        assert status == 201
        return headers["set-cookie"].split(";")[0]


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    root = tmp_path_factory.mktemp("fxb9-live")
    site = built_site(root / "web")
    lan_token = secrets.token_hex(16)
    (root / "data").mkdir()
    (root / "data" / "settings.json").write_text(json.dumps({"advanced": {"lan_access": True}, "_secrets": {"lan_token": lan_token}}))
    os.chmod(root / "data" / "settings.json", 0o600)
    env = {**os.environ, "LIGANDRY_DATA": str(root / "data"), "LIGANDRY_HOME": str(root / "home"), "LIGANDRY_WEB_DIR": str(site), "NO_COLOR": "1"}
    env.pop("LIGANDRY_DEV", None)
    port = free_port()
    token, control = secrets.token_hex(16), secrets.token_hex(16)
    log = (root / "server.log").open("wb")
    proc = subprocess.Popen([sys.executable, "-m", "ligandry", "serve", "--port", str(port), "--host", "127.0.0.1", "--launcher"],
                            stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT, env=env, cwd=str(root))
    proc.stdin.write((json.dumps({"token": token, "control": control}) + "\n").encode())
    proc.stdin.close()
    wire = Wire(port)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"server exited with {proc.returncode}: {(root / 'server.log').read_text()[-2000:]}")
        try:
            if wire.call("GET", "/api/health")[0] == 200:
                break
        except OSError:
            time.sleep(0.2)
    else:
        proc.kill()
        raise RuntimeError("the server did not answer")
    wire.token, wire.control, wire.lan_token, wire.root = token, control, lan_token, root
    yield wire
    proc.terminate()
    try:
        proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        proc.kill()
    log.close()


def test_over_a_socket_non_ascii_keys_and_tokens_are_refused_and_the_server_stays_up(server):
    status, _, body = server.call("POST", "/api/session/links", {"X-Ligandry-Control": b"caf\xe9"})
    assert status == 403 and json.loads(body)["code"] == "E_CONTROL_KEY"
    status, _, body = server.call("POST", "/api/session", {"Content-Type": "application/json"}, '{"token": "éclair"}'.encode("utf-8"))
    assert status == 401 and json.loads(body)["code"] == "E_TOKEN_INVALID"
    status, _, body = server.call("POST", "/api/session", {"Content-Type": "application/json"}, b'{"token": "\\ud800"}')
    assert status == 422 and json.loads(body)["code"] == "E_VALIDATION"
    assert server.call("POST", "/api/session/links", {"X-Ligandry-Control": server.control})[0] == 200
    assert server.call("POST", "/api/session", {"Content-Type": "application/json"}, json.dumps({"token": server.lan_token}).encode())[0] == 201


def test_over_a_socket_the_docs_are_gone_the_schema_checks_the_host_and_a_wrong_host_learns_nothing(server):
    for path in ("/docs", "/redoc"):
        for host in (None, "evil.example:1"):
            status, _, body = server.call("GET", path, host=host)
            assert b"jsdelivr" not in body and b"swagger" not in body.lower(), (path, host)
    status, _, body = server.call("GET", "/openapi.json", host="evil.example:1")
    assert status == 403 and b'"paths"' not in body
    status, headers, body = server.call("GET", "/openapi.json")
    assert status == 200 and b'"/api/health"' in body
    cookie = server.sign_in(server.token)
    status, _, body = server.call("GET", "/api/runs", {"Cookie": cookie}, host="evil.example:1")
    refusal = json.loads(body)
    assert status == 403 and refusal["code"] == "E_ORIGIN" and "answers only to" not in body.decode()
    for name in session.lan_names() | {"[::1]", "localhost"}:
        assert name not in body.decode(), name


def test_over_a_socket_a_huge_rejected_value_and_an_oversize_body_cost_the_server_nothing(server):
    cookie = server.sign_in(server.lan_token)
    headers = {"Cookie": cookie, "Content-Type": "application/json", "Origin": f"http://127.0.0.1:{server.port}"}
    status, _, body = server.call("PUT", "/api/settings", headers, json.dumps({"bogus": "x" * 4_000_000}).encode())
    assert status == 422 and len(body) < 20_000
    status, _, body = server.call("PUT", "/api/settings", headers, json.dumps({"network": {"github_token": {"password": "hunter2"}}}).encode())
    assert status == 422 and b"hunter2" not in body                                  # what may be a secret is never quoted back
    declared = dict(headers)                                                         # a body that says it is 4 GB is refused unread
    conn = http.client.HTTPConnection("127.0.0.1", server.port, timeout=15)
    conn.putrequest("PUT", "/api/settings", skip_host=True)
    conn.putheader("Host", f"127.0.0.1:{server.port}")
    for name, value in declared.items():
        conn.putheader(name, value)
    conn.putheader("Content-Length", str(4 << 30))
    conn.endheaders(b'{"appearance": {"theme": "dark"}}')
    answer = conn.getresponse()
    assert answer.status == 413 and json.loads(answer.read())["code"] == "E_TOO_LARGE"
    conn.close()


def test_over_a_socket_a_missing_asset_is_not_the_page_and_health_is_the_mounted_state(server):
    status, headers, _ = server.call("GET", "/assets/missing.js")
    assert status == 404 and "text/html" not in headers.get("content-type", "")
    assert server.call("GET", "/screens/new/target")[0] == 200
    status, _, body = server.call("GET", "/api/health")
    assert status == 200 and json.loads(body)["web"] == "built" and json.loads(body)["uptime_s"] >= 0
