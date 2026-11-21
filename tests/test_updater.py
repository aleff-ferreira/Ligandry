"""Tests for manual release update control (`ligandry.updater`, `POST /api/system/update-check`, `ligandry update`)."""

from __future__ import annotations

import hashlib
import io
import json
import urllib.error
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
