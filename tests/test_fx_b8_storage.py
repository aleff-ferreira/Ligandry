"""Storage clean (F126) and the folder chooser (F270): what Ligandry may remove or show while something is using it."""

from __future__ import annotations

import json
import os
import sqlite3
import time

import pytest

from ligandry.installer import Prefix
from ligandry.installer.storage import actions_for, browse, clean_apply, clean_preview, default_roots, resolve_inside
from ligandry.prep.grid import ensure_grid

from tests.test_prep_grid import RECEPTOR, SMALL, fake_autogrid                 # noqa: F401  (the fixture builds maps with a stand-in AutoGrid)

DAY = 86400


@pytest.fixture
def folders(tmp_path):
    prefix = Prefix(tmp_path / "prefix")
    data = tmp_path / "data"
    (prefix.downloads_dir).mkdir(parents=True)
    (prefix.downloads_dir / "gnina.tar.gz.part").write_text("partial download")
    (prefix.cache_dir / "uv").mkdir()
    (prefix.cache_dir / "uv" / "wheel").write_text("cached")
    prefix.logs_dir.mkdir(parents=True)
    (prefix.logs_dir / "install-aaaaaaaaaaaa.log").write_text("an old install")
    (prefix.logs_dir / "install-bbbbbbbbbbbb.log").write_text("the running install")
    old = data / "cache" / "grids" / "oldmap"
    old.mkdir(parents=True)
    (old / "meta.json").write_text("{}")
    os.utime(old, (time.time() - 40 * DAY, time.time() - 40 * DAY))
    return prefix, data


# ---- F126 ----------------------------------------------------------------------------------------------------------------------
def test_everything_is_offered_while_nothing_runs(folders):
    prefix, data = folders
    assert set(actions_for(prefix, data)) == {"caches.downloads", "caches.tools", "logs.install", "maps.unused"}


def test_the_caches_an_installation_is_using_are_not_offered_nor_removed_while_it_runs(folders):
    """The resumable `.part` downloads and the tool caches belong to the install that is running (or paused): removing them costs it its resume."""
    prefix, data = folders
    offered = actions_for(prefix, data, running_install="bbbbbbbbbbbb")
    assert "caches.downloads" not in offered and "caches.tools" not in offered
    assert [p.name for p in offered["logs.install"]["paths"]] == ["install-aaaaaaaaaaaa.log"]          # its own log was already spared
    with pytest.raises(KeyError, match="while an installation runs"):
        clean_preview(prefix, ["caches.downloads"], data, running_install="bbbbbbbbbbbb")
    done = clean_apply(prefix, ["caches.downloads", "caches.tools"], data, running_install="bbbbbbbbbbbb")
    assert done["removed"] == [] and (prefix.downloads_dir / "gnina.tar.gz.part").exists() and (prefix.cache_dir / "uv" / "wheel").exists()


def test_maps_are_not_offered_nor_removed_while_a_screen_runs(folders):
    prefix, data = folders
    assert "maps.unused" not in actions_for(prefix, data, running_screens=True)
    with pytest.raises(KeyError, match="while a screen runs"):
        clean_preview(prefix, ["maps.unused"], data, running_screens=True)
    assert clean_apply(prefix, ["maps.unused"], data, running_screens=True)["removed"] == []
    assert (data / "cache" / "grids" / "oldmap").exists()
    assert clean_apply(prefix, ["maps.unused"], data)["removed"][0]["path"].endswith("oldmap")      # nothing runs: the old map goes


def test_a_cache_hit_counts_as_using_the_maps(tmp_path, fake_autogrid):                              # noqa: F811
    """'Unused for 30 days' went by the folder's mtime, and a cache hit only read meta.json: a map used every day was removed after a month."""
    prefix = Prefix(tmp_path / "prefix")
    cache = tmp_path / "data" / "cache" / "grids"
    built = ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid)
    key_dir = built.fld.parent
    os.utime(key_dir, (time.time() - 40 * DAY, time.time() - 40 * DAY))
    assert [p.name for p in actions_for(prefix, tmp_path / "data")["maps.unused"]["paths"]] == [key_dir.name]
    ensure_grid(RECEPTOR, SMALL, cache, fake_autogrid)                                                # a cache hit
    assert "maps.unused" not in actions_for(prefix, tmp_path / "data")
    assert fake_autogrid.calls() == 1

# ---- F270: the chooser never reaches Ligandry's own files -------------------------------------------------------------------------------
@pytest.fixture
def data_folder(tmp_path, monkeypatch):
    data = tmp_path / "home" / ".local" / "share" / "ligandry"              # where it is on a real computer: inside the home folder, behind a hidden name
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (data / "libraries").mkdir(parents=True)
    (data / "libraries" / "mol.smi").write_text("CCO ethanol\n")
    (data / "exports").mkdir()
    (data / "exports" / "poses.sdf").write_text("x")
    (data / "logs").mkdir()
    (data / "logs" / "server.log").write_text("GET /api/status\n")
    (data / "settings.json").write_text(json.dumps({"_secrets": {"github_token": "ghp_FAKE_TOKEN_FOR_THE_TEST"}}, indent=2))
    (data / "sessions.json").write_text(json.dumps({"sessions": ["0123456789abcdef0123456789abcdef"]}))
    (data / "server.json").write_text(json.dumps({"pid": 1, "port": 8000, "control": "c" * 32}))
    sqlite3.connect(data / "ligandry.db").close()                              # a real, empty database: a library import reads it
    return data


def test_the_chooser_lists_only_the_work_in_the_data_folder_not_its_control_files(data_folder):
    roots = default_roots(data_folder)
    top = {e["name"] for e in browse(roots, "data", "")["entries"]}
    assert top == {"libraries", "exports"}                                      # no settings.json, sessions.json, server.json, database or logs
    assert {e["name"] for e in browse(roots, "data", "libraries")["entries"]} == {"mol.smi"}


def test_the_files_that_hold_tokens_cannot_be_resolved_for_picking_by_any_root(data_folder, tmp_path):
    roots = default_roots(data_folder)
    for name in ("settings.json", "sessions.json", "server.json", "ligandry.db", "logs/server.log", "logs"):
        with pytest.raises(ValueError, match="Ligandry keeps for itself"):
            resolve_inside(roots, "data", name)
    assert resolve_inside(roots, "data", "libraries/mol.smi").name == "mol.smi"                  # the person's own files still can
    (tmp_path / "home" / "shortcut").symlink_to(data_folder)                                  # a way round through another root (and a link name that is not hidden)
    for name in ("shortcut/settings.json", "shortcut/sessions.json"):
        with pytest.raises(ValueError, match="Ligandry keeps for itself"):
            resolve_inside(roots, "home", name)
    assert [e["name"] for e in browse(roots, "home", "shortcut")["entries"]] == ["exports", "libraries"]


def test_picking_a_control_file_through_the_api_is_refused_and_says_nothing_of_its_content(data_folder):
    from ligandry.api.app import app
    from ligandry.api.session import make_client

    client = make_client(app)
    for name in ("sessions.json", "settings.json", "server.json"):
        r = client.post("/api/storage/pick", json={"root": "data", "path": name, "as": "library"})
        assert r.status_code == 422 and r.json()["error"]["code"] == "E_VALIDATION", (name, r.text)
        assert "ghp_" not in r.text and "0123456789abcdef" not in r.text and "cccccccc" not in r.text
    r = client.post("/api/storage/pick", json={"root": "data", "path": "libraries/mol.smi", "as": "library"})
    assert r.status_code == 201
