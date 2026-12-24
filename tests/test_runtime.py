import json
import stat
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.cli import main
from ligandry.engines import REGISTRY
from ligandry.runtime import Health, library_path_env, nvidia_lib_dirs, probe

LOADER_ERROR = ("{exe}: error while loading shared libraries: libcudnn.so.9: "
                "cannot open shared object file: No such file or directory")


def script(path: Path, body: str) -> Path:
    path.write_text("#!/bin/sh\n" + body + "\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


# ---- probe -----------------------------------------------------------------------------------
def test_probe_ok_reports_first_output_line():
    h = probe([sys.executable, "--version"])
    assert h.ok and h.version.startswith("Python") and not h.missing_libs


def test_probe_detects_missing_shared_library(tmp_path):
    exe = script(tmp_path / "eng", f"echo '{LOADER_ERROR.format(exe='eng')}' >&2; exit 127")
    h = probe([str(exe), "--version"])
    assert not h.ok and h.missing_libs == ["libcudnn.so.9"] and "libcudnn.so.9" in h.message


def test_probe_nonzero_exit_alone_is_not_a_failure(tmp_path):
    exe = script(tmp_path / "eng", "echo 'usage: eng [options]' >&2; exit 2")     # tool has no --version
    h = probe([str(exe), "--version"])
    assert h.ok and h.version == "usage: eng [options]"


def test_probe_version_is_the_banner_not_a_python_warning_printed_before_it(tmp_path):
    """F129: the first line of merged stdout and stderr was recorded as the version, and a Python tool that warns on start-up
    (a SyntaxWarning with the offending source line under it) put that warning on the card and in the record."""
    warning = "/env/lib/python3.12/site-packages/pkg/mod.py:81: SyntaxWarning: invalid escape sequence '\\d'"
    exe = script(tmp_path / "tool", f"echo \"{warning}\" >&2; echo '  pattern = \"\\d+\"' >&2; echo 'pKasso 0.6.5'")
    assert probe([str(exe), "--version"]).version == "pKasso 0.6.5"
    only_noise = script(tmp_path / "noisy", f"echo \"{warning}\" >&2; exit 0")
    assert probe([str(only_noise), "--version"]).version == warning                  # nothing better to say: the first line, as before
    plain = script(tmp_path / "plain", "echo 'DeprecationWarning is a banner of its own'; echo 'tool 1.2'")
    assert probe([str(plain)]).version == "tool 1.2"
    traceback = script(tmp_path / "tb", "echo 'Traceback (most recent call last):' >&2; echo '  File \"x.py\", line 1' >&2; echo 'v2.0'")
    assert probe([str(traceback)]).version == "v2.0"


def test_probe_unrunnable_and_slow(tmp_path):
    assert "cannot execute" in probe([str(tmp_path / "missing")]).message
    assert not probe([str(tmp_path / "missing")]).ok
    slow = script(tmp_path / "slow", "sleep 30 & wait")        # a child holds the pipes open, like a real tool
    t0 = time.time()
    h = probe([str(slow)], timeout=0.3)
    assert h.ok and "not verified" in h.message                                    # unknown is not "broken"
    assert time.time() - t0 < 5                                                    # the whole group was killed


def test_probe_applies_environment(tmp_path):
    exe = script(tmp_path / "eng", 'echo "value=$LIGANDRY_PROBE"')
    assert probe([str(exe)], {"LIGANDRY_PROBE": "42"}).version == "value=42"


# ---- CUDA library path -----------------------------------------------------------------------
def make_cuda_env(prefix: Path, *libs: str) -> None:
    for lib in libs:
        (prefix / "envs" / "cuda-runtime" / "lib" / "python3.12" / "site-packages" / "nvidia" / lib / "lib").mkdir(
            parents=True)


def test_nvidia_lib_dirs_and_library_path_env(tmp_path, monkeypatch):
    make_cuda_env(tmp_path, "cudnn", "cublas")
    dirs = nvidia_lib_dirs(tmp_path)
    assert [Path(d).parent.name for d in dirs] == ["cublas", "cudnn"]
    monkeypatch.delenv("LD_LIBRARY_PATH", raising=False)
    assert library_path_env(dirs) == {"LD_LIBRARY_PATH": ":".join(dirs)}
    monkeypatch.setenv("LD_LIBRARY_PATH", "/already/set")
    assert library_path_env(dirs)["LD_LIBRARY_PATH"].endswith(":/already/set")     # existing entries survive
    assert nvidia_lib_dirs(tmp_path / "nothing") == [] and library_path_env([]) == {}


def test_gnina_environment_points_at_cuda_runtime(tmp_path):
    gnina = REGISTRY["gnina"]
    assert gnina.environment(tmp_path) == {}
    make_cuda_env(tmp_path, "cudnn")
    assert "nvidia/cudnn/lib" in gnina.environment(tmp_path)["LD_LIBRARY_PATH"]


# ---- engine health ---------------------------------------------------------------------------
def install_stub_gnina(prefix: Path, body: str) -> Path:
    for cid in ("core", "gnina"):
        (prefix / "components" / cid).mkdir(parents=True)
    (prefix / "state.json").write_text(json.dumps({"core": {}, "gnina": {}}))
    return script(prefix / "components" / "gnina" / "gnina", body)


def test_engine_health_not_installed_and_installed(tmp_path):
    gnina = REGISTRY["gnina"]
    assert gnina.health(tmp_path) == Health(False, "component not installed")
    install_stub_gnina(tmp_path, "echo 'gnina v9.9'")
    h = gnina.health(tmp_path)
    assert h.ok and h.version == "gnina v9.9"


def test_dynamicbind_probes_its_env_python_not_the_script(tmp_path):
    script_path = tmp_path / "components" / "dynamicbind" / "DynamicBind" / "run_single_protein_inference.py"
    cmd = REGISTRY["dynamicbind"].probe_command(script_path)
    # The interpreter of the environment is what is started. It used to run `--version`, so the version a card and a record
    # carried was `Python 3.12.3` (F081); it prints the engine's own version line now (tests/test_fx_b5_engine_facts.py).
    assert cmd[0] == str(tmp_path / "envs" / "dynamicbind" / "bin" / "python") and cmd[1] == "-c"
    assert str(script_path) not in cmd


def test_doctor_flags_engine_that_cannot_start_and_names_the_missing_dependency(tmp_path, capsys):
    install_stub_gnina(tmp_path, f"echo '{LOADER_ERROR.format(exe='gnina')}' >&2; exit 127")
    assert main(["--prefix", str(tmp_path), "doctor"]) == 1
    out = capsys.readouterr().out
    assert "[!!] engine gnina: missing shared libraries: libcudnn.so.9" in out
    assert "dependency not installed: cuda-core, cuda-dnn" in out and "ligandry install --with gnina" in out


def test_doctor_passes_when_engine_starts(tmp_path, capsys):
    install_stub_gnina(tmp_path, "echo 'gnina v9.9'")
    assert main(["--prefix", str(tmp_path), "doctor"]) == 0
    assert "[ok] engine gnina  (gnina v9.9)" in capsys.readouterr().out


def test_api_engine_health(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path))
    c = make_client(app)
    assert c.get("/api/engines/gnina/health").json().items() >= {
        "ok": False, "message": "component not installed", "missing_libs": [], "version": None}.items()
    install_stub_gnina(tmp_path, "echo 'gnina v9.9'")
    assert c.get("/api/engines/gnina/health").json()["version"] == "gnina v9.9"
    assert c.get("/api/engines/nope/health").status_code == 404


def test_serve_uses_the_prefix_option(tmp_path, monkeypatch):
    import uvicorn

    started = {}
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: started.update(app=app, **kw))
    monkeypatch.delenv("LIGANDRY_HOME", raising=False)
    assert main(["--prefix", str(tmp_path / "px"), "serve", "--port", "9123"]) == 0
    import os
    assert os.environ["LIGANDRY_HOME"] == str(tmp_path / "px") and started["port"] == 9123
    monkeypatch.delenv("LIGANDRY_HOME")


def test_python_smoke_check_cannot_pass_with_a_traceback_or_timeout():
    import sys
    from ligandry.runtime import probe_report

    failed = probe_report([sys.executable, "-c", "raise RuntimeError('allocation failed')"])
    assert not failed.health.ok and not failed.health.version and "allocation failed" in failed.tail
    assert not probe_report([sys.executable, "-c", "import time; time.sleep(10)"], timeout=0.15).health.ok
    assert probe_report([sys.executable, "-c", "print('runtime ready')"]).health.ok
