"""Cluster B9, the page the server serves and `/api/health` (F142 docs pages, F147, F148, F149): what the interface mount answers,
and what the health document says about it. The same behaviour is attacked over a socket in test_fx_b9_guard.py."""

import re
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ligandry.api import session
from ligandry.api.app import app, build_app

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


# ---- F142: no page of ours loads a script from another site -----------------------------------------------------------------------
@pytest.mark.parametrize("host", ["127.0.0.1:8000", "evil.example:8000"])
@pytest.mark.parametrize("path", ["/docs", "/redoc", "/docs/oauth2-redirect", "/"])
def test_no_page_the_server_makes_pulls_in_a_script_from_another_site(raw, host, path):
    """/docs and /redoc ran swagger-ui and redoc from cdn.jsdelivr.net inside Ligandry's own origin, where the session
    cookie authorises the whole API, and the request to the CDN is nowhere in Settings, Privacy."""
    r = raw.get(path, headers={"Host": host})
    text = r.text.lower()
    assert "cdn.jsdelivr.net" not in text and "swagger" not in text and not re.search(r"\bredoc\b", text) and "unpkg" not in text, (path, host)
    assert "<script src=\"http" not in text and "<link href=\"http" not in text


def test_the_placeholder_page_does_not_point_at_a_docs_page_that_is_gone(tmp_path):
    placeholder = tmp_path / "web"
    placeholder.mkdir()
    (placeholder / "index.html").write_text('<html><head><meta name="ligandry-placeholder"></head></html>')
    r = TestClient(build_app(placeholder), base_url=BASE).get("/")
    assert r.status_code == 503 and "/docs" not in r.text and "The API is running" in r.text


# ---- F147: a file that is not there is a 404, and only a page route falls back to the page --------------------------------------------
def test_a_missing_asset_is_a_404_and_a_page_route_still_gets_the_page(tmp_path):
    c = TestClient(build_app(built_site(tmp_path / "web")), base_url=BASE)
    shell = c.get("/")
    for path in ("/assets/missing.js", "/assets/old-hash.css", "/assets/anything", "/missing.css", "/favicon.ico", "/licenses.json"):
        r = c.get(path)
        assert r.status_code == 404 and "text/html" not in r.headers["content-type"], path
        assert r.status_code == 404 and c.get(path, headers={"Accept": "*/*"}).status_code == 404
    assert c.get("/assets/old-hash.js", headers={"Accept": "text/html"}).status_code == 404     # assets are never the page
    real = c.get("/assets/app-abc123.js")
    assert real.status_code == 200 and "javascript" in real.headers["content-type"] and "immutable" in real.headers["cache-control"]
    for route in ("/screens/new/target", "/molecule-sets", "/settings/privacy"):
        r = c.get(route)
        assert r.status_code == 200 and r.text == shell.text and r.headers["cache-control"] == "no-cache", route
    assert c.get("/targets/1abc.v2", headers={"Accept": "text/html,application/xhtml+xml"}).text == shell.text      # a route with a dot, opened as a page
    assert c.head("/screens/new/target").status_code == 200 and c.head("/assets/missing.js").status_code == 404


# ---- F148: /api/health says what this process serves ----------------------------------------------------------------------------------
def test_health_names_the_page_the_server_serves_not_the_one_on_disk_now(tmp_path):
    site = tmp_path / "web"
    site.mkdir()
    index = site / "index.html"
    index.write_text('<html><head><meta name="ligandry-placeholder"></head></html>')
    c = TestClient(build_app(site), base_url=BASE)
    assert (c.get("/api/health").json()["web"], c.get("/").status_code) == ("placeholder", 503)
    index.write_text("<!doctype html><html><head><title>Ligandry</title></head><body>built</body></html>")
    assert (c.get("/api/health").json()["web"], c.get("/").status_code) == ("placeholder", 503)      # health and the page still agree
    restarted = TestClient(build_app(site), base_url=BASE)
    assert (restarted.get("/api/health").json()["web"], restarted.get("/").status_code) == ("built", 200)
    index.unlink()
    assert (restarted.get("/api/health").json()["web"], c.get("/api/health").json()["web"]) == ("built", "placeholder")
    gone = TestClient(build_app(site), base_url=BASE)
    assert (gone.get("/api/health").json()["web"], gone.get("/").status_code) == ("missing", 503)


# ---- F149: uptime is measured on a clock that does not step -------------------------------------------------------------------------------
def test_uptime_ignores_a_wall_clock_that_is_stepped_and_agrees_with_the_status_strip(raw, signed, monkeypatch):
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() - 3600)           # WSL2 steps the clock back when the host's syncs
    first = raw.get("/api/health").json()["uptime_s"]
    monkeypatch.setattr(time, "time", lambda: real() + 3600)
    second = raw.get("/api/health").json()["uptime_s"]
    monkeypatch.setattr(time, "time", real)
    assert 0 <= first <= second and second - first < 5                  # an hour forward or back on the wall clock changes nothing
    status = signed.get("/api/status").json()["api"]["uptime_s"]
    assert abs(status - raw.get("/api/health").json()["uptime_s"]) < 2                       # one start time for both answers
