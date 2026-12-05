"""F074, F332, R10: one function decides whether an engine is ready, and every page asks it.

Home and the top-bar status asked `machine.engine_state`, a second implementation of the engine card's rule
(`describe._state`) that read a failed health check only when the record had an `error` object, never said
`needs_rebuild`, and (in Home) did not ask at all: Home called an engine ready when its program existed. The Engines
page cards took the installer's own record. So one engine could be Ready on Home, Check again in the top bar and
Needs repair on the engine's page at the same moment. These tests feed the same stored records to every surface.
"""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from ligandry.api import machine
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY
from ligandry.engines.describe import build_doc
from ligandry.engines.records import now, write_record
from ligandry.installer import Prefix

FAILED_ERROR = {"id": "E_LIB_MISSING:gnina", "code": "E_LIB_MISSING", "severity": "failure", "title": "GNINA needs a library that is not installed",
                "cause": "libcudnn.so.9", "effect": "GNINA cannot start.", "fixes": [], "raw": None, "subject": {"kind": "engine", "id": "gnina"}}
RECENT = now()
STALE = "2020-01-01T00:00:00+00:00"


def fake_system(names=("Fake GPU 0",)):
    gpus = [SimpleNamespace(name=n, compute_cap="8.6", index=i) for i, n in enumerate(names)]
    return SimpleNamespace(gpus=gpus, opencl_available=True, wsl=False, cpu_count=8)


def selftest(ok=True, finished=RECENT, device="Fake GPU 0", error=None):
    doc = {"engine": "gnina", "ok": ok, "finished_at": finished, "seconds": 2.0, "sentence": "Docked." if ok else "Failed.", "log_tail": []}
    if device:
        doc["device"] = {"name": device}
    if error:
        doc["error"] = error
    return doc


def health(ok=True, code=None, error=None):
    return {"ok": ok, "message": "" if ok else "cannot start", "missing_libs": [], "version": "gnina v9.9" if ok else None, "code": code,
            "error": error, "checked_at": RECENT}


@pytest.fixture
def scratch(tmp_path, monkeypatch):
    prefix, data = tmp_path / "prefix", tmp_path / "data"
    prefix.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    machine.forget_cache()
    yield SimpleNamespace(prefix=prefix, data=data)
    machine.forget_cache()


# A recorded check is outdated when the program changed after it was made (F075, `describe.recorded_health`), so the stub programs are
# installed long before any record these tests write: `RECENT` is fixed when the module is imported, minutes before a late test runs.
LONG_AGO = datetime(2019, 1, 1, tzinfo=timezone.utc).timestamp()


def install_stub(prefix: Path) -> Path:
    exe = prefix / "components" / "gnina" / "gnina"
    exe.parent.mkdir(parents=True, exist_ok=True)
    exe.write_text("#!/bin/sh\necho 'gnina v9.9 master:abc'\n")
    exe.chmod(0o755)
    os.utime(exe, (LONG_AGO, LONG_AGO))
    return exe


def records(scratch, health_doc, selftest_doc):
    for name, doc in (("health", health_doc), ("selftest", selftest_doc)):
        path = scratch.data / "engines" / "gnina" / f"{name}.json"
        if doc is None:
            path.unlink(missing_ok=True)
        else:
            write_record("gnina", name, doc, scratch.data)


# What the engine's own page decides for these stored records, and what everything else must say too.
MATRIX = [
    ("no records: the program starts, never tested", None, None, "check_again"),
    ("a recent passing self-test and nothing else", None, selftest(), "ready"),
    ("health ok, self-test ok", health(), selftest(), "ready"),
    ("a self-test older than 7 days", health(), selftest(finished=STALE), "check_again"),
    ("the self-test ran on another graphics card", health(), selftest(device="Another GPU"), "check_again"),
    ("health failed with no error object (permission denied)", health(ok=False), selftest(), "needs_repair"),
    ("health failed, a library is missing", health(ok=False, code="E_LIB_MISSING", error=FAILED_ERROR), None, "needs_repair"),
    ("health failed, built for another GPU generation", health(ok=False, code="E_WRONG_ARCH", error={**FAILED_ERROR, "code": "E_WRONG_ARCH"}), selftest(),
     "needs_rebuild"),
    ("health failed, the kernel refuses the binary", health(ok=False, code="E_EXEC_FORMAT", error={**FAILED_ERROR, "code": "E_EXEC_FORMAT"}), None,
     "needs_rebuild"),
    ("self-test failed with E_WRONG_ARCH", health(), selftest(ok=False, error={**FAILED_ERROR, "code": "E_WRONG_ARCH"}), "needs_rebuild"),
    ("self-test failed with another error", health(), selftest(ok=False, error={**FAILED_ERROR, "code": "E_SELFTEST_FAILED"}), "needs_repair"),
    ("self-test failed without saying why", health(), selftest(ok=False), "needs_repair"),
]


