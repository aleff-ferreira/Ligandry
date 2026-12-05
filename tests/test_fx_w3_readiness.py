"""Wave 3: one rule for an engine's state and one sentence per cause (N112, N113, N116).

N112. `machine_changed` (S42) wrote one sentence per component it hit: "This install was made somewhere else. Parts may not work." once for
every part built for another prefix. Home de-duplicated the sentences in its own item; the sentence is said once at its source now (and Home's
de-duplication stays, harmlessly).

N113. An engine whose install record says it cannot start (`state.json`, `health.state == "cannot_start"`) and that has no record of its own
(no health check, no self-test: an engine without a verifier, Vina-GPU) was "taken to start" by every surface that reads records only: Home and
the top-bar status said Check again, while the part's card in the installer's list said it is installed and does not work. `describe.readiness`
is the one place an engine's state is decided; it now reads the installer's own verdict as the stored fact it is, when nothing the engine
recorded says otherwise (a later health check or self-test of the engine itself still wins, and "Check again" re-probes).

N116. The age after which a self-test is stale is 7 days for an engine (`describe.STALE_DAYS`, UX_SPEC 2.5) and 30 days for the other parts that
carry a smoke test (`STALE_SELFTEST_DAYS`); the engine path of a part's card used the 30.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from test_fx_home_readiness import (FAILED_ERROR, adopt_as_installed, client, fake_system, health, install_stub, records,  # noqa: F401
                                    scratch, selftest, states)
from ligandry.api import install as install_api
from ligandry.api import machine
from ligandry.components import Catalog
from ligandry.engines import REGISTRY
from ligandry.engines.describe import STALE_DAYS, build_doc
from ligandry.installer import Prefix
from ligandry.installer.preflight import machine_changed
from ligandry.system import SystemInfo


# ---- N112 ----------------------------------------------------------------------------------------------------------------------
def _host(**over):
    base = {"glibc": None, "arch": "x86_64", "gpu_ccs": [], "gpu_names": [], "driver": None, "prefix": "/somewhere/else"}
    return {**base, **over}


def _system():
    return SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=4, distro_version="24.04")


def test_a_prefix_that_moved_is_said_once_not_once_for_every_part_built_in_it(tmp_path):
    prefix = Prefix(tmp_path / "prefix")
    prefix.root.mkdir()
    moved = {"host": _host(), "relocatable": False, "rebuild_on": []}
    prefix.write_state({cid: {"name": cid, **moved} for cid in ("autodock-gpu", "gnina", "boltz2")})
    changed = machine_changed(_system(), prefix, Catalog.load())
    assert changed["changed"] == ["prefix_moved"]
    assert changed["text"] == "This install was made somewhere else. Parts may not work."


def test_a_sentence_that_names_a_part_stays_one_for_each_part(tmp_path):
    prefix = Prefix(tmp_path / "prefix")
    prefix.root.mkdir()
    old_card = _host(gpu_ccs=["8.6"], gpu_names=["NVIDIA RTX 4060"], prefix=str(prefix.root))
    prefix.write_state({
        "autodock-gpu": {"name": "AutoDock-GPU", "host": old_card, "relocatable": True, "rebuild_on": ["gpu"]},
        "gnina": {"name": "GNINA", "host": old_card, "relocatable": True, "rebuild_on": ["gpu"]},
        "boltz2": {"name": "Boltz-2", "host": _host(), "relocatable": False, "rebuild_on": []},          # and one that was moved
        "dynamicbind": {"name": "DynamicBind", "host": _host(), "relocatable": False, "rebuild_on": []}})
    text = machine_changed(_system(), prefix, Catalog.load())["text"]
    assert text.count("was built for NVIDIA RTX 4060 but this computer now has no GPU.") == 2         # AutoDock-GPU and GNINA: two parts, two sentences
    assert text.count("This install was made somewhere else. Parts may not work.") == 1                 # but the moved prefix is one cause


# ---- N113 ----------------------------------------------------------------------------------------------------------------------
CANNOT_START = {"state": "cannot_start", "kind": "check_command", "message": "needs libcudnn.so.9", "code": "E_LIB_MISSING", "checked_at": "2026-12-01T10:00:00Z"}


def install_record(scratch, health_entry):
    """The installer's own record of GNINA: what the card lists as installed, and what its check said when it was installed."""
    install_stub(scratch.prefix)
    Prefix(scratch.prefix).write_state({"gnina": {"name": "GNINA", "version": "1.3.3", "health": health_entry}})


