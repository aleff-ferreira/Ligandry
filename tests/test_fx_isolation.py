"""A test never resolves to the owner's folders (tests/conftest.py)."""

from pathlib import Path

from ligandry import installer
from ligandry.paths import get_cache, get_data, get_home

OWNER = (Path.home() / ".ligandry", Path.home() / ".local" / "share" / "ligandry")


def _inside(path: Path, folder: Path) -> bool:
    return path == folder or folder in path.parents


def test_a_test_that_names_no_folder_gets_its_own_prefix_and_data_folder():
    for found in (get_home(), get_data(), get_cache()):
        assert not any(_inside(found, owner) for owner in OWNER), found


def test_the_default_prefix_read_at_import_is_not_the_owners():
    assert not any(_inside(Path(installer.DEFAULT_PREFIX), owner) for owner in OWNER), installer.DEFAULT_PREFIX


def test_a_test_that_names_its_own_folders_still_wins(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "mine"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    assert get_home() == tmp_path / "mine" and get_data() == tmp_path / "data"
