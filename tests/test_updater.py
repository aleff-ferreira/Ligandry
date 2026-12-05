"""Tests for manual release update control (`ligandry.updater`, `POST /api/system/update-check`, `ligandry update`)."""

from __future__ import annotations

import hashlib
import http.server
import io
import json
import threading
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import pytest

from ligandry import __version__, settings, updater
from ligandry.cli import main as cli_main
from tests.documented import documented


def _make_wheel(tmp_path: Path, version: str = "0.2.0", *, placeholder: bool = False) -> Path:
    wheel_path = tmp_path / f"ligandry-{version}-py3-none-any.whl"
    html = (
        '<!doctype html><meta name="ligandry-placeholder" content="1">'
        if placeholder
        else "<!doctype html><html><body><div id='root'></div></body></html>"
    )
    with zipfile.ZipFile(wheel_path, "w") as zf:
        zf.writestr("ligandry/__init__.py", f'__version__ = "{version}"\n')
        zf.writestr("ligandry/web/index.html", html)
    return wheel_path


def test_semver_comparison_handles_tags_and_prereleases():
    assert updater.normalize_version("v0.1.0") == "0.1.0"
    assert updater.is_newer("0.2.0", "0.1.0") is True
    assert updater.is_newer("v0.1.1", "0.1.0") is True
    assert updater.is_newer("0.1.0", "0.1.0") is False
    assert updater.is_newer("0.1.0rc1", "0.1.0") is False
    assert updater.is_newer("0.1.0", "0.1.0rc2") is True


@pytest.mark.parametrize("candidate, current, newer", [
    ("0.4.0", "0.4.0-rc.1", True), ("0.4.0-rc.2", "0.4.0-rc.1", True), ("0.4.0-rc.1", "0.4.0", False), ("0.4.0-rc.1", "0.3.7", True),
    ("1.0.0-beta.2", "1.0.0-beta.1", True), ("1.0.0-beta.2", "1.0.0-alpha.9", True), ("1.0.0-rc.1", "1.0.0-beta.9", True),
    ("0.4.0.post1", "0.4.0", True), ("0.4.0.post2", "0.4.0.post1", True), ("0.4.0", "0.4.0.post1", False),
    ("0.3.10", "0.3.9", True), ("0.3.9", "0.3.10", False), ("v0.4.0", "0.3.7", True), ("0.4.0", "0.4.0+local.build", False),
    ("0.4.0rc1", "0.4.0rc1", False), ("0.4.0.dev3", "0.4.0.dev2", True),
    # a tag that is not a version is not an update, whatever numbers it happens to hold
    ("nightly-2026-12-05", "0.3.7", False), ("latest", "0.3.7", False), ("", "0.3.7", False), ("2026-12-05", "0.3.7", False),
])
def test_is_newer_reads_prerelease_post_and_odd_tags_the_way_the_release_check_needs(candidate, current, newer):
    """F134: '-rc.1', '-beta.2' and '.post1' fell through to 'the first three integers, a final release', and a date tag counted as 2026.12.5."""
    assert updater.is_newer(candidate, current) is newer


def test_parse_semver_ranks_a_prerelease_below_its_final_and_a_post_release_above():
    pre, final, post = updater.parse_semver("0.4.0-rc.1"), updater.parse_semver("0.4.0"), updater.parse_semver("0.4.0.post1")
    assert pre < final < post
    assert updater.parse_semver("0.4.0rc1") == updater.parse_semver("0.4.0-rc.1") == updater.parse_semver("v0.4.0.rc1")


