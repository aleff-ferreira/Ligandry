"""Storage clean (F126) and the folder chooser (F270): what Ligandry may remove or show while something is using it."""

from __future__ import annotations

import json
import os
import time

import pytest

from ligandry.installer import Prefix
from ligandry.installer.storage import actions_for, browse, clean_apply, clean_preview, default_roots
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
