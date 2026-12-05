"""The one switch for the tests that need the owner's installation: `LIGANDRY_TEST_REAL=1`.

Some tests use what is installed under `~/.ligandry`, read-only: the engines (AutoDock-GPU, GNINA and Vina-GPU, which dock on the GPU)
and the chemistry environments (the RDKit and Meeko worker, PDB2PQR, AutoGrid4). They used to run whenever the installation happened to
be there, so a plain `pytest` on the owner's computer docked on a GPU that may be busy, and a green run there meant something other than a
green run on a clean machine (F307). Now none of them runs unless the variable is exactly `1`, and each says so when it is skipped:

    LIGANDRY_TEST_REAL=1 python -m pytest tests

The rest of the suite needs neither the installation nor a GPU. The tests that take their own folder or interpreter keep the variable they
already had (`LIGANDRY_TEST_POSEBUSTERS_SITE`, `LIGANDRY_TEST_PROTONATION_PYTHON`, `LIGANDRY_BENCH_DATA`, and `LIGANDRY_TEST_PREFIX` for
`test_e2e_real.py`): those are explicit already.

A module that reads `~/.ligandry` calls `require()` first thing in the fixture or helper that every such test goes through (or marks itself
with `requires_real`); `tests/test_fx_w2_tooling.py` fails when a test module names the installation without importing this one.
"""

import os
from pathlib import Path

import pytest

SWITCH = "LIGANDRY_TEST_REAL"
REASON = f"needs the owner's installation (engines and environments of ~/.ligandry, used read-only): set {SWITCH}=1 to run it"
HOME = Path.home() / ".ligandry"


def enabled() -> bool:
    """Whether the switch is on (exactly `1`: `0`, `false` and an empty value leave it off)."""
    return os.environ.get(SWITCH) == "1"


def require() -> None:
    """Skip the running test, with the reason, unless the switch is on."""
    if not enabled():
        pytest.skip(REASON)


def installation() -> Path:
    """The owner's installation, for a test that reads it: skips unless the switch is on."""
    require()
    return HOME


requires_real = pytest.mark.skipif(not enabled(), reason=REASON)
