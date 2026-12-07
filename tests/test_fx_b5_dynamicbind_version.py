"""The version an engine states about itself, on its card and in the run record (cluster B5: F081)."""

import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from ligandry.engines import REGISTRY
from ligandry.engines.describe import build_doc
from ligandry.engines.health import diagnose

PINNED = "817f565c70be95a53bc5ce9ee6125ffc9aeb6555"


@pytest.fixture
def scratch(tmp_path, monkeypatch):
    prefix, data = tmp_path / "prefix", tmp_path / "data"
    prefix.mkdir()
    data.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    return SimpleNamespace(prefix=prefix, data=data)


def install_dynamicbind(prefix: Path, commit: str = PINNED) -> Path:
    source = prefix / "components" / "dynamicbind" / "DynamicBind"
    (source / "workdir").mkdir(parents=True)
    script = source / "run_single_protein_inference.py"
    script.write_text("print('inference')\n")
    if commit:
        (source / ".git").mkdir()
        (source / ".git" / "HEAD").write_text(commit + "\n")
    python = prefix / "envs" / "dynamicbind" / "bin" / "python"
    python.parent.mkdir(parents=True)
    os.symlink(sys.executable, python)                    # an interpreter that starts, as the environment's does
    return script


def test_dynamicbinds_version_is_its_pinned_commit_not_the_pythons(scratch):
    script = install_dynamicbind(scratch.prefix)
    engine = REGISTRY["dynamicbind"]
    health = diagnose(engine, scratch.prefix)
    assert health.ok is True
    assert health.version == "DynamicBind " + PINNED[:12] and health.engine_version == PINNED[:12]
    assert not re.match(r"Python \d", health.version or "")
    assert engine.health(scratch.prefix, script).version == "DynamicBind " + PINNED[:12]      # the line the run record keeps
    doc = build_doc(engine, scratch.prefix, None, scratch.data)
    assert doc["version"] == PINNED[:12] and doc["health"]["version"] == "DynamicBind " + PINNED[:12]


def test_without_a_readable_checkout_dynamicbind_has_no_version_rather_than_the_pythons(scratch):
    install_dynamicbind(scratch.prefix, commit="")
    engine = REGISTRY["dynamicbind"]
    health = diagnose(engine, scratch.prefix)
    assert health.ok is True and health.engine_version is None
    assert build_doc(engine, scratch.prefix, None, scratch.data)["version"] is None


def test_a_python_banner_is_never_an_engine_version():
    engine = REGISTRY["dynamicbind"]
    assert engine.parse_version("Python 3.12.3") is None and engine.parse_version(None) is None
    assert engine.parse_version("DynamicBind 817f565c70be") == "817f565c70be"
    assert engine.parse_version("DynamicBind") is None