@pytest.mark.parametrize("label, health_doc, selftest_doc, expected", MATRIX, ids=[m[0] for m in MATRIX])
def test_the_strip_and_the_engine_card_decide_every_stored_record_the_same_way(scratch, label, health_doc, selftest_doc, expected):
    gnina, system = REGISTRY["gnina"], fake_system()
    install_stub(scratch.prefix)
    records(scratch, health_doc, selftest_doc)
    card = build_doc(gnina, scratch.prefix, system, scratch.data)["state"]
    strip = machine.engine_state(gnina, system, scratch.prefix, scratch.data)["state"]
    assert (card, strip) == (expected, expected), f"{label}: card={card} strip={strip}"


def test_an_engine_that_is_not_installed_or_blocked_is_the_same_everywhere(scratch):
    system = fake_system()
    for engine_id in ("gnina", "autodock-gpu"):
        engine = REGISTRY[engine_id]
        card = build_doc(engine, scratch.prefix, system, scratch.data)["state"]
        assert card == "not_installed" == machine.engine_state(engine, system, scratch.prefix, scratch.data)["state"]
    blackwell = SimpleNamespace(gpus=[SimpleNamespace(name="B", compute_cap="12.0", index=0)], opencl_available=False, wsl=True, cpu_count=8)
    vina = REGISTRY["vina-gpu"]
    assert build_doc(vina, scratch.prefix, blackwell, scratch.data)["state"] == "not_available" == \
        machine.engine_state(vina, blackwell, scratch.prefix, scratch.data)["state"]


def test_the_strip_reports_the_age_of_the_last_self_test_from_the_same_record(scratch):
    install_stub(scratch.prefix)
    records(scratch, health(), selftest(finished=STALE))
    row = machine.engine_state(REGISTRY["gnina"], fake_system(), scratch.prefix, scratch.data)
    assert row["state"] == "check_again" and row["selftest_age_s"] > 7 * 86400


# ---- the pages: the same engine, the same moment -------------------------------------------------------------------------------------
@pytest.fixture
def client(scratch):
    return make_client(app)


def adopt_as_installed(scratch):
    """The installer's own record of GNINA (what the card lists as installed) beside the program the engine finds."""
    install_stub(scratch.prefix)
    prefix = Prefix(scratch.prefix)
    prefix.write_state({"gnina": {"name": "GNINA", "version": "1.3.3"}})


def states(client):
    pick = lambda rows: next(r["state"] for r in rows if r["id"] == "gnina")  # noqa: E731
    card = next(c for c in client.get("/api/components").json() if c["id"] == "gnina")
    return {"home": pick(client.get("/api/home").json()["engines"]), "status": pick(client.get("/api/status").json()["engines"]),
            "engines": pick(client.get("/api/engines").json()), "card": card["state"]}


def test_a_broken_engine_is_broken_on_home_in_the_top_bar_on_its_page_and_on_its_card(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(ok=False), selftest(device=None))          # `{ok: false, error: null}`: what a refused start writes
    seen = states(client)
    assert seen == {"home": "needs_repair", "status": "needs_repair", "engines": "needs_repair", "card": "needs_repair"}, seen
    # the only installed engine is not usable: Home does not offer the Example screen on it (rule 7), it offers setup (rule 6)
    assert client.get("/api/home").json()["rule_id"] == 6


def test_a_rebuild_is_a_rebuild_everywhere(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(ok=False, code="E_WRONG_ARCH", error={**FAILED_ERROR, "code": "E_WRONG_ARCH"}), selftest(device=None))
    seen = states(client)
    assert seen == {"home": "needs_rebuild", "status": "needs_rebuild", "engines": "needs_rebuild", "card": "needs_rebuild"}, seen


def test_a_healthy_engine_is_ready_everywhere_and_home_offers_the_example(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(), selftest(device=None))
    seen = states(client)
    assert seen == {"home": "ready", "status": "ready", "engines": "ready", "card": "installed"}, seen
    assert client.get("/api/home").json()["rule_id"] == 7


def test_an_engine_nobody_tested_is_check_again_everywhere_yet_usable(client, scratch):
    adopt_as_installed(scratch)
    seen = states(client)
    assert seen == {"home": "check_again", "status": "check_again", "engines": "check_again", "card": "check_stale"}, seen
    assert client.get("/api/home").json()["rule_id"] == 7                   # installed and healthy: the Example is the next step


def test_home_lists_the_engines_in_the_fixed_card_order_with_the_status_states(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(), selftest(device=None))
    home = client.get("/api/home").json()["engines"]
    status = client.get("/api/status").json()["engines"]
    assert home == [{"id": e["id"], "state": e["state"]} for e in status]
    assert [e["id"] for e in home][0] == "autodock-gpu"
    assert json.dumps(home)                                                  # plain documents
