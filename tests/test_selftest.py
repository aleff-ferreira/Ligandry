"""Health decoding, the real self-tests and the limits probe (API_CONTRACT 4.18 to 4.20; UX_SPEC 3.6 SETUP.TEST, 7.1).

The stub tests run everywhere. The real ones link the owner's installed engines into a scratch prefix (read-only, the
pattern of tests/test_e2e_real.py) with their own data folder, dock the bundled molecule against the receptor fragment
and probe the limits of the installed AutoDock-GPU build. They dock on the GPU, so they run only with `LIGANDRY_TEST_REAL=1`
(tests/real_env.py) and are skipped, with that reason, in a plain `pytest`; they skip too when the engines are not installed here.
"""

import gzip
import json
import os
import re
import stat
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

import real_env
from ligandry.api import jobs
from ligandry.api.app import app
from ligandry.api.engines import EngineDoc, EngineHealthOut, SmokeTestOut
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY
from ligandry.engines import selftest
from ligandry.engines.health import diagnose
from ligandry.plan import limits as plan_limits
from ligandry.prep.tools import PrepError, find_tool

REAL = Path.home() / ".ligandry"
LOADER_MISSING = "{exe}: error while loading shared libraries: libcudnn.so.9: cannot open shared object file: No such file or directory"
GLIBC_OLD = "{exe}: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.35' not found (required by {exe})"
GLIBCXX_OLD = "{exe}: /lib/x86_64-linux-gnu/libstdc++.so.6: version `GLIBCXX_3.4.30' not found (required by {exe})"


@pytest.fixture
def scratch(tmp_path, monkeypatch):
    prefix, data = tmp_path / "prefix", tmp_path / "data"
    prefix.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    return prefix


def stub_gnina(prefix: Path, body: str) -> Path:
    exe = prefix / "components" / "gnina" / "gnina"
    exe.parent.mkdir(parents=True, exist_ok=True)
    exe.write_text("#!/bin/sh\n" + body + "\n")
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    return exe


def stub_printing(prefix: Path, message: str, exit_code: int = 1) -> Path:
    """A stub that prints `message` verbatim on stderr (a heredoc: loader messages carry backticks and quotes)."""
    return stub_gnina(prefix, f"cat >&2 <<'MSG'\n{message}\nMSG\nexit {exit_code}")


def wait(job_id: str, timeout: float = 300.0) -> dict:
    job = jobs.get(job_id)
    assert job is not None and job.closed.wait(timeout), "the job did not finish"
    return job


def events_of(client, job_id: str):
    with client.stream("GET", f"/api/jobs/{job_id}/events") as r:
        return [json.loads(line[6:]) for line in r.iter_lines() if line.startswith("data: ")]


# ---- health decoding (4.18) ------------------------------------------------------------------------------------------
def test_health_decodes_a_missing_library_with_its_provider(scratch):
    stub_gnina(scratch, f"echo '{LOADER_MISSING.format(exe='gnina')}' >&2; exit 127")
    health = diagnose(REGISTRY["gnina"], scratch)
    assert health.ok is False and health.code == "E_LIB_MISSING" and health.missing_libs == ["libcudnn.so.9"]
    assert health.decoded == {"need": None, "have": None, "library": "libcudnn.so.9", "provided_by": "cuda-dnn"}
    assert health.fixes[0]["kind"] == "install" and health.fixes[0]["component"] == "cuda-dnn"
    assert "libcudnn.so.9" in health.raw and health.message == "GNINA needs a library that is not installed"
    public = health.public()
    EngineHealthOut.model_validate(public)
    assert set(public) == set(EngineHealthOut.model_fields)


def test_health_decodes_glibc_and_glibcxx_as_too_old_not_healthy(scratch):
    stub_printing(scratch, GLIBC_OLD.format(exe="gnina"))
    health = diagnose(REGISTRY["gnina"], scratch)
    assert health.ok is False and health.code == "E_GLIBC_TOO_OLD" and health.decoded["need"] == "2.35"
    assert health.decoded["library"] == "libc.so.6" and health.decoded["have"]
    assert health.message == "GNINA cannot work on this Ubuntu" and "GLIBC_2.35" in health.raw
    stub_printing(scratch, GLIBCXX_OLD.format(exe="gnina"))
    health = diagnose(REGISTRY["gnina"], scratch)
    assert health.ok is False and health.code == "E_GLIBC_TOO_OLD" and health.decoded["library"] == "libstdc++.so.6"
    assert health.decoded["need"] == "GLIBCXX_3.4.30"


def test_health_decodes_an_exec_format_error(scratch):
    exe = scratch / "components" / "gnina" / "gnina"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"\x7fELF\x02\x01\x01\x00" + os.urandom(64))          # a binary the kernel refuses (ENOEXEC)
    exe.chmod(0o755)
    health = diagnose(REGISTRY["gnina"], scratch)
    assert health.ok is False and health.code == "E_EXEC_FORMAT"
    assert health.message == "GNINA cannot run on this kind of processor" and health.fixes[0]["kind"] == "install"