def test_update_check_refuses_when_work_offline_is_enabled(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    settings.apply({"network": {"work_offline": True}})
    with pytest.raises(updater.UpdateError) as exc_info:
        updater.check_latest_release()
    assert exc_info.value.code == "E_OFFLINE"
    assert exc_info.value.status == 409


def test_update_check_parses_github_release_and_handles_404(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    settings.apply({"network": {"work_offline": False}})

    payload = {
        "tag_name": "v99.0.0",
        "published_at": "2026-11-11T12:00:00Z",
        "html_url": "https://github.com/aleff-ferreira/Ligandry/releases/tag/v99.0.0",
        "assets": [
            {
                "name": "ligandry-99.0.0-py3-none-any.whl",
                "browser_download_url": "https://example.test/ligandry-99.0.0-py3-none-any.whl",
            },
            {
                "name": "ligandry-99.0.0-py3-none-any.whl.sha256",
                "browser_download_url": "https://example.test/ligandry-99.0.0-py3-none-any.whl.sha256",
            },
        ],
    }
    monkeypatch.setattr(updater, "_fetch_bytes", lambda *a, **kw: json.dumps(payload).encode("utf-8"))
    res = updater.check_latest_release()
    assert res["current_version"] == __version__
    assert res["latest_version"] == "99.0.0"
    assert res["tag_name"] == "v99.0.0"
    assert res["update_available"] is True
    assert res["wheel_url"] == "https://example.test/ligandry-99.0.0-py3-none-any.whl"
    assert res["sha256_url"] == "https://example.test/ligandry-99.0.0-py3-none-any.whl.sha256"

    def raise_404(*a, **kw):
        raise urllib.error.HTTPError("https://api.github.com/...", 404, "Not Found", hdrs=None, fp=io.BytesIO(b"{}"))

    monkeypatch.setattr(updater, "_fetch_bytes", raise_404)
    empty = updater.check_latest_release()
    assert empty["update_available"] is False
    assert empty["latest_version"] is None
    assert empty["note"] is not None


def test_verify_wheel_archive_enforces_sha256_and_rejects_placeholder(tmp_path):
    good_wheel = _make_wheel(tmp_path, "0.2.0", placeholder=False)
    digest = hashlib.sha256(good_wheel.read_bytes()).hexdigest()
    sha_text = f"{digest}  {good_wheel.name}\n"
    parsed = updater.parse_sha256_text(sha_text)
    assert updater.verify_wheel_archive(good_wheel, parsed) == digest

    with pytest.raises(updater.UpdateError) as bad_sha:
        updater.verify_wheel_archive(good_wheel, "0" * 64)
    assert bad_sha.value.code == "E_CHECKSUM"

    placeholder_wheel = _make_wheel(tmp_path / "sub", "0.2.0", placeholder=True) if (tmp_path / "sub").mkdir() is None else _make_wheel(tmp_path / "sub", "0.2.0", placeholder=True)
    ph_digest = hashlib.sha256(placeholder_wheel.read_bytes()).hexdigest()
    with pytest.raises(updater.UpdateError) as bad_web:
        updater.verify_wheel_archive(placeholder_wheel, ph_digest)
    assert bad_web.value.code == "E_WHEEL_INVALID"


def test_api_system_update_check_is_documented_and_respects_offline(monkeypatch, tmp_path):
    from ligandry.api.app import app
    from ligandry.api.session import make_client

    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    client = make_client(app)

    settings.apply({"network": {"work_offline": True}})
    offline_resp = client.post("/api/system/update-check")
    assert offline_resp.status_code == 409
    err_doc = documented(offline_resp, "POST", "/api/system/update-check")
    assert err_doc.code == "E_OFFLINE"

    settings.apply({"network": {"work_offline": False}})
    payload = {
        "current_version": __version__,
        "latest_version": __version__,
        "tag_name": f"v{__version__}",
        "update_available": False,
        "published_at": "2026-11-11T12:00:00Z",
        "html_url": "https://github.com/aleff-ferreira/Ligandry/releases/tag/v0.1.0",
        "wheel_url": None,
        "sha256_url": None,
        "checked_at": "2026-11-11T12:01:00.000Z",
        "note": None,
    }
    monkeypatch.setattr(updater, "check_latest_release", lambda: payload)
    resp = client.post("/api/system/update-check")
    assert resp.status_code == 200
    doc = documented(resp, "POST", "/api/system/update-check")
    assert doc.update_available is False
    assert doc.current_version == __version__


def test_cli_update_check_json(monkeypatch, capsys):
    monkeypatch.setattr(
        updater,
        "check_latest_release",
        lambda: {
            "current_version": __version__,
            "latest_version": "0.2.0",
            "tag_name": "v0.2.0",
            "update_available": True,
            "published_at": "2026-11-11T12:00:00Z",
            "html_url": "https://github.com/aleff-ferreira/Ligandry/releases/tag/v0.2.0",
            "wheel_url": "https://example.test/w.whl",
            "sha256_url": "https://example.test/w.whl.sha256",
            "checked_at": "2026-11-11T12:01:00.000Z",
            "note": None,
        },
    )
    rc = cli_main(["update", "--check", "--json"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["update_available"] is True
    assert out["latest_version"] == "0.2.0"


@pytest.fixture
def two_hosts(monkeypatch, tmp_path):
    """Origin A (127.0.0.1) redirects `/asset` to origin B (`localhost`, another host name, as a release asset goes to a CDN) and
    `/same` to its own `/final`; both record the Authorization header every request carried."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    for name in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
    settings.apply({"network": {"work_offline": False}})
    seen = {"a": [], "b": []}
    ports = {}

    def origin(key, routes):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                seen[key].append((self.path, self.headers.get("Authorization")))
                status, location, body = routes(self.path)
                self.send_response(status)
                if location:
                    self.send_header("Location", location)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        ports[key] = server.server_address[1]
        return server

    b = origin("b", lambda path: (200, None, b"from the cdn"))
    a = origin("a", lambda path: (302, f"http://localhost:{ports['b']}/blob", b"") if path == "/asset"
               else (302, "/final", b"") if path == "/same" else (200, None, b"from the origin"))
    monkeypatch.setattr(updater, "_headers", lambda url, accept_json=False: {"User-Agent": "test", "Authorization": "Bearer ghp_TOKEN_FOR_THE_TEST"})
    yield {"a": f"http://127.0.0.1:{ports['a']}", "seen": seen}
    a.shutdown()
    b.shutdown()


def test_the_github_token_is_not_sent_to_the_host_a_download_is_redirected_to(two_hosts):
    """F121: release assets always redirect to another host (a CDN with its own signed URL, which refuses a second credential)."""
    assert updater._fetch_bytes(two_hosts["a"] + "/asset") == b"from the cdn"
    assert two_hosts["seen"]["a"] == [("/asset", "Bearer ghp_TOKEN_FOR_THE_TEST")]       # the host the token was meant for gets it
    assert two_hosts["seen"]["b"] == [("/blob", None)]                                    # the other host never sees it


def test_the_token_stays_on_a_redirect_inside_the_same_host(two_hosts):
    assert updater._fetch_bytes(two_hosts["a"] + "/same") == b"from the origin"
    assert two_hosts["seen"]["a"] == [("/same", "Bearer ghp_TOKEN_FOR_THE_TEST"), ("/final", "Bearer ghp_TOKEN_FOR_THE_TEST")]


def test_a_redirect_to_another_host_or_down_to_http_drops_the_token_and_keeps_the_other_headers():
    handler = updater._StripAuthRedirect()
    request = urllib.request.Request("https://api.github.com/repos/o/r/releases/assets/1",
                                     headers={"Authorization": "Bearer t", "Accept": "application/octet-stream"})

    def follow(url):
        new = handler.redirect_request(request, None, 302, "Found", {}, url)
        return new.get_header("Authorization"), new.get_header("Accept")

    assert follow("https://api.github.com/repos/o/r/other") == ("Bearer t", "application/octet-stream")
    assert follow("https://release-assets.githubusercontent.com/x?sig=1") == (None, "application/octet-stream")
    assert follow("http://api.github.com/repos/o/r/other") == (None, "application/octet-stream")


def test_private_repo_asset_api_url_and_headers(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_GITHUB_TOKEN", "ghs_test_private_token")
    settings.apply({"network": {"work_offline": False}})

    api_hdrs = updater._headers("https://api.github.com/repos/aleff-ferreira/Ligandry/releases/assets/123")
    assert api_hdrs["Accept"] == "application/octet-stream"
    assert api_hdrs["Authorization"] == "Bearer ghs_test_private_token"

    ext_hdrs = updater._headers("https://example.test/file.whl")
    assert "Authorization" not in ext_hdrs

    payload = {
        "tag_name": "v99.0.0",
        "published_at": "2026-11-11T12:00:00Z",
        "html_url": "https://github.com/aleff-ferreira/Ligandry/releases/tag/v99.0.0",
        "assets": [
            {
                "name": "ligandry-99.0.0-py3-none-any.whl",
                "url": "https://api.github.com/repos/aleff-ferreira/Ligandry/releases/assets/101",
                "browser_download_url": "https://github.com/aleff-ferreira/Ligandry/releases/download/v99.0.0/ligandry-99.0.0-py3-none-any.whl",
            },
            {
                "name": "ligandry-99.0.0-py3-none-any.whl.sha256",
                "url": "https://api.github.com/repos/aleff-ferreira/Ligandry/releases/assets/102",
                "browser_download_url": "https://github.com/aleff-ferreira/Ligandry/releases/download/v99.0.0/ligandry-99.0.0-py3-none-any.whl.sha256",
            },
        ],
    }
    monkeypatch.setattr(updater, "_fetch_bytes", lambda *a, **kw: json.dumps(payload).encode("utf-8"))
    res = updater.check_latest_release("https://api.github.com/repos/aleff-ferreira/Ligandry/releases/latest")
    assert res["wheel_url"] == "https://api.github.com/repos/aleff-ferreira/Ligandry/releases/assets/101"
    assert res["sha256_url"] == "https://api.github.com/repos/aleff-ferreira/Ligandry/releases/assets/102"