def test_an_engine_the_installer_found_unable_to_start_is_broken_on_every_surface_when_it_has_no_record_of_its_own(client, scratch):
    install_record(scratch, CANNOT_START)
    gnina, system = REGISTRY["gnina"], fake_system()
    page = build_doc(gnina, scratch.prefix, system, scratch.data)
    strip = machine.engine_state(gnina, system, scratch.prefix, scratch.data)
    assert (page["state"], strip["state"]) == ("needs_repair", "needs_repair")
    assert page["health"]["ok"] is False and page["health"]["code"] == "E_LIB_MISSING" and "libcudnn" in page["health"]["message"]
    seen = states(client)
    assert seen == {"home": "needs_repair", "status": "needs_repair", "engines": "needs_repair", "card": "installed_not_working"}, seen
    assert client.get("/api/home").json()["rule_id"] == 6                     # nothing can dock: Home offers setup, not the Example (as for any broken engine)


def test_a_part_built_for_another_gpu_generation_is_a_rebuild_everywhere(client, scratch):
    install_record(scratch, {**CANNOT_START, "code": "E_WRONG_ARCH", "message": "built for another GPU generation"})
    gnina, system = REGISTRY["gnina"], fake_system()
    assert build_doc(gnina, scratch.prefix, system, scratch.data)["state"] == "needs_rebuild"
    assert machine.engine_state(gnina, system, scratch.prefix, scratch.data)["state"] == "needs_rebuild"
    assert states(client)["home"] == "needs_rebuild"


def test_what_the_engine_recorded_later_wins_over_the_installers_verdict(client, scratch):
    """The installer said it cannot start; the person then ran the engine's own check, which passed: that record is the newer fact."""
    install_record(scratch, CANNOT_START)
    records(scratch, health(), selftest(device=None))
    seen = states(client)
    assert seen["home"] == seen["status"] == seen["engines"] == "ready"
    records(scratch, health(ok=False, code="E_GLIBC_TOO_OLD", error={**FAILED_ERROR, "code": "E_GLIBC_TOO_OLD"}), None)   # or its own check failed
    assert states(client)["home"] == "needs_repair"


def test_a_passing_install_check_changes_nothing(client, scratch):
    for entry in ({"state": "verified", "kind": "check_command", "message": "", "code": None}, {"state": "unverified", "kind": "none"}, None):
        install_record(scratch, entry)
        seen = states(client)
        assert seen == {"home": "check_again", "status": "check_again", "engines": "check_again", "card": "check_stale"}, (entry, seen)


def test_check_again_asks_the_program_and_not_the_installers_old_verdict(scratch):
    """`refresh` is the person asking again after fixing the system: the stored verdict is not read, the program is started."""
    install_record(scratch, CANNOT_START)                                       # the stub program starts fine
    gnina, system = REGISTRY["gnina"], fake_system()
    assert build_doc(gnina, scratch.prefix, system, scratch.data)["state"] == "needs_repair"
    assert build_doc(gnina, scratch.prefix, system, scratch.data, refresh=True)["state"] == "check_again"


# ---- N116 ----------------------------------------------------------------------------------------------------------------------
def card_state(tmp_path, comp_id, days_old, monkeypatch):
    """`_component_state` of a part whose smoke test ran `days_old` days ago and whose installer record says all is well. (`_engine_card_state`
    answers None: the engine's own answer is not what is under test, the age rule that follows it when it has none is.)"""
    at = (datetime.now(timezone.utc) - timedelta(days=days_old)).isoformat().replace("+00:00", "Z")
    monkeypatch.setattr(install_api, "_engine_card_state", lambda *a: None)
    comp = Catalog.load().get(comp_id)
    prefix = Prefix(tmp_path / "prefix")
    prefix.component_dir(comp.id).mkdir(parents=True, exist_ok=True)              # the part's files are there
    health_doc = {"ok": True, "code": None, "message": "", "checked_at": at, "selftest": {"at": at, "status": "ok"}}
    return install_api._component_state(comp, {"name": comp.name, "host": {}}, SimpleNamespace(status="available"), None, SimpleNamespace(), prefix,
                                        health_doc, None)


def test_an_engines_self_test_goes_stale_after_seven_days_the_other_parts_after_thirty(tmp_path, monkeypatch):
    assert STALE_DAYS == 7 and install_api.STALE_SELFTEST_DAYS == 30
    assert card_state(tmp_path, "gnina", STALE_DAYS + 3, monkeypatch) == "check_stale"
    assert card_state(tmp_path, "gnina", STALE_DAYS - 3, monkeypatch) == "installed"
    others = [c for c in Catalog.load().components.values() if c.selftest and c.id not in install_api.EngineIds]
    assert others, "no part of the catalogue that is not an engine carries a self-test: the 30 days are dead code"
    other = others[0].id
    assert card_state(tmp_path, other, STALE_DAYS + 3, monkeypatch) == "installed"                 # a part that is not an engine keeps the 30 days
    assert card_state(tmp_path, other, install_api.STALE_SELFTEST_DAYS + 3, monkeypatch) == "check_stale"
