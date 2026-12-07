"""Test isolation: no test may read or write the owner's folders.

The software prefix is `LIGANDRY_HOME` and the data folder is separate (API_CONTRACT 1.9, `ligandry.paths.get_data`):
`LIGANDRY_DATA`, else the prefix when it already holds `ligandry.db`, `libraries/` or `runs/`, else `$XDG_DATA_HOME/ligandry`.
Both fall back to the owner's real folders: `~/.ligandry` is the prefix when nothing is set, and when it already holds data
(an installed Ligandry always does) it is the data folder too. A test that did not name its own folders therefore read and
wrote the owner's screens, sessions and engine ledger (a rename in `ligandry.db`, a longer `sessions.json`, an
`engine-processes` folder were seen after the audit waves).

So every test starts with a prefix and an XDG folder of its own, and a test that sets `LIGANDRY_HOME` or `LIGANDRY_DATA`
itself still wins (a later `monkeypatch.setenv` replaces ours). `installer.state.DEFAULT_PREFIX` is read from the
environment when that module is imported, so the variable is set here, before any test module imports `ligandry`, to a
folder that exists for the session only. The opt-in tests that need the real engines name `~/.ligandry` themselves
(`LIGANDRY_TEST_PREFIX`), which is read-only for them.
"""

import atexit
import os
import shutil
import tempfile

import pytest

_SESSION_HOME = tempfile.mkdtemp(prefix="ligandry-tests-home-")
atexit.register(shutil.rmtree, _SESSION_HOME, ignore_errors=True)
os.environ["LIGANDRY_HOME"] = _SESSION_HOME


@pytest.fixture(autouse=True)
def _the_owners_folders_are_not_the_tests(tmp_path_factory, monkeypatch):
    own = tmp_path_factory.mktemp("own")
    monkeypatch.setenv("LIGANDRY_HOME", str(own / "prefix"))
    monkeypatch.setenv("XDG_DATA_HOME", str(own / "xdg"))