def test_health_probe_timeout_is_not_a_failure_but_is_named(scratch):
    stub_gnina(scratch, "sleep 30 & wait")
    health = diagnose(REGISTRY["gnina"], scratch, timeout=0.3)
    assert health.ok is True and health.code == "E_PROBE_TIMEOUT" and health.fixes[0]["kind"] == "retry"


def test_health_of_a_healthy_stub_and_the_endpoint_records_it(scratch):
    stub_gnina(scratch, "echo 'gnina v9.9 master:abc'")
    c = make_client(app)
    body = c.get("/api/engines/gnina/health").json()
    EngineHealthOut.model_validate(body)
    assert body["ok"] is True and body["code"] is None and body["version"] == "gnina v9.9 master:abc" and body["fixes"] == []
    # what the API sends is the contract's Timestamp (UTC, milliseconds, Z: N109); the record on disk keeps the form it was written in
    assert body["seconds"] >= 0 and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", body["checked_at"]) and body["raw"] is None
    stored = Path(os.environ["LIGANDRY_DATA"]) / "engines" / "gnina" / "health.json"
    assert stored.is_file() and json.loads(stored.read_text())["checked_at"].endswith("+00:00")
    missing = c.get("/api/engines/autodock-gpu/health").json()
    assert missing["ok"] is False and missing["code"] == "E_NOT_INSTALLED" and missing["message"] == "component not installed"
    assert missing["fixes"][0] == {"id": "install_engine", "label": "Install AutoDock-GPU", "kind": "install", "component": "autodock-gpu"}


# ---- refusals (4.19) ---------------------------------------------------------------------------------------------------
def test_autodock_selftest_rejects_partial_docking_output(scratch, tmp_path, monkeypatch):
    fixture = Path(__file__).parent / "data/dlg/benznidazole_v16.dlg.gz"
    with gzip.open(fixture, "rt") as stream:
        partial = stream.read().rsplit("\nRun time", 1)[0]
    assert selftest.parse_dlg(partial).complete is False
    engine = REGISTRY["autodock-gpu"]
    monkeypatch.setattr(selftest, "find_tool", lambda *_: tmp_path / "autogrid4")
    monkeypatch.setattr(selftest, "ensure_grid", lambda *a, **kw: SimpleNamespace(fld=tmp_path / "maps.fld", ligand_types=[]))
    monkeypatch.setattr(engine, "prepare_batch", lambda batch: batch.workdir.mkdir())

    def dock(cmd, cwd, env, timeout):
        (cwd / "benznidazole.dlg").write_text(partial)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(selftest, "_run", dock)
    doc = selftest._autodock(engine, scratch, tmp_path, tmp_path / "engine", selftest._doc(engine), False, 5, lambda _: None, {})
    assert not doc["ok"] and doc["error"]["code"] == "E_SELFTEST_FAILED"


def test_selftest_and_probe_are_refused_for_an_engine_that_is_not_installed(scratch):
    c = make_client(app)
    for path in ("/api/engines/gnina/selftest", "/api/engines/gnina/probe-limits"):
        r = c.post(path, json={})
        assert r.status_code == 409 and r.json()["code"] == "NOT_INSTALLED", r.text
        assert r.json()["title"] == "GNINA is not installed" and r.json()["fixes"][0]["kind"] == "install"
    assert c.post("/api/engines/nope/selftest", json={}).status_code == 404


def test_selftest_is_refused_while_a_live_install_holds_the_lock(scratch):
    stub_gnina(scratch, "echo 'gnina v9.9'")
    c = make_client(app)
    (scratch / ".install.lock").write_text(json.dumps({"pid": os.getpid(), "install_id": "abc123abc123", "started_at": "2026-10-25T20:00:00Z", "face": "browser"}))
    r = c.post("/api/engines/gnina/selftest", json={})
    assert r.status_code == 409 and r.json()["code"] == "E_LOCKED" and r.json()["subject"] == {"kind": "install", "id": "abc123abc123"}
    (scratch / ".install.lock").write_text(json.dumps({"pid": 2_000_000_000, "install_id": "dead", "started_at": "x", "face": "browser"}))
    r = c.post("/api/engines/gnina/selftest", json={"probe_limits": False})
    assert r.status_code == 202 and r.json()["kind"] == "engine.selftest"       # a stale lock does not count
    job = wait(r.json()["job_id"])
    out = c.get(f"/api/jobs/{job.id}").json()
    assert out["status"] == "finished" and out["result_ref"] == {"kind": "engine", "id": "gnina"}
    doc = c.get("/api/engines/gnina").json()
    assert doc["state"] == "needs_repair" and doc["selftest"]["status"] == "failed"      # the stub docks nothing: a visible failure
    assert doc["selftest"]["detail"] == "GNINA failed its self-test" and doc["selftest"]["id"] == "gnina-dock"
    result = next(e for e in events_of(c, job.id) if e["type"] == "selftest.result")
    assert result["engine"] == "gnina" and result["smoke_test"]["status"] == "failed" and result["limits"] is None


