"""What an export says and carries (wave 3: N001, N002, N003, N006, N033).

The scripts are run here like in tests/test_fx_b7_scripts.py (fake programs on PATH, the script and the shell are real), and the zips are
built by `ligandry.exports.build` over a screen in the test's own data folder.
"""

from __future__ import annotations

import json
import shlex
import shutil
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import data_dir
from ligandry.api.session import make_client
from ligandry.export import generate_bash_script
from test_fx_b7_scripts import ADG, GNINA, home, run_doc, runner_adg_argv, tools, written   # noqa: F401  (home and tools are fixtures)

pytestmark = pytest.mark.skipif(shutil.which("bash") is None, reason="the exported scripts are bash")

CONFIG = {"workdir": "/w", "receptor": "/r.pdb", "library": "/l.smi", "grid_center": "1,2,3", "grid_size": "20,20,20"}


def assignment(script: str, name: str) -> str:
    line = next(l for l in script.splitlines() if l.startswith(f"{name}="))
    return shlex.split(line)[0].split("=", 1)[1]


def job_seed(folder: Path) -> int:
    """The seed the script gave the Meeko worker (`prep/job.json` is what the script wrote for it)."""
    return json.loads((folder / "work" / "prep" / "job.json").read_text())["seed"]


# ---- N001: the ligands are prepared with the seed the run prepared them with ------------------------------------------------------
def test_the_script_prepares_the_ligands_with_the_conformer_seed_of_the_run_not_the_engines(home, tools):
    run = run_doc([ADG], "rec.pdbqt", meta={"seeds": {"autodock-gpu": {"value": 7}}}, conformer_seed=1234)
    written(home / "run", run, tools)
    script = (home / "run" / "run.sh").read_text()
    assert assignment(script, "CONFORMER_SEED") == "1234" and assignment(script, "SEED") == "7"
    assert job_seed(home / "run") == 1234                                           # what `prepare_inputs(seed=...)` got in the run
    assert tools.calls("autodock_gpu")[0]["argv"] == runner_adg_argv({"nrun": 10}, 7)    # AutoDock-GPU still gets its own seed


def test_a_conformer_seed_of_zero_is_the_seed(home, tools):
    written(home / "zero", run_doc([ADG], "rec.pdbqt", conformer_seed=0), tools)
    assert assignment((home / "zero" / "run.sh").read_text(), "CONFORMER_SEED") == "0" and job_seed(home / "zero") == 0


def test_a_run_that_recorded_no_conformer_seed_gets_the_runners_default_not_the_engines(home, tools):
    written(home / "none", run_doc([ADG], "rec.pdbqt"), tools)                       # no `conformer_seed` in the config: the runner used 42
    assert assignment((home / "none" / "run.sh").read_text(), "SEED") == "7" and job_seed(home / "none") == 42


def test_the_seed_of_the_molecule_shape_is_the_fallback_the_runner_has(home, tools):
    run = {**run_doc([ADG], "rec.pdbqt"), "record": {"plan": {"molecules": {"shape_seed": 99}}}}
    written(home / "shape", run, tools)
    assert job_seed(home / "shape") == 99


def test_a_gnina_only_script_has_no_engine_seed_to_confuse_with_the_conformer_seed(home, tools):
    written(home / "gnina", run_doc([GNINA], "rec.pdbqt", conformer_seed=5), tools)
    script = (home / "gnina" / "run.sh").read_text()
    assert assignment(script, "CONFORMER_SEED") == "5" and not any(l.startswith("SEED=") for l in script.splitlines())
    assert job_seed(home / "gnina") == 5


def test_the_script_of_a_stored_plan_carries_the_plans_conformer_seed(home):
    plan = {"plan_hash": "a" * 64, "name": "from plan", "engines": [{"id": "autodock-gpu", "use": True, "params": {"nrun": 3}, "seeds": [7]}],
            "box": {"center": [1.0, 2.0, 3.0], "size": [20.0, 20.0, 20.0], "spacing": 0.5}, "target": {"ph": 7.4}, "molecules": {"shape_seed": 99}}
    folder = data_dir() / "plans" / "bbbbbbbbbbbb"
    folder.mkdir(parents=True)
    (folder / "plan.json").write_text(json.dumps({"plan_id": "bbbbbbbbbbbb", **plan}))
    (folder / "private.json").write_text(json.dumps({"receptor_path": str(home / "rec.pdb"), "seed": 555, "reads_file": {}}))
    client = make_client(app)
    text = client.post("/api/export/script", json={"plan_id": "bbbbbbbbbbbb"}).text
    assert assignment(text, "CONFORMER_SEED") == "555" and assignment(text, "SEED") == "7"       # the plan's own seed first, then the shape's
    (folder / "private.json").write_text(json.dumps({"receptor_path": str(home / "rec.pdb"), "reads_file": {}}))
    assert assignment(client.post("/api/export/script", json={"plan_id": "bbbbbbbbbbbb"}).text, "CONFORMER_SEED") == "99"


def test_the_config_door_keeps_a_seed_given_the_old_way_for_the_preparation():
    assert assignment(generate_bash_script({**CONFIG, "seed": 31}), "CONFORMER_SEED") == "31"
    both = generate_bash_script({**CONFIG, "seed": 31, "conformer_seed": 8})
    assert assignment(both, "CONFORMER_SEED") == "8" and assignment(both, "SEED") == "31"


def test_the_record_names_the_conformer_seed(home):
    from ligandry import record as R

    plan = {"plan_id": "abc123abc123", "plan_hash": "f" * 64, "engines": [], "molecules": {"shape_seed": 99}}
    assert R.seal(plan, "r1", {"conformer_seed": 17}, run_folder=home / "r1")["conformer_seed"] == 17
    assert R.seal(plan, "r2", {}, run_folder=home / "r2")["conformer_seed"] == 99               # the runner's own rule, in one place
    assert R.seal(None, "r3", {}, run_folder=home / "r3")["conformer_seed"] == 42
