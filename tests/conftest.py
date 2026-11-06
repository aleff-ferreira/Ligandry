"""Test isolation: no test may write into the owner's folders.

The software prefix is `LIGANDRY_HOME` (tests point it at a temporary folder) and the data folder is separate
(API_CONTRACT 1.9, `ligandry.paths.get_data`): `LIGANDRY_DATA`, else the prefix when it already holds `ligandry.db`,
`libraries/` or `runs/`, else `$XDG_DATA_HOME/ligandry`, which is `~/.local/share/ligandry`, the owner's real folder.
A test that sets only `LIGANDRY_HOME` used to reach that last fallback as soon as the screens, plans, drafts and
molecule sets lived in the data folder, so every test gets its own `XDG_DATA_HOME`: the fallback is then a folder under
the test's temporary directory, and a test that sets `LIGANDRY_DATA` itself still wins.
"""

import pytest


@pytest.fixture(autouse=True)
def _data_fallback_is_the_tests_own(tmp_path_factory, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path_factory.mktemp("xdg")))