# ---- the real engines (4.19, 4.20) -------------------------------------------------------------------------------------
@pytest.fixture
def real_prefix(tmp_path, monkeypatch):
    real_env.require()                                              # the self-test docks on the GPU
    for tool in ("autogrid4",):
        try:
            find_tool(REAL, tool)
        except PrepError as exc:
            pytest.skip(str(exc))
    for engine_id in ("autodock-gpu", "gnina"):
        health = REGISTRY[engine_id].health(REAL)
        if not health.ok:
            pytest.skip(f"{engine_id} is not runnable here: {health.message}")
    prefix = tmp_path / "prefix"
    prefix.mkdir()
    for name in ("components", "envs", "bin"):
        if (REAL / name).exists():
            (prefix / name).symlink_to(REAL / name)
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return prefix


def test_real_selftests_dock_the_test_molecule_and_probe_the_limits(real_prefix, tmp_path):
    c = make_client(app)
    before = {d["id"]: d for d in c.get("/api/engines").json()}
    for engine_id in ("autodock-gpu", "gnina"):
        assert before[engine_id]["installed"] and before[engine_id]["state"] == "check_again" and before[engine_id]["selftest"] is None
        assert before[engine_id]["health"]["ok"] and before[engine_id]["health"]["cuda"]["initialised"] is True
        assert re.match(r"v?\d+\.\d+", before[engine_id]["version"] or ""), before[engine_id]["version"]
    headers = plan_limits.headers_limits(REAL / "components" / "autodock-gpu" / "src", "x")
    for engine_id in ("autodock-gpu", "gnina"):
        t0 = time.time()
        r = c.post(f"/api/engines/{engine_id}/selftest", json={"device": "gpu-0"})
        assert r.status_code == 202 and r.json()["kind"] == "engine.selftest" and r.json()["events_url"].startswith("/api/jobs/")
        job = wait(r.json()["job_id"])
        out = c.get(f"/api/jobs/{job.id}").json()
        assert out["status"] == "finished" and out["result_url"] == f"/api/engines/{engine_id}", out
        evs = events_of(c, job.id)
        assert [e["type"] for e in evs][:2] == ["job.started", "job.progress"] and evs[-2]["type"] == "job.finished"
        result = next(e for e in evs if e["type"] == "selftest.result")
        smoke = SmokeTestOut.model_validate(result["smoke_test"])
        assert smoke.status == "ok" and smoke.seconds is not None and smoke.seconds < 60 and "Docked the test molecule" in smoke.detail
        assert time.time() - t0 < 180
        doc = EngineDoc.model_validate(c.get(f"/api/engines/{engine_id}").json())
        assert doc.state == "ready" and doc.selftest.status == "ok" and doc.selftest_stale is False
        if engine_id == "autodock-gpu":
            assert smoke.gpu and doc.limits.source == "probe" and doc.limits.evidence == "measured_here" and doc.limits.checked_at
            assert doc.limits.max_torsions and doc.limits.max_atoms and doc.limits.max_atom_types
            if headers is not None:                                     # the probe agrees with the engine's own headers
                assert (doc.limits.max_torsions, doc.limits.max_atoms) == (headers.max_torsions, headers.max_atoms)
            assert str(doc.limits.max_torsions) in smoke.detail and result["limits"]["source"] == "probe"
        else:
            assert doc.limits.source == "unknown" and result["limits"] is None
    r = c.post("/api/engines/gnina/probe-limits", json={})
    assert r.status_code == 202 and r.json()["kind"] == "engine.probe_limits"
    evs = events_of(c, wait(r.json()["job_id"]).id)
    assert [e.get("code") for e in evs if e["type"] == "notice"] == ["X-NO-LIMITS-PROBE"]
    assert next(e for e in evs if e["type"] == "selftest.result")["limits"]["source"] == "unknown"
    r = c.post("/api/engines/autodock-gpu/probe-limits", json={})
    evs = events_of(c, wait(r.json()["job_id"]).id)
    probed = next(e for e in evs if e["type"] == "selftest.result")["limits"]
    assert probed["source"] == "probe" and probed["evidence"] == "measured_here" and probed["max_torsions"] > 0
    data = tmp_path / "data" / "engines"
    assert {p.name for p in (data / "autodock-gpu").iterdir()} >= {"selftest.json", "limits.json", "health.json"}
    assert not (REAL / "engines").exists() or (REAL / "engines").stat().st_mtime < t0        # the real prefix was only read


@pytest.mark.parametrize(("cc", "arches", "expected"), [
    ("8.9", ["sm_75", "sm_80", "sm_86", "sm_90"], True),
    ("8.6", ["sm_89"], False),
    ("9.0", ["sm_89", "sm_90a"], False),
    ("12.1", ["sm_120"], True),
    ("8.9", ["sm_89"], True),
    ("8.9", ["compute_89"], False),
    ("unknown", ["sm_80"], False),
])
def test_cuda_minor_revision_compatibility(cc, arches, expected):
    assert selftest._supports_cubin(cc, arches) is expected
